import { openChartsDb, CHARTS, META, SYNC } from './chartsDb.js';
import { CLOCKS_DIFFER, fetchIndex, fetchGroups, pushItems, reportProblem, RequestFailed } from './groupNetwork.js';
import { loadServerClock, serverNow } from './serverClock.js';
import { currentKeyOf, currentNameOf, getIdentityKeyMaterial, isSyncEnabled, migrationLinks, setDisplayName } from './init.js';
import { sha256 } from './crypto.js';
import {
    CONTEXTS, MAX_UNPACKED_BYTES, readSigned, parseObject, chartGroupId, contactsGroupId, chartLinkSecret, joinProof, newGroupKey, groupKeyId,
    decryptNameFrom, decryptNameForTeam, cleanName
} from './groupFormats.js';
import { chainOf, readStream, stateOf, rolesIn } from './groupStream.js';
import {
    deleteGroup, directRole, firstState, hasLeft, highestRole, isGroupState, mergeStates, removeFromGroup, renewGroup, stillApplies, takeLists
} from './groupState.js';
import { ownerEntry, piecesEntries, acceptItem, leaveItem, brokenTeams, teamKeyChanged, TeamProblem, TooLarge } from './groupWrite.js';
import { addContacts, keepOwnName, ownNameOf, updateContactNames } from './contacts.js';
import { sendContactRequests, takeContactRequests } from './contactRequests.js';
import {
    chartHolder, contactsHolder, teamHolder, holderOf, newRecord, readHeld, changeHeld, changeRecord, chartRecords, recordsOf, teamsOf, roleIn,
    canWrite, chartFields, knownStateOf, storeRead, writeOwn, lowerFutureVersions, outsideTeamStates, keepOutsideTeamStates, endedTeamsOf, removeChart
} from './groupStore.js';
import { PROTOCOL_7_MARK, fullStateOf, isFromProtocol7, mergePieces, newerThan, piecesOf } from '../SCC/storage/pieces.js';
import { CURRENT_SCHEMA_VERSION, migrateChart, migratePieces, NewerSchemaError } from '../SCC/import/jsonBackwardsCompatibility.js';
import { eventBus, EVENTS } from '../SCC/eventBus.js';
import { createToast } from '../SCC/ui/toaster.js';

const MIN_PUSH_INTERVAL_MS = 5000;
const MESSAGE_PUSH_INTERVAL_MS = 1000;
const MAX_ROUNDS = 4;
// A chart that people are writing to moves on between reading it and posting a full state that has to cover everything.
const MAX_CHANGE_ROUNDS = 8;
const CHANGE_PAUSE_MS = 400;
const ENTRIES_PER_FULL_STATE = 200;
const GROUPS_AT_ONCE = 100;
// Reading what strangers send must not keep the app busy; the rest is read at the next refresh.
const INVITES_AT_ONCE = 25;
const INVITES_TIME_MS = 4000;
const INVITE_UNPACKED_BYTES = 2 * MAX_UNPACKED_BYTES;
// Reading an invite can end with the page closed, or with the app out of memory.
const INVITE_TRIES = 2;
/** Why reading a group stopped, when it can go on later: the app is too old, a key or a team's state isn't here yet, or the
 * server has gone back behind what this browser knows. */
const PASSING = new Set(['schema', 'key', 'team', 'behind']);
/** Refusals of an owner's change that building it again on the newest state can mend. */
const OVERTAKEN = ['stale', 'team', 'team_key', 'forbidden'];
export const PRIVATE_PUSH_DELAY_MS = 30000;

const chartsChannel = globalThis.BroadcastChannel ? new BroadcastChannel('scc-charts') : null;
chartsChannel?.addEventListener('message', ({ data: { event, payload } }) => eventBus.emit(event, payload));

/** @param {string} event @param {object} [payload] */
export function tellEveryTab(event, payload = {}) {
    eventBus.emit(event, payload);
    chartsChannel?.postMessage({ event, payload });
}

/** The owner's change is no longer possible or wanted, because the group changed meanwhile. */
export class GroupChanged extends Error {}

/** The server refused something that trying again won't fix. */
export class GroupRefused extends Error {
    /** @param {{status: string, error?: string}} result */
    constructor(result) {
        super(`${result.status}${result.error ? `: ${result.error}` : ''}`);
        this.status = result.status;
    }
}

/** A group that can't be taken in now. */
export class Unreadable extends Error {
    /** @param {string|null} stopped why reading it stopped */
    constructor(stopped) {
        super(`the group can't be read: ${stopped}`);
        this.stopped = stopped;
    }
}

/** @param {object} identity @returns {boolean} */
export function isInitialized(identity) {
    return identity != null;
}

eventBus.subscribe(EVENTS.SYNC_UNSENT_CHANGES, ({ identity }) => scheduleFlush(identity, 0), true);

/**
 * The identity that reads, changes and sends a chart: several of the user's can have it, and its record belongs to one.
 * @param {object|null} record
 * @param {object} identity the active one
 * @returns {Promise<object|null>} null when the record's identity is no longer in the app
 */
export async function identityHolding(record, identity) {
    if (!record?.identityKey || record.identityKey === identity?.publicKey) return identity;
    return getIdentityKeyMaterial(await sha256(record.identityKey)).catch(() => null);
}

/** @param {string} chartId @param {object} identity the active one @returns {Promise<object>} the one to act as on this chart */
export async function identityFor(chartId, identity) {
    if (!chartId) return identity;
    const { record } = await readHeld(chartHolder(chartId));
    return await identityHolding(record, identity) ?? identity;
}

/** Charts this identity has too, whose records belong to another of the user's. */
async function heldBeside(identity) {
    const beside = [];
    for (const record of await chartRecords()) {
        if (record.ended || !record.alsoOf?.includes(identity.publicKey)) continue;
        const holder = await identityHolding(record, identity);
        if (holder) beside.push({ record, holder });
    }
    return beside;
}

/**
 * Bring one chart, and the teams it is shared with, up to date.
 * @param {string} chartId
 * @param {object} identity
 * @returns {Promise<boolean>} whether the server had anything on it
 */
export async function refreshChart(chartId, identity) {
    const { record } = await readHeld(chartHolder(chartId));
    const holder = record?.kind && record.group && !record.ended ? await identityHolding(record, identity) : null;
    if (!holder) return false;
    const teams = (await recordsOf(holder)).filter(r => r.kind === 'team' && !r.ended && stateOf(record)?.teams[r.group]);
    if (teams.length) await catchUp(teams, holder);
    return (await catchUp([record], holder)).has(record.group);
}

/**
 * @param {string} team
 * @param {{gv: number, hash: string}} named by an entry
 * @param {{gv: number, hash: string}} listed by the chart's own state
 * @param {object} chart the record of the chart
 * @param {object} identity
 * @returns {Promise<import('./groupState.js').GroupState|null>}
 */
async function namedTeamState(team, named, listed, chart, identity) {
    const find = states => parseObject(states.find(s => s.gv === named.gv && s.hash === named.hash)?.text ?? '');
    const holder = teamHolder(identity.publicKey, team);
    const { record } = await readHeld(holder);
    if (record?.states) {
        if (record.states.at(-1)?.gv < named.gv) await catchUp([record], identity);
        return find((await readHeld(holder)).record.states);
    }
    const known = find(await outsideTeamStates(chart.owner, team, listed));
    if (known) return known;
    let states = [];
    await fetchGroups(new Map([[team, { gv: 0, through: chart.group }]]), identity, async (answer) => {
        if (answer.states) states = await keepOutsideTeamStates(chart.owner, team, listed, answer.states);
        return null;
    });
    return find(states);
}

/** @param {object} identity @param {object} record @returns {Promise<import('./groupStream.js').Reader>} */
async function readerFor(identity, record) {
    return {
        identity,
        schema: CURRENT_SCHEMA_VERSION,
        now: serverNow(),
        teams: await teamsOf(identity),
        mustHave: await knownStateOf(record.group, identity),
        teamState: (team, named, listed) => namedTeamState(team, named, listed, record, identity),
        migrate: content => migratePieces(content),
    };
}

/** What to ask the server for: everything after what this browser has, or everything when its position means nothing. */
function knownOf(record, epoch) {
    if (!record.position || record.stopped === 'behind' || (epoch && record.epoch !== epoch)) return {};
    return { last: record.position, gv: stateOf(record)?.gv ?? 0, answers: record.answers };
}

/**
 * Read an answer into a group this browser holds.
 * @param {object} held the record
 * @param {object} answer
 * @param {string} epoch
 * @param {object} identity
 * @param {import('./groupStore.js').Over} [over] when the group is only now taken in
 * @returns {Promise<object|null>} what to ask for next when the answer was cut short or has a gap
 * @throws {Unreadable} when it can't be taken in; what is here stays as it was
 */
async function readInto(held, answer, epoch, identity, over) {
    const holder = holderOf(held);
    const before = (!over && (await readHeld(holder)).record) || held;
    const start = answer.start || !before.state;
    const reader = await readerFor(identity, before);
    const result = await readStream(before, { ...answer, start }, reader);
    for (const reason of result.dropped) reportProblem(before.group, reason, identity);
    if (result.stopped === 'gap' && !start) return {};
    if (result.stopped && !PASSING.has(result.stopped)) reportProblem(before.group, result.stopped, identity);

    if (result.diverged && over) throw new Unreadable('behind');
    if (result.diverged && before.kind === 'team') return meetForkedTeam(before, result, answer, epoch, identity);
    if (result.diverged && result.state) {
        await bringTogether(before, result, identity);
        return null;
    }
    if (start && before.state && !(result.state && chainOf(result.record).includes(chainOf(before).at(-1)))) {
        // Nothing the server has reaches what is here, so it stays.
        if (over) throw new Unreadable(result.stopped);
        await changeRecord(holder, { stopped: result.stopped ?? 'behind' });
        return null;
    }
    const roles = result.state && !result.ended ? rolesIn(result.state, identity.publicKey, result.record.left, reader.teams) : [];
    const role = highestRole(roles);
    if (over && (!role || (result.stopped && (over.record || over.replaces)))) throw new Unreadable(result.stopped);
    const roleBefore = roleIn(before, reader.teams);
    const lostWriting = canWrite(roleBefore) && role && !canWrite(role);
    const stored = await storeRead(holder, before, result, {
        start, epoch, role, over,
        fields: {
            stopped: result.stopped,
            ...(lostWriting ? { notice: { type: 'demoted', unsent: Object.keys(before.unsent).length > 0 } } : {}),
        },
    });
    if (!stored) return null;
    if (stored.aside) await setAside(stored.aside, 'changed', identity);
    if (answer.accept || answer.accepts || start) await changeRecord(holder, await readAnswers(stored, answer, identity));
    if (result.ended) await endGroup(stored.record, result.ended, identity);
    else if (before.kind === 'chart' && stored.content && (stored.changed || stored.record.state?.text !== before.state?.text)) {
        tellEveryTab(EVENTS.SYNC_CHART_UPDATED, { chartId: before.id, replaced: stored.replaced });
    }
    if (start && role) await repostAnswer(stored.record, answer, identity);
    tellEveryTab(EVENTS.SYNC_GROUPS_CHANGED, { group: before.group, chartId: before.kind === 'chart' ? before.id : null });
    return answer.more ? knownOf(stored.record) : null;
}

/** Accepts and join requests the server holds, checked against the group's newest state. */
async function readAnswers({ record, content }, answer, identity) {
    const state = stateOf(record);
    const fields = { answers: answer.answers };
    const own = answer.accept && await readSigned(CONTEXTS.accept, answer.accept, identity.publicKey);
    if (own?.group === record.group && own.since === state?.members[identity.publicKey]?.since) fields.accept = answer.accept;
    if (!state || !answer.accepts) return fields;
    fields.accepts = {};
    for (const { npub, ...signed } of answer.accepts) {
        const accept = await readSigned(CONTEXTS.accept, signed, npub);
        if (accept?.group !== record.group || accept.npub !== npub || accept.since !== state.members[npub]?.since) continue;
        const name = record.kind === 'chart' && accept.name
            ? await decryptNameFrom(accept.name, identity, npub, record.group).catch(() => '') : undefined;
        fields.accepts[npub] = { since: accept.since, ...(name !== undefined ? { name: cleanName(name) } : {}) };
    }
    fields.requests = [];
    const madeUp = [];
    for (const { npub, proof, ...signed } of answer.requests) {
        const request = await readSigned(CONTEXTS.join, signed, npub);
        const link = request && Object.hasOwn(state.links, request.link) && state.links[request.link];
        if (request?.group !== record.group || request.npub !== npub || !link) continue;
        const secret = record.kind === 'chart'
            ? await chartLinkSecret(identity, record.group, request.link) : content?.pieces[JSON.stringify(['link', request.link])];
        // Another admin made the link and its secret hasn't arrived: ask for the requests again next time.
        if (!secret) fields.answers = null;
        if (!secret) continue;
        if (await joinProof(secret, signed.text) !== proof) {
            madeUp.push(npub);
            continue;
        }
        const name = await (record.kind === 'chart'
            ? decryptNameFrom(request.name, identity, npub, record.group) : decryptNameForTeam(request.name, secret, record.group)).catch(() => '');
        fields.requests.push({ npub, link: request.link, role: link.role, name: cleanName(name) });
    }
    // Requests by someone without the link would take the places of those who have it.
    if (madeUp.length) await pushItems(madeUp.map(npub => ({ type: 'refuse', group: record.group, npub })), identity);
    return fields;
}

/** After a server restore, an accept the server lost is sent again. */
async function repostAnswer(record, answer, identity) {
    const state = stateOf(record);
    if (!answer.accept && record.accept && state.members[identity.publicKey]) await pushItems([{ type: 'accept', accept: record.accept }], identity);
}

/** The same for a leave. @returns {Promise<boolean>} whether this identity left the group as the server has it */
async function repostLeave(state, answer, identity) {
    const me = identity.publicKey;
    const { since } = state.members[me];
    const { record } = await readHeld(state.kind === 'team' ? teamHolder(me, answer.group) : chartHolder(state.chart));
    if (record?.group !== answer.group || record.identityKey !== me || record.ended !== 'left' || stateOf(record)?.members[me]?.since !== since) return false;
    if (answer.entries.some(entry => entry.kind === 'leave' && entry.by === me && parseObject(entry.leave?.text)?.gv >= since)) return false;
    await pushItems([await leaveItem(record, identity, since)], identity);
    return true;
}

/** Teams a chart lists that are over, or that its owner is no longer in. */
async function lostTeamsOf(state, identity) {
    const [teams, ended] = [await teamsOf(identity), await endedTeamsOf(identity)];
    return Object.keys(state.teams).filter((id) => {
        const team = teams.get(id);
        return ended.has(id) || (team && !team.stopped && (team.state.deleted || !directRole(team.state, state.owner, team.left)));
    });
}

/** A state in which whoever left is out, as the owner would have made it. */
function withoutLeavers(state, left) {
    const now = structuredClone(state);
    removeFromGroup(Object.keys(state.members).filter(npub => hasLeft(state, npub, left))).apply(now);
    return now;
}

/**
 * The server's states went another way than the ones here, after a restore or because another of the owner's browsers didn't
 * know of the newest. The owner's browser posts one state made of both; until the server has it, nothing else is sent.
 * @param {object} before the record
 * @param {object|null} result of reading what the server has, null when it has nothing
 * @param {object} identity
 */
async function bringTogether(before, result, identity) {
    const holder = holderOf(before);
    const mine = withoutLeavers(stateOf(before), before.left);
    let protocol7Rev;
    for (let round = 0; round < MAX_ROUNDS && !result?.stopped; round++) {
        const theirs = result && withoutLeavers(result.state, result.record.left);
        const base = [...(result?.states ?? [])].findLast(([hash]) => before.chain.includes(hash))?.[1] ?? null;
        const lists = theirs ? mergeStates(base, mine, theirs) : mine;
        for (const id of await lostTeamsOf({ ...lists, owner: before.owner }, identity)) removeFromGroup([id]).apply(lists);
        const { content } = await readHeld(holder);
        const mayWrite = ({ by, via }) => by === before.owner || lists.members[by]?.role === 'edit' || lists.teams[via]?.role === 'edit';
        if (content) for (const { content: part } of (result?.contents ?? []).filter(mayWrite)) mergePieces(content, part, holder.pieces);

        const record = result ? { ...before, ...result.record, keys: { ...before.keys, ...result.record.keys } } : { ...before, position: 0, teamsSeen: {} };
        const also = before.chain.filter(hash => !result?.record.chain.includes(hash));
        const keyHex = newGroupKey();
        const first = result ? undefined : { ...mine, gv: mine.gv + 1, prev: null, key: { n: mine.key.n + 1, id: await groupKeyId(before.group, keyHex) } };
        const entry = await ownerEntry(record, takeLists(Object.fromEntries(['members', 'teams', 'gone', 'links', 'deleted'].map(f => [f, lists[f]])), before.kind === 'chart'), {
            identity, teams: await teamsOf(identity), schema: CURRENT_SCHEMA_VERSION, withFull: true, above: mine.gv, also, first, firstKey: keyHex,
            full: () => fullStateOf(content, holder.pieces),
        }).catch((err) => { if (err instanceof TeamProblem || err instanceof TooLarge) return null; throw err; });
        if (!entry) break;
        const { results: [answer] } = await pushItems([{ ...entry.item, ...(protocol7Rev === undefined ? {} : { protocol7_rev: protocol7Rev }) }], identity);
        if (answer.status === 'ok') {
            const people = state => Object.entries(state.members).map(([npub, { role }]) => `${npub}:${role}`).sort().join();
            const differ = !!theirs && !lists.deleted && before.kind === 'chart' && people(mine) !== people(theirs);
            await changeRecord(holder, {
                state: { ...entry.item.state, by: identity.publicKey }, chain: [...(result?.record.chain ?? []), ...also, await sha256(entry.item.state.text)],
                keys: { ...record.keys, ...entry.keys }, position: 0, epoch: null, stopped: null,
                ...(differ ? { notice: { type: 'restored', mine: mine.members, servers: theirs.members, now: lists.members } } : {}),
            });
            if (!lists.deleted) await catchUp([(await readHeld(holder)).record], identity);
            return;
        }
        if (answer.status === 'protocol7') protocol7Rev = answer.rev;
        else if (OVERTAKEN.includes(answer.status)) {
            result = await readAgain(before, identity);
            if (result?.state && !result.diverged) {
                await catchUp([{ ...before, position: 0 }], identity);
                return;
            }
        } else {
            reportProblem(before.group, `bringing it together was refused: ${answer.status}`, identity);
            break;
        }
    }
    if (!before.ended) await changeRecord(holder, { stopped: 'behind' });
}

/** @param {object} record @param {object} identity @returns {Promise<object|null>} what the server has of a group, read from the start but not stored */
async function readAgain(record, identity) {
    let result = null;
    await fetchGroups(new Map([[record.group, {}]]), identity, async (answer) => {
        if (answer.entries) result = await readStream(record, { ...answer, start: true }, await readerFor(identity, record));
        return null;
    });
    return result;
}

/**
 * After a server restore, a team went on from an older state than this browser's. Its new chain counts here only once
 * the user, on any of the identity's browsers, accepts it.
 */
async function meetForkedTeam(before, result, answer, epoch, identity) {
    const holder = holderOf(before);
    const accept = answer.accept && await readSigned(CONTEXTS.accept, answer.accept, identity.publicKey);
    const counts = accept?.group === before.group && accept.since === result.state?.members[identity.publicKey]?.since;
    const isKnownHere = before.states.some(s => s.hash === accept?.hash);
    const startAt = counts && !isKnownHere && result.record.states.find(s => s.gv === accept.gv && s.hash === accept.hash);
    // Only an accept made after the one here, of a state that only the other way has, says that the user chose it.
    if (startAt && accept.at > (parseObject(before.accept?.text)?.at ?? 0)) {
        await changeRecord(holder, { state: null, states: [], position: 0, startAt: { gv: startAt.gv, hash: startAt.hash }, notice: null });
        return readInto((await readHeld(holder)).record, answer, epoch, identity);
    }
    const newest = result.state && result.record.states.at(-1);
    await changeRecord(holder, !newest ? { stopped: result.stopped } : {
        stopped: 'forked',
        notice: { type: 'forked', mine: stateOf(before).members, servers: result.state.members, startAt: { gv: newest.gv, hash: newest.hash } },
    });
    return null;
}

/** @param {string} team @param {object} identity */
export async function acceptForkedTeam(team, identity) {
    const holder = teamHolder(identity.publicKey, team);
    const { record } = await readHeld(holder);
    const fresh = await changeRecord(holder, {
        state: null, states: [], position: 0, startAt: record.notice.startAt, stopped: null, notice: null, accept: null,
    });
    await catchUp([fresh], identity);
    await sendAccept(holder, identity);
}

/** @param {import('./groupStore.js').Holder} holder @param {object} identity */
export async function sendAccept(holder, identity) {
    const item = await acceptItem((await readHeld(holder)).record, identity);
    const { results: [result] } = await pushItems([item], identity);
    if (result.status === 'ok') await changeRecord(holder, { accept: item.accept });
}

/**
 * Give an identity another name, here, on its other devices and for the people it shares charts and teams with.
 * @param {object} identity
 * @param {string} name
 */
export async function renameIdentity(identity, name) {
    // Before the name changes here: a refresh in between would otherwise bring the old one back.
    if ((name && isSyncEnabled()) || await ownNameOf(identity) !== undefined) await keepOwnName(identity, name);
    await setDisplayName(identity.userId, name);
    tellNewName(identity).catch(err => console.warn('[Sync] The new name is sent later:', err));
}

/** @param {object} identity */
export async function tellNewName(identity) {
    for (const record of (await recordsOf(identity)).filter(r => !r.ended && r.group)) {
        const holder = holderOf(record);
        if (record.kind === 'team') await writeOwnName(holder, identity);
        else if (record.kind === 'chart' && record.owner !== identity.publicKey) await changeRecord(holder, { nameDue: !!record.accept });
        else if (record.kind === 'chart' && sharesWithOthers(record)) await stampOwnerName(holder, identity);
    }
    scheduleFlush(identity, 0);
    if (isInitialized(identity)) await sendDueNames(identity);
}

/** A chart's owner learns a member's name from their accept, so a new name takes a new one. */
async function sendDueNames(identity) {
    const due = (await recordsOf(identity)).filter(r => r.nameDue && !r.ended && stateOf(r)?.members[identity.publicKey]);
    if (!due.length) return;
    const items = await Promise.all(due.map(record => acceptItem(record, identity)));
    const { results } = await pushItems(items, identity);
    for (const [i, { status }] of results.entries()) {
        await changeRecord(holderOf(due[i]), { nameDue: false, ...(status === 'ok' ? { accept: items[i].accept } : {}) });
    }
}

/** @param {import('./groupStore.js').Holder} holder a team's @param {object} identity */
async function writeOwnName(holder, identity) {
    const own = JSON.stringify(['member', identity.publicKey]);
    const name = cleanName(await currentNameOf(identity));
    await writeOwn(holder, team => (team.pieces[own] === name ? new Map() : new Map([[own, JSON.stringify(name)]])));
}

/**
 * A group is over for this identity. A chart stays as a local copy after a removal, and until the user has decided about
 * changes that were never sent.
 * @param {object} record
 * @param {'deleted'|'left'|'removed'} how
 */
async function endGroup(record, how) {
    const holder = holderOf(record);
    const unsent = Object.keys(record.unsent ?? {}).length > 0;
    if (record.kind !== 'chart') {
        await changeRecord(holder, { ended: how, unsent: {} });
        return;
    }
    const { content } = await readHeld(holder);
    const restoredCopy = !!content && record.position === 0;
    if (how === 'removed' || unsent || restoredCopy) {
        await changeHeld(holder, held => ({
            record: { ...held.record, ended: how, notice: { type: how, unsent: unsent || restoredCopy } },
            content: held.content && { ...held.content, shared: true, acceptingEdits: false },
        }));
        tellEveryTab(EVENTS.SYNC_CHART_UPDATED, { chartId: record.id });
        tellEveryTab(EVENTS.SYNC_GROUPS_CHANGED, { group: record.group, chartId: record.id });
        return;
    }
    await dropChart(record, how);
}

/** Remove a chart but keep the newest state accepted for it, so that an older one is never taken. */
export async function dropChart(record, how) {
    const { id } = record;
    await removeChart(id);
    await changeHeld(chartHolder(id), () => ({
        record: { ...newRecord({ id, identityKey: record.identityKey, group: record.group, owner: record.owner }), state: record.state, chain: chainOf(record), keys: {}, ended: how },
        content: null,
    }));
    tellEveryTab(EVENTS.SYNC_CHART_REMOVED, { chartId: id });
}

/**
 * Bring groups this browser holds up to date.
 * @param {object[]} records
 * @param {object} identity
 * @param {string} [epoch] the server's, when known
 * @returns {Promise<Set<string>>} the groups the server had anything on
 */
export async function catchUp(records, identity, epoch) {
    const byGroup = new Map(records.map(r => [r.group, r]));
    const wanted = new Map(records.map(r => [r.group, knownOf(r, epoch)]));
    return fetchGroups(wanted, identity, async (answer, serverEpoch) => {
        const held = byGroup.get(answer.group);
        if (!held) return null;
        let next = null;
        await apart(held.group, async () => { next = await takeAnswer(held, answer, serverEpoch, identity); },
            () => changeRecord(holderOf(held), { stopped: 'unreadable' }));
        return next;
    });
}

/**
 * Do something about one group, so that whatever is wrong with it doesn't keep the others from syncing.
 * @param {string} group
 * @param {() => Promise<void>} action
 * @param {(err: Error) => *} [onError]
 */
async function apart(group, action, onError) {
    try {
        await action();
    } catch (err) {
        if (err instanceof RequestFailed || err instanceof NewerSchemaError) throw err;
        console.warn(`[Sync] ${group}:`, err);
        await onError?.(err);
    }
}

/** @returns {Promise<object|null>} what to ask for next */
async function takeAnswer(held, answer, epoch, identity) {
    if (answer.left) {
        const leave = await readSigned(CONTEXTS.leave, answer.left.leave, identity.publicKey);
        const since = stateOf(held)?.members[identity.publicKey]?.since ?? Infinity;
        if (leave?.group === held.group && leave.npub === identity.publicKey && leave.gv >= since) await endGroup(held, 'left');
        return null;
    }
    if (answer.ended) return readEnd(held, answer, identity);
    if (!answer.entries) return null;
    const next = await readInto(held, answer, epoch, identity);
    if (next && !answer.more) {
        await catchUp([{ ...(await readHeld(holderOf(held))).record, position: 0 }], identity);
        return null;
    }
    return next;
}

/** The state that ended a group for this identity, checked like any other. */
async function readEnd(held, answer, identity) {
    const entry = answer.ended.at(-1);
    if (held.ended || !entry) return null;
    if (held.kind === 'team') {
        const known = new Set(held.states.map(s => s.text));
        const entries = answer.ended.filter(e => !known.has(e.state.text)).map((e, i) => ({ ...e, id: held.position + 1 + i }));
        const result = await readStream(held, { start: false, entries }, await readerFor(identity, held));
        if (result.stopped) return null;
        const read = { ...result.record, position: held.position };
        await changeHeld(holderOf(held), ({ record, content }) => ({ record: { ...record, ...read }, content }));
        if (result.ended) await endGroup({ ...held, ...read }, result.ended);
        return !result.ended && answer.more ? knownOf({ ...held, ...read }) : null;
    }
    const state = entry.by === held.owner ? await readSigned(CONTEXTS.state, entry.state, held.owner) : null;
    if (!isGroupState(state) || state.group !== held.group || state.gv <= (stateOf(held)?.gv ?? 0)) return null;
    const listed = rolesIn(state, identity.publicKey, held.left, await teamsOf(identity)).length > 0;
    if (listed && !state.deleted) return null;
    const ended = await changeRecord(holderOf(held), {
        state: { ...entry.state, by: entry.by }, chain: [...chainOf(held), ...(state.also ?? []), await sha256(entry.state.text)],
    });
    await endGroup(ended, listed ? 'deleted' : 'removed');
    return null;
}

/** @param {object} identity @returns {string} */
const invitesKey = identity => `invites:${identity.publicKey}`;
const waitingKey = identity => `waiting:${identity.publicKey}`;

/**
 * Groups someone invited this identity to, waiting for an answer.
 * @param {object} identity
 * @returns {Promise<object[]>}
 */
export async function invitesOf(identity) {
    return Object.values(await (await openChartsDb()).get(META, invitesKey(identity)) ?? {}).filter(invite => invite.kind);
}

/** @param {object} identity @param {(invites: Record<string, object>) => void} change */
async function changeInvites(identity, change) {
    await writeInvites(identity, change);
    tellEveryTab(EVENTS.SYNC_GROUPS_CHANGED);
}

/** @param {object} identity @param {(invites: Record<string, object>) => void} change */
async function writeInvites(identity, change) {
    const tx = (await openChartsDb()).transaction([META], 'readwrite');
    const invites = await tx.objectStore(META).get(invitesKey(identity)) ?? {};
    change(invites);
    tx.objectStore(META).put(invites, invitesKey(identity));
    await tx.done;
}

/**
 * Links this identity asked to join through and hasn't heard about.
 * @param {object} identity
 * @returns {Promise<Record<string, {group: string, kind: string, owner?: string, startAt?: object, refused?: boolean}>>}
 */
export async function waitingOf(identity) {
    return await (await openChartsDb()).get(META, waitingKey(identity)) ?? {};
}

/** @param {object} identity @param {(waiting: Record<string, object>) => void} change */
export async function changeWaiting(identity, change) {
    const tx = (await openChartsDb()).transaction([META], 'readwrite');
    const waiting = await tx.objectStore(META).get(waitingKey(identity)) ?? {};
    change(waiting);
    tx.objectStore(META).put(waiting, waitingKey(identity));
    await tx.done;
    tellEveryTab(EVENTS.SYNC_GROUPS_CHANGED);
}

/**
 * Decide what a group the server lists, and this browser doesn't hold, is to this identity.
 * @param {object} answer
 * @param {string} epoch
 * @param {object} identity
 * @param {object} [invite] the one the user accepted, as it was shown
 * @returns {Promise<'invite'|'team'|null>} 'team' for a chart that only a team this browser doesn't have gives access to
 * @throws {Unreadable}
 */
async function meet(answer, epoch, identity, invite) {
    const me = identity.publicKey;
    const newest = answer.entries?.findLast(e => e.kind === 'owner');
    const state = newest && parseObject(newest.state?.text);
    if (state?.schema > CURRENT_SCHEMA_VERSION) throw new Unreadable('schema');
    if (!isGroupState(state) || state.group !== answer.group || state.deleted) return null;
    const isMember = Object.hasOwn(state.members, me);
    if (isMember && await repostLeave(state, answer, identity)) return null;
    const accept = answer.accept && await readSigned(CONTEXTS.accept, answer.accept, me);
    const accepts = isMember && accept?.group === answer.group && accept.since === state.members[me].since
        && (state.kind !== 'chart' || (accept.chart === state.chart && accept.owner === state.owner));
    const asked = (await waitingOf(identity))[answer.group];

    if (state.kind === 'contacts') {
        if (state.owner === me) await startReading(newRecord({ id: me, identityKey: me, group: answer.group, kind: 'contacts', owner: me }), answer, epoch, identity, false);
        return null;
    }
    if (state.kind === 'team') {
        if (!isMember) return null;
        const invitedIn = answer.entries.find(e => e.kind === 'owner' && parseObject(e.state?.text)?.members?.[me]?.since === state.members[me].since);
        const startAt = accepts ? { gv: accept.gv, hash: accept.hash } : asked?.startAt;
        if (!startAt) return noteInvite(answer, { kind: 'team', by: invitedIn.by, since: state.members[me].since, state: invitedIn.state }, epoch, identity);
        await startReading(newRecord({ id: `${me}:${answer.group}`, identityKey: me, group: answer.group, kind: 'team', owner: null, startAt }), answer, epoch, identity, !accepts);
        return null;
    }

    const db = await openChartsDb();
    const local = await db.get(CHARTS, state.chart);
    const { record: held } = await readHeld(chartHolder(state.chart));
    const pinned = held?.owner ?? (local?.publicKey ? await currentKeyOf(local.publicKey) : null);
    const record = newRecord({ id: state.chart, identityKey: me, group: answer.group, owner: state.owner });
    if (held?.group === answer.group) Object.assign(record, { state: held.state, chain: chainOf(held) });
    if (state.owner === me) {
        if (held?.group !== answer.group || held.ended !== 'deleted') {
            await startReading(record, answer, epoch, identity, false);
            return null;
        }
        const result = await readStream(held, { ...answer, start: true }, await readerFor(identity, held));
        if (result.diverged && result.state) await bringTogether(held, result, identity);
        return null;
    }
    const role = highestRole(rolesIn(state, me, {}, await teamsOf(identity)));
    if (!role) return 'team';
    const throughTeam = !isMember;
    const samePin = pinned === state.owner || (!!pinned && (await migrationLinks(answer))?.get(pinned) === state.owner);
    const shown = { kind: 'chart', chart: state.chart, by: state.owner, since: state.members[me]?.since };
    if (local && !samePin) return noteInvite(answer, { ...shown, conflict: true }, epoch, identity);
    const accepted = invite?.kind === 'chart' && invite.by === state.owner && invite.chart === state.chart;
    const joinedBefore = !!local && isFromProtocol7(local) && samePin;
    if (accepts || accepted || throughTeam || joinedBefore || asked?.owner === state.owner) {
        const answers = !accepts && !throughTeam;
        const holder = held?.group === answer.group && !held.ended && held.identityKey !== me ? await identityHolding(held, identity) : null;
        if (holder && (canWrite(roleIn(held, await teamsOf(holder))) || !canWrite(role))) {
            await takeBeside(held, holder, record, answer, identity, answers);
            return null;
        }
        if (holder) record.alsoOf = [held.identityKey, ...held.alsoOf.filter(key => key !== me)];
        await startReading(record, answer, epoch, identity, answers);
        return null;
    }
    return noteInvite(answer, shown, epoch, identity);
}

/**
 * Another of the user's identities holds this chart here and goes on holding it: this one gets it too, and answers the invite.
 * @throws {Unreadable}
 */
async function takeBeside(held, holder, record, answer, identity, answerInvite) {
    const reader = await readerFor(identity, record);
    const { record: read, state, contents, stopped, diverged } = await readStream(record, { ...answer, start: true }, reader);
    if (diverged || !state || !rolesIn(state, identity.publicKey, read.left, reader.teams).length) throw new Unreadable(diverged ? 'behind' : stopped);
    if (answerInvite) {
        const { results: [result] } = await pushItems([await acceptItem(read, identity)], identity);
        if (result.status !== 'ok') return;
        await addContacts([{ npub: record.owner, name: textOf(newestIn(contents, '["ownerName"]')) }], identity);
    }
    await changeHeld(chartHolder(held.id), now => now.record && {
        ...now, record: { ...now.record, alsoOf: [...new Set([...(now.record.alsoOf ?? []), identity.publicKey])] },
    });
    await settleInvite(record.group, identity);
    await refreshChart(held.id, holder);
}

/** A group was taken in: it is no longer an invite, nor something this identity waits for. */
async function settleInvite(group, identity) {
    await changeInvites(identity, (invites) => { delete invites[group]; });
    if ((await waitingOf(identity))[group]) await changeWaiting(identity, (waiting) => { delete waiting[group]; });
}

/** @param {{content: object}[]} contents in the order of the stream @param {string} key a piece's @returns {*} */
const newestIn = (contents, key) => contents.flatMap(({ content }) => content.pieces).findLast(([k]) => JSON.stringify(k) === key)?.[2];

/** @param {*} value @returns {string} a name someone else gave, or nothing when it isn't one */
const textOf = value => (typeof value === 'string' ? value : '');

/**
 * Take a group in, replacing any copy that isn't its own, and answer the invite.
 * @throws {Unreadable}
 */
async function startReading(record, answer, epoch, identity, answerInvite) {
    const holder = holderOf(record);
    const { record: held, content } = await readHeld(holder);
    const oldCopy = record.kind === 'chart' && !!content && (isFromProtocol7(content) || !!held?.ended);
    await readInto(record, answer, epoch, identity, { record: held, replaces: oldCopy });
    const { record: after, content: taken } = await readHeld(holder);
    if (oldCopy) {
        await migrateChart(content);
        if (hasOwnEdits(held, content, taken)) await setAside(content, held?.ended ? 'again' : 'protocol7', identity);
        if (record.owner === identity.publicKey) await addLabels(holder, content.tags ?? []);
        if (!differs(content, taken)) await keepDate(holder, taken, content.lastModified);
    }
    if (answerInvite) {
        await sendAccept(holder, identity);
        await welcome(after, taken, holder, identity);
    }
    await settleInvite(record.group, identity);
}

/** Labels an owner's other browser gave a chart before it moved, such as its old folder's name. */
async function addLabels(holder, labels) {
    await writeOwn(holder, ({ tags = [] }) => {
        const missing = labels.filter(label => typeof label === 'string' && !tags.some(tag => String(tag).toLowerCase() === label.toLowerCase()));
        return new Map(missing.length ? [['["tags"]', JSON.stringify([...tags, ...missing])]] : []);
    });
}

/** A chart that is the same as the copy it replaced keeps that copy's date. */
async function keepDate(holder, { lastModified: arrivedAt }, changedAt) {
    if (!changedAt) return;
    await changeHeld(holder, ({ record, content }) => (content?.lastModified === arrivedAt ? { record, content: { ...content, lastModified: changedAt } } : null));
}

/** Whoever invited this identity becomes a contact, and a team's members get to see its name. */
async function welcome(record, content, holder, identity) {
    const me = identity.publicKey;
    if (record.kind === 'chart') {
        await addContacts([{ npub: record.owner, name: content.ownerName }], identity);
        return;
    }
    const { since } = stateOf(record).members[me];
    const { by } = record.states.find(s => s.gv === since);
    await addContacts([{ npub: by, name: content.pieces[JSON.stringify(['member', by])] }], identity);
    await writeOwnName(holder, identity);
}

/**
 * Whether a copy that a group replaced may hold something the group doesn't: changes protocol 7 never sent, or a copy
 * whose sending isn't known because it was restored from a backup.
 */
function hasOwnEdits(held, content, taken) {
    return !(held && !held.ended && !held.dirty) && differs(content, taken);
}

/**
 * Whether two copies of a chart hold different data, apart from row IDs, start dates and what the app itself keeps in them.
 * @param {object} a expanded
 * @param {object} b expanded
 * @returns {boolean}
 */
export function differs(a, b) {
    const valueOf = (key, value) => {
        if (key.startsWith('["row",')) return value;
        return key + (key === '["frame","silos"]' ? value.replace(/"startDate":("[^"]*"|null),?/g, '') : value);
    };
    const values = chart => [...piecesOf(chart)].filter(([key]) => !/^\["(member|team|ownerName|tags|_createdAt)"/.test(key))
        .map(([key, value]) => valueOf(key, value)).sort().join('\n');
    return values(a) !== values(b);
}

/** @param {object} identity @returns {string} where the meta store has its copies set aside */
const asideKey = identity => `aside:${identity.publicKey}`;

/** @typedef {{why: 'protocol7'|'again'|'changed'|'backup', chart: object}} CopySetAside */

/** @param {CopySetAside} a @param {CopySetAside} b @returns {boolean} */
export const isSameCopy = (a, b) => a.why === b.why && a.chart.id === b.chart.id && !differs(a.chart, b.chart);

/** Keep a replaced copy until the user says whether to make a chart of it. */
export async function setAside(chart, why, identity) {
    const tx = (await openChartsDb()).transaction([META], 'readwrite');
    const copies = await tx.objectStore(META).get(asideKey(identity)) ?? [];
    if (!copies.some(copy => isSameCopy(copy, { why, chart }))) tx.objectStore(META).put([...copies, { why, chart }], asideKey(identity));
    await tx.done;
}

/** @param {object} identity @returns {Promise<CopySetAside[]>} */
export async function copiesSetAside(identity) {
    return await (await openChartsDb()).get(META, asideKey(identity)) ?? [];
}

/** @param {CopySetAside} settled one the user has decided about @param {object} identity */
export async function forgetCopySetAside(settled, identity) {
    const tx = (await openChartsDb()).transaction([META], 'readwrite');
    const meta = tx.objectStore(META);
    const others = (await meta.get(asideKey(identity)) ?? []).filter(copy => !isSameCopy(copy, settled));
    if (others.length) meta.put(others, asideKey(identity));
    else meta.delete(asideKey(identity));
    await tx.done;
}

/** @param {object} from an identity that leaves this device @param {object} to the one that is asked about its copies instead */
export async function passOnCopiesSetAside(from, to) {
    const tx = (await openChartsDb()).transaction([META], 'readwrite');
    const meta = tx.objectStore(META);
    const [copies, others] = await Promise.all([from, to].map(identity => meta.get(asideKey(identity))));
    if (copies) {
        meta.put([...others ?? [], ...copies], asideKey(to));
        meta.delete(asideKey(from));
    }
    await tx.done;
}

/** @returns {number} how often reading this version of an invite was begun and never finished */
const triesOf = (invite, gv, epoch) => (invite?.tried?.gv === gv && invite.tried.epoch === epoch ? invite.tried.times : 0);

/** Read what a stranger sent. That it is being read is noted first, so that what ends the app doesn't do so at each start. */
async function readInvite(probe, answer, keeps, epoch, identity) {
    const { group, gv } = answer;
    await writeInvites(identity, (invites) => { invites[group] = { ...invites[group], tried: { gv, epoch, times: triesOf(invites[group], gv, epoch) + 1 } }; });
    try {
        const reader = { ...await readerFor(identity, probe), allowance: { left: INVITE_UNPACKED_BYTES, keeps } };
        return await readStream(probe, { ...answer, start: true }, reader);
    } finally {
        await writeInvites(identity, (invites) => { delete invites[group]?.tried; });
    }
}

/**
 * Remember an invite, with the name of the chart or team it is for.
 * @returns {Promise<'invite'|null>} null for one that is no good
 * @throws {Unreadable} when that can't be read yet
 */
async function noteInvite(answer, { state: invitedIn, ...invite }, epoch, identity) {
    const me = identity.publicKey;
    // The state that invited this identity to a team is signed by the person the invite names.
    const startAt = invitedIn && { gv: parseObject(invitedIn.text).gv, hash: await sha256(invitedIn.text) };
    const probe = invite.kind === 'team'
        ? newRecord({ id: 'probe', identityKey: me, group: answer.group, kind: 'team', owner: null, startAt })
        : newRecord({ id: invite.chart, identityKey: me, group: answer.group, owner: invite.by });
    const [nameKey, byNameKey] = invite.kind === 'team' ? ['["team"]', JSON.stringify(['member', invite.by])] : ['["chartName"]', '["ownerName"]'];
    const result = await readInvite(probe, answer, [nameKey, byNameKey], epoch, identity);
    if (PASSING.has(result.stopped)) throw new Unreadable(result.stopped);
    if (!result.state || result.stopped) {
        reportProblem(answer.group, `invite: ${result.stopped}`, identity);
        return null;
    }
    const name = newestIn(result.contents, nameKey);
    await changeInvites(identity, (invites) => {
        invites[answer.group] = {
            ...invite, group: answer.group, gv: answer.gv, epoch,
            name: textOf(invite.kind === 'team' ? name?.name : name),
            byName: cleanName(textOf(newestIn(result.contents, byNameKey))),
            role: result.state.members[me]?.role, ...(startAt ? { startAt } : {}),
        };
    });
    return 'invite';
}

/**
 * @param {string[]} groups
 * @param {object} identity
 * @throws {Unreadable} after taking in the others
 */
export async function acceptInvites(groups, identity) {
    const invites = await (await openChartsDb()).get(META, invitesKey(identity)) ?? {};
    const asked = groups.filter(group => invites[group] && !invites[group].conflict);
    let failed = null;
    await fetchGroups(new Map(asked.map(group => [group, {}])), identity, async (answer, epoch) => {
        const { [answer.group]: invite } = invites;
        if (!invite) return null;
        const { kind, startAt } = invite;
        await apart(answer.group, async () => {
            const record = newRecord({ id: `${identity.publicKey}:${answer.group}`, identityKey: identity.publicKey, group: answer.group, kind, owner: null, startAt });
            if (kind !== 'team') await meet(answer, epoch, identity, invite);
            else if (answer.entries) await startReading(record, answer, epoch, identity, true);
        }, (err) => { failed = err; });
        return null;
    });
    if (failed) throw failed;
}

/** @param {string[]} groups @param {object} identity */
export async function forgetInvites(groups, identity) {
    await changeInvites(identity, (invites) => { for (const group of groups) delete invites[group]; });
}

/**
 * Compare everything this identity has with the server, and bring both up to date.
 * @param {object} identity
 * @param {() => Promise<void>} [switchOldCharts] moves charts from protocol 7, after the groups that exist are taken in
 * @returns {Promise<void>}
 */
export async function refreshAll(identity, switchOldCharts) {
    if (!isInitialized(identity) || !isSyncEnabled()) return;
    await loadServerClock();
    await settlePending(identity);
    const { epoch, groups, contact_requests: contactRequests } = await fetchIndex(identity).catch((err) => { throw tellUser(err, identity); });
    const listed = new Map(groups.map(entry => [entry.group, entry]));
    const held = await recordsOf(identity);
    const isBehind = r => {
        const entry = listed.get(r.group);
        return entry && (r.epoch !== epoch || !r.position || entry.last > r.position || entry.answers !== r.answers || r.stopped);
    };
    const live = held.filter(r => !r.ended);
    const beside = await heldBeside(identity);
    // Teams first: charts are judged by them.
    await catchUp(live.filter(r => r.kind !== 'chart' && (isBehind(r) || !listed.has(r.group))), identity, epoch);
    await restoreTeams(live.filter(r => r.kind === 'team'), listed, epoch, identity);
    const here = new Set([...live, ...beside.map(b => b.record)].map(r => r.group));
    await meetGroups([...listed.keys()].filter(id => !here.has(id)), listed, epoch, identity);
    for (const { record, holder } of beside) if (isBehind(record)) await refreshChart(record.id, holder);

    const own = (await recordsOf(identity)).filter(r => r.kind !== 'team' && !r.ended);
    await catchUp(own.filter(r => r.kind === 'chart' && isBehind(r)), identity, epoch);
    const unlisted = own.filter(r => !listed.has(r.group));
    if (unlisted.length) await lookAfterUnlisted(unlisted, identity);
    await answerWaiting(listed, identity);
    if (await takeContactRequests(contactRequests, identity)) tellEveryTab(EVENTS.SYNC_GROUPS_CHANGED);
    await switchOldCharts?.();
    await createMissingGroups(identity);
    await tendGroups(identity);
    await followNames(identity);
    await followOwnName(identity);
    await sendDueNames(identity);
    scheduleFlush(identity, 0);
}

const settling = new Map();

/** Send the deletions and leaves the server hasn't had yet, one run at a time so that none is sent twice. @param {object} identity @returns {Promise<void>} */
function settlePending(identity) {
    const before = settling.get(identity.publicKey) ?? Promise.resolve();
    const run = before.catch(() => {}).then(() => sendPending(identity));
    settling.set(identity.publicKey, run);
    return run;
}

/** @param {object} identity */
async function sendPending(identity) {
    const pending = (await recordsOf(identity)).filter(r => r.pending && !r.ended);
    const deletions = pending.filter(r => r.pending === 'delete');
    const leaves = pending.filter(r => r.pending !== 'delete');
    const items = [];
    for (const record of deletions) {
        if (record.stopped === 'behind' || record.stopped === 'forked') continue;
        const entry = await ownerEntry(record, deleteGroup(), { identity, schema: CURRENT_SCHEMA_VERSION });
        if (entry) items.push(entry.item);
    }
    for (const record of leaves) items.push(await leaveItem(record, identity));
    if (items.length) {
        await pushItems(items, identity);
        for (const record of leaves) await changeRecord(holderOf(record), { pending: null });
        await catchUp(pending, identity);
    }
    for (const record of deletions) {
        const holder = holderOf(record);
        if ((await readHeld(holder)).record.ended) continue;
        await changeGroup(holder, deleteGroup(), identity).catch((err) => { if (!(err instanceof GroupChanged)) throw err; });
    }
}

/** Groups for the contact list and for this identity's own charts. */
async function createMissingGroups(identity) {
    const me = identity.publicKey;
    const contacts = contactsHolder(me);
    const { record } = await readHeld(contacts);
    const missing = record && !record.group ? [{ holder: contacts, group: await contactsGroupId(me), kind: 'contacts' }] : [];
    const ungrouped = (await (await openChartsDb()).getAll(SYNC)).filter(r => r.kind === 'chart' && !r.group && !r.ended && r.identityKey === me);
    for (const { id } of ungrouped) {
        const holder = chartHolder(id);
        const { content } = await readHeld(holder);
        if (!content || isFromProtocol7(content)) continue;
        await apart(id, async () => {
            fullStateOf(content);
            missing.push({ holder, group: await chartGroupId(me, id), kind: 'chart' });
        });
    }
    if (!missing.length) return;
    for (const result of await createGroups(missing, identity)) if (!['ok', 'stale', 'deleted'].includes(result.status)) warnRefused(result, flushState(identity));
}

/** Take the name this identity was given on another of its devices. */
async function followOwnName(identity) {
    const name = await ownNameOf(identity);
    if (!name || name === await currentNameOf(identity)) return;
    await setDisplayName(identity.userId, name);
    tellEveryTab(EVENTS.IDENTITY_RENAMED, { userId: identity.userId });
}

/** Contacts show the name each person last gave. */
async function followNames(identity) {
    const names = new Map();
    for (const record of await recordsOf(identity)) {
        if (record.kind !== 'chart' || record.ended) continue;
        if (record.owner !== identity.publicKey) {
            const chart = await (await openChartsDb()).get(CHARTS, record.id);
            if (chart?.ownerName) names.set(record.owner, chart.ownerName);
        }
        for (const { npub, name } of record.requests) names.set(npub, name);
        for (const [npub, { name }] of Object.entries(record.accepts)) names.set(npub, name);
    }
    await updateContactNames(names, identity);
}

/** @param {object} record @returns {boolean} */
function sharesWithOthers(record) {
    const state = stateOf(record);
    return record.owner !== record.identityKey || (!!state && Object.keys(state.members).length + Object.keys(state.teams).length + Object.keys(state.links).length > 0);
}

/** Fetch the groups this browser doesn't hold, unless it already knows them as invites; teams are taken in before charts. */
async function meetGroups(unknown, listed, epoch, identity) {
    const invites = await (await openChartsDb()).get(META, invitesKey(identity)) ?? {};
    const gone = Object.keys(invites).filter(group => !unknown.includes(group));
    if (gone.length) await forgetInvites(gone, identity);
    const teams = await teamsOf(identity);
    const fresh = unknown.filter((group) => {
        const known = invites[group];
        const { gv, invite } = listed.get(group);
        if (triesOf(known, gv, epoch) >= INVITE_TRIES) return false;
        const answeredElsewhere = known?.kind && !known.conflict && !invite;
        return !known || answeredElsewhere || known.epoch !== epoch || known.gv !== gv || known.teams !== teams.size
            || (known.schema ?? CURRENT_SCHEMA_VERSION) !== CURRENT_SCHEMA_VERSION;
    });
    const isInvite = group => !!listed.get(group).invite;
    const [own, invited] = [fresh.filter(group => !isInvite(group)), fresh.filter(isInvite)];
    const throughTeams = [];
    for (let i = 0; i < own.length; i += GROUPS_AT_ONCE) throughTeams.push(...await meetSome(own.slice(i, i + GROUPS_AT_ONCE), listed, epoch, identity));
    if (throughTeams.length && (await teamsOf(identity)).size > teams.size) await meetSome(throughTeams, listed, epoch, identity);
    const until = Date.now() + INVITES_TIME_MS;
    for (let i = 0; i < invited.length && Date.now() < until; i += INVITES_AT_ONCE) await meetSome(invited.slice(i, i + INVITES_AT_ONCE), listed, epoch, identity);
}

/** @returns {Promise<string[]>} charts that only a team this browser doesn't have gives access to */
async function meetSome(some, listed, epoch, identity) {
    const charts = [];
    const askAgain = new Set();
    const noted = new Set();
    const throughTeams = [];
    const meetOne = (answer, serverEpoch) => apart(answer.group, async () => {
        const met = await meet(answer, serverEpoch, identity);
        if (met === 'invite') noted.add(answer.group);
        if (met === 'team') throughTeams.push(answer.group);
    }, (err) => { if (err instanceof Unreadable && PASSING.has(err.stopped)) askAgain.add(answer.group); });
    await fetchGroups(new Map(some.map(group => [group, {}])), identity, async (answer, serverEpoch) => {
        const kind = parseObject(answer.entries?.findLast(e => e.kind === 'owner')?.state?.text ?? '')?.kind;
        if (kind === 'chart') charts.push([answer, serverEpoch]);
        else await meetOne(answer, serverEpoch);
        return null;
    });
    for (const [answer, serverEpoch] of charts) await meetOne(answer, serverEpoch);
    const taken = new Set([...await recordsOf(identity), ...(await heldBeside(identity)).map(b => b.record)].filter(r => !r.ended).map(r => r.group));
    const inTeams = (await teamsOf(identity)).size;
    await changeInvites(identity, (all) => {
        // Also what is neither an invite nor held, such as a chart of a team not accepted yet, so it isn't fetched each time.
        for (const group of some) {
            const { gv, invite } = listed.get(group);
            if (taken.has(group)) delete all[group];
            else if (invite || !askAgain.has(group)) {
                all[group] = { ...(noted.has(group) ? all[group] : {}), gv, epoch, teams: inTeams, ...(askAgain.has(group) ? { schema: CURRENT_SCHEMA_VERSION } : {}) };
            }
        }
    });
    return throughTeams;
}

/** Groups the server doesn't list: ended for this identity, or lost in a restore. */
async function lookAfterUnlisted(records, identity) {
    const teams = await teamsOf(identity);
    const asked = [];
    for (const record of records) {
        const state = stateOf(record);
        if (record.position && !roleIn(record, teams) && !state?.deleted) await endGroup(record, 'removed');
        else asked.push(record);
    }
    const answered = await catchUp(asked, identity);
    for (const record of asked.filter(r => !answered.has(r.group))) {
        if (record.owner === identity.publicKey && record.state) await apart(record.group, () => bringTogether(record, null, identity));
        else if (!record.stopped) await changeRecord(holderOf(record), { stopped: 'unlisted' });
    }
}

/** Hand a restored server the team states it lost, as their admins signed them. */
async function restoreTeams(records, listed, epoch, identity) {
    for (const before of records) {
        const { record } = await readHeld(holderOf(before));
        if (!record?.states?.length || record.ended) continue;
        const serverGv = listed.get(record.group)?.gv ?? 0;
        if (serverGv >= record.states.at(-1).gv || before.epoch === epoch) continue;
        const items = record.states.filter(s => s.gv > serverGv).map(({ text, sig, by, gv }) => ({
            type: 'team_state', by, state: { text, sig }, ...(record.keyMessages[gv] ? { keys: record.keyMessages[gv] } : {}),
        }));
        await pushItems(items, identity);
        await changeRecord(holderOf(record), { position: 0, epoch: null });
        await catchUp([(await readHeld(holderOf(record))).record], identity);
    }
}

/** Requests to join that are gone without this identity being a member were refused. */
async function answerWaiting(listed, identity) {
    const waiting = Object.values(await waitingOf(identity)).filter(ask => !ask.refused && !listed.has(ask.group));
    if (!waiting.length) return;
    const still = await fetchGroups(new Map(waiting.map(ask => [ask.group, {}])), identity, async () => null);
    const refused = waiting.filter(ask => !still.has(ask.group));
    if (refused.length) await changeWaiting(identity, (all) => { for (const ask of refused) if (all[ask.group]) all[ask.group].refused = true; });
}

/**
 * The owner's and admins' routine work on every group of this identity.
 * @param {object} identity
 */
async function tendGroups(identity) {
    for (const record of await recordsOf(identity)) {
        if (record.ended || record.stopped || !record.position) continue;
        await apart(record.group, () => tendGroup(record, identity));
    }
}

async function tendGroup(record, identity) {
    const holder = holderOf(record);
    const teams = await teamsOf(identity);
    const role = roleIn(record, teams);
    if (role !== 'owner' && role !== 'admin') return;
    const state = stateOf(record);
    const leavers = Object.keys(state.members).filter(npub => hasLeft(state, npub, record.left));
    if (leavers.length) await changeGroup(holder, removeFromGroup(leavers), identity);
    if (record.kind === 'chart') {
        const lost = await lostTeamsOf(state, identity);
        if (lost.length) await changeGroup(holder, removeFromGroup(lost), identity);
        else if (!brokenTeams(state, teams).length) {
            if (teamKeyChanged(record, teams)) await changeGroup(holder, renewGroup(), identity);
            else if (!state.full) await changeGroup(holder, renewGroup({ restarts: true }), identity);
        }
        await writeNames(holder, identity);
    }
    const { record: now } = await readHeld(holder);
    if (now.position - now.full.covers > ENTRIES_PER_FULL_STATE) await changeGroup(holder, renewGroup(), identity, { withFull: true });
}

/**
 * Write the names of the members who accepted, and of listed teams, as pieces every reader of the chart sees.
 * @param {import('./groupStore.js').Holder} holder
 * @param {object} identity
 */
export async function writeNames(holder, identity) {
    const teams = await teamsOf(identity);
    await writeOwn(holder, (chart, record) => {
        const state = stateOf(record);
        const changes = new Map();
        for (const [npub, { name }] of Object.entries(record.accepts)) {
            if (state.members[npub] && name && chart.memberNames?.[npub] !== name) changes.set(JSON.stringify(['member', npub]), JSON.stringify(name));
        }
        for (const id of Object.keys(state.teams)) {
            const name = teams.get(id)?.name;
            if (name && chart.teamNames?.[id] !== name) changes.set(JSON.stringify(['team', id]), JSON.stringify(name));
        }
        return changes;
    });
}

/**
 * Post a change by the owner or an admin, built again on the newest state as long as it still means the same.
 * @param {import('./groupStore.js').Holder} holder
 * @param {import('./groupState.js').Change} change
 * @param {object} identity
 * @param {{withFull?: boolean}} [options]
 * @returns {Promise<boolean>} whether anything had to change
 */
export async function changeGroup(holder, change, identity, { withFull = false } = {}) {
    const asked = stateOf((await readHeld(holder)).record);
    for (let round = 0; round < MAX_CHANGE_ROUNDS; round++) {
        if (round > 1) await new Promise((resolve) => { setTimeout(resolve, Math.random() * CHANGE_PAUSE_MS); });
        if (round || change.adds || change.removes || withFull) await catchUp([(await readHeld(holder)).record], identity);
        const { record, content } = await readHeld(holder);
        if (record.ended) throw new GroupChanged('the group is over');
        if (!stillApplies(change, asked, stateOf(record))) {
            if (change.isDone?.(stateOf(record))) return false;
            throw new GroupChanged('the group changed meanwhile');
        }
        if (record.stopped === 'behind' || record.stopped === 'forked') throw new Unreadable(record.stopped);
        const teams = await teamsOf(identity);
        if (record.kind === 'team' && roleIn(record, teams) !== 'admin') throw new GroupChanged('no longer an admin');
        if (content && lowerFutureVersions(content, record.unsent)) await changeHeld(holder, held => ({ record: { ...held.record, unsent: record.unsent }, content }));
        const entry = await ownerEntry(record, change, {
            identity, teams, schema: CURRENT_SCHEMA_VERSION, withFull, full: () => fullStateOf(content, holder.pieces),
            // However busy others keep the chart, someone can be taken off; what everyone starts afresh from follows later.
            partial: record.stopped === 'schema' || (change.removes && round >= MAX_CHANGE_ROUNDS - 2),
        });
        if (!entry) return false;
        // What a full state covers is of no more use to anyone.
        const compaction = entry.item.full ? [{ type: 'compact', group: record.group, covers: record.position }] : [];
        const { results: [result] } = await pushItems([entry.item, ...compaction], identity);
        if (result.status === 'ok') {
            await changeRecord(holder, { keys: { ...record.keys, ...entry.keys } });
            await catchUp([(await readHeld(holder)).record], identity);
            tellEveryTab(EVENTS.SYNC_GROUPS_CHANGED, { group: record.group, chartId: record.kind === 'chart' ? record.id : null });
            return true;
        }
        if (!OVERTAKEN.includes(result.status)) throw new GroupRefused(result);
        if (result.team) await catchUp([(await readHeld(teamHolder(identity.publicKey, result.team))).record].filter(Boolean), identity);
    }
    throw new GroupChanged('the group kept changing');
}

/**
 * Make groups for charts, a contact list or a team, each with everything it holds. One that exists already is taken in.
 * @param {{holder: import('./groupStore.js').Holder, group: string, kind: 'chart'|'contacts'|'team', nonce?: string, protocol7Rev?: number, fields?: object}[]} wanted
 *     `nonce` is the one a team's ID was made with; `fields` go into the record
 * @param {object} identity
 * @returns {Promise<object[]>} the server's answer to each: `status` is 'ok', or 'stale' for one that existed
 */
export async function createGroups(wanted, identity) {
    const me = identity.publicKey;
    const made = [];
    const failed = new Map();
    for (const { holder, group, kind, nonce, protocol7Rev, fields } of wanted) {
        if (kind === 'chart') await stampOwnerName(holder, identity);
        const { record: held, content } = await readHeld(holder);
        if (content) lowerFutureVersions(content, null);
        const keyHex = newGroupKey();
        const owner = kind === 'team' ? null : me;
        const record = { ...newRecord({ id: holder.id, identityKey: me, group, kind, owner }), ...fields };
        const first = firstState({ group, kind, chart: record.chart, owner, keyId: await groupKeyId(group, keyHex), creator: me, nonce });
        try {
            const entry = await ownerEntry(record, renewGroup(), {
                identity, schema: CURRENT_SCHEMA_VERSION, first, firstKey: keyHex, full: () => fullStateOf(content ?? holder.empty(), holder.pieces),
            });
            made.push({ holder, held, content, record, first, keys: entry.keys, item: { ...entry.item, ...(protocol7Rev === undefined ? {} : { protocol7_rev: protocol7Rev }) } });
        } catch (err) {
            if (!(err instanceof TooLarge)) throw err;
            failed.set(holder.id, { status: 'too_large' });
        }
    }
    if (!made.length) return wanted.map(({ holder }) => failed.get(holder.id));
    const { results, epoch } = await pushItems(made.map(m => m.item), identity);
    const answers = new Map([...failed, ...made.map((m, i) => [m.holder.id, results[i]])]);
    // A server restored from a backup can have an older protocol-7 copy than the one this chart comes from.
    const overOlder = made.filter((m, i) => results[i].status === 'protocol7' && !(results[i].rev > m.item.protocol7_rev));
    if (overOlder.length) {
        const again = await pushItems(overOlder.map(m => ({ ...m.item, protocol7_rev: answers.get(m.holder.id).rev })), identity);
        overOlder.forEach((m, i) => answers.set(m.holder.id, again.results[i]));
    }
    for (const { holder, content: sent, record, first, keys, item } of made) {
        const result = answers.get(holder.id);
        if (result.status !== 'ok') continue;
        const state = { ...item.state, by: me };
        const hash = await sha256(state.text);
        const states = record.kind === 'team' ? { states: [{ ...state, gv: 1, hash }], startAt: { gv: 1, hash }, keyMessages: { 1: item.keys } } : { chain: [hash] };
        await changeHeld(holder, ({ record: now, content }) => ({
            record: {
                ...record, ...states, state, keys, epoch, position: result.id, full: { key: first.key.id, covers: 0 }, wrappedFor: { key: first.key.id, teams: {} },
                lastMs: now?.lastMs ?? 0, unsent: content && sent ? Object.fromEntries(newerThan(content, sent, holder.pieces)) : {},
            },
            content: content && record.kind === 'chart' ? chartFields(withoutMark(content), { ...record, state }, 'owner') : content,
        }));
    }
    const existing = made.filter(m => answers.get(m.holder.id).status === 'stale').map(m => [m.record.group, {}]);
    if (existing.length) await fetchGroups(new Map(existing), identity, async (answer, serverEpoch) => {
        await meet(answer, serverEpoch, identity);
        return null;
    });
    for (const { holder, record } of made.filter(m => answers.get(m.holder.id).status === 'deleted')) {
        // The signed state that deleted it ends the chart here too, and the user is offered to keep this copy.
        await changeHeld(holder, ({ content }) => ({ record, content }));
        await catchUp([record], identity);
    }
    tellEveryTab(EVENTS.SYNC_GROUPS_CHANGED);
    return wanted.map(({ holder }) => answers.get(holder.id));
}

/**
 * Take in the groups of protocol-7 charts that another device knew. None is made anew: one the server doesn't show is `behind`.
 * @param {{holder: import('./groupStore.js').Holder, group: string}[]} known
 * @param {object} identity
 */
export async function takeInKnown(known, identity) {
    const holders = new Map(known.map(({ holder, group }) => [group, holder]));
    await fetchGroups(new Map(known.map(({ group }) => [group, {}])), identity, async (answer, epoch) => {
        const holder = holders.get(answer.group);
        if (holder) await apart(answer.group, () => (answer.ended ? endKnown(holder, answer, identity) : meet(answer, epoch, identity)));
        return null;
    });
    for (const holder of holders.values()) {
        await changeHeld(holder, ({ record, content }) => (content && !record?.group ? {
            record: { ...(record ?? untoldRecord(holder, identity)), stopped: 'behind' }, content,
        } : null));
    }
}

/** For a protocol-7 chart that has no record: nobody knows what of it was sent. */
const untoldRecord = (holder, identity) => ({ id: holder.id, identityKey: identity.publicKey, dirty: true });

/** The signed state that deleted a group ends the chart here too, and the user is offered to keep this copy. */
async function endKnown(holder, answer, identity) {
    const { record: before } = await readHeld(holder);
    const record = newRecord({ id: holder.id, identityKey: identity.publicKey, group: answer.group });
    await changeHeld(holder, ({ content }) => ({ record, content }));
    await readEnd(record, answer, identity);
    await changeHeld(holder, ({ record: now, content }) => (now.ended ? null : { record: before ?? untoldRecord(holder, identity), content }));
}

/**
 * @param {import('./groupStore.js').Holder} holder
 * @param {{group: string, kind: 'chart'|'contacts'|'team', nonce?: string}} of
 * @param {object} identity
 */
export async function createGroup(holder, of, identity) {
    const [result] = await createGroups([{ holder, ...of }], identity);
    if (result.status !== 'ok' && result.status !== 'stale') throw new GroupRefused(result);
}

/** @param {object} chart @returns {object} */
function withoutMark({ [PROTOCOL_7_MARK]: mark, _sections, collaborators, ...chart }) {
    return chart;
}

const flushStates = new Map();

function flushState(identity) {
    let state = flushStates.get(identity.userId);
    if (!state) {
        state = { identity, running: null, again: false, timer: null, lastPushAt: 0, pushing: Promise.resolve(), messageTimer: null, lastMessagesAt: 0, messagesHeld: false, warned: new Set(), notAsked: new Set() };
        flushStates.set(identity.userId, state);
    }
    state.identity = identity;
    return state;
}

/**
 * Send this identity's unsent changes after `delayMs`, at most once every 5 s.
 * @param {object} identity
 * @param {number} [delayMs=0]
 */
export function scheduleFlush(identity, delayMs = 0) {
    if (!isInitialized(identity)) return;
    const state = flushState(identity);
    clearTimeout(state.timer);
    const wait = Math.max(delayMs, state.lastPushAt + MIN_PUSH_INTERVAL_MS - Date.now(), 0);
    state.timer = setTimeout(() => {
        state.timer = null;
        flush(state.identity).catch(err => console.warn('[Sync] Flush failed:', err));
    }, wait);
}

/**
 * Send every unsent change this identity has.
 * @param {object} identity
 * @returns {Promise<void>}
 */
export function flush(identity) {
    if (!isInitialized(identity) || !isSyncEnabled()) return Promise.resolve();
    const state = flushState(identity);
    clearTimeout(state.timer);
    if (state.running) {
        state.again = true;
        return state.running;
    }
    state.running = (async () => {
        try {
            await loadServerClock();
            await settlePending(identity);
            await createMissingGroups(identity);
            for (let round = 0; round < MAX_ROUNDS; round++) {
                state.again = false;
                const pause = state.lastPushAt + MIN_PUSH_INTERVAL_MS - Date.now();
                if (pause > 0) await new Promise(resolve => setTimeout(resolve, pause));
                if (!await pushInTurn(state, () => flushOnce(identity, state)) && !state.again) break;
            }
            if ((await sendContactRequests(identity, state.notAsked)).has('too_many')) warnOnce(state, 'too_many', TOO_MANY_ASKED);
        } catch (err) {
            if (err instanceof RequestFailed && err.status === 429) warnOnce(state, 'rate', rateMessage(err.reason));
            else throw tellUser(err, identity);
        } finally {
            state.running = null;
        }
    })();
    return state.running;
}

/** One push at a time, so that no change goes out twice. */
function pushInTurn(state, push) {
    const run = state.pushing.then(push);
    state.pushing = run.catch(() => {});
    return run;
}

/** @param {object} identity @returns {Promise<void>} once the pushes under way have been answered and noted */
export const pushesUnderWay = identity => flushState(identity).pushing;

const isMessageKey = key => key.startsWith('["note",');

/**
 * Send the unsent chat messages ahead of everything else. Once some can't go, they are left to `flush` until it has sent them.
 * @param {object} identity
 */
export function sendMessagesSoon(identity) {
    if (!isInitialized(identity) || !isSyncEnabled()) return;
    const state = flushState(identity);
    if (state.messagesHeld) return;
    state.messageTimer ??= setTimeout(() => {
        state.messageTimer = null;
        pushInTurn(state, async () => {
            await loadServerClock();
            const entries = await unsentEntries(identity, isMessageKey);
            if (!entries.length) return;
            state.lastMessagesAt = Date.now();
            state.messagesHeld = true;
            const { results } = await pushItems(entries.map(e => e.item), identity);
            for (const [i, { status, id }] of results.entries()) if (status === 'ok') await markSent(entries[i].holder, entries[i].sent, id);
            state.messagesHeld = results.some(({ status }) => status !== 'ok');
        }).catch(err => console.warn('[Sync] Messages wait for the next flush:', err));
    }, Math.max(state.lastMessagesAt + MESSAGE_PUSH_INTERVAL_MS - Date.now(), 0));
}

/**
 * @param {object} identity
 * @param {(key: string) => boolean} [test] which pieces to send
 * @returns {Promise<{item: object, sent: Map<string, Array>, holder: import('./groupStore.js').Holder, group: string}[]>}
 */
async function unsentEntries(identity, test = () => true) {
    const teams = await teamsOf(identity);
    const entries = [];
    for (const row of await recordsOf(identity)) {
        if (row.ended || ['behind', 'schema', 'forked'].includes(row.stopped) || !Object.keys(row.unsent).some(test)) continue;
        const role = roleIn(row, teams);
        if (!canWrite(role) || !row.keys[stateOf(row).key.id]) continue;
        const holder = holderOf(row);
        if (role === 'owner' && row.kind === 'chart') await stampOwnerName(holder, identity);
        const { record } = await changeHeld(holder, ({ record: newest, content }) => {
            const { unsent } = newest;
            lowerFutureVersions(content, unsent);
            return { record: newest, content };
        });
        const pieces = new Map(Object.entries(record.unsent).filter(([key]) => test(key)));
        for (const entry of await piecesEntries(record, pieces, { identity, schema: CURRENT_SCHEMA_VERSION, via: viaFor(record, teams) })) {
            const item = [...entry.sent.keys()].some(isMessageKey) ? { ...entry.item, urgent: true } : entry.item;
            entries.push({ ...entry, item, holder, group: record.group });
        }
    }
    return entries;
}

/** @returns {Promise<boolean>} whether another round is needed */
async function flushOnce(identity, state) {
    const entries = await unsentEntries(identity);
    if (!entries.length) {
        state.messagesHeld = false;
        return false;
    }
    state.lastPushAt = Date.now();
    const { results } = await pushItems(entries.map(e => e.item), identity);
    state.messagesHeld = results.some(({ status }, i) => status !== 'ok' && entries[i].item.urgent);
    state.lastPushAt = Date.now();
    const behind = new Map();
    for (const [i, result] of results.entries()) {
        const { holder, sent, group } = entries[i];
        if (result.status === 'ok') await markSent(holder, sent, result.id);
        else if (['key', 'team', 'forbidden', 'deleted'].includes(result.status)) behind.set(group, { holder, team: result.team });
        else {
            if (result.status === 'schema') await changeRecord(holder, { stopped: CURRENT_SCHEMA_VERSION < result.schema ? 'schema' : 'server_schema' });
            warnRefused(result, state);
        }
    }
    for (const { holder, team } of behind.values()) {
        if (team) await catchUp([(await readHeld(teamHolder(identity.publicKey, team))).record].filter(Boolean), identity);
        await catchUp([(await readHeld(holder)).record], identity);
    }
    return behind.size > 0;
}

/** The team to name in an entry, for someone who may write only through one. */
function viaFor(record, teams) {
    const state = stateOf(record);
    if (record.kind !== 'chart' || ['owner', 'edit'].includes(directRole(state, record.identityKey, record.left))) return undefined;
    const id = Object.keys(state.teams).find(team => state.teams[team].role === 'edit' && rolesIn({ ...state, members: {}, teams: { [team]: state.teams[team] } }, record.identityKey, {}, teams).length);
    const { gv, hash } = teams.get(id).newest;
    return { team: id, gv, hash };
}

async function stampOwnerName(holder, identity) {
    const name = cleanName(await currentNameOf(identity));
    await writeOwn(holder, chart => name && chart.ownerName !== name ? new Map([['["ownerName"]', JSON.stringify(name)]]) : new Map());
}

/** Forget what was sent, unless it was changed again meanwhile. */
async function markSent(holder, sent, id) {
    await changeHeld(holder, ({ record, content }) => {
        const unsent = { ...record.unsent };
        const written = entry => JSON.stringify(entry && [entry[0], entry[1] ?? null]);
        for (const [key, value] of sent) {
            if (written(unsent[key]) === written(value)) delete unsent[key];
        }
        return { record: { ...record, unsent, position: id === record.position + 1 ? id : record.position }, content };
    });
}

const TOO_MANY_ASKED = 'Someone you added hasn\'t been told yet, because too many people haven\'t answered your requests. The app tries again later.';
const WRONG_CLOCK = 'Charts don\'t sync now, because this device\'s clock and the server\'s are more than a day apart. Check the date on this device. Your changes are kept.';
const OUTDATED = 'Update the app to sync. Your changes are kept on this device.';

/** Tell the user what only they can put right. The server answers 426 once it no longer speaks this app's protocol. @returns {Error} the same one */
function tellUser(err, identity) {
    if (err instanceof RequestFailed && err.status === 426) warnOnce(flushState(identity), 'schema', OUTDATED);
    if (err instanceof RequestFailed && err.reason === CLOCKS_DIFFER) warnOnce(flushState(identity), 'clock', WRONG_CLOCK);
    return err;
}

/** @param {{status: string, schema?: number}} result @param {object} state */
function warnRefused({ status, schema }, state) {
    const behind = CURRENT_SCHEMA_VERSION < schema ? OUTDATED : 'The server is being updated. Your changes are kept and will sync soon.';
    warnOnce(state, status, status === 'schema' ? behind : REFUSED[status] ?? 'Some changes couldn\'t be sent. They stay on this device.');
}

function warnOnce(state, reason, message) {
    if (state.warned.has(reason)) return;
    state.warned.add(reason);
    // The extension also syncs from its background worker, which has no page to show it on.
    if (!globalThis.document) {
        console.warn('[Sync]', message);
        return;
    }
    createToast({ message, type: reason === 'rate' ? undefined : 'error', duration: 6000, position: 'top-right' });
}

/** @param {string} [reason] @returns {string} */
function rateMessage(reason) {
    return reason?.startsWith('Too many new accounts')
        ? 'Too many new accounts from this network. Try again later.' : 'Too many changes at once. They are kept and will sync in a minute.';
}

const REFUSED = {
    too_large: 'A chart is too large to sync (limit 2 MB). It stays on this device.',
    quota: 'This account\'s space on the server is full. Changes stay on this device.',
};

export { TooLarge, TeamProblem };
