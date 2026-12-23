import { openDB } from '../../lib/idb.js';
import { APP_VERSION } from '../config.js';

const DB_NAME = 'SCC_Thumbnails';
const DB_VERSION = 1;
const STORE = 'thumbnails';
const FORMAT = 'plot-area';
const UNDRAWN_FIELDS = [
    'id', 'chartKey', 'shared', 'lastModified', 'publicKey', 'ownerName', 'acceptingEdits', 'collaborators',
    '_schemaVersion', '_sections', '_createdAt', '_v', '_deleted', '_protocol7', 'memberNames', 'teamNames', 'tags', 'notes', 'chartName'
];

let dbPromise = null;

function openThumbnailDb() {
    dbPromise ??= openDB(DB_NAME, DB_VERSION, {
        upgrade(db) {
            db.createObjectStore(STORE, { keyPath: 'chartId' });
        }
    });
    return dbPromise;
}

/**
 * Hash of everything in a stored chart record that changes the picture, and of the app version and format that drew it.
 * @param {object} record
 * @returns {Promise<string>}
 */
export async function thumbnailKey(record) {
    const drawn = { ...record };
    for (const field of UNDRAWN_FIELDS) delete drawn[field];
    const bytes = new TextEncoder().encode(FORMAT + APP_VERSION + JSON.stringify(drawn));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {string} chartId
 * @returns {Promise<{chartId: string, key: string, svg: string}|undefined>}
 */
export async function getThumbnail(chartId) {
    return (await openThumbnailDb()).get(STORE, chartId);
}

/**
 * @param {string} chartId
 * @param {string} key
 * @param {string} svg
 */
export async function putThumbnail(chartId, key, svg) {
    await (await openThumbnailDb()).put(STORE, { chartId, key, svg });
}

/** @param {Set<string>} chartIds the charts whose thumbnails to keep */
export async function pruneThumbnails(chartIds) {
    const db = await openThumbnailDb();
    const stale = (await db.getAllKeys(STORE)).filter(id => !chartIds.has(id));
    if (!stale.length) return;
    const tx = db.transaction(STORE, 'readwrite');
    await Promise.all([...stale.map(id => tx.store.delete(id)), tx.done]);
}
