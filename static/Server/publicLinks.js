import { openChartsDb, META } from './chartsDb.js';
import { call, changedOf, GalleryRefused, inTurn, ownRecords, publicCopy } from './galleries.js';
import { isSyncEnabled } from './init.js';
import { serverUrl } from '../SCC/util/pages.js';

const LINKS_URL = '/api/public-links';

/** @typedef {{id: string, changed: number, gone?: boolean}} PublicLink made or copied on this device; `gone` until the server has deleted it */
/** @typedef {(copy: object) => Promise<{svg: string, png: string}>} Draw the picture of a chart's public copy, and in base64 the one for link previews */

const linksKey = identity => `publicLinks:${identity.publicKey}`;

/** @param {object} identity @returns {Promise<Record<string, PublicLink>>} by chart ID */
const linksOf = async identity => await (await openChartsDb()).get(META, linksKey(identity)) ?? {};

/** @param {object} identity @param {(links: Record<string, PublicLink>) => void} change */
async function changeLinks(identity, change) {
    const tx = (await openChartsDb()).transaction(META, 'readwrite');
    const store = tx.objectStore(META);
    const links = await store.get(linksKey(identity)) ?? {};
    change(links);
    if (Object.keys(links).length) store.put(links, linksKey(identity));
    else store.delete(linksKey(identity));
    await tx.done;
}

/** @param {string} id @returns {string} */
export const publicLinkUrl = id => serverUrl(`/p/${id}`);

/** @param {object} identity @returns {Promise<boolean>} */
export const hasPublicLinks = async identity => Object.values(await linksOf(identity)).some(link => !link.gone);

/** @param {object} identity @param {string} chartId @returns {Promise<{id: string, kept: boolean}|null>} the link as this device last knew it */
export async function knownPublicLink(identity, chartId) {
    const known = (await linksOf(identity))[chartId];
    return known && !known.gone ? { id: known.id, kept: false } : null;
}

/** @param {object} identity @param {string} chartId @returns {Promise<{id: string, kept: boolean}|null>} `kept` when this device keeps its image current */
export async function findPublicLink(identity, chartId) {
    const { links } = await call(LINKS_URL, identity, { method: 'GET' });
    const link = links.find(({ chart }) => chart === chartId);
    const known = (await linksOf(identity))[chartId];
    return link ? { id: link.id, kept: known?.id === link.id && link.changed >= known.changed } : null;
}

/**
 * Make the chart's public link, or send its image again under the link it has. This device keeps the image current from then on.
 * @param {object} identity
 * @param {string} chartId
 * @param {Draw} draw
 * @returns {Promise<{id: string, kept: true}>}
 */
export function putPublicLink(identity, chartId, draw) {
    return inTurn(identity, async () => {
        const [record] = await ownRecords([chartId], identity);
        if (!record) throw new Error('Only the owner of a chart can make it public');
        return { id: await sendImage(identity, record, draw), kept: true };
    });
}

/** @param {object} identity @param {object} record @param {Draw} draw @param {string} [id] send it only while this link exists @returns {Promise<string>} */
async function sendImage(identity, record, draw, id) {
    const changed = changedOf(record);
    const { svg, png } = await draw(publicCopy(record));
    const link = await call(LINKS_URL, identity, { body: { chart: record.id, changed, svg, png, ...(id && { id }) } });
    await changeLinks(identity, (links) => { if (!links[record.id]?.gone) links[record.id] = { id: link.id, changed }; });
    return link.id;
}

/** @param {object} identity @param {string} chartId */
async function deleteLink(identity, chartId) {
    await call(`${LINKS_URL}/${chartId}`, identity, { method: 'DELETE' });
    await changeLinks(identity, (links) => { delete links[chartId]; });
}

/** @param {object} identity @param {string} chartId @returns {Promise<void>} */
export const deletePublicLink = (identity, chartId) => inTurn(identity, () => deleteLink(identity, chartId));

/**
 * Send a new image of every chart with a link here that changed since the last one, and delete the links that couldn't be before.
 * @param {object} identity
 * @param {Draw} draw
 * @returns {Promise<void>}
 */
export function sendChangedImages(identity, draw) {
    return inTurn(identity, async () => {
        if (!isSyncEnabled()) return;
        for (const [chartId, link] of Object.entries(await linksOf(identity))) {
            try {
                if (link.gone) await deleteLink(identity, chartId);
                else await sendIfChanged(identity, chartId, link, draw);
            } catch (err) {
                console.warn('[Public links] Not sent:', chartId, err);
            }
        }
    });
}

/** @param {object} identity @param {string} chartId @param {PublicLink} link @param {Draw} draw */
async function sendIfChanged(identity, chartId, link, draw) {
    const [record] = await ownRecords([chartId], identity);
    if (!record || changedOf(record) <= link.changed) return;
    try {
        await sendImage(identity, record, draw, link.id);
    } catch (err) {
        if (!(err instanceof GalleryRefused) || err.status !== 404) throw err;
        await changeLinks(identity, (links) => { delete links[chartId]; });
    }
}

/**
 * Delete the links of deleted or moved charts. When the server can't be reached that waits until the next `sendChangedImages`.
 * @param {object} identity
 * @param {string[]} chartIds
 */
export async function dropPublicLinks(identity, chartIds) {
    const links = await linksOf(identity);
    const dropped = chartIds.filter(id => links[id]);
    if (!dropped.length) return;
    await changeLinks(identity, (kept) => { for (const id of dropped) if (kept[id]) kept[id].gone = true; });
    await inTurn(identity, async () => { for (const id of dropped) await deleteLink(identity, id); });
}
