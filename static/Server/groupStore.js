import { openChartsDb, CHARTS, SYNC, CONTACTS, TEAMS, META } from './chartsDb.js';
import { chainOf, newGroupRecord, stateOf, rolesIn, readTeamChain } from './groupStream.js';
import { highestRole, keepsWriters } from './groupState.js';
import { serverNow } from './serverClock.js';
import { expandChart, compactChart } from '../SCC/storage/compactJson.js';
import {
    CHART_PIECES, emptyChart, fullStateOf, isFromProtocol7, isNamePiece, listedPieces, mergePieces, newerThan, travelling, writeOwnChanges
} from '../SCC/storage/pieces.js';
import { CURRENT_SCHEMA_VERSION, migrateChartPieces, migratePieces, migrateUnsent, NewerSchemaError } from '../SCC/import/jsonBackwardsCompatibility.js';

// Where groups live in IndexedDB. A chart's record is in `sync` and its content in `charts`; contacts and teams keep
// both in one row.

const HOUR_MS = 60 * 60 * 1000;
const KEY = /^[0-9a-f]{64}$/;
const LINK = /^[0-9a-f]{16}$/;
const isText = value => value === undefined || typeof value === 'string';

const CONTACT_PIECES = listedPieces(([kind, id, ...rest], value) => kind === 'contact' && KEY.test(id) && !rest.length
    && (value === undefined || (typeof value?.name === 'string' && isText(value.label))));
const TEAM_PIECES = listedPieces(([kind, id, ...rest], value) => !rest.length && (
    (kind === 'team' && id === undefined && typeof value?.name === 'string')
    || (kind === 'member' && KEY.test(id) && isText(value))
    || (kind === 'link' && LINK.test(id) && isText(value))));

/**
 * @typedef {object} Holder
 * @property {string} id
 * @property {string[]} stores
 * @property {import('../SCC/storage/pieces.js').Kind} pieces
 * @property {() => object} empty
 * @property {(tx: object) => Promise<{record: ?object, content: ?object, schema: number|undefined}>} read as it was stored, at `schema`
 * @property {(content: object, schema: number) => object} upgrade to the current schema
 * @property {(tx: object, held: {record: object, content: ?object}) => void} write
 */

/** @param {string} id the chart's @returns {Holder} */
export function chartHolder(id) {
    return {
        id,
        stores: [CHARTS, SYNC],
        pieces: CHART_PIECES,
        empty: emptyChart,
        async read(tx) {
            const [record, content] = await Promise.all([tx.objectStore(SYNC).get(id), tx.objectStore(CHARTS).get(id)]);
            if (content) expandChart(content);
            // A chart from protocol 7 isn't in pieces yet: it is upgraded whole, when it is opened or gets its group.
            const schema = content && isFromProtocol7(content) ? Math.max(content._schemaVersion ?? 0, CURRENT_SCHEMA_VERSION) : content?._schemaVersion;
            return { record: record ?? null, content: content ?? null, schema };
        },
        upgrade(content) {
            migrateChartPieces(content);
            return content;
        },
        write(tx, { record, content }) {
            tx.objectStore(SYNC).put(record);
            if (!content) return;
            const stored = { ...content };
            compactChart(stored);
            tx.objectStore(CHARTS).put(stored);
        },
    };
}

/** @param {string} store @param {string} id @param {import('../SCC/storage/pieces.js').Kind} pieces @returns {Holder} */
function rowHolder(store, id, pieces) {
    return {
        id,
        stores: [store],
        pieces,
        empty: () => ({ pieces: {} }),
        async read(tx) {
            const row = await tx.objectStore(store).get(id) ?? null;
            return { record: row, content: row?.content ?? null, schema: row?.schema };
        },
        upgrade(content, schema) {
            const upgraded = { pieces: {} };
            mergePieces(upgraded, migratePieces({ schema, ...fullStateOf(content, pieces) }), pieces);
            return upgraded;
        },
        write: (tx, { record, content }) => tx.objectStore(store).put({ ...record, schema: CURRENT_SCHEMA_VERSION, content }),
    };
}

/** @param {string} identityKey @returns {Holder} */
export const contactsHolder = identityKey => rowHolder(CONTACTS, identityKey, CONTACT_PIECES);

/** @param {string} identityKey @param {string} team @returns {Holder} */
export const teamHolder = (identityKey, team) => rowHolder(TEAMS, `${identityKey}:${team}`, TEAM_PIECES);

/** @param {object} record @returns {Holder} */
export function holderOf(record) {
    if (record.kind === 'chart') return chartHolder(record.id);
    return record.kind === 'contacts' ? contactsHolder(record.identityKey) : teamHolder(record.identityKey, record.group);
}

/**
 * @param {{id: string, identityKey: string, group?: string|null, kind?: string, owner?: string|null, startAt?: object}} of
 * @returns {object} a record as the stores keep it; a chart's `alsoOf` lists the user's other identities that have it too
 */
export function newRecord({ id, identityKey, group = null, kind = 'chart', owner = identityKey, startAt }) {
    return {
        ...newGroupRecord({ group, kind, chart: kind === 'chart' ? id : '', owner, startAt }),
        id, identityKey, epoch: null, answers: 0, unsent: {}, lastMs: 0, accept: null, stopped: null, notice: null, accepts: {}, requests: [],
        ...(kind === 'chart' ? { alsoOf: [] } : {}),
    };
}

/** What an older version of the app stored, and its changes not sent yet, as this one would have stored them. */
function upToDate(holder, { record, content, schema }) {
    if (!content || !(schema < CURRENT_SCHEMA_VERSION)) return { record, content };
    return { record: record?.unsent ? { ...record, unsent: migrateUnsent(record.unsent, schema) } : record, content: holder.upgrade(content, schema) };
}

/** @param {Holder} holder @returns {Promise<{record: ?object, content: ?object}>} */
export async function readHeld(holder) {
    return upToDate(holder, await holder.read((await openChartsDb()).transaction(holder.stores)));
}

/**
 * Change what is held in one transaction. `change` runs synchronously and returns what to store, or null to leave it.
 * @param {Holder} holder
 * @param {(held: {record: ?object, content: ?object}) => {record: object, content: ?object}|null} change
 * @returns {Promise<{record: object, content: ?object}|null>}
 * @throws {NewerSchemaError} when a newer version of the app, in another tab, has stored it
 */
export async function changeHeld(holder, change) {
    const tx = (await openChartsDb()).transaction(holder.stores, 'readwrite');
    const stored = await holder.read(tx);
    if (stored.schema > CURRENT_SCHEMA_VERSION) throw new NewerSchemaError(stored.schema);
    const next = change(upToDate(holder, stored));
    if (next) holder.write(tx, next);
    await tx.done;
    return next;
}

/** @param {Holder} holder @param {object} fields @returns {Promise<object|null>} */
export async function changeRecord(holder, fields) {
    const held = await changeHeld(holder, ({ record, content }) => record && { record: { ...record, ...fields }, content });
    return held?.record ?? null;
}

/** @param {string} id the chart's */
export async function removeChart(id) {
    const tx = (await openChartsDb()).transaction([CHARTS, SYNC], 'readwrite');
    await Promise.all([tx.objectStore(CHARTS).delete(id), tx.objectStore(SYNC).delete(id), tx.done]);
}

/** @returns {Promise<number>} how many entries and contacts, of any identity here, the server doesn't have yet */
export async function countUnsent() {
    const db = await openChartsDb();
    const [charts, contacts] = await Promise.all([db.getAll(SYNC), db.getAll(CONTACTS)]);
    const sending = [...charts, ...contacts].filter(r => !r.ended).flatMap(r => Object.keys(r.unsent ?? {})).filter(key => /^\["(row|contact)",/.test(key));
    // A list that isn't on the server yet is sent whole.
    return sending.length + contacts.filter(r => !r.group).reduce((n, r) => n + Object.keys(r.content?.pieces ?? {}).length, 0);
}

/** @param {object} identity @returns {Promise<object[]>} the records of every group this identity holds */
export async function recordsOf(identity) {
    const db = await openChartsDb();
    const [charts, contacts, teams] = await Promise.all([db.getAll(SYNC), db.get(CONTACTS, identity.publicKey), db.getAll(TEAMS)]);
    return [...(contacts ? [contacts] : []), ...teams, ...charts].filter(r => r.identityKey === identity.publicKey && r.group);
}

/** @returns {Promise<object[]>} the record of every chart that has a group, whichever identity holds it */
export async function chartRecords() {
    return (await (await openChartsDb()).getAll(SYNC)).filter(r => r.kind === 'chart' && r.group);
}

const statesKey = publicKey => `states:${publicKey}`;
export const MAX_KNOWN_STATES = 400;
const SHORT_HASH = 16;

/**
 * The newest state of every chart and team that someone was taken off, for another device, so that the server can't show that one an older state.
 * @param {object} identity
 * @param {number} [most]
 * @returns {Promise<Record<string, string>>} the start of its hash, by group
 */
export async function statesToKnow(identity, most = MAX_KNOWN_STATES) {
    const records = (await recordsOf(identity)).filter(r => r.state && (r.ended || stateOf(r).key.n > 1));
    return Object.fromEntries((most ? records.slice(-most) : []).map(r => [r.group, chainOf(r).at(-1).slice(0, SHORT_HASH)]));
}

/** @param {string} publicKey @param {Record<string, string>} states from `statesToKnow` on another of its devices */
export async function keepKnownStates(publicKey, states) {
    await (await openChartsDb()).put(META, states, statesKey(publicKey));
}

/** @param {string} group @param {object} identity @returns {Promise<string|undefined>} the start of the hash of a state the group has to have */
export async function knownStateOf(group, identity) {
    return (await (await openChartsDb()).get(META, statesKey(identity.publicKey)))?.[group];
}

/** @param {object[]} rows as the store has them @param {string} npub @returns {Map<string, import('./groupStream.js').OwnTeam>} */
export function teamsIn(rows, npub) {
    return new Map(rows.filter(r => r.identityKey === npub && r.state && !r.ended)
        .map(r => [r.group, { state: stateOf(r), newest: r.states.at(-1), left: r.left, keys: r.keys, stopped: r.stopped, name: r.content?.pieces['["team"]']?.name ?? '' }]));
}

/** @param {object} identity @returns {Promise<Map<string, import('./groupStream.js').OwnTeam>>} */
export const teamsOf = async identity => teamsIn(await (await openChartsDb()).getAll(TEAMS), identity.publicKey);

/** @param {object} identity @returns {Promise<Set<string>>} teams that were deleted, or that this identity is no longer in */
export async function endedTeamsOf(identity) {
    const rows = await (await openChartsDb()).getAll(TEAMS);
    return new Set(rows.filter(r => r.identityKey === identity.publicKey && r.ended).map(r => r.group));
}

/**
 * What this identity may do in a group: 'owner', 'admin', 'edit', 'view', 'member' or null.
 * @param {object} record
 * @param {Map<string, import('./groupStream.js').OwnTeam>} teams
 * @returns {string|null}
 */
export function roleIn(record, teams) {
    const state = stateOf(record);
    return state && !state.deleted ? highestRole(rolesIn(state, record.identityKey, record.left, teams)) : null;
}

/**
 * Whether a stored chart is one of this identity's, which is when its chart list shows it.
 * @param {object} chart
 * @param {object|null|undefined} record
 * @param {string} npub
 * @param {Map<string, import('./groupStream.js').OwnTeam>} teams the identity's
 * @returns {boolean}
 */
export function hasChart(chart, record, npub, teams) {
    if (!record?.kind || !stateOf(record)) return !chart.publicKey || chart.publicKey === npub || (chart.collaborators || []).some(c => c.publicKey === npub);
    return record.identityKey === npub || (!!record.alsoOf?.includes(npub) && roleIn({ ...record, identityKey: npub }, teams) !== null);
}

/** @param {string|null} role @returns {boolean} */
export const canWrite = role => ['owner', 'admin', 'edit', 'member'].includes(role);

/** @param {object} a @param {object} b @returns {boolean} whether no other tab has moved the record meanwhile */
function atSamePoint(a, b) {
    return a?.group === b.group && a.position === b.position && a.epoch === b.epoch && a.state?.text === b.state?.text;
}

/** A team member who isn't an admin has only their own name to send, and an editor of a chart no names. */
function ownPartOnly(unsent, record, role) {
    const own = JSON.stringify(['member', record.identityKey]);
    if (role === 'member') return new Map([...unsent].filter(([key]) => key === own));
    return role === 'edit' ? new Map([...unsent].filter(([key]) => !isNamePiece(JSON.parse(key)))) : unsent;
}

/**
 * Put together what a group holds and what is here, when the group was read from a full state.
 * @param {object|null} content
 * @param {object} record with this device's `unsent`
 * @param {object} remote changed in place
 * @param {{pieces: import('../SCC/storage/pieces.js').Kind, role: string|null, whole: boolean}} options `whole` when everything here may
 *     count: otherwise only what this device didn't send yet, since the rest may come from someone who no longer may write
 * @returns {{content: object, unsent: Record<string, Array>, changes: string[], aside: object|null}} `changes` are the keys of the pieces
 *     that changed here, and `aside` is the copy here when it holds more than the result
 */
function bringIn(content, record, remote, { pieces, role, whole }) {
    const unsent = new Map(Object.entries(record.unsent));
    if (!content) return { content: remote, unsent: {}, changes: [...pieces.read(remote).keys()], aside: null };
    if (!canWrite(role)) {
        const changes = [...newerThan(content, remote, pieces).keys(), ...newerThan(remote, content, pieces).keys()];
        return { content: remote, unsent: {}, changes, aside: null };
    }
    if (whole) {
        const changes = [...mergePieces(content, fullStateOf(remote, pieces), pieces).keys()];
        return { content, unsent: Object.fromEntries(ownPartOnly(newerThan(content, remote, pieces), record, role)), changes, aside: null };
    }
    const added = mergePieces(remote, travelling(ownPartOnly(unsent, record, role)), pieces);
    const missing = [...newerThan(content, remote, pieces).keys()].filter(key => !isNamePiece(JSON.parse(key)));
    return {
        content: remote,
        unsent: Object.fromEntries([...unsent].filter(([key]) => added.has(key))),
        changes: [...missing, ...newerThan(remote, content, pieces).keys()], aside: missing.length ? content : null,
    };
}

const LABELS_KEY = '["tags"]';

/** @param {string[]} keys of pieces that changed @returns {boolean} whether they date the chart: its labels don't */
const changesDate = keys => keys.some(key => key !== LABELS_KEY);

/** @typedef {{record: ?object, replaces: boolean}} Over what is here when a group is taken in: the record, and whether the chart is another copy */

/**
 * Store what reading a group's entries gave, all at once.
 * @param {Holder} holder
 * @param {object} before the record the entries were read from
 * @param {object} result of `readStream`
 * @param {{start: boolean, epoch: string, role: string|null, fields?: object, over?: Over}} options `role` after the entries: without one the
 *     content stays as it is; `fields` go into the record
 * @returns {Promise<{record: object, content: ?object, changed: boolean, replaced: boolean, aside: ?object}|null>} `replaced` when
 *     something of the copy here is gone, and `aside` that copy when it may hold what nobody else has; null when another tab got there first
 */
export async function storeRead(holder, before, result, { start, epoch, role, fields = {}, over }) {
    let changed = false;
    let replaced = false;
    let aside = null;
    const held = await changeHeld(holder, ({ record, content }) => {
        const expected = over ? over.record : before;
        if (record ? !expected || !atSamePoint(record, expected) : over?.record) return null;
        const own = (!over && record) || before;
        const next = { ...own, ...result.record, unsent: own.unsent, lastMs: own.lastMs, epoch, ...fields };
        let merged = content;
        let lastModified = content?.lastModified;
        let newestAt;
        let changes = [];
        const mergeInto = target => result.contents.flatMap((part) => {
            const keys = [...mergePieces(target, part.content, holder.pieces).keys()];
            if (changesDate(keys)) newestAt = part.at;
            return keys;
        });
        // The user is first asked about changes that can't be sent any more, so they stay in the chart until then.
        const asks = fields.notice?.type === 'demoted' && fields.notice.unsent;
        const startsOver = (start || result.afresh) && result.contents.length && !asks;
        if (startsOver && role) {
            const remote = holder.empty();
            if (over?.replaces) lastModified = undefined;
            mergeInto(remote);
            const known = stateOf(over?.record?.group === before.group ? over.record : before);
            const brought = bringIn(over?.replaces ? null : content, next, remote, { pieces: holder.pieces, role, whole: !known || keepsWriters(known, result.state) });
            ({ content: merged, changes, aside } = brought);
            next.unsent = brought.unsent;
            replaced = !!aside || (!!content && (!!over?.replaces || !canWrite(role)));
        } else if (merged && !startsOver) {
            changes = mergeInto(merged);
        }
        changed = changes.length > 0;
        if (changesDate(changes)) lastModified = laterDate(lastModified, newestAt);
        return { record: next, content: merged && holder.stores.includes(CHARTS) ? chartFields({ ...merged, lastModified }, next, role) : merged };
    });
    return held && { ...held, changed, replaced, aside: holder.stores.includes(CHARTS) ? aside : null };
}

/** @param {number|undefined} date in seconds @param {number} at the server's time in ms @returns {number} in seconds, never past this device's clock */
function laterDate(date, at) {
    const now = Math.floor(Date.now() / 1000);
    return Math.max(date || 0, Math.min(now, Math.floor(at / 1000)) || now);
}

/** The fields of a stored chart that aren't pieces. */
export function chartFields(chart, record, role) {
    const state = stateOf(record);
    return {
        ...chart,
        id: record.id,
        _schemaVersion: CURRENT_SCHEMA_VERSION,
        chartKey: null,
        publicKey: record.owner,
        shared: role !== 'owner' || Object.keys(state.members).length + Object.keys(state.teams).length > 0,
        acceptingEdits: canWrite(role),
        lastModified: chart.lastModified || Math.floor(Date.now() / 1000),
    };
}

/**
 * Write this device's own changes into what is held, and note them to send.
 * @param {Holder} holder
 * @param {(content: object, record: object) => import('../SCC/storage/pieces.js').Changes} changesFor
 * @returns {Promise<{record: object, content: object}|null>} null when there was nothing to change
 */
export async function writeOwn(holder, changesFor) {
    return changeHeld(holder, ({ record, content }) => {
        if (!record || !content) return null;
        const changes = changesFor(content, record);
        if (!changes.size) return null;
        const now = serverNow();
        const lastMs = record.lastMs > now + HOUR_MS ? Math.floor(now) : record.lastMs;
        const { written, lastMs: given } = writeOwnChanges(content, changes, { now, lastMs }, holder.pieces);
        return { record: { ...record, lastMs: given, unsent: noteUnsent(record, written) }, content };
    });
}

/**
 * Changes wait in `unsent` only once there is a group to send them to: creating one sends everything.
 * @param {object} record
 * @param {Map<string, Array>} written
 * @returns {Record<string, Array>}
 */
export function noteUnsent(record, written) {
    if (!record.group) return record.unsent;
    const unsent = { ...record.unsent };
    for (const [key, [version, value, over]] of written) {
        const replaced = Object.hasOwn(unsent, key) ? unsent[key][2] : over;
        unsent[key] = replaced ? [version, value, replaced] : value === undefined ? [version] : [version, value];
    }
    return unsent;
}

/**
 * Give this device's pieces that are more than an hour ahead of the server a version from its time, so that others accept them,
 * but never one below what they replace.
 * @param {object} content
 * @param {Record<string, Array>|null} unsent null when nobody else has any of the content yet
 * @returns {boolean}
 */
export function lowerFutureVersions(content, unsent) {
    const now = Math.floor(serverNow());
    const limit = now + HOUR_MS;
    let lowered = false;
    for (const versions of [content._v, content._deleted]) {
        for (const key of Object.keys(unsent ?? versions ?? {})) {
            if (!(versions?.[key]?.[0] > limit)) continue;
            const ms = Math.max(now, (unsent?.[key]?.[2] ?? 0) + 1);
            if (ms >= versions[key][0]) continue;
            versions[key] = [ms, versions[key][1]];
            if (unsent) unsent[key] = [versions[key], ...unsent[key].slice(1)];
            lowered = true;
        }
    }
    return lowered;
}

/** @typedef {{gv: number, hash: string}} Listed the team state that a chart's own state names */

/** @param {import('./groupStream.js').TeamState[]} states @param {Listed} named @returns {boolean} */
const holds = (states, { gv, hash }) => states.some(s => s.gv === gv && s.hash === hash);

/**
 * The states of a team someone outside it sees, on a chart owner's word.
 * @param {string} chartOwner
 * @param {string} team
 * @param {Listed} listed
 * @returns {Promise<import('./groupStream.js').TeamState[]>} empty when the owner named one that isn't among them
 */
export async function outsideTeamStates(chartOwner, team, listed) {
    const states = (await (await openChartsDb()).get(TEAMS, `outside:${chartOwner}:${team}`))?.states ?? [];
    return holds(states, listed) ? states : [];
}

/**
 * @param {string} chartOwner
 * @param {string} team
 * @param {Listed} listed
 * @param {object[]} entries every state of the team, from its first
 * @returns {Promise<import('./groupStream.js').TeamState[]>} empty when they aren't the team the owner named, or go another way than those kept
 */
export async function keepOutsideTeamStates(chartOwner, team, listed, entries) {
    const states = await readTeamChain(entries, team) ?? [];
    const newest = (await outsideTeamStates(chartOwner, team, listed)).at(-1);
    if (!holds(states, listed) || (newest && !holds(states, newest))) return [];
    await (await openChartsDb()).put(TEAMS, { id: `outside:${chartOwner}:${team}`, group: team, kind: 'outside', states });
    return states;
}

