import {
    CONTEXTS, MAX_UNPACKED_BYTES, parseObject, signValue, seal, sealedHash, newGroupKey, groupKeyId, wrapForMember, wrapForTeam, wrapOlderKey, encryptNameFor
} from './groupFormats.js';
import { chainOf, stateOf } from './groupStream.js';
import { directRole } from './groupState.js';
import { currentNameOf } from './init.js';
import { CHART_PIECES, isKnownPiece, travelling } from '../SCC/storage/pieces.js';

// Composing what a browser posts to a group: Docs/marmot-state-sync.md, Groups 3 and The stream.

const MAX_ENTRY_BYTES = 2 * 1024 * 1024;
// Pieces are split by their size as JSON, which gzip never makes noticeably larger.
const MAX_PIECES_JSON = 1.5 * 1024 * 1024;

/** @typedef {import('./groupStream.js').GroupRecord} GroupRecord */
/** @typedef {import('./groupStream.js').OwnTeam} OwnTeam */
/** @typedef {import('./groupState.js').Change} Change */

/** A listed team the owner can't work with: it has to come off the chart before anything else changes. */
export class TeamProblem extends Error {
    /** @param {string[]} teams */
    constructor(teams) {
        super('a listed team has to be taken off first');
        this.teams = teams;
    }
}

export class TooLarge extends Error {}

/** @param {string} data base64 @returns {number} */
const byteLength = data => Math.floor(data.length * 3 / 4);

/**
 * Teams a chart lists that can't give access any more, or whose newest key this browser lacks.
 * @param {import('./groupState.js').GroupState} state
 * @param {Map<string, OwnTeam>} teams
 * @returns {string[]}
 */
export function brokenTeams(state, teams) {
    return Object.keys(state.teams).filter((id) => {
        const team = teams.get(id);
        return !team || team.stopped || team.state.deleted || !directRole(team.state, state.owner, team.left) || !team.keys[team.state.key.id];
    });
}

/**
 * Whether a listed team has a newer key than the one the chart's key is wrapped under.
 * @param {GroupRecord} record
 * @param {Map<string, OwnTeam>} teams
 * @returns {boolean}
 */
export function teamKeyChanged(record, teams) {
    const state = stateOf(record);
    const { key, teams: wrapped } = record.wrappedFor;
    return Object.keys(state?.teams ?? {}).some(id => key !== state.key.id || wrapped[id] !== teams.get(id)?.state.key.id);
}

/**
 * @param {GroupRecord} record the newest, or a new group's with `first`
 * @param {Change} change
 * @param {{identity: object, teams?: Map<string, OwnTeam>, schema: number, full?: () => {pieces: Array, deleted: Array}, withFull?: boolean, partial?: boolean,
 *     first?: import('./groupState.js').GroupState, firstKey?: string, above?: number, also?: string[]}} options
 *     `full` gives the content's full state, and `partial` says that nobody can start afresh from it; `above` is a `gv` the new
 *     state has to exceed, and `also` the states it takes in that aren't in the server's stream
 * @returns {Promise<{item: object, keys: Record<string, string>}|null>} null when the change is already in place
 */
export async function ownerEntry(record, change, { identity, teams = new Map(), schema, full, withFull = false, partial = false, first, firstKey, above = 0, also = [] }) {
    const before = first ? null : stateOf(record);
    const state = structuredClone(first ?? before);
    if (!first) {
        Object.assign(state, { gv: Math.max(before.gv, above) + 1, prev: chainOf(record).at(-1) });
        delete state.also;
        delete state.nonce;
    }
    if (!change.apply(state)) return null;
    if (also.length) state.also = also;
    const item = { type: 'owner' };
    const keys = {};

    if (!state.deleted) {
        const broken = brokenTeams(state, teams);
        if (broken.length) throw new TeamProblem(broken);
        for (const [id, listed] of Object.entries(state.teams)) {
            const { gv: teamGv, hash } = teams.get(id).newest;
            Object.assign(listed, { gv: teamGv, hash });
        }
        const stayed = before ? Object.keys(before.teams).filter(id => state.teams[id]) : [];
        const outdated = stayed.some(id => record.wrappedFor.key !== before.key.id || record.wrappedFor.teams[id] !== teams.get(id).state.key.id);
        let keyHex = first ? firstKey : record.keys[before.key.id];
        const fresh = !!first || change.removes || outdated || !keyHex;
        if (fresh && !first) {
            keyHex = newGroupKey();
            state.key = { n: before.key.n + 1, id: await groupKeyId(record.group, keyHex) };
        }
        keys[state.key.id] = keyHex;
        const isNew = (id, listed) => fresh || (before.members[id] ?? before.teams[id])?.since !== listed.since;
        const message = { group: record.group, gv: state.gv, n: state.key.n, id: state.key.id, wrapped: {}, teams: {} };
        const people = Object.entries(state.members).filter(([id, listed]) => isNew(id, listed)).map(([id]) => id);
        if (fresh && state.owner) people.push(state.owner);
        for (const npub of people) message.wrapped[npub] = await wrapForMember(keyHex, identity, npub, record.group);
        for (const [id, listed] of Object.entries(state.teams)) {
            if (!isNew(id, listed)) continue;
            const teamKey = teams.get(id).state.key.id;
            message.teams[id] = { key: teamKey, wrapped: await wrapForTeam(keyHex, teams.get(id).keys[teamKey], record.group) };
        }
        if (record.kind === 'team') message.older = await olderKeys(record, state, keyHex);
        if (Object.keys(message.wrapped).length || Object.keys(message.teams).length) item.keys = await signValue(CONTEXTS.keys, message, identity);

        // Under a new key everyone starts afresh from one full state, which the state names.
        if (fresh) delete state.full;
        const afresh = record.kind === 'chart' && !state.full && !partial;
        const needed = first || withFull || (change.adds && record.kind === 'chart' && record.full.key !== state.key.id);
        if (needed || afresh) {
            const head = { type: 'full', group: record.group, chart: record.chart, key: state.key.id, schema, covers: record.position, teams: record.teamsSeen };
            const content = { chart: record.chart, schema, ...full() };
            // Fields this version doesn't know make way when the chart is too large with them.
            const sealed = await sealFull(head, content, keyHex, identity)
                ?? (record.kind === 'chart' ? await sealFull(head, { ...content, pieces: content.pieces.filter(([key]) => isKnownPiece(key)) }, keyHex, identity) : null);
            if (sealed) item.full = sealed;
            else if (needed) throw new TooLarge();
            if (sealed && afresh) state.full = await sealedHash(sealed);
        }
        if (change.restarts && !item.full) return null;
    }
    item.state = await signValue(CONTEXTS.state, state, identity);
    return { item, keys };
}

/** @returns {Promise<import('./groupFormats.js').Sealed|null>} null when it is too large to send, or for others to open */
async function sealFull(head, content, keyHex, identity) {
    const text = JSON.stringify(content);
    if (new TextEncoder().encode(text).length > MAX_UNPACKED_BYTES) return null;
    const sealed = await seal(head, text, keyHex, identity);
    return byteLength(sealed.data) > MAX_ENTRY_BYTES ? null : sealed;
}

/** @param {GroupRecord} record @param {object} state @param {string} keyHex @returns {Promise<object[]>} every earlier key of a team */
async function olderKeys(record, state, keyHex) {
    const numbers = new Map((record.states ?? []).map(({ text }) => JSON.parse(text).key).map(({ n, id }) => [id, n]));
    numbers.delete(state.key.id);
    return Promise.all([...numbers].filter(([id]) => record.keys[id])
        .map(async ([id, n]) => ({ n, id, wrapped: await wrapOlderKey(record.keys[id], keyHex, record.group) })));
}

/**
 * @param {GroupRecord} record
 * @param {Map<string, [Array, string]|[Array]>} unsent piece keys to their version and value, as JSON
 * @param {{identity: object, schema: number, via?: {team: string, gv: number, hash: string}}} options
 * @returns {Promise<{item: object, sent: Map<string, Array>}[]>}
 */
export async function piecesEntries(record, unsent, { identity, schema, via }) {
    const key = stateOf(record).key.id;
    const head = { type: 'pieces', group: record.group, chart: record.chart, key, schema, ...(via ? { via } : {}) };
    // A row's values are dropped where their count series doesn't exist yet, so series go first.
    const ordered = [...unsent].sort(([a], [b]) => Number(b.startsWith('["series",')) - Number(a.startsWith('["series",')));
    const parts = [];
    let size = Infinity;
    for (const [pieceKey, [version, value]] of ordered) {
        if (size > MAX_PIECES_JSON) {
            parts.push(new Map());
            size = 0;
        }
        parts.at(-1).set(pieceKey, value === undefined ? [version] : [version, value]);
        size += pieceKey.length + (value?.length ?? 0) + 40;
    }
    return Promise.all(parts.map(async (sent) => {
        const entry = await seal(head, { chart: record.chart, schema, ...travelling(sent, record.kind === 'chart' ? CHART_PIECES : undefined) }, record.keys[key], identity);
        return { item: { type: 'pieces', entry }, sent };
    }));
}

/** @param {GroupRecord} record with the identity's `accept` so far, which the new one has to follow @param {object} identity @returns {Promise<object>} */
export async function acceptItem(record, identity) {
    const { owner, chart, group, startAt } = record;
    const { since } = stateOf(record).members[identity.publicKey];
    const about = record.kind === 'team'
        ? { since, gv: startAt.gv, hash: startAt.hash }
        : { chart, owner, since, name: await encryptNameFor(await currentNameOf(identity), identity, owner, group) };
    const at = Math.max(Date.now(), (parseObject(record.accept?.text)?.at ?? 0) + 1);
    return { type: 'accept', accept: await signValue(CONTEXTS.accept, { group, npub: identity.publicKey, ...about, at }, identity) };
}

/** @param {GroupRecord} record @param {object} identity @param {number} [gv] @returns {Promise<object>} */
export async function leaveItem(record, identity, gv = stateOf(record).gv) {
    return { type: 'leave', leave: await signValue(CONTEXTS.leave, { group: record.group, npub: identity.publicKey, gv }, identity) };
}
