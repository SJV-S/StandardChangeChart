import { openChartsDb, CHARTS, SYNC } from './chartsDb.js';
import { api } from './client-api.js';
import { legacyUnwrapKey, nostrUnwrapKey, verifyText, verifyBytes, sha256Bytes, signText, isNostrKey, fromHex, toHex, decodeB64 } from './crypto.js';
import { encryptCompressed, decryptCompressed } from './compress.js';
import { currentKeyOf, migrationLinks } from './init.js';
import { chartGroupId, cleanName } from './groupFormats.js';
import { addMembers, allOf } from './groupState.js';
import { changeHeld, changeRecord, chartHolder, knownStateOf, readHeld, writeOwn } from './groupStore.js';
import { stateOf } from './groupStream.js';
import { changeGroup, createGroups, setAside, takeInKnown } from './groupSync.js';
import { expandChart, compactChart } from '../SCC/storage/compactJson.js';
import { PROTOCOL_7_MARK, isFromProtocol7, piecesOf, versionCountSeries } from '../SCC/storage/pieces.js';
import { fillRowIds } from '../SCC/series/rowIds.js';
import { migrateChart, NewerSchemaError } from '../SCC/import/jsonBackwardsCompatibility.js';
import { eventBus, EVENTS } from '../SCC/eventBus.js';
import { groupBy } from '../SCC/util/agg.js';

// The last use of protocol 7: Docs/marmot-state-sync.md, Switching from protocol 7.

const MAX_FETCH = 100;
const HEADER_FIELDS = ['chartKey', 'publicKey', 'shared', 'acceptingEdits'];
const UNMERGED_FIELDS = new Set(['id', 'lastModified', '_createdAt', '_sections', '_v', PROTOCOL_7_MARK, 'collaborators', ...HEADER_FIELDS]);

const headerText = (uuid, hv, mode, owner) => `tc2-header\n${uuid}\n${hv}\n${mode}\n${owner}`;
const contentText = (uuid, rev, hash) => `tc2-content\n${uuid}\n${rev}\n${hash}`;
const leftText = (uuid, leftAt) => `tc2-left\n${uuid}\n${leftAt}`;
const tombstoneText = (uuid, deletedAt) => `tombstone\n${uuid}\n${deletedAt}`;
const contentAad = (uuid, rev) => `${uuid}:${rev}`;
const isShared = mode => mode === 'view' || mode === 'edit';

/** @param {object|undefined} record @returns {boolean} whether a `sync` row is still as protocol 7 wrote it */
export const isProtocol7Record = record => !!record && !record.kind;

const ownKeys = identity => [identity.publicKey, identity.legacyKeys?.signingPublicKey].filter(Boolean);

async function signedByOwnKey(text, signature, identity) {
    for (const key of ownKeys(identity)) if (await verifyText(text, signature, key)) return true;
    return false;
}

const importChartKey = hex => crypto.subtle.importKey('raw', fromHex(hex), { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);

async function unwrapOwnKey(wrapped, uuid, identity) {
    try {
        return await nostrUnwrapKey(wrapped, identity.privateKey, identity.publicKey, uuid);
    } catch (err) {
        const legacy = identity.legacyKeys;
        if (!legacy?.ecdhPrivateKey) throw err;
        return legacyUnwrapKey(wrapped, legacy.ecdhPrivateKey, legacy.ecdhPublicKey, uuid);
    }
}

/** When each top-level field last changed. A chart from before that was kept counts as changed as a whole. */
const fieldTimes = ({ _sections: times = {}, ...chart }) => (Object.keys(times).length ? times
    : Object.fromEntries(Object.keys(chart).map(key => [key, chart.lastModified || 0])));

/**
 * Most recent change wins per top-level field.
 * @param {object} local
 * @param {object} remote
 * @returns {object}
 */
function mergeSections(local, remote) {
    const [localTimes, remoteTimes] = [local, remote].map(fieldTimes);
    const merged = { ...remote };
    for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
        if (UNMERGED_FIELDS.has(key) || (localTimes[key] || 0) <= (remoteTimes[key] || 0)) continue;
        if (key in local) merged[key] = local[key];
        else delete merged[key];
    }
    merged._sections = { ...remoteTimes };
    for (const [key, time] of Object.entries(localTimes)) merged._sections[key] = Math.max(time, remoteTimes[key] || 0);
    merged.collaborators = [...new Map([...(remote.collaborators || []), ...(local.collaborators || [])].map(c => [c.publicKey, c])).values()];
    merged.lastModified = Math.max(local.lastModified || 0, remote.lastModified || 0);
    delete merged._v;
    fillRowIds(merged.series);
    versionCountSeries(merged);
    return merged;
}

/** A chart's stored record in the shape the app works with, marked as still on protocol 7. */
async function upgraded(chart) {
    expandChart(chart);
    await migrateChart(chart);
    return { ...chart, [PROTOCOL_7_MARK]: true };
}

/**
 * Check a chart the protocol-7 server sent.
 * @returns {Promise<{owner: string, mode: string, chart: object|null, links: Map<string, string>}>}
 */
async function readItem(item, local, record, identity) {
    const { uuid } = item;
    const fail = (reason) => { throw new Error(reason); };
    const links = await migrationLinks(item) ?? fail('migration record invalid');
    const mine = ownKeys(identity);
    const sameKey = (a, b) => a === b || (mine.includes(a) && mine.includes(b)) || links.get(a) === b || links.get(b) === a;
    const pinned = record?.owner ?? local?.publicKey ?? null;
    let owner = pinned;
    let mode = record?.mode ?? (local?.shared ? (local.acceptingEdits ? 'edit' : 'view') : 'private');
    if (item.hv > 0) {
        if (record && item.hv < record.hv) fail('header older than the local copy');
        if (pinned && !sameKey(item.owner, pinned)) fail('header signed by a different owner');
        if (!await verifyText(headerText(uuid, item.hv, item.mode, item.owner), item.header_sig, item.owner)) fail('header signature invalid');
        ({ owner, mode } = item);
    } else if (item.tombstone) {
        const { deleted_at: deletedAt, signature } = item.tombstone;
        if (!await signedByOwnKey(tombstoneText(uuid, deletedAt), signature, identity)) fail('tombstone signature invalid');
        [owner, mode] = [identity.publicKey, 'deleted'];
    } else {
        owner ??= mine.includes(item.author) ? item.author : fail('nothing signed says who owns it');
    }
    const canonical = mine.includes(owner) ? identity.publicKey : await currentKeyOf(links.get(owner) ?? owner);
    let chart = null;
    if (mode !== 'deleted' && item.data) {
        const legacy = item.legacy && item.rev === 1;
        const ciphertext = decodeB64(item.data);
        const signed = legacy ? await verifyBytes(ciphertext, item.content_sig, item.author)
            : await verifyText(contentText(uuid, item.rev, await sha256Bytes(ciphertext)), item.content_sig, item.author);
        if (!signed) fail('content signature invalid');
        const key = local?.chartKey ? await importChartKey(local.chartKey) : await unwrapOwnKey(item.wrapped_key, uuid, identity);
        chart = await decryptCompressed(key, item.data, legacy ? null : contentAad(uuid, item.rev));
        if (!item.hv && !record && !local) mode = chart.acceptingEdits ? 'edit' : chart.shared ? 'view' : 'private';
        if (!sameKey(item.author, owner) && mode !== 'edit') fail('content written by a non-editor');
        chart.chartKey = local?.chartKey ?? toHex(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
        chart = await upgraded(chart);
    }
    return { owner: canonical, mode, chart, links };
}

async function removeLocal(id) {
    const tx = (await openChartsDb()).transaction([CHARTS, SYNC], 'readwrite');
    await Promise.all([tx.objectStore(CHARTS).delete(id), tx.objectStore(SYNC).delete(id), tx.done]);
    eventBus.emit(EVENTS.SYNC_CHART_REMOVED, { chartId: id });
}

/** Whether every entry, line, note and series of `part` is in `whole`: rows have an ID of their own in each browser, so they go by what they hold. */
function holdsAll(whole, part) {
    const things = chart => [...piecesOf(chart)].filter(([key]) => /^\["(row|line|note|series)"/.test(key)).map(([key, value]) => (key.startsWith('["row",') ? value : key));
    const left = groupBy(things(whole), thing => thing);
    return things(part).every(thing => left.get(thing)?.pop());
}

/** The server's copy, with labels this browser gave the chart since, such as its old folder's name. */
function withNewerLabels(remote, local) {
    const [time, theirs] = [local, remote].map(chart => fieldTimes(chart).tags ?? 0);
    return time > theirs ? { ...remote, tags: local.tags, _sections: { ...fieldTimes(remote), tags: time } } : remote;
}

/**
 * What this browser's copy and the server's come to.
 * @param {object|undefined} record without one, nobody knows what of the copy here was sent
 * @param {number} rev of the server's copy; after a restore from a backup it can be older than the one here
 * @returns {{chart: object, aside: object|null}} `aside` is the copy here when the two can't be put together without losing something
 */
function bothCopies(local, remote, record, rev) {
    if (!local || !remote) return { chart: remote ?? local, aside: null };
    const allSent = record && !record.dirty;
    const merged = mergeSections(local, remote);
    if (rev <= record?.rev || (!allSent && holdsAll(merged, local) && holdsAll(merged, remote))) return { chart: merged, aside: null };
    return { chart: withNewerLabels(remote, local), aside: allSent ? null : local };
}

/** Bring one protocol-7 chart up to date with the server's copy. */
async function takeItem(item, identity) {
    const db = await openChartsDb();
    const id = item.uuid;
    const record = await db.get(SYNC, id);
    const stored = await db.get(CHARTS, id);
    if (record?.kind) return;
    const local = stored && await upgraded(stored);
    const { owner, mode, chart, links } = await readItem(item, local, record, identity);
    if (mode === 'deleted') {
        if (local && (!record || record.dirty)) await setAside(local, 'protocol7', identity);
        await removeLocal(id);
        return;
    }
    const { chart: base, aside } = bothCopies(local, chart, record, item.rev);
    if (!base) return;
    if (aside) await setAside(aside, 'protocol7', identity);
    await putProtocol7({
        ...base, id, publicKey: owner, shared: isShared(mode), acceptingEdits: mode === 'edit',
    }, {
        id, edits: 0, ...record, dirty: !aside && !!record?.dirty, rev: chart ? item.rev : (record?.rev ?? 0), hv: Math.max(item.hv, record?.hv ?? 0), mode, owner, identityKey: identity.publicKey,
        left: await leftKeys(item, links), links: Object.fromEntries(links),
    });
}

/** Members whose signed leave the server sent the owner. */
async function leftKeys(item) {
    const left = [];
    for (const { key, left_at: leftAt, left_sig: signature } of item.left ?? []) {
        if (await verifyText(leftText(item.uuid, leftAt), signature, key)) left.push(key);
    }
    return left;
}

async function putProtocol7(chart, record) {
    compactChart(chart);
    const tx = (await openChartsDb()).transaction([CHARTS, SYNC], 'readwrite');
    tx.objectStore(CHARTS).put(chart);
    tx.objectStore(SYNC).put(record);
    await tx.done;
    eventBus.emit(EVENTS.SYNC_CHART_UPDATED, { chartId: chart.id });
}

async function call(path, identity, body, method = 'POST') {
    const response = await api(path, body === undefined ? { identity } : { method, identity, body });
    if (!response.ok) throw new Error(`Protocol 7 ${path}: ${response.status}`);
    return response.json();
}

/** Send an editor's changes that protocol 7 never got to send; the owner's go into the new group instead. */
async function pushEdits(record, identity) {
    const chart = await (await openChartsDb()).get(CHARTS, record.id);
    const content = { ...chart };
    for (const field of [...HEADER_FIELDS, PROTOCOL_7_MARK]) delete content[field];
    const rev = record.rev + 1;
    const data = await encryptCompressed(await importChartKey(chart.chartKey), content, contentAad(record.id, rev));
    const sig = await signText(identity, contentText(record.id, rev, await sha256Bytes(decodeB64(data))));
    const { results: [result] } = await call('/api/charts/push', identity, {
        items: [{ uuid: record.id, base_rev: record.rev, content: { rev, author: identity.publicKey, data, sig } }],
    });
    if (result.status === 'ok') await (await openChartsDb()).put(SYNC, { ...record, rev, dirty: false });
}

/** Deletions and leaves from before the switch. */
async function settlePending(record, identity) {
    if (record.pending === 'leave') {
        const leftAt = Math.floor(Date.now() / 1000);
        await call(`/api/charts/${record.id}/access`, identity, { left_at: leftAt, sig: await signText(identity, leftText(record.id, leftAt)) }, 'DELETE');
    } else {
        const hv = record.hv + 1;
        const sig = await signText(identity, headerText(record.id, hv, 'deleted', identity.publicKey));
        await call('/api/charts/push', identity, { items: [{ uuid: record.id, header: { hv, mode: 'deleted', owner: identity.publicKey, sig } }] });
    }
    await (await openChartsDb()).delete(SYNC, record.id);
}

/** Leave or delete a chart that is still on protocol 7. @param {string} chartId @param {object} identity */
export async function removeProtocol7Chart(chartId, identity) {
    const db = await openChartsDb();
    const record = await db.get(SYNC, chartId);
    await db.delete(CHARTS, chartId);
    if (!record?.rev && !record?.hv) {
        await db.delete(SYNC, chartId);
        return;
    }
    const pending = { ...record, pending: record.owner === identity.publicKey ? 'delete' : 'leave' };
    await db.put(SYNC, pending);
    await settlePending(pending, identity).catch(err => console.warn('[Sync] Will retry:', err));
}

/**
 * Bring this identity's protocol-7 charts up to date one last time, and make groups of the ones it owns.
 * @param {object} identity
 * @param {{only?: string}} [options] one chart to switch
 */
export async function switchCharts(identity, { only } = {}) {
    const me = identity.publicKey;
    const db = await openChartsDb();
    const records = (await db.getAll(SYNC)).filter(r => isProtocol7Record(r) && r.identityKey === me && (!only || r.id === only));
    for (const record of records.filter(r => r.pending)) await settlePending(record, identity);

    const { charts: index, migrations } = await call('/api/charts', identity);
    await noteReturned({ migrations }, identity);
    const byId = new Map(records.filter(r => !r.pending).map(r => [r.id, r]));
    const listed = new Set(index.map(entry => entry.uuid));
    for (const record of byId.values()) {
        if (record.owner !== me && record.rev && !!record.moved === listed.has(record.id)) await db.put(SYNC, { ...record, moved: !listed.has(record.id) });
    }
    const wanted = {};
    for (const entry of index.filter(e => !only || e.uuid === only)) {
        const record = byId.get(entry.uuid);
        if (entry.left_at !== undefined) {
            const local = await db.get(CHARTS, entry.uuid);
            if (local && isFromProtocol7(local) && !(record?.joinedAt > entry.left_at) && await signedByOwnKey(leftText(entry.uuid, entry.left_at), entry.left_sig, identity)) await removeLocal(entry.uuid);
        } else {
            const held = await db.get(SYNC, entry.uuid);
            const isHere = !!await db.getKey(CHARTS, entry.uuid);
            // The owner's are about to get their groups; someone else's are only kept up to date until they do.
            const unchanged = isHere && held && held.owner !== me && !held.dirty && held.rev === entry.rev && held.hv === entry.hv;
            if (!held?.kind && !unchanged && (entry.mode !== 'deleted' || isHere)) wanted[entry.uuid] = { rev: 0, hv: 0 };
        }
    }
    const ids = Object.keys(wanted);
    for (let i = 0; i < ids.length; i += MAX_FETCH) {
        const { charts } = await call('/api/charts/fetch', identity, { charts: Object.fromEntries(ids.slice(i, i + MAX_FETCH).map(id => [id, wanted[id]])) });
        for (const item of charts) {
            await takeItem(item, identity).catch((err) => {
                if (err instanceof NewerSchemaError) throw err;
                console.warn(`[Sync] Protocol 7 chart ${item.uuid} left as it is:`, err.message);
            });
        }
    }
    for (const record of (await db.getAll(SYNC)).filter(r => isProtocol7Record(r) && r.identityKey === me && r.dirty && r.mode === 'edit' && r.owner !== me)) {
        await pushEdits(record, identity).catch(err => console.warn('[Sync] Edits not sent:', err.message));
    }
    await makeGroups(identity, only);
    await keepMembers(identity, only);
}

/** Make the groups of this identity's own protocol-7 charts. */
async function makeGroups(identity, only) {
    const me = identity.publicKey;
    const db = await openChartsDb();
    const wanted = [];
    const known = [];
    for (const stored of await db.getAll(CHARTS)) {
        if (!isFromProtocol7(stored) || (only && stored.id !== only)) continue;
        const record = await db.get(SYNC, stored.id);
        const owner = record?.owner ?? await currentKeyOf(stored.publicKey) ?? me;
        if (record?.kind ? record.group : owner !== me) continue;
        const chart = await upgraded(stored);
        compactChart(chart);
        await db.put(CHARTS, chart);
        const [holder, group] = [chartHolder(stored.id), await chartGroupId(me, stored.id)];
        if (await knownStateOf(group, identity)) {
            known.push({ holder, group });
            continue;
        }
        wanted.push({
            holder, group, kind: 'chart',
            ...(record?.rev ? { protocol7Rev: record.rev } : {}), fields: await candidates(chart, record, identity),
        });
    }
    if (known.length) await takeInKnown(known, identity);
    if (wanted.length) await createGroups(wanted, identity);
}

/**
 * The people in the collaborators of a chart that was shared, who keep the access they had.
 * @returns {Promise<{confirm: {npub: string, name: string, role: string, shared: true}[], late: {key: string, name: string, role: string, shared: true}[]}>} `late`
 *     have a key from before Nostr, and can be invited once they have opened the app again
 */
async function candidates(chart, record, identity) {
    const people = new Map();
    for (const { publicKey, displayName } of isShared(record?.mode) ? chart.collaborators ?? [] : []) {
        const key = await currentKeyOf(record?.links?.[publicKey] ?? publicKey);
        if (!key || key === identity.publicKey || record?.left?.some(left => left === key || record.links?.[left] === key)) continue;
        people.set(key, { name: cleanName(displayName), role: record.mode, shared: true });
    }
    const [confirm, late] = [true, false].map(isCurrent => [...people].filter(([key]) => isNostrKey(key) === isCurrent));
    return { confirm: confirm.map(([npub, person]) => ({ npub, ...person })), late: late.map(([key, person]) => ({ key, ...person })) };
}

/** Those who were late can be invited now that they have a Nostr key. */
async function noteReturned(answer, identity) {
    const records = (await (await openChartsDb()).getAll(SYNC)).filter(r => r.identityKey === identity.publicKey && r.late?.length);
    const links = records.length ? await migrationLinks(answer) : null;
    if (!links?.size) return;
    for (const { id } of records) {
        await changeHeld(chartHolder(id), ({ record, content }) => {
            const isBack = ({ key }) => links.has(key);
            const back = record.late.filter(isBack).map(({ key, ...person }) => ({ npub: links.get(key), ...person })).filter(p => !stateOf(record)?.members[p.npub]);
            return { record: { ...record, late: record.late.filter(person => !isBack(person)), confirm: [...(record.confirm ?? []), ...back] }, content };
        });
    }
}

/**
 * Invite the people who had a chart before it moved, with the access they had.
 * @param {object} identity
 * @param {string} [only] one chart
 */
async function keepMembers(identity, only) {
    const records = (await (await openChartsDb()).getAll(SYNC)).filter(r => r.identityKey === identity.publicKey && r.confirm?.length && !r.ended && (!only || r.id === only));
    for (const { id } of records) {
        await keepMembersOf(chartHolder(id), identity).catch(err => console.warn(`[Sync] Will invite the people on chart ${id} later:`, err.message));
    }
}

async function keepMembersOf(holder, identity) {
    const { record } = await readHeld(holder);
    const state = stateOf(record);
    if (!state) return;
    // Builds before 0.12.6 noted 'view' without `shared` also for charts whose owner had stopped sharing them.
    const people = record.confirm.filter(({ npub, role, shared }) => (shared || role === 'edit') && !state.members[npub] && !state.gone.includes(npub));
    if (people.length) {
        await changeGroup(holder, allOf(people.map(({ npub, role }) => addMembers([npub], role))), identity);
        await writeOwn(holder, () => new Map(people.filter(p => p.name).map(({ npub, name }) => [JSON.stringify(['member', npub]), JSON.stringify(name)])));
    }
    await changeRecord(holder, { confirm: null });
}
