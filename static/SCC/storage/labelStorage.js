import { openDB } from '../../lib/idb.js';
import { openChartsDb, CHARTS } from '../../Server/chartsDb.js';
import { isChartOwner, isInitialized, scheduleFlush, PRIVATE_PUSH_DELAY_MS } from '../../Server/syncClient.js';
import { chartHolder, readHeld, writeOwn } from '../../Server/groupStore.js';
import { getPrimaryIdentity, getSubIdentities, getIdentityKeyMaterial, isSyncEnabled } from '../../Server/init.js';
import { isFromProtocol7 } from './pieces.js';

export const MAX_LABEL_LENGTH = 50;

// `memberships` holds this device's labels for charts others own, {chartId, tags};
// {chartId, folderId} records are old folders that moveFoldersIntoLabels() has yet to convert.
const DB_NAME = 'SCC_Folders';
const DB_VERSION = 1;

async function getDB() {
    return openDB(DB_NAME, DB_VERSION, {
        upgrade(db) {
            if (!db.objectStoreNames.contains('folders')) {
                db.createObjectStore('folders', { keyPath: 'id' });
            }
            if (!db.objectStoreNames.contains('memberships')) {
                db.createObjectStore('memberships', { keyPath: 'chartId' });
            }
        }
    });
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function sameLabel(a, b) {
    return a.toLowerCase() === b.toLowerCase();
}

/**
 * @param {string[]} labels
 * @param {string} label
 * @returns {boolean}
 */
export function hasLabel(labels, label) {
    return labels.some(other => sameLabel(other, label));
}

/**
 * @param {string[]} labels
 * @param {string} label
 * @returns {string[]}
 */
export function withLabel(labels, label) {
    return hasLabel(labels, label) ? labels : [...labels, label];
}

/**
 * @param {string[]} labels
 * @param {string} label
 * @returns {string[]}
 */
export function withoutLabel(labels, label) {
    return labels.filter(other => !sameLabel(other, label));
}

/**
 * @param {*} text
 * @returns {string}
 */
export function cleanLabel(text) {
    return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL_LENGTH).trim();
}

/**
 * @param {*} tags
 * @returns {string[]}
 */
export function labelsFromTags(tags) {
    return (Array.isArray(tags) ? tags : []).map(tag => typeof tag === 'string' ? cleanLabel(tag) : '')
        .filter(Boolean).reduce(withLabel, []);
}

/**
 * @param {Iterable<string[]>} labelLists
 * @returns {string[]}
 */
export function distinctLabels(labelLists) {
    const byKey = new Map();
    for (const label of [...labelLists].flat()) {
        const known = byKey.get(label.toLowerCase());
        if (known) known.charts++;
        else byKey.set(label.toLowerCase(), { label, charts: 1 });
    }
    return [...byKey.values()].sort((a, b) => b.charts - a.charts || a.label.localeCompare(b.label)).map(({ label }) => label);
}

/**
 * @param {{id: string, owned: boolean, tags: *}[]} charts
 * @returns {Promise<Map<string, string[]>>}
 */
export async function labelsOfCharts(charts) {
    const onDevice = new Map((await (await getDB()).getAll('memberships')).map(m => [m.chartId, m.tags]));
    return new Map(charts.map(chart => [chart.id, labelsFromTags(chart.owned ? chart.tags : onDevice.get(chart.id))]));
}

/** @param {object} chart @param {(labels: string[]) => string[]} change @returns {string[]|null} null when nothing changes */
function newTags(chart, change) {
    const before = labelsFromTags(chart.tags);
    const tags = labelsFromTags(change(before));
    return JSON.stringify(tags) === JSON.stringify(before) ? null : tags;
}

/** A chart still on protocol 7 records when each field changed, not versions. */
async function changeOldTags(id, change) {
    const tx = (await openChartsDb()).transaction([CHARTS], 'readwrite');
    const chart = await tx.objectStore(CHARTS).get(id);
    const tags = newTags(chart, change);
    if (tags) tx.objectStore(CHARTS).put({ ...chart, tags, _sections: { ...chart._sections, tags: Math.floor(Date.now() / 1000) } });
    await tx.done;
    return !!tags;
}

/**
 * @param {string[]} chartIds
 * @param {(labels: string[]) => string[]} change
 * @param {object} identity
 * @returns {Promise<void>}
 */
export async function changeLabels(chartIds, change, identity) {
    const notOwned = [];
    let privateChanged = false;
    let sharedChanged = false;

    for (const id of chartIds) {
        const { content } = await readHeld(chartHolder(id));
        if (!content) continue;
        if (!isChartOwner(content, identity)) {
            notOwned.push(id);
            continue;
        }
        const changed = isFromProtocol7(content) ? await changeOldTags(id, change)
            : await writeOwn(chartHolder(id), (chart) => {
                const tags = newTags(chart, change);
                return tags ? new Map([['["tags"]', JSON.stringify(tags)]]) : new Map();
            });
        if (!changed) continue;
        if (content.shared) sharedChanged = true;
        else privateChanged = true;
    }

    if (notOwned.length) {
        const deviceTx = (await getDB()).transaction('memberships', 'readwrite');
        const memberships = deviceTx.objectStore('memberships');
        for (const chartId of notOwned) {
            const tags = labelsFromTags(change(labelsFromTags((await memberships.get(chartId))?.tags)));
            if (tags.length) memberships.put({ chartId, tags });
            else memberships.delete(chartId);
        }
        await deviceTx.done;
    }

    if (!isInitialized(identity)) return;
    if (sharedChanged) scheduleFlush(identity, 0);
    else if (privateChanged && isSyncEnabled()) scheduleFlush(identity, PRIVATE_PUSH_DELAY_MS);
}

/**
 * Give each chart in an old folder that folder's name as a label, then drop the folders.
 * @param {object} identity
 * @returns {Promise<void>}
 */
export async function moveFoldersIntoLabels(identity) {
    const { folders, memberships } = await exportLabelData();
    const inFolders = memberships.filter(m => m.folderId);
    if (!folders.length && !inFolders.length) return;

    const names = new Map(folders.map(f => [f.id, cleanLabel(f.name)]));
    const owners = new Map([await getPrimaryIdentity(), ...await getSubIdentities()].filter(Boolean).map(i => [i.nostrPublicKey, i.userId]));
    const chartsDb = await openChartsDb();
    for (const { chartId, folderId } of inFolders) {
        const name = names.get(folderId);
        const chart = name && await chartsDb.get(CHARTS, chartId);
        if (!chart) continue;
        const ownerId = owners.get(chart.publicKey);
        const owner = ownerId && ownerId !== identity?.userId ? await getIdentityKeyMaterial(ownerId) : identity;
        await changeLabels([chartId], labels => withLabel(labels, name), owner);
    }

    const tx = (await getDB()).transaction(['folders', 'memberships'], 'readwrite');
    const store = tx.objectStore('memberships');
    for (const { chartId } of inFolders) {
        if ((await store.get(chartId))?.folderId) store.delete(chartId);
    }
    tx.objectStore('folders').clear();
    await tx.done;
}

/** @param {string[]} chartIds charts that are no longer here */
export async function forgetLabelsOf(chartIds) {
    const tx = (await getDB()).transaction('memberships', 'readwrite');
    for (const id of chartIds) tx.objectStore('memberships').delete(id);
    await tx.done;
}

export async function exportLabelData() {
    const db = await getDB();
    const [folders, memberships] = await Promise.all([
        db.getAll('folders'),
        db.getAll('memberships'),
    ]);
    return { folders, memberships };
}

export async function importLabelData({ folders = [], memberships = [] }) {
    const db = await getDB();
    const tx = db.transaction(['folders', 'memberships'], 'readwrite');
    for (const f of folders) await tx.objectStore('folders').put(f);
    for (const m of memberships) await tx.objectStore('memberships').put(m);
    await tx.done;
}
