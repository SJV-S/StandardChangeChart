import { copyText } from './toaster.js';
import { button, partText, whileBusy } from './dialog.js';
import { attempt } from './galleryDialogs.js';
import { renderChartSvg } from '../engine/snapshot.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { chartFromRecord } from '../storage/chartStorage.js';
import { deletePublicLink, findPublicLink, knownPublicLink, publicLinkUrl, putPublicLink, sendChangedImages } from '../../Server/publicLinks.js';
import { isSyncEnabled } from '../../Server/init.js';
import { isOnline } from '../../Server/onlineStatus.js';

const SEND_DELAY_MS = 30 * 1000;
/** As the server wants it: the shape of preview cards. */
const PREVIEW = Object.freeze({ width: 1200, height: 630, margin: 20 });

/** @param {string} svg @returns {Promise<string>} a PNG in base64, with the whole chart in the middle */
async function drawPreview(svg) {
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = PREVIEW.width;
    canvas.height = PREVIEW.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const scale = Math.min((canvas.width - 2 * PREVIEW.margin) / img.width, (canvas.height - 2 * PREVIEW.margin) / img.height);
    const [width, height] = [img.width * scale, img.height * scale];
    ctx.drawImage(img, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    return canvas.toDataURL('image/png').split(',')[1];
}

/** @param {object} copy @returns {Promise<{svg: string, png: string}>} */
async function drawImage(copy) {
    await document.fonts.ready;
    const svg = renderChartSvg(await chartFromRecord(copy), { whole: true });
    return { svg, png: await drawPreview(svg) };
}

/**
 * The part of the Share window about the chart's public link.
 * @param {string} chartId a chart the identity owns
 * @param {object} identity
 * @param {() => void} redraw
 * @returns {{load: () => Promise<void>, draw: () => string, on: Record<string, Function>}}
 */
export function publicImagePart(chartId, identity, redraw) {
    let link = null;
    let asking = false;
    let changes = 0;
    const change = (element, action) => whileBusy(element, () => attempt(async () => {
        changes++;
        await action();
        redraw();
    }, element, 'publicLink'));

    const buttons = () => {
        if (!link) return button('Create public link', 'createPublic', { extra: 'w-full' });
        if (asking) {
            return `<div class="flex items-center gap-2"><p class="flex-1 text-sm text-gray-700">The link will stop working.</p>
                ${button('Cancel', 'keepPublic')}${button('Delete link', 'deletePublic', { kind: 'danger' })}</div>`;
        }
        return `<div class="flex gap-2">${button('Copy public link', 'copyPublic', { kind: 'primary', extra: 'flex-1 px-3' })}${button('View', 'viewPublic', { extra: 'px-4' })}
            <button type="button" class="btn btn-quiet px-3 text-red-600 hover:bg-red-50" data-act="askPublic">Delete</button></div>`;
    };

    return {
        async load() {
            const before = changes;
            try {
                link ??= await knownPublicLink(identity, chartId);
                redraw();
                if (!isSyncEnabled() || !isOnline()) return;
                const found = await findPublicLink(identity, chartId);
                if (before !== changes) return;
                link = found;
                redraw();
            } catch (err) {
                console.warn('[Public links] Not looked up:', err);
            }
        },
        draw: () => partText('Image', 'A picture of this chart. It updates when you change the chart.') + buttons(),
        on: {
            createPublic: (_, element) => change(element, async () => { link = await putPublicLink(identity, chartId, drawImage); }),
            deletePublic: (_, element) => change(element, async () => {
                await deletePublicLink(identity, chartId);
                link = null;
                asking = false;
            }),
            askPublic() {
                asking = true;
                redraw();
            },
            keepPublic() {
                asking = false;
                redraw();
            },
            viewPublic: () => window.open(publicLinkUrl(link.id), '_blank', 'noopener'),
            copyPublic: (_, element) => change(element, async () => {
                if (!link.kept) link = await putPublicLink(identity, chartId, drawImage);
                await copyText(publicLinkUrl(link.id), 'Public link copied. Anyone can open it.');
            }),
        },
    };
}

/** @param {object} identity @returns {Promise<void>} */
export const sendPublicImages = identity => sendChangedImages(identity, drawImage).catch(err => console.warn('[Public links]', err));

/** Send new images some time after the open chart was changed. @param {() => Promise<object>} identityOf whose chart it is */
export function watchPublicLinks(identityOf) {
    let timer = null;
    eventBus.subscribe(EVENTS.STORAGE_CHART_SAVED, () => {
        clearTimeout(timer);
        timer = setTimeout(async () => sendPublicImages(await identityOf()), SEND_DELAY_MS);
    });
}
