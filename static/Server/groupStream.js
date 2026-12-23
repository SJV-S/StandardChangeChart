import { sha256 } from './crypto.js';
import {
    CONTEXTS, readSigned, readHead, openSealed, parseObject, sealedHash, groupKeyId, chartGroupId, contactsGroupId, teamGroupId, unwrapFromSigner, unwrapFromTeam,
    unwrapOlderKey
} from './groupFormats.js';
import { isGroupState, isKeyMessage, directRole } from './groupState.js';
import { isNamePiece, isPlain } from '../SCC/storage/pieces.js';

// Reading a group's entries in order and judging each by the state in force: Docs/marmot-state-sync.md, The stream.

const DAY_MS = 24 * 60 * 60 * 1000;

/** @typedef {import('./groupState.js').GroupState} GroupState */
/** @typedef {{text: string, sig: string, by: string}} SignedState */
/** @typedef {SignedState & {gv: number, hash: string}} TeamState */
/**
 * What a browser keeps of a group besides its content.
 * @typedef {object} GroupRecord
 * @property {string} group
 * @property {'chart'|'contacts'|'team'} kind
 * @property {string} chart
 * @property {string|null} owner pinned when the group was accepted; null for a team
 * @property {{gv: number, hash: string}} [startAt] the team state this browser started from
 * @property {SignedState|null} state the newest one accepted
 * @property {string[]} [chain] the hashes of every state of a chart or contact list that was accepted or taken in, the newest last
 * @property {TeamState[]} [states] every state of a team, in order
 * @property {Record<number, {text: string, sig: string}>} [keyMessages] a team's key messages for its current key, by `gv`
 * @property {Record<string, string>} keys group keys by ID, in hex
 * @property {number} position the last entry applied
 * @property {Record<string, number>} left the `gv` of each leave
 * @property {Record<string, number>} teamsSeen the highest `gv` named for each team
 * @property {{key: string|null, covers: number}} full the newest full state: the group key it is under and what it covers
 * @property {{key: string|null, teams: Record<string, string>}} wrappedFor the team keys the group key `key` is wrapped under
 */
/**
 * @typedef {object} OwnTeam a team this identity has accepted
 * @property {GroupState} state
 * @property {TeamState} newest
 * @property {string|null} stopped why its stream can't be read further
 * @property {Record<string, number>} left
 * @property {Record<string, string>} keys
 * @property {string} [name]
 */
/**
 * @typedef {object} Reader
 * @property {object} identity
 * @property {number} schema
 * @property {Map<string, OwnTeam>} teams
 * @property {string} [mustHave] the start of the hash of a state that has to be in the group, as another device knew
 * @property {(team: string, named: {gv: number, hash: string}, listed: {gv: number, hash: string}) => Promise<GroupState|null>} teamState
 *     the state an entry names, of the team as the chart's state lists it
 * @property {(content: object) => object} migrate brings older content to `schema`
 * @property {{left: number, keeps: string[]}} [allowance] for a stranger's invite: how much its entries may unpack to in all, and the keys
 *     of the only pieces to keep of them
 */

/** Reading can't go past an entry; the position stays before it. */
class Stopped extends Error {}

/** One entry is dropped, and the rest go on. */
class Dropped extends Error {}

/** Something the reader asked for elsewhere failed, which says nothing about the entries. */
class Interrupted extends Error {}

/** @param {boolean} condition @param {string} reason */
function check(condition, reason) {
    if (!condition) throw new Dropped(reason);
}

/** @param {boolean} condition @param {string} reason */
function checkOrStop(condition, reason) {
    if (!condition) throw new Stopped(reason);
}

/**
 * @param {{group: string, kind: string, chart?: string, owner?: string|null, startAt?: object}} of
 * @returns {GroupRecord}
 */
export function newGroupRecord({ group, kind, chart = '', owner = null, startAt }) {
    return {
        group, kind, chart, owner, state: null, keys: {}, position: 0, left: {}, teamsSeen: {},
        full: { key: null, covers: 0 }, wrappedFor: { key: null, teams: {} },
        ...(kind === 'team' ? { states: [], keyMessages: {}, startAt } : { chain: [] }),
    };
}

/** @param {GroupRecord} record @returns {string[]} the hashes of the states it holds, the newest last */
export const chainOf = record => record.states?.map(s => s.hash) ?? record.chain ?? [];

/** @param {{state: SignedState|null}} record @returns {GroupState|null} */
export function stateOf(record) {
    return record?.state ? parseObject(record.state.text) : null;
}

/**
 * The teams through which someone has a chart now.
 * @param {GroupState} state
 * @param {string} npub
 * @param {Map<string, OwnTeam>} teams
 * @returns {string[]}
 */
export function teamsGivingAccess(state, npub, teams) {
    return Object.keys(state.teams).filter((id) => {
        const team = teams.get(id);
        return team && !team.state.deleted && directRole(team.state, npub, team.left) && directRole(team.state, state.owner, team.left);
    });
}

/**
 * Every role someone has in a group: their own, and those of the teams they are in.
 * @param {GroupState} state
 * @param {string} npub
 * @param {Record<string, number>} left
 * @param {Map<string, OwnTeam>} teams
 * @returns {string[]}
 */
export function rolesIn(state, npub, left, teams) {
    const direct = directRole(state, npub, left);
    return [...(direct ? [direct] : []), ...teamsGivingAccess(state, npub, teams).map(id => state.teams[id].role)];
}

/**
 * A team's states from its first, each following the one before it and signed by one of its admins.
 * @param {object[]} entries
 * @param {string} team
 * @returns {Promise<TeamState[]|null>} null when one doesn't fit
 */
export async function readTeamChain(entries, team) {
    const states = [];
    let before = null;
    for (const [i, entry] of entries.entries()) {
        const state = parseObject(entry.state?.text);
        const follows = isGroupState(state) && state.group === team && state.kind === 'team'
            && state.prev === (states.at(-1)?.hash ?? null) && state.gv === (before?.gv ?? 0) + 1 && directRole(before ?? state, entry.by) === 'admin'
            && (!!before || await teamGroupId(entry.by, state.nonce) === team)
            // Whoever signed the next state vouches for this one, which it names.
            && (entries[i + 1]?.by === entry.by || !!await readSigned(CONTEXTS.state, entry.state, entry.by));
        if (!follows) return null;
        states.push({ ...entry.state, by: entry.by, gv: state.gv, hash: await sha256(entry.state.text) });
        before = state;
    }
    return states;
}

class StreamRun {
    /** @param {GroupRecord} record @param {Reader} reader */
    constructor(record, reader) {
        this.record = { ...record, keys: { ...record.keys }, left: { ...record.left }, teamsSeen: { ...record.teamsSeen }, wrappedFor: structuredClone(record.wrappedFor) };
        if (record.states) this.record.states = [...record.states];
        this.reader = reader;
        this.me = reader.identity.publicKey;
        this.state = stateOf(record);
        this.hash = chainOf(record).at(-1) ?? null;
        this.contents = [];
        this.dropped = [];
        this.states = new Map();
        this.beganWith = null;
        this.missesFull = false;
        this.afresh = false;
        this.diverged = false;
        this.wasIn = !!this.state;
        this.ended = null;
        this.stopped = null;
    }

    /** @param {object[]} entries what the server sends a browser that starts over */
    async begin(entries) {
        const { record, me } = this;
        const newest = this.hash;
        Object.assign(record, newGroupRecord(record), { keys: record.keys });
        Object.assign(this, { state: null, hash: null, wasIn: false });
        const owners = entries.filter(e => e.kind === 'owner');
        const states = record.kind === 'team' ? await this.readTeamStates(owners) : await this.readOwnersStates(owners);
        this.states = new Map(states.map(({ state, hash }) => [hash, state]));
        this.diverged = !!newest && !states.some(({ state, hash }) => hash === newest || state.also?.includes(newest));
        checkOrStop(!this.diverged || record.kind === 'team' || record.owner === me, 'behind');
        const { mustHave } = this.reader;
        checkOrStop(!mustHave || states.some(({ state, hash }) => [hash, ...(state.also ?? [])].some(h => h.startsWith(mustHave))), 'behind');

        for (const { entry, state } of states) if (entry.keys) await this.takeKeys(entry, state);
        const at = states.findLastIndex(({ entry }) => entry.full);
        if (at < 0) return;
        const { entry, state } = states[at];
        const before = states[at - 1];
        if (record.chain) record.chain = states.slice(0, at).flatMap(earlier => [...(earlier.state.also ?? []), earlier.hash]);
        const { head, part } = await this.openFull(entry, state, startsAfresh(state, before?.state));
        checkOrStop(states.slice(0, at).every(earlier => earlier.entry.id <= head.covers), 'gap');
        this.contents.push(part);
        this.beganWith = { id: entry.id, part };
        if (before) this.force(before.entry, before.state, before.hash);
        Object.assign(record.teamsSeen, head.teams);
        for (const leave of entries) {
            if (leave.id <= head.covers && leave.kind === 'leave') await this.tolerate(() => this.stepLeave(leave));
        }
        this.wasIn = this.isIn();
        record.position = head.covers;
    }

    /**
     * The states of a chart or contact list, each named by the one after it, so that the owner's signature on the last covers them all.
     * @param {object[]} entries
     * @returns {Promise<{entry: object, state: GroupState, hash: string}[]>}
     */
    async readOwnersStates(entries) {
        const { record } = this;
        const id = record.kind === 'chart' ? await chartGroupId(record.owner, record.chart) : await contactsGroupId(record.owner);
        checkOrStop(id === record.group, 'the group belongs to someone else');
        const states = [];
        for (const entry of entries) {
            const state = parseObject(entry.state?.text);
            const before = states.at(-1);
            await this.stopAtLater(entry, state, entry.by === record.owner);
            checkOrStop(this.isOwners(entry, state) && state.prev === (before?.hash ?? null) && state.gv > (before?.state.gv ?? 0), 'the states of the group do not follow one another');
            states.push({ entry, state, hash: await sha256(entry.state.text) });
        }
        checkOrStop(!!entries.length && !!await readSigned(CONTEXTS.state, entries.at(-1).state, record.owner), 'a group state is not signed by the owner');
        return states;
    }

    /** @param {object[]} entries @returns {Promise<{entry: object, state: GroupState, hash: string}[]>} */
    async readTeamStates(entries) {
        const { record } = this;
        const later = entries.findIndex(entry => parseObject(entry.state?.text)?.schema > this.reader.schema);
        const states = await readTeamChain(later < 0 ? entries : entries.slice(0, later), record.group);
        if (later >= 0 && states) {
            const before = parseObject(states.at(-1)?.text ?? '');
            await this.stopAtLater(entries[later], parseObject(entries[later].state.text), !before || directRole(before, entries[later].by) === 'admin');
        }
        checkOrStop(!!states?.length, 'a team state does not follow the one before it');
        checkOrStop(states.some(s => s.gv === record.startAt.gv && s.hash === record.startAt.hash), 'the team state this account started from is missing');
        record.states = states;
        return states.map(({ text, hash }, i) => ({ entry: entries[i], state: parseObject(text), hash }));
    }

    /**
     * Nothing in a state of a later version of the app can be judged here, except who signed it.
     * @param {object} entry
     * @param {*} state
     * @param {boolean} maySign whether the group's states can come from the entry's sender
     */
    async stopAtLater(entry, state, maySign) {
        if (!(state?.schema > this.reader.schema)) return;
        checkOrStop(maySign && !!await readSigned(CONTEXTS.state, entry.state, entry.by), 'a group state is badly signed');
        throw new Stopped('schema');
    }

    /** @param {object} entry @param {*} state @returns {boolean} whether it can be a state of this chart or contact list */
    isOwners(entry, state) {
        const { group, kind, chart, owner } = this.record;
        return isGroupState(state) && state.group === group && state.kind === kind && state.chart === chart && state.owner === owner && entry.by === owner;
    }

    /**
     * The state an owner entry carries, which has to follow the one in force.
     * @param {object} entry
     * @returns {Promise<{state: GroupState, hash: string}>}
     */
    async readState(entry) {
        const { record } = this;
        checkOrStop(typeof entry.state?.text === 'string', 'unreadable');
        const hash = await sha256(entry.state.text);
        const known = this.states.get(hash);
        const state = known ?? parseObject(entry.state.text);
        const isTeam = record.kind === 'team';
        await this.stopAtLater(entry, state, isTeam ? !!this.state && directRole(this.state, entry.by) === 'admin' : entry.by === record.owner);
        checkOrStop(isTeam ? isGroupState(state) && state.group === record.group && state.kind === 'team' : this.isOwners(entry, state), 'a group state belongs elsewhere');
        checkOrStop(state.prev === this.hash && (isTeam ? state.gv === (this.state?.gv ?? 0) + 1 : state.gv > (this.state?.gv ?? 0)), 'gap');
        if (known) return { state, hash };
        checkOrStop(!isTeam || directRole(this.state, entry.by) === 'admin', 'a team state is not by an admin');
        checkOrStop(!!await readSigned(CONTEXTS.state, entry.state, entry.by), 'a group state is badly signed');
        if (isTeam) record.states.push({ ...entry.state, by: entry.by, gv: state.gv, hash });
        return { state, hash };
    }

    /** @param {object} entry @param {GroupState} state @param {string} hash */
    force(entry, state, hash) {
        const { record } = this;
        Object.assign(this, { state, hash });
        record.state = { text: entry.state.text, sig: entry.state.sig, by: entry.by };
        if (record.chain) record.chain = [...new Set([...record.chain, ...(state.also ?? []), hash])];
        for (const [team, { gv }] of Object.entries(state.teams)) record.teamsSeen[team] = Math.max(record.teamsSeen[team] ?? 0, gv);
    }

    /** @param {object} entry @param {GroupState} state the one the same entry carries */
    async takeKeys(entry, state) {
        const { record } = this;
        const signer = record.kind === 'team' ? entry.by : record.owner;
        const message = await readSigned(CONTEXTS.keys, entry.keys, signer);
        if (!isKeyMessage(message) || message.group !== record.group || message.gv !== state.gv || message.id !== state.key.id || message.n !== state.key.n) {
            this.dropped.push('a key message does not match its state');
            return;
        }
        if (record.wrappedFor.key !== message.id) {
            record.wrappedFor = { key: message.id, teams: {} };
            if (record.keyMessages) record.keyMessages = {};
        }
        if (record.keyMessages) record.keyMessages = { ...record.keyMessages, [state.gv]: entry.keys };
        for (const [team, { key }] of Object.entries(message.teams)) record.wrappedFor.teams[team] = key;
        if (record.keys[message.id]) return;
        const keyHex = await this.openWrap(message, signer).catch(() => null);
        if (!keyHex) return;
        if (await groupKeyId(record.group, keyHex) !== message.id) {
            this.dropped.push('a key does not match its ID');
            return;
        }
        record.keys[message.id] = keyHex;
        for (const { id, wrapped } of message.older ?? []) {
            if (record.keys[id]) continue;
            const older = await unwrapOlderKey(wrapped, keyHex, record.group).catch(() => null);
            if (older && await groupKeyId(record.group, older) === id) record.keys[id] = older;
        }
    }

    /** @param {object} message @param {string} signer @returns {Promise<string|null>} */
    async openWrap(message, signer) {
        const { record, reader, me } = this;
        if (message.wrapped[me]) return unwrapFromSigner(message.wrapped[me], reader.identity, signer, record.group);
        for (const [team, { key, wrapped }] of Object.entries(message.teams)) {
            const teamKey = reader.teams.get(team)?.keys[key];
            if (teamKey) return unwrapFromTeam(wrapped, teamKey, record.group);
        }
        return null;
    }

    /**
     * @param {{text: string, data: string, sig: string}} sealed
     * @param {object} entry
     * @param {GroupState} state the one in force at the entry
     * @param {'pieces'|'full'} type
     * @returns {Promise<{head: object, content: object}>}
     */
    async openSealedEntry(sealed, entry, state, type) {
        const { record, reader } = this;
        const head = await readHead(sealed, entry.by);
        check(head && head.group === record.group && head.chart === record.chart, 'an entry is badly signed or belongs elsewhere');
        check(Number.isSafeInteger(head.schema), 'an entry has a bad head');
        checkOrStop(head.schema <= reader.schema, 'schema');
        check(head.type === type, 'an entry is badly signed or belongs elsewhere');
        check(head.key === state.key.id, 'an entry is under an old key');
        if (type === 'pieces') await this.checkWriter(entry.by, head.via, state);
        const key = record.keys[head.key];
        checkOrStop(!!key, 'key');
        let content;
        try {
            content = await openSealed(sealed, key, reader.allowance);
        } catch {
            checkOrStop(!(reader.allowance?.left <= 0), 'more than an invite may hold');
            throw new Dropped('an entry does not open');
        }
        check(content?.chart === record.chart && content.schema === head.schema && [content.pieces, content.deleted].every(list => Array.isArray(list) && list.every(Array.isArray))
            && content.pieces.every(([, , value]) => isPlain(value)), 'an entry has bad content');
        const isAhead = ([, version]) => Array.isArray(version) && typeof version[0] === 'number' && version[0] > Math.min(entry.at, reader.now) + DAY_MS;
        check(type === 'full' || ![...content.pieces, ...content.deleted].some(isAhead), 'an entry is ahead of its time');
        // Any admin of a team can post its full state, with which a name from the future could never be changed again.
        if (record.kind === 'team') Object.assign(content, { pieces: content.pieces.filter(piece => !isAhead(piece)), deleted: content.deleted.filter(piece => !isAhead(piece)) });
        const current = head.schema < reader.schema ? reader.migrate(content) : content;
        return { head, content: reader.allowance ? onlyKept(current, reader.allowance.keeps) : current };
    }

    /**
     * The full state of an owner entry.
     * @param {object} entry
     * @param {GroupState} state the entry's
     * @param {boolean} afresh whether everyone starts afresh from it, so that nothing goes on without it
     * @returns {Promise<{head: object, part: Part}>}
     */
    async openFull(entry, state, afresh) {
        checkOrStop(!afresh || (!!entry.full && await sealedHash(entry.full) === state.full), 'a full state is missing');
        const { head, content } = await this.openSealedEntry(entry.full, entry, state, 'full').catch((err) => {
            throw afresh && err instanceof Dropped ? new Stopped(err.message) : err;
        });
        check(Number.isSafeInteger(head.covers) && head.covers >= 0 && head.covers < entry.id && Object.values(head.teams ?? {}).every(Number.isSafeInteger), 'a full state has a bad head');
        this.record.full = { key: head.key, covers: head.covers };
        return { head, part: { content, by: entry.by, at: entry.at } };
    }

    /** @param {string} author @param {object|undefined} via @param {GroupState} state */
    async checkWriter(author, via, state) {
        const { record, reader } = this;
        const role = directRole(state, author, record.left);
        if (record.kind === 'team' ? role : role === 'owner' || role === 'edit') return;
        const listed = typeof via?.team === 'string' && Object.hasOwn(state.teams, via.team) && state.teams[via.team];
        check(listed && listed.role === 'edit', 'an entry is by someone who may not write');
        check(Number.isSafeInteger(via.gv) && via.gv >= (record.teamsSeen[via.team] ?? 0), 'an entry names an old team state');
        const team = await reader.teamState(via.team, via, listed).catch((err) => { throw new Interrupted('a team could not be read', { cause: err }); });
        checkOrStop(!!team, 'team');
        check(!team.deleted && directRole(team, author) && directRole(team, state.owner), 'an entry is by someone outside the team');
        record.teamsSeen[via.team] = via.gv;
    }

    /** @param {object} entry */
    async step(entry) {
        if (entry.kind === 'owner') await this.stepOwner(entry);
        else if (entry.kind === 'leave') await this.stepLeave(entry);
        else {
            checkOrStop(!!this.state, 'an entry comes before any state');
            const { head, content } = await this.openSealedEntry(entry.entry, entry, this.state, 'pieces');
            this.contents.push({ content: this.allowedPartOf(content, entry.by), by: entry.by, at: entry.at, via: head.via?.team });
        }
    }

    /** Names on a chart come from its owner, and a team member who isn't an admin writes only their own name. */
    allowedPartOf(content, author) {
        if (['owner', 'admin'].includes(directRole(this.state, author))) return content;
        const own = JSON.stringify(['member', author]);
        const allowed = this.record.kind === 'team' ? ([key]) => JSON.stringify(key) === own : ([key]) => !isNamePiece(key);
        return { ...content, pieces: content.pieces.filter(allowed), deleted: this.record.kind === 'team' ? [] : content.deleted.filter(allowed) };
    }

    /** @param {object} entry */
    async stepOwner(entry) {
        const { state, hash } = await this.readState(entry);
        const afresh = startsAfresh(state, this.state);
        if (entry.keys) await this.takeKeys(entry, state);
        this.force(entry, state, hash);
        const { beganWith } = this;
        if (beganWith?.id === entry.id) {
            if (afresh) this.contents = [beganWith.part];
            return;
        }
        checkOrStop(!this.missesFull || !this.isIn(), 'a full state is missing');
        // What comes with the entry that takes this identity out isn't for it.
        if (!this.isIn() && afresh && !entry.full) this.missesFull = true;
        if ((!afresh && !entry.full) || (!this.isIn() && (!beganWith || !entry.full))) return;
        const { part } = await this.openFull(entry, state, afresh);
        if (afresh) this.contents = [part];
        else this.contents.push(part);
        this.afresh ||= afresh;
    }

    /** @param {object} entry */
    async stepLeave(entry) {
        const leave = await readSigned(CONTEXTS.leave, entry.leave, entry.by);
        check(leave?.group === this.record.group && leave.npub === entry.by && Number.isSafeInteger(leave.gv), 'a leave is badly signed');
        this.record.left[entry.by] = Math.max(this.record.left[entry.by] ?? 0, leave.gv);
    }

    /** @returns {boolean} */
    isIn() {
        return !!this.state && rolesIn(this.state, this.me, this.record.left, this.reader.teams).length > 0;
    }

    /** @returns {'deleted'|'left'|'removed'|null} how this identity lost the group, at the entry just applied */
    howEnded() {
        if (this.isIn()) return this.state.deleted ? 'deleted' : null;
        if (!this.wasIn) return null;
        return this.state.members[this.me] ? 'left' : 'removed';
    }

    /** Go on when something is wrong with one entry only. @param {() => Promise<void>} apply */
    async tolerate(apply) {
        try {
            await apply();
        } catch (err) {
            if (err instanceof Stopped || err instanceof Interrupted) throw err;
            this.dropped.push(err instanceof Dropped ? err.message : 'an entry can\'t be read');
        }
    }

    /** @param {object[]} entries @param {boolean} start */
    async run(entries, start) {
        try {
            if (start) await this.begin(entries);
            for (const entry of entries) {
                if (entry.id <= this.record.position) continue;
                checkOrStop(entry.id === this.record.position + 1, 'gap');
                await this.tolerate(() => this.step(entry));
                this.record.position = entry.id;
                if (entry.kind === 'pieces') continue;
                // Someone who was out in between and is in again reads all of it.
                this.ended = this.howEnded();
                if (this.ended && !start) return;
                this.wasIn ||= this.isIn();
            }
        } catch (err) {
            if (err instanceof Interrupted) throw err.cause;
            this.stopped = err instanceof Stopped || err instanceof Dropped ? err.message : 'unreadable';
        }
    }
}

/** @param {object} content @param {string[]} keys @returns {object} */
function onlyKept({ chart, schema, pieces }, keys) {
    return { chart, schema, pieces: pieces.filter(([key]) => keys.includes(JSON.stringify(key))), deleted: [] };
}

/** @param {GroupState} state @param {GroupState|null|undefined} before @returns {boolean} whether the entry that carries `state` starts the chart afresh */
function startsAfresh(state, before) {
    return state.full !== undefined && state.full !== before?.full;
}

/** @typedef {{content: object, by: string, at: number, via?: string}} Part `at` is the server's time of its entry in ms, `via` the team its author wrote through */

/**
 * Apply a group's new entries to what a browser has of it.
 * @param {GroupRecord} record
 * @param {{start: boolean, entries: object[]}} answer
 * @param {Reader} reader
 * @returns {Promise<{record: GroupRecord, state: GroupState|null, contents: Part[], afresh: boolean, diverged: boolean, states: Map<string, GroupState>,
 *     dropped: string[], stopped: string|null, ended: 'deleted'|'left'|'removed'|null}>} `afresh` when `contents` replace what was there;
 *     `diverged` when the server's states went another way than the one kept; `states` by hash, when starting over. The record is
 *     the one given when not even a state could be read
 */
export async function readStream(record, { start, entries }, reader) {
    const run = new StreamRun(record, reader);
    await run.run(entries, start);
    const { state, contents, afresh, diverged, states, dropped, stopped, ended } = run;
    return { record: state ? run.record : record, state, contents, afresh, diverged, states, dropped, stopped, ended };
}
