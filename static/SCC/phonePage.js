import { initStorage, listCharts, chartFromRecord, flushPendingSave, followStored, loadChart } from './storage/chartStorage.js';
import { getCountSeriesIds, getSeriesName } from './series/countSeries.js';
import { addEntry, entriesOf, newestFirst, putEntryBack, removeEntry } from './series/storedEntries.js';
import { isFromProtocol7 } from './storage/pieces.js';
import { renderChartSvg } from './engine/snapshot.js';
import { loadThumbnails } from './ui/chartThumbnails.js';
import { delegate } from './ui/dialog.js';
import { chatMessageHtml, entryRows, NO_MESSAGES, screenHtml, topBar } from './ui/phoneScreens.js';
import { startChat } from './ui/chatPane.js';
import { startPictureZoom } from './ui/pictureZoom.js';
import { chartState } from './chartState.js';
import { qrSvg } from './ui/qrCode.js';
import { startScanner } from './ui/qrScanner.js';
import { confirmDeleteContact } from './ui/sharingConfirms.js';
import { createToast } from './ui/toaster.js';
import { checkNumber, contactCode, readCode } from './util/codes.js';
import { dateToTimestamp, formatDateISO, isOnChart, timestampToDate } from './util/dates.js';
import { dateName, entryDateName, entryMomentName, isSameUnit, stepDate } from './util/entryDates.js';
import { formatTypedNumber, parseTypedNumber } from './util/format.js';
import { lifeHashPicture } from './util/lifehash.js';
import { phoneUrl } from './util/pages.js';
import { getSiloCount, siloDisplayName } from './util/silos.js';
import { APP_NAME } from './config.js';
import { eventBus, EVENTS } from './eventBus.js';
import { giveAccounts, hasNoAccountYet, redeemAccountLink, takeAccounts } from '../Server/accountLink.js';
import { acceptContactRequests, addByCode, contactRequestsOf, declineContactRequests } from '../Server/contactRequests.js';
import { contactsOf, labelContact, shortKey, shownName } from '../Server/contacts.js';
import { chartHolder, countUnsent, readHeld } from '../Server/groupStore.js';
import {
    getActiveIdentity, getIdentityKeyMaterial, getPrimaryIdentity, getSubIdentities, identityKeysFromPayload, initServerSync, isSyncEnabled, resetSync, setActiveIdentity, UNNAMED
} from '../Server/init.js';
import { getStatusText, isOnline } from '../Server/onlineStatus.js';
import { askToUseServer } from './ui/serverDialog.js';
import { flush, identityHolding, refreshAll, startSyncWatch } from '../Server/syncClient.js';

const PICTURES_KEY = 'scc_phone_pictures';
const ROWS_AT_FIRST = 50;
const ROWS_MORE = 200;
const NEWS_DELAY_MS = 200;
const SENDING_IS_LATE_MS = 4000;
const LOOK_AGAIN_MS = 1500;
const REFRESH_AFTER_MS = 30000;
const SECOND_TAP_MS = 400;
const OTHER_CODE = { contact: 'This isn\'t a contact code.', device: 'This isn\'t the code on your computer.', account: 'This isn\'t the code on your computer.' };
const ERROR_BORDER = '#dc2626';
const GROUPED_BY_SPACES = /^[0-9]{1,3}(?:[ \u00a0\u2009\u202f'\u2019][0-9]{3})+(?![0-9 ])/;
const SHOWN_TEXT_LENGTH = 40;
const INFO_MS = 4000;
const LONG_INFO_MS = 10000;

const root = document.getElementById('phone');
const installRow = document.getElementById('phone-install');
const chatBox = document.getElementById('phone-chat');
let chat = null;
let picture = null;

/** `sub` is the screen opened over `tab`, with what it needs. The back button closes it. */
const state = {
    account: null, accounts: [], charts: [], contacts: [], requests: [], showsRequests: false, codeLink: '', code: '', status: '', added: '', search: '', waiting: 0, arriving: true, isNewHere: false,
    tab: 'charts', sub: null, pictures: localStorage.getItem(PICTURES_KEY) === 'true',
    appName: APP_NAME, icon: '/static/SCC/icons/icon-192.png',
    needsHomeScreen: /iPhone|iPod/.test(navigator.userAgent) && navigator.standalone !== true,
};
let camera = null;
let drawn = '';
const scrolls = new Map();

const screen = () => state.sub?.screen ?? (state.account ? state.tab : 'start');

function draw() {
    const name = screen();
    drawn = screenHtml(name, state);
    root.innerHTML = drawn;
    installRow.hidden = state.needsHomeScreen;
    root.querySelector('[data-home-screen]')?.append(installRow);
    placeChat(name === 'chat');
    root.classList.toggle('max-w-md', name !== 'look');
    root.classList.toggle('px-[env(safe-area-inset-left)]', name === 'look');
    picture = name === 'look' ? startPictureZoom(root.querySelector('[data-picture]'), root.querySelector('[data-picture] img')) : null;
    if (picture) showPicture();
    const list = root.querySelector('[data-scroll]');
    if (list) list.scrollTop = scrolls.get(name) ?? 0;
    const search = root.querySelector('[data-search]');
    if (search) applySearch(search.value);
    if (name === 'charts' && state.pictures) watchPictures();
    if (name === 'enter') showWhetherComplete();
    if (name === 'scan') openCamera();
}

/** The chat stays one element with the same chat code as the computer's; only where it is shown changes. @param {boolean} isOpen */
function placeChat(isOpen) {
    const wasOpen = !chatBox.classList.contains('hidden');
    chatBox.classList.toggle('hidden', !isOpen);
    if (isOpen) root.querySelector('[data-chat]').append(chatBox);
    else document.body.append(chatBox);
    if (isOpen === wasOpen) return;
    chat?.openChanged();
    if (!isOpen) flushPendingSave().then(showNewsSoon, err => console.error('[Phone] Could not save the chat:', err));
}

/** Open the chat or the picture of the chart whose screen is open, loaded as on the computer. @param {'chat'|'look'} name */
async function openLoaded(name) {
    const form = state.sub;
    const chart = await loadChart(form.chartId);
    if (state.sub !== form) return;
    if (!chart) {
        say('This chart is gone.', 'refusal');
        return;
    }
    keepTyped(form);
    openSub({ screen: name, chartId: form.chartId, name: form.name, parent: form }, { over: true });
}

/** @param {object} form whose screen is about to be covered */
function keepTyped(form) {
    form.typed = Object.fromEntries(fields('[data-count]').map(input => [input.dataset.count, input.value]));
    for (const input of fields('[data-time]')) form[input.dataset.time] = input.value;
}

/** Draw the chart in `chartState` as a picture. */
async function showPicture() {
    const shown = picture;
    try {
        await document.fonts.ready;
        if (picture !== shown) return;
        await shown.show(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderChartSvg(chartState, { whole: true, toLatest: true }))}`);
    } catch (err) {
        console.error('[Phone] Could not draw the chart:', err);
        if (picture === shown) say('This chart can\'t be shown.', 'error');
    }
}

/** @param {string} chartId @returns {boolean} whether its chat or its picture is open */
const showsLoaded = chartId => ['chat', 'look'].includes(screen()) && state.sub.chartId === chartId;

/** @param {{chartId: string, replaced?: boolean}} update */
async function followChart({ chartId, replaced }) {
    if (!showsLoaded(chartId) || chartState.id !== chartId) return;
    const isHere = await followStored(chartId, replaced);
    if (!showsLoaded(chartId)) return;
    if (isHere) {
        if (picture) await showPicture();
        return;
    }
    say('This chart is gone.', 'refusal');
    closeSub();
}

function keepScroll() {
    const list = root.querySelector('[data-scroll]');
    if (list) scrolls.set(screen(), list.scrollTop);
}

/** @param {object} sub @param {{over?: boolean}} [options] `over` opens it over the one open now, which Back goes back to */
function openSub(sub, { over = false } = {}) {
    keepScroll();
    closeCamera();
    if (state.sub && !over) history.replaceState({ sub: true }, '');
    else history.pushState({ sub: true }, '');
    scrolls.delete(sub.screen);
    state.sub = sub;
    draw();
}

function leaveSub() {
    closeCamera();
    state.sub = state.sub?.parent ?? null;
    draw();
}

const closeSub = () => { if (state.sub) history.back(); };

/** @param {string} message @param {'refusal'|'error'|'info'} type @param {HTMLElement} [anchor] */
const say = (message, type, anchor = root.querySelector('[data-top-bar]'), duration = INFO_MS) => createToast({ message, type, anchor, position: 'top-left', ...(type === 'info' ? { duration } : {}) });

/** @param {object} identity the one in use */
async function loadAccounts(identity) {
    const shown = async ({ nostrPublicKey, userId, displayName }) => ({ key: nostrPublicKey, userId, name: displayName || UNNAMED, picture: await lifeHashPicture(nostrPublicKey) });
    state.accounts = await Promise.all([await getPrimaryIdentity(), ...await getSubIdentities()].filter(Boolean).map(shown));
    state.account = state.accounts.find(({ userId }) => userId === identity.userId);
    state.codeLink = contactCode(state.account.key, state.account.name === UNNAMED ? '' : state.account.name);
    state.code = qrSvg(state.codeLink);
    state.status = getStatusText().text;
}

/** @param {object} identity */
async function loadCharts(identity) {
    const now = new Date();
    const items = (await listCharts(identity)).filter(chart => chart.acceptingEdits && !chart.ended);
    state.charts = items.map(chart => ({
        id: chart.id, name: chart.chartName || 'Unnamed', searchText: [chart.chartName, ...chart.tags].join(' ').toLowerCase(),
        lastEntry: chart.lastEntry ? entryDateName(chart, chart.lastEntry, now) : 'No entries yet',
        isCurrent: !!chart.lastEntry && isSameUnit(chart, new Date(chart.lastEntry * 1000), now),
        note: chart.stopped ? 'Not syncing' : chart.owned ? '' : chart.throughTeam || chart.ownerName, newMessages: chart.newMessages,
    }));
}

/** @param {object} identity */
async function loadContacts(identity) {
    state.contacts = await Promise.all([...(await contactsOf(identity)).values()]
        .map(async contact => ({ key: contact.npub, name: shownName(contact), picture: await lifeHashPicture(contact.npub) })));
    state.requests = await Promise.all((await contactRequestsOf(identity))
        .map(async ({ npub, name }) => ({ key: npub, name: name || shortKey(npub), picture: await lifeHashPicture(npub) })));
}

/** @param {object} identity */
const loadAll = identity => Promise.all([loadAccounts(identity), loadCharts(identity), loadContacts(identity)]);

let newsTimer = null;

/** Sync reports each chart it touches; the screen is drawn once they stop coming. */
function showNewsSoon() {
    clearTimeout(newsTimer);
    newsTimer = setTimeout(() => showNews().catch(err => console.error('[Phone] Could not show what arrived:', err)), NEWS_DELAY_MS);
}

async function showNews() {
    if (!state.account) return;
    await loadAll(getActiveIdentity());
    const name = screen();
    if (name === 'enter') {
        if (!await loadEntries(state.sub)) return;
        drawEntries();
        const dot = root.querySelector('[data-chat-dot]');
        if (dot) dot.hidden = !(state.charts.find(chart => chart.id === state.sub.chartId)?.newMessages > 0);
    }
    if (!['charts', 'contacts', 'accounts'].includes(name) || root.querySelector('input:focus')) {
        drawTopBar();
    } else if (screenHtml(name, state) !== drawn) {
        keepScroll();
        draw();
    }
}

let syncing = null;
let lastSync = 0;

/** Every account, not only the one in use: the phone has a full copy. */
function syncAll() {
    syncing ??= (async () => {
        lastSync = Date.now();
        const active = getActiveIdentity();
        startSyncWatch(active);
        for (const { userId } of [...state.accounts].sort((a, b) => Number(b.userId === active.userId) - Number(a.userId === active.userId))) {
            const isDone = await refreshAll(userId === active.userId ? active : await getIdentityKeyMaterial(userId)).then(() => true, (err) => {
                console.warn('[Phone] Will sync later:', err);
                return false;
            });
            if (userId === getActiveIdentity().userId) state.arriving = !isDone;
            showNewsSoon();
        }
    })().finally(() => {
        syncing = null;
        showNewsSoon();
        showWaiting();
    });
    return syncing;
}

/** After a change of accounts, which a sync that is already running doesn't know. */
async function syncAfresh() {
    await syncing?.catch(() => {});
    return syncAll();
}

/** @param {object} record of the chart that changed @param {object} identity the one in use */
async function send(record, identity) {
    showWaiting();
    try {
        const sender = await identityHolding(record, identity);
        if (sender) await flush(sender);
    } catch (err) {
        console.warn('[Phone] Will be sent later:', err);
    }
    showWaiting();
}

let waitingTimer = null;
let waitingSince = 0;

/** Say how much hasn't been sent, but not while it is only on its way. */
async function showWaiting() {
    clearTimeout(waitingTimer);
    const waiting = isSyncEnabled() ? await countUnsent() : 0;
    waitingSince = waiting ? waitingSince || Date.now() : 0;
    const isLate = state.waiting > 0 || !isOnline() || !navigator.onLine || Date.now() - waitingSince >= SENDING_IS_LATE_MS;
    if (waiting) waitingTimer = setTimeout(showWaiting, LOOK_AGAIN_MS);
    const shown = waiting && isLate ? waiting : 0;
    if (shown === state.waiting) return;
    state.waiting = shown;
    drawTopBar();
}

function drawTopBar() {
    const bar = root.querySelector('[data-top-bar]');
    if (bar) bar.outerHTML = topBar(state);
}

let pictureObserver = null;

/** Draw the pictures of the charts in view only: each takes a phone a moment. */
function watchPictures() {
    pictureObserver?.disconnect();
    const inView = new Set();
    let timer = null;
    pictureObserver = new IntersectionObserver((changes) => {
        for (const { target, isIntersecting } of changes) inView[isIntersecting ? 'add' : 'delete'](target);
        clearTimeout(timer);
        timer = setTimeout(() => loadThumbnails([...inView].filter(img => img.isConnected)), 100);
    }, { root: root.querySelector('[data-scroll]'), rootMargin: '200px' });
    for (const img of root.querySelectorAll('.chart-thumb')) pictureObserver.observe(img);
}

/** @param {string} text */
function applySearch(text) {
    state.search = text;
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    for (const row of root.querySelectorAll('[data-name]')) row.style.display = words.every(word => row.dataset.name.includes(word)) ? '' : 'none';
}

/** iOS opens its keypad only while a press is being handled, so something takes the focus until the chart has been read. */
function openKeypad() {
    const holder = document.createElement('input');
    holder.inputMode = 'decimal';
    holder.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px;border:0;padding:0';
    document.body.append(holder);
    holder.focus({ preventScroll: true });
    return holder;
}

/** @param {number|null} minutes @returns {{minutes: string, seconds: string}} */
function timeParts(minutes) {
    if (!(minutes > 0)) return { minutes: '', seconds: '' };
    const seconds = Math.round(minutes * 60000) / 1000;
    const rest = Math.round(seconds % 60 * 1000) / 1000;
    return { minutes: seconds >= 60 ? String(Math.floor(seconds / 60)) : '', seconds: rest ? formatTypedNumber(rest) : '' };
}

/** @param {string} chartId */
async function openChart(chartId) {
    const holder = openKeypad();
    try {
        const { content } = await readHeld(chartHolder(chartId));
        if (!content || isFromProtocol7(content)) {
            say(content ? 'This chart is still being moved to the new sync. Try again in a minute.' : 'This chart is gone.', 'refusal');
            return;
        }
        const chart = await chartFromRecord(content);
        const entries = entriesOf(content);
        const silos = Array.from({ length: getSiloCount(chart) }, (_, id) => ({ id, name: siloDisplayName(chart, id) }));
        const today = new Date();
        openSub({
            screen: 'enter', chartId, name: chart.chartName || 'Unnamed', shared: !!chart.shared, dated: { chartType: chart.chartType, binDay: chart.binDay },
            counts: getCountSeriesIds(chart).map(id => ({ id, name: getSeriesName(chart, id) })), typed: {}, timed: !!chart.minuteChart,
            ...timeParts(chart.minuteChart ? entries[0]?.timing : null), silos, siloId: silos[entries[0]?.siloId]?.id ?? 0,
            removed: new Map(), newKey: null, limit: ROWS_AT_FIRST, ...dateParts(chart, today), ...rowsOf(chart, entries, { limit: ROWS_AT_FIRST }),
        });
        root.querySelector('[data-count]')?.focus({ preventScroll: true });
    } finally {
        holder.remove();
    }
}

/** @param {object} dated @param {Date} day */
const dateParts = (dated, day) => ({ day, date: dateName(dated, day), dateValue: formatDateISO(day), today: formatDateISO(new Date()), isCurrent: isSameUnit(dated, day, new Date()) });

/**
 * @param {{minuteChart: boolean, chartType: string, binDay: number}} chart
 * @param {import('./series/storedEntries.js').Entry[]} entries
 * @param {{limit: number, removed?: Map<string, object>, newKey?: string|null}} options `removed` are entries deleted here that can still come back
 */
function rowsOf(chart, entries, { limit, removed = new Map(), newKey = null }) {
    const names = getCountSeriesIds(chart).map(id => [id, getSeriesName(chart, id)]);
    const all = [...entries.filter(({ key }) => !removed.has(key)), ...removed.values()].sort(newestFirst);
    return {
        entries, hasMore: all.length > limit,
        rows: all.slice(0, limit).map((entry) => {
            const time = timeParts(chart.minuteChart ? entry.timing : null);
            const values = names.filter(([id]) => typeof entry.counts[id] === 'number').map(([id, name]) => `${names.length > 1 ? `${name} ` : ''}${formatTypedNumber(entry.counts[id])}`);
            return {
                key: entry.key, period: dateName(chart, timestampToDate(entry.time)), when: entryMomentName(chart, entry.time), isDeleted: removed.has(entry.key), isNew: entry.key === newKey,
                values: [...values, time.minutes && `${time.minutes} min`, time.seconds && `${time.seconds} sec`].filter(Boolean).join(' · ') || 'Empty',
            };
        }),
    };
}

/** @param {object} form @returns {Promise<object|null>} the chart, or null when the chart is gone or no longer open */
async function loadEntries(form) {
    const { content } = await readHeld(chartHolder(form.chartId));
    if (state.sub !== form) return null;
    if (!content) {
        say('This chart is gone.', 'refusal');
        closeSub();
        return null;
    }
    const chart = await chartFromRecord(content);
    Object.assign(form, rowsOf(chart, entriesOf(content), form));
    return chart;
}

function drawEntries() {
    root.querySelector('[data-entries]').innerHTML = entryRows(state.sub);
}

const fields = selector => [...root.querySelectorAll(selector)];

function showWhetherComplete() {
    const button = root.querySelector('[data-act="save"]');
    if (button) button.disabled = !fields('[data-count]').some(input => input.value.trim()) || (state.sub.timed && !fields('[data-time]').some(input => input.value.trim()));
}

/** @param {HTMLInputElement[]} inputs @param {string} message */
function flag(inputs, message) {
    for (const input of inputs) input.style.borderColor = ERROR_BORDER;
    inputs[0].focus();
    say(message, 'refusal', inputs[0]);
}

/** @param {Date} day */
function showDate(day) {
    const form = state.sub;
    Object.assign(form, dateParts(form.dated, day));
    root.querySelector('[data-date-name]').textContent = form.date;
    root.querySelector('[data-change="date"]').value = form.dateValue;
    root.querySelector('[data-act="later"]').disabled = form.isCurrent;
}

/** The present moment for the current day or week; for an earlier one its first day, at the time of day it is now, as on the computer. */
function entryTime({ dated, day }) {
    const time = new Date();
    if (!isSameUnit(dated, day, time)) time.setFullYear(day.getFullYear(), day.getMonth(), day.getDate());
    return dateToTimestamp(time);
}

async function save() {
    const form = state.sub;
    const identity = getActiveIdentity();
    const [countInputs, timeInputs] = [fields('[data-count]'), fields('[data-time]')];
    const unreadable = [...countInputs, ...timeInputs].find(input => Number.isNaN(parseTypedNumber(input.value)));
    if (unreadable) {
        flag([unreadable], `Can't read "${unreadable.value}" as a number.`);
        return;
    }
    const counts = Object.fromEntries(countInputs.map(input => [input.dataset.count, parseTypedNumber(input.value)]).filter(([, value]) => value !== null));
    if (!Object.keys(counts).length) return;
    const [minutes, seconds] = timeInputs.map(input => parseTypedNumber(input.value) ?? 0);
    const timing = form.timed ? minutes + seconds / 60 : 1;
    if (!(timing > 0)) {
        flag(timeInputs, 'The timing has to be longer than 0.');
        return;
    }

    document.activeElement?.blur();
    const entry = { time: entryTime(form), siloId: form.siloId, timing, counts };
    const added = await addEntry(form.chartId, entry);
    if (added) send(added.record, identity);
    Object.assign(form, { typed: {}, newKey: added?.key });
    for (const input of countInputs) input.value = '';
    showWhetherComplete();
    // The chart is now the first in the list.
    scrolls.delete('charts');
    await loadCharts(identity);
    const chart = await loadEntries(form);
    if (!chart) return;
    drawEntries();
    showDate(form.day);
    root.querySelector('[data-scroll]').scrollTop = 0;
    if (added && !isOnChart(chart, entry.time, entry.siloId)) {
        say('Saved, but this date is outside the chart, so it isn\'t shown there. To see it, change Start Date on a computer.', 'info', undefined, LONG_INFO_MS);
    }
}

/** @param {string} key @param {(form: object) => Promise<{record: object}|null>} change */
async function changeEntry(key, change) {
    const form = state.sub;
    // Delete and Undo take each other's place, so a double tap would press both.
    if (form.changing === key) return;
    form.changing = key;
    const identity = getActiveIdentity();
    try {
        const changed = await change(form);
        if (changed) send(changed.record, identity);
        await loadCharts(identity);
        if (await loadEntries(form)) drawEntries();
    } finally {
        setTimeout(() => { if (form.changing === key) form.changing = null; }, SECOND_TAP_MS);
    }
}

/** @param {'contact'|'device'|'account'} expected `account` brings accounts here, `device` may also ask for the ones here */
const openScan = expected => openSub({ screen: 'scan', expected, note: expected === 'contact' ? 'Point at their code' : 'Point at the computer\'s code' });

function openCamera() {
    const sub = state.sub;
    camera = startScanner(root.querySelector('[data-camera]'), text => meetCode(text, sub));
    camera.started.catch((err) => {
        if (state.sub !== sub) return;
        console.warn('[Phone] No camera:', err);
        root.querySelector('[data-scan-note]').textContent = err?.name === 'NotAllowedError' ? 'The camera is blocked. Allow it for this app, or paste the code.' : 'There is no camera here. Paste the code.';
    });
}

function closeCamera() {
    camera?.stop();
    camera = null;
}

/** @param {import('./util/codes.js').Code|null} code @param {'contact'|'device'|'account'} expected @returns {boolean} */
const isWanted = (code, expected) => !!code && (expected === 'contact' ? code.kind === 'contact' : code.kind === 'account' || (code.kind === 'computer' && expected === 'device'));

/** @param {string} text @param {object} sub the scanner or the box it came from */
async function meetCode(text, sub) {
    const code = readCode(text);
    if (!isWanted(code, sub.expected)) {
        // The camera keeps seeing the same code.
        if (text !== sub.refused) say(OTHER_CODE[sub.expected], 'refusal');
        if (sub.screen === 'scan') sub.refused = text;
        return;
    }
    closeCamera();
    if (code.kind === 'contact') await meetContact(code, getActiveIdentity());
    else if (code.kind === 'account') await meetAccounts(code);
    else openSub({ screen: 'give', link: { linkId: code.linkId, linkSecret: code.secret }, number: await checkNumber(code.secret) });
}

/** @param {{npub: string, name: string}} code @param {object} identity */
async function meetContact({ npub, name }, identity) {
    if (npub === identity.publicKey) {
        say('This is your own code.', 'refusal');
        closeSub();
        return;
    }
    openSub({ screen: 'add', npub, name, shortKey: shortKey(npub), picture: await lifeHashPicture(npub) });
}

const NO_ACCOUNTS = () => (navigator.onLine ? 'This code was already used or has expired. Make a new one on the computer.' : 'No connection. Scan the code again once you are online.');

async function meetAccounts({ linkId, secret }) {
    if (state.account && !await hasNoAccountYet() && !await askToUseServer('device')) {
        closeSub();
        return;
    }
    let payload;
    try {
        payload = await redeemAccountLink(linkId, secret);
    } catch (err) {
        console.warn('[Phone] No accounts:', err);
        say(NO_ACCOUNTS(), 'error');
        closeSub();
        return;
    }
    const accounts = await Promise.all([payload, ...(payload.others ?? [])].map(async account => ({
        name: account.displayName || UNNAMED, picture: await lifeHashPicture((await identityKeysFromPayload(account)).nostrPublicKey),
    })));
    openSub({ screen: 'you', payload, accounts });
}

async function take() {
    const { payload } = state.sub;
    await takeAccounts(payload);
    resetSync();
    await initServerSync();
    Object.assign(state, { tab: 'charts', arriving: true, isNewHere: true });
    await loadAll(getActiveIdentity());
    closeSub();
    await syncAfresh();
}

async function give() {
    if (!await askToUseServer('device')) return;
    try {
        await giveAccounts(state.sub.link);
    } catch (err) {
        console.warn('[Phone] Nothing was given:', err);
        say('The computer got nothing. Check the connection, make a new code there and try again.', 'error');
        return;
    }
    closeSub();
    say('The computer now gets everything.', 'info');
    await syncAll();
}

async function add() {
    const { npub, name } = state.sub;
    if (!await askToUseServer('contacts')) return;
    const identity = getActiveIdentity();
    const label = root.querySelector('[data-label]')?.value.trim();
    const isAsked = await addByCode({ npub, name, ...(label ? { label } : {}) }, identity);
    await loadContacts(identity);
    Object.assign(state, { tab: 'contacts', search: '', added: `${name || label || shortKey(npub)} is added.${isAsked ? ' They get a request to add you too.' : ''}` });
    scrolls.delete('contacts');
    closeSub();
    showWaiting();
}

/** @param {object} identity */
async function redrawContacts(identity) {
    await loadContacts(identity);
    if (screen() !== 'contacts') return;
    keepScroll();
    draw();
}

async function shareCode() {
    const url = state.codeLink;
    if (navigator.share) {
        await navigator.share({ title: `${state.account.name} on ${APP_NAME}`, url }).catch(() => {});
    } else {
        await navigator.clipboard.writeText(url);
        say('Your code is copied.', 'info');
    }
}

async function pasteCode() {
    const { expected } = state.sub;
    const text = await navigator.clipboard?.readText?.().catch(() => '') ?? '';
    if (isWanted(readCode(text), expected)) await meetCode(text, state.sub);
    else openSub({ screen: 'paste', expected, text: '' });
}

/** @param {HTMLElement} button @param {() => Promise<*>} action */
async function once(button, action) {
    if (button.disabled) return;
    button.disabled = true;
    try {
        await action();
    } finally {
        button.disabled = false;
    }
}

/** @type {Record<string, (value: string, element: HTMLElement) => *>} */
const ACTS = {
    back: closeSub,
    tab(tab) {
        keepScroll();
        Object.assign(state, { tab, added: '', search: '' });
        draw();
    },
    view(view) {
        state.pictures = view === 'pictures';
        localStorage.setItem(PICTURES_KEY, String(state.pictures));
        draw();
    },
    open: (chartId, button) => once(button, () => openChart(chartId)),
    earlier: () => showDate(stepDate(state.sub.dated, state.sub.day, -1)),
    later() {
        const next = stepDate(state.sub.dated, state.sub.day, 1);
        showDate(isSameUnit(state.sub.dated, next, new Date()) ? new Date() : next);
    },
    date(_, { value }) {
        const [year, month, day] = value.split('-').map(Number);
        const picked = year ? new Date(year, month - 1, day) : new Date();
        showDate(isSameUnit(state.sub.dated, picked, new Date()) || picked > new Date() ? new Date() : picked);
    },
    silo: (_, { value }) => { state.sub.siloId = Number(value); },
    save: (_, button) => once(button, save).then(() => { if (screen() === 'enter') showWhetherComplete(); }),
    remove: key => changeEntry(key, async (form) => {
        const entry = form.entries.find(entry => entry.key === key);
        const removed = await removeEntry(form.chartId, key);
        form.removed.set(key, entry);
        return removed;
    }),
    undo: key => changeEntry(key, async (form) => {
        const putBack = await putEntryBack(form.chartId, form.removed.get(key));
        form.removed.delete(key);
        return putBack;
    }),
    async more() {
        state.sub.limit += ROWS_MORE;
        if (await loadEntries(state.sub)) drawEntries();
    },
    chat: (_, button) => once(button, () => openLoaded('chat')),
    look: (_, button) => once(button, () => openLoaded('look')),
    accounts() {
        if (screen() === 'accounts') closeSub();
        else openSub({ screen: 'accounts' });
    },
    async use(key) {
        const { userId } = state.accounts.find(account => account.key === key);
        if (userId !== getActiveIdentity().userId) {
            await setActiveIdentity(userId);
            Object.assign(state, { search: '', added: '', showsRequests: false, arriving: true });
            scrolls.clear();
            await loadAll(getActiveIdentity());
        }
        state.tab = 'charts';
        closeSub();
        syncAfresh();
    },
    scan: openScan,
    paste: pasteCode,
    pasted: (_, button) => once(button, () => meetCode(root.querySelector('[data-code]').value, state.sub)),
    send: shareCode,
    add: (_, button) => once(button, add),
    acceptContact: (key, button) => once(button, async () => {
        if (!await askToUseServer('contacts')) return;
        const identity = getActiveIdentity();
        const [accepted] = await acceptContactRequests([key], identity);
        if (accepted) state.added = `${accepted.name || shortKey(key)} is added.`;
        await redrawContacts(identity);
        showWaiting();
    }),
    declineContacts: (keys, button) => once(button, async () => {
        if (!await askToUseServer('contacts')) return;
        const identity = getActiveIdentity();
        try {
            await declineContactRequests(keys.split(' '), identity);
        } catch (err) {
            console.warn('[Phone] Not declined:', err);
            say(isOnline() ? 'This didn\'t work. Try again later.' : 'No connection. Nothing was changed.', 'refusal');
            return;
        }
        await redrawContacts(identity);
    }),
    showRequests() {
        state.showsRequests = true;
        draw();
    },
    contact: key => openSub({ screen: 'contact', ...state.contacts.find(contact => contact.key === key) }),
    async rename() {
        const identity = getActiveIdentity();
        await labelContact(state.sub.key, root.querySelector('[data-label]').value, identity);
        await loadContacts(identity);
        closeSub();
    },
    async forget(_, button) {
        const identity = getActiveIdentity();
        const contact = state.sub;
        if (!await confirmDeleteContact(contact.key, contact.name, button, identity)) return;
        await loadContacts(identity);
        if (state.sub === contact) closeSub();
        else if (screen() === 'contacts') draw();
    },
    take: (_, button) => once(button, take),
    give: (_, button) => once(button, give),
};

/** Keep to what the on-screen keyboard leaves free, so that Save stays in reach. */
function fitToKeyboard() {
    const { visualViewport: view } = window;
    const fit = () => {
        if (view.scale > 1) return;
        root.style.height = `${view.height}px`;
        root.style.top = `${view.offsetTop}px`;
    };
    view?.addEventListener('resize', fit);
    view?.addEventListener('scroll', fit);
    if (view) fit();
}

const PRESSES = Object.fromEntries(Object.entries(ACTS).map(([name, act]) => [name, async (value, element) => {
    try {
        await act(value, element);
    } catch (err) {
        console.error('[Phone]', err);
        say('This didn\'t work. Try again.', 'error');
    }
}]));

function listen() {
    delegate(root, () => PRESSES);
    root.addEventListener('beforeinput', (event) => {
        if (!event.target.matches('[data-count], [data-time]') || !event.cancelable) return;
        const text = (event.data ?? event.dataTransfer?.getData('text/plain') ?? '').trim();
        if (text.length < 2 || !Number.isNaN(parseTypedNumber(text.replace(GROUPED_BY_SPACES, group => group.replace(/[^0-9]/g, ''))))) return;
        event.preventDefault();
        flag([event.target], `Can't read "${text.length > SHOWN_TEXT_LENGTH ? `${text.slice(0, SHOWN_TEXT_LENGTH)}…` : text}" as a number.`);
    });
    root.addEventListener('input', ({ target }) => {
        if (target.matches('[data-search]')) applySearch(target.value);
        if (!target.matches('[data-count], [data-time]')) return;
        const kept = target.value.replace(/[^0-9.,]/g, '');
        if (kept !== target.value) target.value = kept;
        for (const input of target.dataset.time ? fields('[data-time]') : [target]) input.style.borderColor = '';
        showWhetherComplete();
    });
    root.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && event.target.matches('[data-count], [data-time]')) root.querySelector('[data-act="save"]').click();
    });
    window.addEventListener('popstate', leaveSub);
    let following = Promise.resolve();
    eventBus.subscribe(EVENTS.SYNC_CHART_UPDATED, (update) => {
        following = following.then(() => followChart(update)).catch(err => console.error('[Phone] Could not show what arrived in the chart:', err));
    }, true);
    eventBus.subscribe(EVENTS.SYNC_CHART_REMOVED, ({ chartId }) => { if (showsLoaded(chartId)) closeSub(); }, true);
    // The chat's own presses, which the screen's would take for others of the same name.
    chatBox.addEventListener('click', event => event.stopPropagation());
    for (const event of [EVENTS.SYNC_CHART_UPDATED, EVENTS.SYNC_CHART_REMOVED, EVENTS.SYNC_GROUPS_CHANGED, EVENTS.IDENTITY_RENAMED]) eventBus.subscribe(event, showNewsSoon);
    eventBus.subscribe(EVENTS.SYNC_SERVER_RECONNECTED, () => { if (state.account) syncAll(); });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            if (screen() === 'scan') closeSub();
            return;
        }
        // The phone may have slept through midnight with a chart open.
        if (screen() === 'enter' && state.sub.isCurrent) showDate(new Date());
        if (state.account && Date.now() - lastSync > REFRESH_AFTER_MS) {
            syncAll();
            showNewsSoon();
        }
    });
}

/** @returns {import('./util/codes.js').Code|null} */
function codeFromAddress() {
    const from = new URLSearchParams(location.hash.slice(1)).get('from');
    const code = from ? readCode(location.origin + from) : null;
    history.replaceState(null, '', phoneUrl());
    return code;
}

async function start() {
    fitToKeyboard();
    listen();
    const code = codeFromAddress();
    await initStorage();
    await initServerSync();
    chat = startChat({
        list: document.getElementById('phone-chat-list'), form: document.getElementById('phone-chat-form'),
        isOpen: () => screen() === 'chat', messageHtml: chatMessageHtml, empty: NO_MESSAGES,
    });
    const isNew = await hasNoAccountYet();
    if (!isNew) await loadAll(getActiveIdentity());
    draw();
    // The app on an iPhone's home screen gets nothing from Safari, so the code isn't used up here.
    if (code?.kind === 'account' && !(isNew && state.needsHomeScreen)) await meetAccounts(code);
    if (isNew) return;
    if (code?.kind === 'contact') await meetContact(code, getActiveIdentity());
    await syncAll();
}

start().catch((err) => {
    console.error('[Phone] Could not start:', err);
    say('Something went wrong. Close the app and open it again.', 'error');
});
