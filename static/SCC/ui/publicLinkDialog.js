import { copyText } from './toaster.js';
import { button, showDialog, whileBusy } from './dialog.js';
import { attempt } from './galleryDialogs.js';
import { renderChartSvg } from '../engine/snapshot.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { chartFromRecord } from '../storage/chartStorage.js';
import { deletePublicLink, findPublicLink, publicLinkUrl, putPublicLink, sendChangedImages } from '../../Server/publicLinks.js';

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
 * @param {string} chartId a chart the identity owns
 * @param {object} identity
 * @param {HTMLElement} anchor
 * @param {() => void} onOpen
 */
export async function openPublicLinkDialog(chartId, identity, anchor, onOpen) {
    let link = null;
    let asking = false;
    if (!await attempt(async () => { link = await findPublicLink(identity, chartId); }, anchor, 'publicLink')) return;
    onOpen();
    const change = (element, action) => whileBusy(element, () => attempt(async () => {
        await action();
        dialog.redraw();
    }, element, 'publicLink'));

    const dialog = showDialog({
        draw: () => asking ? {
            title: 'Delete public link?',
            body: '<p class="text-sm text-gray-700">The link will stop working.</p>',
            foot: button('Cancel', 'keep') + button('Delete link', 'remove', { kind: 'danger' }),
        } : link ? {
            title: 'Public link',
            body: '<p class="text-sm text-gray-700">Anyone with the link can see an image of this chart. When you change the chart, the image changes too.</p>',
            foot: `<button type="button" class="btn btn-quiet text-red-600 hover:bg-red-50 modal-footer-start" data-act="ask">Delete link</button>`
                + button('View', 'view') + button('Copy link', 'copy', { kind: 'primary' }),
        } : {
            title: 'Public link',
            body: '<p class="text-sm text-gray-700">The chart will become public if you proceed. Anyone with the link will be able to see an image of it, also after you change it.</p>',
            foot: button('Cancel', 'close') + button('Create link', 'create', { kind: 'primary' }),
        },
        on: {
            close: () => dialog.close(),
            create: (_, element) => change(element, async () => { link = await putPublicLink(identity, chartId, drawImage); }),
            remove: (_, element) => change(element, async () => {
                await deletePublicLink(identity, chartId);
                link = null;
                asking = false;
            }),
            ask() {
                asking = true;
                dialog.redraw();
            },
            keep() {
                asking = false;
                dialog.redraw();
            },
            view: () => window.open(publicLinkUrl(link.id), '_blank', 'noopener'),
            copy: (_, element) => change(element, async () => {
                if (!link.kept) link = await putPublicLink(identity, chartId, drawImage);
                await copyText(publicLinkUrl(link.id), 'Link copied.');
            }),
        },
    });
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
