import { copyText, createToast } from './toaster.js';
import { button, charts, showDialog, whileBusy } from './dialog.js';
import { askToUseServer } from './serverDialog.js';
import { escapeHtml } from '../util/dom.js';
import { isOnline } from '../../Server/onlineStatus.js';
import {
    GalleryRefused, galleryUrl, knownGalleries, publishCharts, publishedBy, removeFromGallery, unpublishGallery
} from '../../Server/galleries.js';

const NAME_LENGTH = 100;
const WARNING = 'Charts will become public if you proceed. Anyone with the link will be able to view them.';
const BOX = 'border border-gray-200 rounded-lg max-h-72 overflow-y-auto';
const CHEVRON = '<svg class="w-4 h-4 shrink-0 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>';

/** @param {Error} err @returns {string} */
function messageFor(err) {
    if (err instanceof GalleryRefused && err.status === 413) return 'There isn\'t room for this on the server: the chart is too large, or this account\'s space is full.';
    if (err instanceof GalleryRefused && err.status === 429) return 'Too many galleries, or too many changes at once. Try again later.';
    return 'This didn\'t work. Try again later.';
}

/**
 * @param {() => Promise<*>} action
 * @param {HTMLElement} anchor
 * @param {'gallery'|'publicLink'} [feature]
 * @returns {Promise<boolean>}
 */
export async function attempt(action, anchor, feature = 'gallery') {
    if (!await askToUseServer(feature)) return false;
    if (!isOnline()) {
        createToast({ message: 'No connection. Nothing was changed.', type: 'refusal', anchor });
        return false;
    }
    try {
        await action();
        return true;
    } catch (err) {
        console.error('[Galleries]', err);
        createToast({ message: messageFor(err), type: 'error', anchor });
        return false;
    }
}

/** @param {string} id @param {string} label @param {boolean} checked @param {string} [note] @returns {string} */
const choice = (id, label, checked, note = '') => `<label class="flex items-center gap-2.5 px-3 py-2.5 text-sm text-gray-700 cursor-pointer hover:bg-gray-50 border-t border-gray-200 first:border-t-0">
    <input type="radio" name="gallery" value="${escapeHtml(id)}" data-change="pick" data-value="${escapeHtml(id)}" class="accent-brand w-4 h-4 shrink-0" ${checked ? 'checked' : ''}>
    <span class="flex-1 min-w-0 break-words">${escapeHtml(label)}</span>${note ? `<span class="text-xs text-gray-500 whitespace-nowrap">${escapeHtml(note)}</span>` : ''}</label>`;

/**
 * @param {{id: string, name: string}[]} targets charts the identity owns
 * @param {object} identity
 */
export async function openPublishDialog(targets, identity) {
    const { galleries } = await knownGalleries(identity);
    let picked = '';
    let typed = '';
    let done = null;

    const nameField = () => document.getElementById('gallery-name');
    const publishButton = () => document.querySelector('[data-dialog] [data-act="publish"]');
    const watchName = () => {
        const field = nameField();
        if (publishButton()) publishButton().disabled = !!field && !field.value.trim();
        field?.addEventListener('input', () => { publishButton().disabled = !field.value.trim(); });
        field?.focus();
    };

    const dialog = showDialog({
        wide: true,
        draw: () => done ? {
            title: done.existing ? `Added to ${done.name}` : `${done.name} published`,
            body: `<p class="text-sm text-gray-700">${done.existing ? 'Anyone with the link can see the charts. It\'s the same link as before.' : 'Anyone with the link can see the charts.'}</p>`,
            foot: button('View gallery', 'viewGallery', { value: galleryUrl(done.id) }) + button('Copy link', 'copy', { kind: 'primary', value: galleryUrl(done.id) }),
        } : {
            title: 'Publish to gallery',
            body: `<div class="${BOX}" role="radiogroup" aria-label="Gallery">${choice('', 'New gallery', !picked)}
                ${picked ? '' : `<div class="px-3 pb-3 pl-9"><input id="gallery-name" class="field w-full" maxlength="${NAME_LENGTH}" placeholder="Gallery name" aria-label="Gallery name" autocomplete="off" value="${escapeHtml(typed)}" data-name-field></div>`}
                ${galleries.map(gallery => choice(gallery.id, gallery.name, picked === gallery.id, charts(gallery.charts.length))).join('')}</div>
                <p class="text-sm text-gray-700 mt-4">${escapeHtml(WARNING)}</p>`,
            foot: button('Cancel', 'close') + button('Publish', 'publish', { kind: 'primary' }),
        },
        on: {
            pick(value) {
                typed = nameField()?.value ?? typed;
                picked = value;
                dialog.redraw();
                watchName();
            },
            close: () => dialog.close(),
            copy: value => copyText(value, 'Link copied.'),
            viewGallery: value => window.open(value, '_blank', 'noopener'),
            publish(_, element) {
                const name = (nameField()?.value ?? '').trim();
                if (!picked && !name) return;
                const existing = galleries.find(gallery => gallery.id === picked);
                whileBusy(element, () => attempt(async () => {
                    const result = await publishCharts(identity, existing ? { galleryId: existing.id } : { name }, targets.map(t => t.id));
                    done = { ...result, existing: !!existing, name: existing ? existing.name : name };
                    dialog.redraw();
                }, element));
            },
        },
    });
    watchName();
}

/**
 * @param {object} identity
 * @param {Map<string, string>} names chart names by ID, for the charts on this device
 * @param {() => void} [onChanged] after a gallery was unpublished or changed
 */
export async function openPublishedGalleries(identity, names, onChanged) {
    let { galleries } = await publishedBy(identity);
    let open = null;
    let asking = null;
    const nameOf = id => names.get(id) || 'A chart that isn\'t on this device';

    const change = (element, action) => whileBusy(element, () => attempt(async () => {
        ({ galleries } = await action());
        if (!galleries.some(gallery => gallery.id === open)) open = null;
        asking = null;
        onChanged?.();
        if (galleries.length) dialog.redraw();
        else dialog.close();
    }, element));

    const galleryRow = gallery => {
        const expanded = open === gallery.id;
        const head = `<div class="flex items-center gap-3 px-3 py-2">
            <button type="button" class="flex-1 min-w-0 flex items-center gap-2 py-1.5 text-left text-sm font-semibold text-gray-700" data-act="toggle" data-value="${escapeHtml(gallery.id)}" aria-expanded="${expanded}">
                <span class="${expanded ? 'rotate-90' : ''} transition-transform">${CHEVRON}</span><span class="min-w-0 break-words">${escapeHtml(gallery.name)}</span>
                <span class="text-xs font-normal text-gray-500 whitespace-nowrap">${charts(gallery.charts.length)}</span></button>
            ${button('Copy link', 'copy', { value: galleryUrl(gallery.id), extra: 'shrink-0' })}</div>`;
        if (!expanded) return `<div class="border-t border-gray-200 first:border-t-0">${head}</div>`;
        const chartRows = gallery.charts.map(id => `<div class="flex items-center gap-2 py-1 text-sm text-gray-700">
            <span class="flex-1 min-w-0 truncate" title="${escapeHtml(nameOf(id))}">${escapeHtml(nameOf(id))}</span>
            ${gallery.charts.length > 1 ? `<button type="button" class="px-2 py-1 rounded text-xs text-gray-500 hover:bg-gray-100 hover:text-red-600" data-act="remove" data-value="${escapeHtml(id)}">Remove</button>` : ''}</div>`).join('');
        const actions = asking === gallery.id
            ? `<p class="flex-1 m-0 text-sm text-gray-700">The link will stop working.</p>${button('Cancel', 'keep')}${button('Unpublish', 'unpublish', { kind: 'danger', value: gallery.id })}`
            : `${button('Open gallery', 'openGallery', { kind: 'quiet', value: galleryUrl(gallery.id) })}<button type="button" class="btn btn-quiet text-red-600 hover:bg-red-50" data-act="ask">Unpublish</button>`;
        return `<div class="border-t border-gray-200 first:border-t-0">${head}<div class="px-3 pb-3 pl-9">${chartRows}<div class="flex items-center gap-2 mt-2">${actions}</div></div></div>`;
    };

    const dialog = showDialog({
        wide: true,
        draw: () => ({ title: 'Published galleries', body: `<div class="${BOX}">${galleries.map(galleryRow).join('')}</div>` }),
        on: {
            toggle(value) {
                open = open === value ? null : value;
                asking = null;
                dialog.redraw();
            },
            copy: value => copyText(value, 'Link copied.'),
            openGallery: value => window.open(value, '_blank', 'noopener'),
            ask() {
                asking = open;
                dialog.redraw();
            },
            keep() {
                asking = null;
                dialog.redraw();
            },
            remove: (value, element) => change(element, () => removeFromGallery(identity, open, [value])),
            unpublish: (value, element) => change(element, () => unpublishGallery(identity, value)),
        },
    });
}
