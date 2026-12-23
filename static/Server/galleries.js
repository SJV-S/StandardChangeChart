import { api } from './client-api.js';
import { openChartsDb, CHARTS, META } from './chartsDb.js';
import { isChartOwner } from './syncClient.js';
import { isSyncEnabled } from './init.js';
import { dropApart } from '../SCC/series/countSeries.js';
import { serverUrl } from '../SCC/util/pages.js';

const SEND_DELAY_MS = 30 * 1000;
const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
const PRIVATE_FIELDS = [
    'chartKey', 'publicKey', 'shared', 'acceptingEdits', 'ownerName', 'memberNames', 'teamNames', 'collaborators', 'notes',
    'lastModified', '_v', '_deleted', '_sections', '_protocol7',
];

/** @typedef {{id: string, name: string, charts: string[], created: number}} Gallery */
/** @typedef {{galleries: Gallery[], copies: Record<string, number>, fetched: number}} Published */

export class GalleryRefused extends Error {
    /** @param {number} status @param {string} message */
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const cacheKey = identity => `galleries:${identity.publicKey}`;
const NOTHING = Object.freeze({ galleries: [], copies: {}, fetched: 0 });

/** @param {object} identity @returns {Promise<Published>} what this device last heard from the server */
export async function publishedBy(identity) {
    return await (await openChartsDb()).get(META, cacheKey(identity)) ?? NOTHING;
}

/** @param {object} identity @param {object} answer @returns {Promise<Published>} */
async function remember(identity, { galleries, copies }) {
    const published = { galleries, copies, fetched: Date.now() };
    await (await openChartsDb()).put(META, published, cacheKey(identity));
    return published;
}

const dropsKey = identity => `galleryDrops:${identity.publicKey}`;

/** @param {object} identity @returns {Promise<string[]>} charts that still have to leave the server's galleries */
export async function waitingDrops(identity) {
    return await (await openChartsDb()).get(META, dropsKey(identity)) ?? [];
}

/** @template T @param {string} key @param {(list: T[]) => T[]} change */
async function changeList(key, change) {
    const tx = (await openChartsDb()).transaction(META, 'readwrite');
    const store = tx.objectStore(META);
    const list = change(await store.get(key) ?? []);
    if (list.length) store.put(list, key);
    else store.delete(key);
    await tx.done;
}

/** @param {object} identity @param {(ids: string[]) => string[]} change */
const changeDrops = (identity, change) => changeList(dropsKey(identity), change);

/** @typedef {[gallery: string, chart: string]} Pick a chart the user of this device published */

const picksKey = identity => `galleryPicks:${identity.publicKey}`;

/** Readable copies go out for these charts only: the server's list can't add to them. @param {object} identity @returns {Promise<Pick[]>} */
const picksOf = async identity => await (await openChartsDb()).get(META, picksKey(identity)) ?? [];

/** @param {object} identity @param {Published} published @param {(picks: Pick[]) => Pick[]} change @returns {Promise<Published>} */
async function changePicks(identity, published, change) {
    const isListed = ([gallery, chart]) => published.galleries.some(({ id, charts }) => id === gallery && charts.includes(chart));
    await changeList(picksKey(identity), picks => change(picks).filter(isListed));
    return published;
}

/** @param {string} gallery @param {object[]} records @returns {(picks: Pick[]) => Pick[]} */
const withPicks = (gallery, records) => (picks) => {
    const added = new Set(records.map(record => record.id));
    return [...picks.filter(([id, chart]) => id !== gallery || !added.has(chart)), ...[...added].map(chart => [gallery, chart])];
};

const turns = new Map();

/**
 * A change sends a gallery's whole list, so the next one has to start from what the last one left.
 * @template T
 * @param {object} identity @param {() => Promise<T>} action @returns {Promise<T>}
 */
export function inTurn(identity, action) {
    const turn = (turns.get(identity.publicKey) ?? Promise.resolve()).then(action);
    turns.set(identity.publicKey, turn.catch(() => {}));
    return turn;
}

/** @param {string} url @param {object} identity @param {{method?: string, body?: object}} [options] @returns {Promise<object>} */
export async function call(url, identity, { method = 'POST', body } = {}) {
    const response = await api(url, { method, body, identity });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new GalleryRefused(response.status, answer.error ?? `HTTP ${response.status}`);
    return answer;
}

/** @param {string} galleryId @returns {string} */
export const galleryUrl = galleryId => serverUrl(`/g/${galleryId}`);

/** @param {object} record a stored chart @returns {number} Unix ms of its newest change, labels included */
export function changedOf(record) {
    const times = [...Object.values(record._v ?? {}), ...Object.values(record._deleted ?? {})].map(version => version?.[0] ?? 0);
    const sections = Object.values(record._sections ?? {}).map(seconds => seconds * 1000);
    return Math.max((record.lastModified ?? 0) * 1000, ...times, ...sections);
}

/** @param {object} record @returns {object} what the gallery shows of a chart */
export function publicCopy(record) {
    const copy = structuredClone(record);
    for (const field of PRIVATE_FIELDS) delete copy[field];
    dropApart(copy);
    for (const rows of Object.values(copy.traceStyles ?? {})) {
        for (const style of Object.values(rows ?? {})) if (style && typeof style === 'object') delete style.notes;
    }
    return copy;
}

/** @param {string[]} chartIds @param {object} identity @returns {Promise<object[]>} the charts of these that the identity owns */
export async function ownRecords(chartIds, identity) {
    const db = await openChartsDb();
    const records = await Promise.all(chartIds.map(id => db.get(CHARTS, id)));
    return records.filter(record => record && isChartOwner(record, identity));
}

const copiesOf = records => records.map(record => ({ chart: record.id, changed: changedOf(record), content: publicCopy(record) }));

const isStale = published => Date.now() - published.fetched > REFRESH_AFTER_MS;

/**
 * What this device knows, asking the server when that may be out of date: another device of the same account may have published.
 * @param {object} identity
 * @returns {Promise<Published>}
 */
export async function knownGalleries(identity) {
    const published = await publishedBy(identity);
    if (!isStale(published) || !isSyncEnabled()) return published;
    return listGalleries(identity).catch(() => published);
}

/** @param {object} identity @returns {Promise<Published>} */
export async function listGalleries(identity) {
    return remember(identity, await call('/api/galleries', identity, { method: 'GET' }));
}

/**
 * @param {object} identity
 * @param {{galleryId?: string, name?: string}} target an existing gallery, or the name of a new one
 * @param {string[]} chartIds
 * @returns {Promise<{id: string, added: number, skipped: number}>} `skipped` charts aren't the identity's own
 */
export async function publishCharts(identity, { galleryId, name }, chartIds) {
    const records = await ownRecords(chartIds, identity);
    const skipped = chartIds.length - records.length;
    if (!records.length) return { id: galleryId ?? null, added: 0, skipped };
    const publishing = new Set(records.map(r => r.id));
    await changeDrops(identity, waiting => waiting.filter(id => !publishing.has(id)));
    const copies = copiesOf(records);
    if (!galleryId) {
        const answer = await inTurn(identity, async () => {
            const created = await call('/api/galleries', identity, { body: { name, charts: records.map(r => r.id), copies } });
            await changePicks(identity, await remember(identity, created), withPicks(created.id, records));
            return created;
        });
        return { id: answer.id, added: records.length, skipped };
    }
    await inTurn(identity, async () => {
        const gallery = (await listGalleries(identity)).galleries.find(g => g.id === galleryId);
        if (!gallery) throw new GalleryRefused(404, 'no such gallery');
        const charts = [...new Set([...gallery.charts, ...records.map(r => r.id)])];
        const answer = await call(`/api/galleries/${galleryId}`, identity, { body: { charts, copies } });
        await changePicks(identity, await remember(identity, answer), withPicks(galleryId, records));
    });
    return { id: galleryId, added: records.length, skipped };
}

/** @param {object} identity @param {Gallery} gallery @param {Set<string>} gone @returns {Promise<Published|null>} null when it has none of them */
async function takeOut(identity, gallery, gone) {
    const charts = gallery.charts.filter(id => !gone.has(id));
    if (charts.length === gallery.charts.length) return null;
    const url = `/api/galleries/${gallery.id}`;
    const answer = await call(url, identity, charts.length ? { body: { charts } } : { method: 'DELETE' });
    return changePicks(identity, await remember(identity, answer), withoutPicks(gallery.id, gone));
}

/** @param {string} gallery @param {Set<string>} gone @returns {(picks: Pick[]) => Pick[]} */
const withoutPicks = (gallery, gone) => picks => picks.filter(([id, chart]) => id !== gallery || !gone.has(chart));

/** @param {object} identity @param {string} galleryId @param {string[]} chartIds @returns {Promise<Published>} */
export function removeFromGallery(identity, galleryId, chartIds) {
    return inTurn(identity, async () => {
        const published = await listGalleries(identity);
        const gallery = published.galleries.find(g => g.id === galleryId);
        const gone = new Set(chartIds);
        return gallery && await takeOut(identity, gallery, gone) || changePicks(identity, published, withoutPicks(galleryId, gone));
    });
}

/** @param {object} identity @param {string} galleryId @returns {Promise<Published>} */
export function unpublishGallery(identity, galleryId) {
    return inTurn(identity, async () => {
        const published = await remember(identity, await call(`/api/galleries/${galleryId}`, identity, { method: 'DELETE' }));
        return changePicks(identity, published, picks => picks.filter(([id]) => id !== galleryId));
    });
}

/** @param {object} identity */
async function sendDrops(identity) {
    const ids = await waitingDrops(identity);
    if (!ids.length) return;
    const gone = new Set(ids);
    for (const gallery of (await listGalleries(identity)).galleries) await takeOut(identity, gallery, gone);
    await changeDrops(identity, waiting => waiting.filter(id => !gone.has(id)));
}

/**
 * Send a new copy of every chart published here that changed since the server's copy, and take out the charts that couldn't be before.
 * @param {object} identity
 * @returns {Promise<void>}
 */
export function sendChangedCopies(identity) {
    return inTurn(identity, () => sendChanges(identity));
}

/** @param {object} identity */
async function sendChanges(identity) {
    if (!isSyncEnabled()) return;
    await sendDrops(identity);
    const picked = new Set((await picksOf(identity)).map(([, chart]) => chart));
    if (!picked.size) return;
    let published = await publishedBy(identity);
    if (published.galleries.length && isStale(published)) published = await listGalleries(identity).catch(() => published);
    const records = await ownRecords([...picked].filter(id => Object.hasOwn(published.copies, id)), identity);
    const changed = records.filter(record => changedOf(record) > published.copies[record.id]);
    if (!changed.length) return;
    await remember(identity, await call('/api/galleries/copies', identity, { body: { copies: copiesOf(changed) } }));
}

const waiting = new Map();

/** @param {object} identity @param {string} chartId */
export async function noteChartChanged(identity, chartId) {
    if ((await picksOf(identity)).some(([, chart]) => chart === chartId)) scheduleCopies(identity);
}

/** @param {object} identity @param {number} [delay] */
export function scheduleCopies(identity, delay = SEND_DELAY_MS) {
    clearTimeout(waiting.get(identity.publicKey));
    waiting.set(identity.publicKey, setTimeout(() => {
        waiting.delete(identity.publicKey);
        sendChangedCopies(identity).catch(err => console.warn('[Galleries] Copies not sent:', err));
    }, delay));
}

/**
 * Take deleted or moved charts out of the identity's galleries; a gallery left without charts is unpublished.
 * When the server can't be reached they stay in `waitingDrops` until the next `sendChangedCopies`.
 * @param {object} identity
 * @param {string[]} chartIds
 */
export async function dropFromGalleries(identity, chartIds) {
    await changeList(picksKey(identity), picks => picks.filter(([, chart]) => !chartIds.includes(chart)));
    const published = await publishedBy(identity);
    if (!published.galleries.length && !(isStale(published) && isSyncEnabled())) return;
    await changeDrops(identity, waiting => [...new Set([...waiting, ...chartIds])]);
    await inTurn(identity, () => sendDrops(identity));
}
