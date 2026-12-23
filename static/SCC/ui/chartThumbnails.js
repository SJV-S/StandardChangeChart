import { getChartRecord, chartFromRecord } from '../storage/chartStorage.js';
import { thumbnailKey, getThumbnail, putThumbnail } from '../storage/thumbnailCache.js';
import { renderChartSvg } from '../engine/snapshot.js';

/** @type {Map<string, {key: string, url: string}>} */
const shown = new Map();
let generation = 0;

const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

function reveal(img, url) {
    img.src = url;
    img.classList.remove('invisible');
}

function display(img, chartId, key, svg) {
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    shown.set(chartId, { key, url });
    reveal(img, url);
}

/**
 * @param {HTMLImageElement} img
 * @returns {Promise<{img: HTMLImageElement, record: object, key: string, cached: object|undefined}|null>} null when the picture shown is current
 */
async function check(img) {
    const record = await getChartRecord(img.dataset.id);
    if (!record) return null;
    const key = await thumbnailKey(record);
    if (shown.get(record.id)?.key === key) return null;
    return { img, record, key, cached: await getThumbnail(record.id) };
}

/**
 * Fill each image (data-id = chart id): pictures already shown on this page at once, cached ones together,
 * then the missing ones one per frame. A later call cancels the rest of an earlier one.
 * @param {HTMLImageElement[]} images
 */
export async function loadThumbnails(images) {
    const run = ++generation;
    for (const img of images) {
        const previous = shown.get(img.dataset.id);
        if (previous) reveal(img, previous.url);
    }
    const stale = (await Promise.all(images.map(check))).filter(Boolean);
    if (run !== generation) return;
    const missing = [];
    for (const item of stale) {
        if (item.cached?.key === item.key) display(item.img, item.record.id, item.key, item.cached.svg);
        else missing.push(item);
    }
    for (const { img, record, key } of missing) {
        await nextFrame();
        if (run !== generation) return;
        try {
            const svg = renderChartSvg(await chartFromRecord(record));
            display(img, record.id, key, svg);
            await putThumbnail(record.id, key, svg);
        } catch (err) {
            console.warn('[Thumbnails] Render failed:', record.id, err);
        }
    }
}
