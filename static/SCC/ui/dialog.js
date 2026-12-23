import { createModalHeader } from './modalHelpers.js';
import { escapeHtml } from '../util/dom.js';
import { drawLifeHash } from '../util/lifehash.js';

/**
 * A dialog drawn from its state. Clicks on `data-act` elements and changes of `data-change` ones reach the view's handler
 * of that name, which gets the element's `data-value` and the element.
 * @typedef {object} View
 * @property {() => {title: string, body: string, foot?: string}} draw
 * @property {Record<string, (value: string|undefined, element: HTMLElement) => *>} [on]
 * @property {boolean} [mustAnswer] no close button, Escape or click outside
 * @property {boolean} [wide]
 * @property {() => void} [onClose]
 */

const SEARCH_FROM = 8;

const open = [];
let layer = null;

export const ROLE_NAMES = Object.freeze({ view: 'View-only', edit: 'Edit-permission' });

/** @param {number} n @param {string} one @param {string} many @returns {string} */
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
export const charts = n => plural(n, 'chart', 'charts');
export const people = n => plural(n, 'person', 'people');

const ICON_PATHS = {
    team: 'M17 20h5v-2a4 4 0 00-5-3.87M9 20H2v-2a5 5 0 0110 0v2H9zm0 0h8v-2c0-1.5-.5-2.9-1.4-4M11 7a3 3 0 11-6 0 3 3 0 016 0zm8 1.5a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0z',
    plus: 'M12 4v16m8-8H4',
    qr: 'M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z',
    trash: 'M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16',
    file: 'M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z',
    lock: 'M8 11V7a4 4 0 018 0v4M7 11h10a2 2 0 012 2v6a2 2 0 01-2 2H7a2 2 0 01-2-2v-6a2 2 0 012-2z',
    globe: 'M21 12a9 9 0 11-18 0 9 9 0 0118 0zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18',
    phone: 'M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z',
};

/** @param {keyof ICON_PATHS} name @param {string} [size] @returns {string} */
export const icon = (name, size = 'w-4 h-4') => `<svg class="${size} shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="${ICON_PATHS[name]}"/></svg>`;

export const teamIcon = `<span class="w-5 shrink-0 flex justify-center text-gray-500">${icon('team')}</span>`;

/** @param {string} key @returns {string} filled in once the dialog is drawn */
export const avatar = key => `<canvas data-avatar="${escapeHtml(key)}" class="w-5 h-5 rounded-full shrink-0"></canvas>`;

/**
 * @param {string} label
 * @param {string} act
 * @param {{kind?: string, value?: string, extra?: string, disabled?: boolean}} [options]
 * @returns {string}
 */
export function button(label, act, { kind = 'secondary', value = '', extra = '', disabled = false } = {}) {
    return `<button type="button" class="btn btn-${kind} ${extra}" data-act="${act}" data-value="${escapeHtml(value)}" ${disabled ? 'disabled' : ''}>${escapeHtml(label)}</button>`;
}

/** @param {string} title @param {string} text @returns {string} the heading of one part of a dialog */
export const partText = (title, text) => `<h4 class="text-sm font-semibold text-gray-700">${escapeHtml(title)}</h4><p class="mt-0.5 mb-3 text-sm text-gray-500">${escapeHtml(text)}</p>`;

/** @param {string} html @returns {string} */
export const quiet = html => `<span class="text-gray-500 whitespace-nowrap">${html}</span>`;

/** @param {string} name @param {string} [note] @returns {string} */
export const nameCell = (name, note) => `<span class="flex-1 min-w-0 truncate">${escapeHtml(name)}${note ? `<span class="block text-xs text-gray-500">${escapeHtml(note)}</span>` : ''}</span>`;

/**
 * @param {string} name what the search box looks for
 * @param {string} inner
 * @param {{act?: string, value?: string}} [options] an `act` makes the row a button
 * @returns {string}
 */
export function row(name, inner, { act, value = '' } = {}) {
    const shared = `data-name="${escapeHtml(name.toLowerCase())}"`;
    return act
        ? `<button type="button" class="w-full flex items-center gap-3 min-h-10 px-2 rounded-md text-sm text-left text-gray-700 hover:bg-gray-100" ${shared} data-act="${act}" data-value="${escapeHtml(value)}">${inner}</button>`
        : `<div class="flex items-center gap-3 min-h-10 px-2 text-sm text-gray-700" ${shared}>${inner}</div>`;
}

/** @param {string} value @param {string} name @param {string} image @param {{note?: string, checked?: boolean}} [options] @returns {string} a row to tick */
export function pickRow(value, name, image, { note = '', checked = false } = {}) {
    return `<label class="flex items-center gap-3 min-h-10 px-2 rounded-md cursor-pointer text-sm text-gray-700 hover:bg-gray-100" data-name="${escapeHtml(name.toLowerCase())}">
        <input type="checkbox" name="pick" value="${escapeHtml(value)}" class="accent-brand w-4 h-4 shrink-0" ${checked ? 'checked' : ''}>${image}${nameCell(name)}${note ? quiet(escapeHtml(note)) : ''}</label>`;
}

/** @param {string[]} rows @param {string} [empty] shown when there are none @param {string} [height] @returns {string} with a search box once there are many */
export function list(rows, empty = '', height = 'h-72') {
    if (!rows.length) return `<div class="${height} px-2 text-sm text-gray-500">${escapeHtml(empty)}</div>`;
    const search = rows.length >= SEARCH_FROM ? '<input type="search" class="field w-full mb-2 shrink-0" placeholder="Search" aria-label="Search" data-search autocomplete="off">' : '';
    return `${search}<div class="${height} overflow-y-auto -mx-2 px-2" data-scroll>${rows.join('')}</div>`;
}

/** @param {string} act @param {[string, string][]} options @param {string} chosen @param {string} [extra] @returns {string} */
export function segments(act, options, chosen, extra = '') {
    return `<div class="flex items-center gap-0.5 bg-gray-100 rounded-lg p-0.5 shrink-0 ${extra}">${options.map(([value, label]) => `
        <button type="button" class="flex-1 min-h-9 px-3 rounded-md text-sm text-gray-500 hover:text-gray-700 transition-colors aria-pressed:bg-white aria-pressed:text-gray-700 aria-pressed:font-semibold aria-pressed:shadow-sm"
            data-act="${act}" data-value="${value}" aria-pressed="${value === chosen}">${escapeHtml(label)}</button>`).join('')}</div>`;
}

/** @param {string} id @param {string} label @param {string} value @param {{maxLength?: number, placeholder?: string}} [options] @returns {string} */
export function field(id, label, value, { maxLength = 50, placeholder = '' } = {}) {
    return `<label class="panel-label" for="${id}">${escapeHtml(label)}</label>
        <input id="${id}" class="field w-full mb-3" value="${escapeHtml(value)}" maxlength="${maxLength}" placeholder="${escapeHtml(placeholder)}" autocomplete="off" spellcheck="false">`;
}

/**
 * @param {string} change
 * @param {string} value whose role it is
 * @param {string} role
 * @param {string} name
 * @param {[string, string][]} [options]
 * @returns {string}
 */
export function roleSelect(change, value, role, name, options = [...Object.entries(ROLE_NAMES), ['remove', 'Remove']]) {
    return `<select class="select shrink-0 w-40 border-transparent pl-2" data-change="${change}" data-value="${escapeHtml(value)}" aria-label="Access for ${escapeHtml(name)}">
        ${options.map(([option, label]) => `<option value="${option}" ${option === role ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}</select>`;
}

/** @param {number} expires Unix seconds @returns {string} */
const untilDate = expires => `Until ${new Date(expires * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;

/** @param {string} name @param {{id: string, expires: number, expired: boolean}} link @param {string} act @returns {string} */
export function linkRow(name, { id, expires, expired }, act) {
    return `<div class="flex items-center gap-2 min-h-10 px-2 text-sm text-gray-700">${nameCell(name, expired ? 'Expired' : untilDate(expires))}
        <button type="button" class="btn-icon" data-act="${act}" data-value="${id}" title="Delete link" aria-label="Delete ${escapeHtml(name.toLowerCase())}">${icon('trash')}</button></div>`;
}

/** @param {HTMLElement} root */
function drawAvatars(root) {
    for (const canvas of root.querySelectorAll('canvas[data-avatar]')) {
        drawLifeHash(canvas, canvas.dataset.avatar);
    }
}

/**
 * Pass clicks and changes inside `root` to the handlers they name.
 * @param {HTMLElement} root
 * @param {() => Record<string, Function>|undefined} handlers
 */
export function delegate(root, handlers) {
    const pass = (event, attribute) => {
        const element = event.target.closest(`[data-${attribute}]`);
        if (element && root.contains(element)) handlers()?.[element.dataset[attribute]]?.(element.dataset.value, element);
    };
    root.addEventListener('click', event => pass(event, 'act'));
    root.addEventListener('change', event => pass(event, 'change'));
}

function makeLayer() {
    layer = document.createElement('div');
    document.body.appendChild(layer);
    delegate(layer, () => open.at(-1)?.on);
    layer.addEventListener('input', (event) => {
        if (event.target.matches('[data-search]')) applySearch(event.target);
    });
    layer.addEventListener('mousedown', (event) => {
        if (event.target === layer.firstElementChild && !open.at(-1).mustAnswer) closeDialog();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && open.length && !open.at(-1).mustAnswer) closeDialog();
    });
}

/** @param {HTMLInputElement} input */
function applySearch(input) {
    const wanted = input.value.trim().toLowerCase();
    for (const element of layer.querySelectorAll('[data-name]')) element.style.display = element.dataset.name.includes(wanted) ? '' : 'none';
}

/** @param {{kept?: boolean}} [options] `kept` when the same dialog is drawn again */
function draw({ kept = false } = {}) {
    const view = open.at(-1);
    const before = kept ? { scroll: layer.querySelector('[data-scroll]')?.scrollTop, search: layer.querySelector('[data-search]')?.value } : {};
    layer.replaceChildren();
    if (!view) return;
    const { title, body, foot } = view.draw();
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 bg-black/50 flex items-center justify-center z-[9999]';
    const shell = document.createElement('div');
    shell.className = `modal-shell ${view.wide ? 'max-w-md' : 'max-w-sm'} mx-4`;
    shell.setAttribute('role', 'dialog');
    shell.setAttribute('aria-modal', 'true');
    shell.setAttribute('aria-label', title);
    shell.dataset.dialog = '';
    const content = document.createElement('div');
    content.className = 'contents';
    content.innerHTML = body + (foot ? `<div class="modal-footer">${foot}</div>` : '');
    shell.append(createModalHeader(title, view.mustAnswer ? null : closeDialog).header, content);
    overlay.appendChild(shell);
    layer.appendChild(overlay);
    drawAvatars(shell);
    const search = layer.querySelector('[data-search]');
    if (search && before.search) {
        search.value = before.search;
        applySearch(search);
    }
    const scroll = layer.querySelector('[data-scroll]');
    if (scroll) scroll.scrollTop = before.scroll ?? 0;
}

/** @param {View} view @returns {{redraw: () => void, close: () => void}} */
export function showDialog(view) {
    if (!layer) makeLayer();
    open.push(view);
    draw();
    return {
        redraw: () => { if (open.at(-1) === view) draw({ kept: true }); },
        close: () => {
            const index = open.indexOf(view);
            if (index < 0) return;
            open.splice(index, 1);
            view.onClose?.();
            draw();
        },
    };
}

/** Close the dialog in front, going back to the one behind it. */
export function closeDialog() {
    const view = open.pop();
    view?.onClose?.();
    draw();
}

/** @returns {string[]} the ticked rows */
export const pickedValues = () => [...layer.querySelectorAll('[name=pick]:checked')].map(input => input.value);

/** @param {string} id @returns {string} */
export const fieldValue = id => layer.querySelector(`#${id}`).value.trim();

/**
 * Run something that takes a moment from a dialog's button, without letting it be pressed twice.
 * @param {HTMLElement} element
 * @param {() => Promise<*>} action
 */
export async function whileBusy(element, action) {
    if (element.disabled) return undefined;
    element.disabled = true;
    element.setAttribute('aria-busy', 'true');
    try {
        return await action();
    } finally {
        element.disabled = false;
        element.removeAttribute('aria-busy');
    }
}
