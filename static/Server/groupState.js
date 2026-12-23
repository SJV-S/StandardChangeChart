// Rules on group states: Docs/marmot-state-sync.md, Groups and Teams.

/** @typedef {{role: string, since: number, via?: string}} Member */
/** @typedef {{role: string, since: number, gv: number, hash: string}} ListedTeam */
/**
 * @typedef {object} GroupState
 * @property {string} group
 * @property {'chart'|'contacts'|'team'} kind
 * @property {string} chart
 * @property {string|null} owner
 * @property {Record<string, Member>} members
 * @property {Record<string, ListedTeam>} teams
 * @property {string[]} gone
 * @property {Record<string, {role: string, expires: number}>} links
 * @property {{n: number, id: string}} key
 * @property {number} gv
 * @property {boolean} deleted
 * @property {string|null} prev the hash of the state before it
 * @property {string[]} [also] the hashes of states this one takes in that aren't before it in the stream
 * @property {string} [full] the hash of the full state in the same entry, from which everyone starts afresh
 * @property {string} [nonce] in a team's first state
 */

const ROLES = { chart: ['edit', 'view'], contacts: [], team: ['admin', 'member'] };
const ID = /^[0-9a-f]{32}$/;
const KEY_OR_HASH = /^[0-9a-f]{64}$/;
const LINK = /^[0-9a-f]{16}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = value => typeof value === 'string';
const matches = (value, pattern) => isText(value) && pattern.test(value);
const isCount = value => Number.isSafeInteger(value) && value > 0;
const isHash = value => matches(value, KEY_OR_HASH);
const isList = (value, test) => Array.isArray(value) && value.every(test);
const isMap = (value, test) => isRecord(value) && Object.entries(value).every(([key, entry]) => test(key, entry));

/**
 * Whether a signed text has the shape of a group state, so that using it can't fail later.
 * @param {*} state
 * @returns {boolean}
 */
export function isGroupState(state) {
    if (!isRecord(state) || !isText(state.kind) || !Object.hasOwn(ROLES, state.kind)) return false;
    const { kind, gv } = state;
    const isListed = entry => isRecord(entry) && ROLES[kind].includes(entry.role) && isCount(entry.since) && entry.since <= gv;
    const optional = (value, test) => value === undefined || test(value);
    return matches(state.group, ID) && isCount(gv) && typeof state.deleted === 'boolean'
        && isRecord(state.key) && isCount(state.key.n) && matches(state.key.id, ID)
        && isMap(state.members, (npub, member) => isHash(npub) && isListed(member) && optional(member.via, via => matches(via, LINK)))
        && isMap(state.teams, (team, listed) => matches(team, ID) && isListed(listed) && isCount(listed.gv) && isHash(listed.hash))
        && isList(state.gone, id => matches(id, ID) || isHash(id))
        && isMap(state.links, (link, terms) => matches(link, LINK) && isRecord(terms) && ROLES[kind].includes(terms.role) && Number.isSafeInteger(terms.expires))
        && (kind === 'team' ? state.owner === null : isHash(state.owner) && !Object.hasOwn(state.members, state.owner))
        && (kind === 'chart' ? matches(state.chart, UUID) : state.chart === '')
        && (state.prev === null || isHash(state.prev)) && optional(state.also, also => kind !== 'team' && isList(also, isHash))
        && optional(state.full, full => kind === 'chart' && isHash(full));
}

/**
 * Whether a signed text has the shape of a key message.
 * @param {*} message
 * @returns {boolean}
 */
export function isKeyMessage(message) {
    return isRecord(message) && matches(message.group, ID) && isCount(message.gv) && isCount(message.n) && matches(message.id, ID)
        && isMap(message.wrapped, (npub, wrapped) => isHash(npub) && isText(wrapped))
        && isMap(message.teams, (team, wrap) => matches(team, ID) && isRecord(wrap) && matches(wrap.key, ID) && isText(wrap.wrapped))
        && (message.older === undefined || isList(message.older, older => isRecord(older) && isCount(older.n) && matches(older.id, ID) && isText(older.wrapped)));
}

/**
 * @param {{group: string, kind: 'chart'|'contacts'|'team', chart?: string, owner?: string|null, keyId: string, creator?: string, nonce?: string}} of
 * @returns {GroupState} what the first change of a new group builds on
 */
export function firstState({ group, kind, chart = '', owner = null, keyId, creator, nonce }) {
    const state = { group, kind, chart, owner, members: {}, teams: {}, gone: [], links: {}, key: { n: 1, id: keyId }, gv: 1, deleted: false, prev: null };
    if (kind !== 'team') return state;
    return { ...state, members: { [creator]: { role: 'admin', since: 1 } }, nonce };
}

/**
 * Whether someone's leave ended their membership, as far as `left` knows.
 * @param {GroupState} state
 * @param {string} npub
 * @param {Record<string, number>} left the `gv` of each leave in the stream
 * @returns {boolean}
 */
export function hasLeft(state, npub, left) {
    return left[npub] !== undefined && left[npub] >= (state.members[npub]?.since ?? Infinity);
}

/**
 * Someone's own place in a group, not counting teams.
 * @param {GroupState} state
 * @param {string} npub
 * @param {Record<string, number>} [left]
 * @returns {string|null} 'owner' or the member's role
 */
export function directRole(state, npub, left = {}) {
    if (state.owner === npub) return 'owner';
    return state.members[npub] && !hasLeft(state, npub, left) ? state.members[npub].role : null;
}

/** @param {(string|null)[]} roles @returns {string|null} */
export function highestRole(roles) {
    return ['owner', 'admin', 'edit', 'view', 'member'].find(role => roles.includes(role)) ?? null;
}

/**
 * @typedef {object} Change
 * @property {string[]} touches the people and teams it is about
 * @property {(state: GroupState) => boolean} apply changes a copy of the newest state in place; false when nothing changes
 * @property {(state: GroupState) => boolean} [isDone] whether a state already is as it should make it
 * @property {boolean} [removes] whether someone loses the right to read or write, so that the group starts afresh under a new key
 * @property {boolean} [adds] whether someone needs the key, and a full state they can read
 * @property {boolean} [restarts] whether it is only there to have everyone start afresh
 */

/** @param {GroupState} state @param {string} id */
function forget(state, id) {
    delete state.members[id];
    delete state.teams[id];
    if (!state.gone.includes(id)) state.gone.push(id);
}

/** @param {string[]} npubs @param {string} role @param {string} [via] @returns {Change} */
export function addMembers(npubs, role, via) {
    return {
        touches: npubs,
        adds: true,
        apply(state) {
            const missing = npubs.filter(npub => npub !== state.owner && !state.members[npub]);
            for (const npub of missing) state.members[npub] = { role, since: state.gv, ...(via ? { via } : {}) };
            state.gone = state.gone.filter(id => !missing.includes(id));
            return missing.length > 0;
        },
        isDone: state => npubs.every(npub => npub === state.owner || state.members[npub]),
    };
}

/** @param {string} id a member or a team @param {string} role @returns {Change} */
export function setRole(id, role) {
    return {
        touches: [id],
        removes: role === 'view',
        apply(state) {
            const listed = state.members[id] ?? state.teams[id];
            if (!listed || listed.role === role) return false;
            listed.role = role;
            return true;
        },
        isDone: state => (state.members[id] ?? state.teams[id])?.role === role,
    };
}

/** @param {string[]} ids members and teams @param {string[]} [links] deleted with them @returns {Change} */
export function removeFromGroup(ids, links = []) {
    return {
        touches: ids,
        removes: true,
        apply(state) {
            const present = ids.filter(id => state.members[id] || state.teams[id]);
            for (const id of present) forget(state, id);
            for (const link of links) delete state.links[link];
            return present.length > 0;
        },
        isDone: state => !ids.some(id => state.members[id] || state.teams[id]),
    };
}

/** @param {string} id @param {string} role @param {number} expires Unix seconds @returns {Change} */
export function addLink(id, role, expires) {
    return { touches: [], apply: (state) => { state.links[id] = { role, expires }; return true; } };
}

/** @param {string} id @returns {Change} */
export function removeLink(id) {
    return { touches: [], apply: state => id in state.links && delete state.links[id] };
}

/** @param {string} team @param {string} role @returns {Change} */
export function listTeam(team, role) {
    return {
        touches: [team],
        adds: true,
        apply(state) {
            if (state.teams[team]) return false;
            state.teams[team] = { role, since: state.gv, gv: 0, hash: '' };
            state.gone = state.gone.filter(id => id !== team);
            return true;
        },
        isDone: state => !!state.teams[team],
    };
}

/** @returns {Change} */
export function stopSharing() {
    return {
        touches: [],
        removes: true,
        apply(state) {
            const ids = [...Object.keys(state.members), ...Object.keys(state.teams)];
            const open = ids.length > 0 || Object.keys(state.links).length > 0;
            for (const id of ids) forget(state, id);
            state.links = {};
            return open;
        },
    };
}

/** @param {{moveEveryoneOut?: boolean}} [options] @returns {Change} */
export function deleteGroup({ moveEveryoneOut = false } = {}) {
    return {
        touches: [],
        apply(state) {
            if (state.deleted) return false;
            if (moveEveryoneOut) for (const id of [...Object.keys(state.members), ...Object.keys(state.teams)]) forget(state, id);
            state.links = {};
            state.deleted = true;
            return true;
        },
    };
}

/** A change that only posts the state again, with a new key or a full state. @param {{restarts?: boolean}} [options] @returns {Change} */
export function renewGroup({ restarts = false } = {}) {
    return { touches: [], restarts, apply: () => true };
}

/** @param {Pick<GroupState, 'members'|'teams'|'gone'|'links'|'deleted'>} lists from `mergeStates` @param {boolean} removes @returns {Change} */
export function takeLists(lists, removes) {
    return { touches: [], removes, apply: state => !!Object.assign(state, structuredClone(lists)) };
}

/** @param {Change[]} changes @returns {Change} */
export function allOf(changes) {
    return {
        touches: changes.flatMap(change => change.touches),
        removes: changes.some(change => change.removes),
        adds: changes.some(change => change.adds),
        apply: state => changes.map(change => change.apply(state)).some(Boolean),
        isDone: state => changes.every(change => change.isDone?.(state)),
    };
}

/** Who or what is listed in either state, unless one of them took it out since `base`. */
function mergeLists(base, mine, theirs) {
    const kept = {};
    for (const id of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
        const [was, a, b] = [base[id], mine[id], theirs[id]];
        if (!a || !b) {
            if (!was) kept[id] = a ?? b;
            continue;
        }
        // With two roles, one state changed it: what it was decides whether that raised or lowered it.
        kept[id] = { ...(a.since > b.since ? a : b), role: a.role === b.role ? a.role : was?.role === 'view' ? 'edit' : 'view' };
    }
    return kept;
}

/**
 * One state out of two that the owner's browsers made without knowing of each other: whoever is out in either stays out.
 * @param {GroupState|null} base the last one both had
 * @param {GroupState} mine
 * @param {GroupState} theirs the one on the server
 * @returns {Pick<GroupState, 'members'|'teams'|'gone'|'links'|'deleted'>}
 */
export function mergeStates(base, mine, theirs) {
    const [members, teams, links] = ['members', 'teams', 'links'].map(field => mergeLists(base?.[field] ?? {}, mine[field], theirs[field]));
    for (const id of [...mine.gone, ...theirs.gone]) {
        if (base?.gone.includes(id)) continue;
        delete members[id];
        delete teams[id];
    }
    const everyone = [mine, theirs].flatMap(state => [...state.gone, ...Object.keys(state.members), ...Object.keys(state.teams)]);
    return { members, teams, links, gone: [...new Set(everyone)].filter(id => !members[id] && !teams[id]), deleted: mine.deleted || theirs.deleted };
}

/**
 * Whether everyone who could write under one state still can under another.
 * @param {GroupState} before
 * @param {GroupState} now
 * @returns {boolean}
 */
export function keepsWriters(before, now) {
    return ['members', 'teams'].every(field => Object.entries(before[field])
        .every(([id, { role, hash }]) => role !== 'edit' || (now[field][id]?.role === 'edit' && now[field][id].hash === hash)));
}

/**
 * Whether everyone a change is about is still as they were when the user asked for it.
 * @param {Change} change
 * @param {GroupState} before
 * @param {GroupState} now
 * @returns {boolean}
 */
export function stillApplies(change, before, now) {
    const listed = (state, id) => {
        const { role, since } = state.members[id] ?? state.teams[id] ?? {};
        return `${role}:${since}`;
    };
    return change.touches.every(id => listed(before, id) === listed(now, id));
}
