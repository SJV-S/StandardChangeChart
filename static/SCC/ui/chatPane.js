import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { COLORS } from '../config.js';
import { addMessage, deleteMessage, editMessage, MAX_MESSAGE_LENGTH, messagesIn, newMessages } from '../storage/messages.js';
import { delegate, icon } from './dialog.js';
import { icons } from './icons.js';
import { createConfirmToast } from './toaster.js';
import { formatDateTime } from '../util/dates.js';
import { escapeHtml } from '../util/dom.js';
import { lifeHashPicture } from '../util/lifehash.js';
import { isEmbedMode } from '../embed/embedState.js';
import { mayEditOpenChart } from '../util/chartAccess.js';
import { getActiveIdentity } from '../../Server/init.js';
import { identityFor } from '../../Server/groupSync.js';
import { contactsOf, shortKey } from '../../Server/contacts.js';
import { changeRecord, chartHolder, readHeld } from '../../Server/groupStore.js';

const SHOW_LEFT_FROM = 50;
const AT_END_PX = 4;
const ACTION = 'p-1 text-gray-500 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(any-pointer:coarse)]:opacity-100';
const DOT = '<span class="shrink-0 w-2 h-2 rounded-full bg-amber-500" role="img" aria-label="New"></span>';

/** @returns {boolean} whether the open chart has a chat for this user */
export const mayChat = () => !isEmbedMode() && mayEditOpenChart() && !!chartState.shared;

/** @param {string} text @returns {string} */
export function leftText(text) {
    const left = MAX_MESSAGE_LENGTH - text.length;
    return left > SHOW_LEFT_FROM ? '' : `${left} ${left === 1 ? 'character' : 'characters'} left`;
}

/** @param {HTMLFormElement} form */
function showLeft(form) {
    const { value } = form.querySelector('textarea');
    form.querySelector('[data-left]').textContent = leftText(value);
    form.querySelector('[type=submit]').disabled = !value.trim();
}

/** @param {KeyboardEvent} event */
function submitOnEnter(event) {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || !event.target.matches('textarea')) return;
    event.preventDefault();
    event.target.form.requestSubmit();
}

/**
 * @typedef {{name: string, picture: string, mine: boolean, isNew: boolean, isEditing: boolean}} Shown
 * @typedef {(message: import('../storage/messages.js').Message, shown: Shown) => string} MessageHtml
 *     Presses go by `data-act`: `edit`, `remove` and `cancel` with the message's ID as `data-value`. The form for editing has `data-edit`,
 *     a textarea, a `data-left` element and a submit button.
 */

/** @type {MessageHtml} */
function messageHtml({ id, text, timestamp, edited }, { name, picture, mine, isNew, isEditing }) {
    const action = (act, label, svg, hover) => `<button type="button" class="${ACTION} ${hover}" data-act="${act}" data-value="${escapeHtml(String(id))}" title="${label}" aria-label="${label} message">${svg}</button>`;
    const actions = mine && !isEditing
        ? `<span class="ml-auto flex shrink-0">${action('edit', 'Edit', icons.pencil(16), 'hover:text-brand-hover')}${action('remove', 'Delete', icon('trash'), 'hover:text-red-600')}</span>` : '';
    const body = isEditing
        ? `<form class="space-y-2 mt-2" data-edit>
            <textarea class="field block w-full h-[5.5rem] min-h-10 max-h-[30vh] resize-y" maxlength="${MAX_MESSAGE_LENGTH}" aria-label="Message"></textarea>
            <div class="text-xs text-gray-500 text-right empty:hidden" role="status" data-left></div>
            <div class="flex gap-2"><button type="button" class="btn btn-secondary flex-1 px-2" data-act="cancel">Cancel</button><button type="submit" class="btn btn-primary flex-1 px-2">Save</button></div></form>`
        : `<p class="mt-1.5 mb-0 text-sm text-gray-700 whitespace-pre-wrap [overflow-wrap:anywhere]">${escapeHtml(String(text ?? ''))}</p>`;
    return `<div class="group py-3 first:pt-0 border-t first:border-t-0 border-gray-200">
        <div class="flex items-center gap-2"><img src="${picture}" alt="" class="w-7 h-7 rounded-full shrink-0">
            <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 min-h-6 text-sm text-gray-700"><span class="font-semibold truncate">${escapeHtml(name)}</span>${isNew ? DOT : ''}${actions}</div>
                <div class="text-xs text-gray-500">${formatDateTime(Number(timestamp))}${edited ? ', edited' : ''}</div>
            </div>
        </div>${body}</div>`;
}

/**
 * The chat of the chart in `chartState`, drawn in `list` and written in `form`. Saving and syncing are the chart's own.
 * @param {{list: HTMLElement, form: HTMLFormElement, isOpen: () => boolean, dot?: HTMLElement|null, messageHtml?: MessageHtml, empty?: string}} where
 *     `isOpen` tells whether the chat is in front, `dot` is shown while there are new messages it isn't
 * @returns {{openChanged: () => void, show: () => Promise<void>}} `openChanged` after the chat came to the front or went away
 */
export function startChat({ list, form, isOpen: isInFront, dot = null, messageHtml: draw = messageHtml, empty = '<div class="text-sm text-gray-500">No messages yet</div>' }) {
    const box = form.querySelector('textarea');
    box.maxLength = MAX_MESSAGE_LENGTH;

    let me = null;
    let contacts = new Map();
    let pictures = new Map();
    let editing = null;
    let isAtEnd = true;
    let knownHeight = 0;
    const marked = new Set();

    const isOpen = () => isInFront() && mayChat();
    const isShown = () => isOpen() && !document.hidden && list.getClientRects().length > 0;
    const toEnd = () => { list.scrollTop = list.scrollHeight; };

    function nameOf(author) {
        if (author === me) return 'You';
        const given = author === chartState.publicKey ? chartState.ownerName : chartState.memberNames?.[author];
        return contacts.get(author)?.label || given || contacts.get(author)?.name || shortKey(author);
    }

    function drawList() {
        const open = list.querySelector('[data-edit] textarea');
        const kept = open && { value: open.value, start: open.selectionStart, end: open.selectionEnd, focused: open === document.activeElement };
        const { scrollTop } = list;
        const messages = messagesIn(chartState.notes);
        if (!messages.some(({ id }) => String(id) === editing)) editing = null;
        list.innerHTML = messages.map(message => draw(message, {
            name: nameOf(message.author), picture: pictures.get(message.author) ?? '', mine: message.author === me, isNew: marked.has(String(message.id)), isEditing: String(message.id) === editing,
        })).join('') || empty;
        const edited = list.querySelector('[data-edit] textarea');
        if (edited) {
            edited.value = kept?.value ?? String(messages.find(({ id }) => String(id) === editing).text ?? '');
            showLeft(edited.form);
            if (!kept || kept.focused) edited.focus({ preventScroll: true });
            edited.setSelectionRange(kept?.start ?? edited.value.length, kept?.end ?? edited.value.length);
        }
        if (isAtEnd && !edited) toEnd();
        else list.scrollTop = scrollTop;
    }

    async function refresh() {
        const { id } = chartState;
        if (!id) return;
        const identity = await identityFor(id, getActiveIdentity());
        const [{ record }, known] = await Promise.all([readHeld(chartHolder(id)), identity ? contactsOf(identity) : new Map()]);
        const authors = new Set([...messagesIn(chartState.notes).map(({ author }) => author), ...(identity ? [identity.publicKey] : [])]);
        const drawn = new Map(await Promise.all([...authors].map(async author => [author, await lifeHashPicture(author)])));
        if (chartState.id !== id) return;
        me = identity?.publicKey ?? null;
        contacts = known;
        pictures = drawn;
        const unseen = mayChat() ? newMessages(chartState.notes, record, me) : [];
        const shown = isShown();
        for (const message of unseen) marked.add(String(message.id));
        if (dot) dot.hidden = !unseen.length || shown;
        drawList();
        if (shown && unseen.length) await changeRecord(chartHolder(id), { messagesSeen: messagesIn(chartState.notes).map(message => String(message.id)) });
    }

    let refreshing = Promise.resolve();
    const show = () => {
        refreshing = refreshing.then(refresh).catch(error => console.error('[Chat] Could not show the messages:', error));
        return refreshing;
    };

    function changed() {
        eventBus.emit(EVENTS.CHART_NOTES_CHANGED);
        drawList();
    }

    for (const element of [form, list]) element.addEventListener('keydown', submitOnEnter);
    form.addEventListener('input', () => showLeft(form));
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!me || !mayChat() || !addMessage(chartState, box.value, me)) return;
        box.value = '';
        showLeft(form);
        isAtEnd = true;
        changed();
        toEnd();
        box.focus();
    });
    list.addEventListener('input', event => showLeft(event.target.form));
    list.addEventListener('submit', (event) => {
        event.preventDefault();
        const { value } = event.target.querySelector('textarea');
        if (!value.trim()) return;
        const id = editing;
        editing = null;
        if (mayChat() && editMessage(chartState, id, value, me)) changed();
        else drawList();
    });
    delegate(list, () => ({
        edit: (id) => {
            editing = null;
            drawList();
            editing = id;
            drawList();
            list.querySelector('[data-edit]').scrollIntoView({ block: 'nearest' });
        },
        cancel: () => { editing = null; drawList(); },
        remove: (id, anchor) => createConfirmToast({
            message: 'Delete this message?', yesLabel: 'Delete', noLabel: 'Cancel', primaryColor: COLORS.ERROR, anchor,
            onYes: () => { if (mayChat() && deleteMessage(chartState, id, me)) changed(); },
        }),
    }));

    list.addEventListener('scroll', () => {
        if (list.clientHeight === knownHeight) isAtEnd = list.scrollHeight - list.scrollTop - list.clientHeight < AT_END_PX;
    });
    new ResizeObserver(() => {
        knownHeight = list.clientHeight;
        if (isAtEnd && !editing) toEnd();
    }).observe(list);

    let wasOpen = isOpen();
    function openChanged() {
        if (wasOpen && !isOpen()) {
            marked.clear();
            editing = null;
        }
        if (!wasOpen && isOpen()) isAtEnd = true;
        wasOpen = isOpen();
        show();
    }
    for (const event of [EVENTS.STORAGE_CHART_LOADED, EVENTS.SYNC_GROUPS_CHANGED, EVENTS.COUNTER_SHOW]) eventBus.subscribe(event, show, true);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) show(); });
    show();
    return { openChanged, show };
}

/** The Chat tab under Share Chart. */
export function initChat() {
    const list = document.getElementById('chat-list');
    const form = document.getElementById('chat-form');
    if (!list || !form || isEmbedMode()) return;
    const pane = document.getElementById('chat-content');
    const chat = startChat({ list, form, dot: document.getElementById('chat-new-dot'), isOpen: () => pane.classList.contains('active') });
    eventBus.subscribe(EVENTS.NAV_TAB_SWITCH, chat.openChanged, true);
}
