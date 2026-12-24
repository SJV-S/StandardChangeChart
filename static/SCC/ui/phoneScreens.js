import { escapeHtml } from '../util/dom.js';
import { formatDateTime } from '../util/dates.js';
import { MAX_MESSAGE_LENGTH } from '../storage/messages.js';

// What the phone page shows, drawn from its state. `data-act` names what a press does (phonePage.js).

const SEARCH_FROM = 8;
const REQUESTS_AT_ONCE = 3;

const ICONS = {
    back: 'M15 19l-7-7 7-7',
    later: 'M9 5l7 7-7 7',
    down: 'M19 9l-7 7-7-7',
    check: 'M5 13l4 4L19 7',
    list: 'M4 6h16M4 12h16M4 18h16',
    pictures: 'M4 5h6v6H4zM14 5h6v6h-6zM4 15h6v6H4zM14 15h6v6h-6z',
    charts: 'M4 4v16h16M8 15l3-4 3 2 5-7',
    contacts: 'M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z',
    trash: 'M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16',
    chat: 'M8 10h8M8 14h5M21 12c0 4.4-4 8-9 8a9.9 9.9 0 01-4-.8L3 20l1.3-3.9A7.6 7.6 0 013 12c0-4.4 4-8 9-8s9 3.6 9 8z',
    pencil: 'M15.2 5.2l3.6 3.6M4 20l4.5-1 10.3-10.3a2.5 2.5 0 00-3.5-3.5L5 15.5 4 20z',
    waiting: 'M7 18h10a4 4 0 00.9-7.9A6 6 0 006.3 9.2 4.5 4.5 0 007 18zM4 4l16 16',
};
/** @param {keyof ICONS} name @param {string} [size] @returns {string} */
const icon = (name, size = 'w-6 h-6') => `<svg class="${size} shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" d="${ICONS[name]}"/></svg>`;

const BUTTON = 'flex items-center justify-center w-full h-14 px-3 rounded-lg text-[19px] leading-6 disabled:opacity-40';
const KINDS = {
    primary: `${BUTTON} bg-brand text-white font-bold active:bg-brand-hover`,
    secondary: `${BUTTON} border border-gray-300 bg-white text-gray-700 font-semibold active:bg-gray-100`,
    danger: `${BUTTON} border border-gray-300 bg-white text-red-600 font-semibold active:bg-red-50`,
};
const FIELD = 'w-full border border-gray-400 rounded-md bg-white text-gray-700 select-text focus:outline-none focus:border-brand focus:ring-2 focus:ring-brand/20';
const HEADING = 'm-0 text-lg leading-6 font-semibold';
const LABEL = 'block text-base leading-[22px] font-semibold mb-1.5';
const SCROLLS = 'flex-1 min-h-0 overflow-y-auto overscroll-contain';
const ROUND = 'rounded-full shrink-0 bg-gray-100 [image-rendering:pixelated]';

/** @param {string} label @param {string} act @param {{kind?: keyof KINDS, value?: string, off?: boolean}} [options] @returns {string} */
const button = (label, act, { kind = 'secondary', value = '', off = false } = {}) => `<button type="button" class="${KINDS[kind]}" data-act="${act}" data-value="${escapeHtml(value)}"${off ? ' disabled' : ''}>${escapeHtml(label)}</button>`;

const NEW_DOT = '<span class="shrink-0 w-2.5 h-2.5 rounded-full bg-amber-500" role="img" aria-label="New messages"></span>';

/** @param {string} title @param {string} [end] what goes on the right @returns {string} */
const titleRow = (title, end = '') => `<div class="shrink-0 flex items-center gap-1 h-14 pl-2 ${end ? 'pr-2' : 'pr-5'}">
    <button type="button" data-act="back" aria-label="Back" class="flex items-center justify-center w-11 h-11 shrink-0 rounded-md active:bg-gray-100">${icon('back')}</button>
    <h1 class="m-0 min-w-0 truncate text-xl leading-7 font-semibold">${escapeHtml(title)}</h1>${end}</div>`;

/** @param {object} state @returns {string} whose phone this is, on every screen */
export const topBar = ({ account, waiting }) => `<button type="button" data-act="accounts" data-top-bar class="shrink-0 flex items-center gap-3 w-full px-5 pb-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] border-b border-gray-200 bg-white text-left">
    <img src="${account.picture}" alt="Your LifeHash" class="w-12 h-12 ${ROUND}">
    <span class="min-w-0"><span class="flex items-center gap-2"><span class="min-w-0 truncate text-xl leading-7 font-semibold">${escapeHtml(account.name)}</span><span class="text-gray-500">${icon('down', 'w-5 h-5')}</span></span>
        ${waiting ? `<span class="flex items-center gap-1.5 -mt-0.5 text-sm leading-5 text-gray-500">${icon('waiting', 'w-4 h-4')}${waiting} waiting to send</span>` : ''}</span></button>`;

/** @param {'charts'|'contacts'} open @param {number} requests from people who added this user @returns {string} */
const tabBar = (open, requests) => `<nav class="shrink-0 grid grid-cols-2 border-t border-gray-200 bg-white pb-[max(env(safe-area-inset-bottom),0.5rem)]">${[['charts', 'Charts'], ['contacts', 'Contacts']].map(([tab, label]) => `
    <button type="button" data-act="tab" data-value="${tab}"${tab === open ? ' aria-current="page"' : ''} class="flex flex-col items-center justify-center gap-0.5 h-[60px] text-sm font-semibold ${tab === open ? 'text-brand-hover' : 'text-gray-500'}">${tab === 'contacts' && requests ? `<span class="relative">${icon(tab)}<span aria-label="${requests} waiting" class="absolute -top-1 left-4 min-w-[1.25rem] h-5 px-1 rounded-full bg-brand text-white text-xs leading-5 text-center">${requests}</span></span>` : icon(tab)}${label}</button>`).join('')}</nav>`;

/** @param {number} count @param {string} value @returns {string} */
const searchBox = (count, value) => (count >= SEARCH_FROM ? `<div class="shrink-0 px-5 pb-2"><input type="search" data-search value="${escapeHtml(value)}" placeholder="Search" aria-label="Search" autocomplete="off" class="${FIELD} h-12 px-4 text-lg"></div>` : '');

/** @param {string} text @returns {string} */
const emptyNote = text => `<p class="m-0 px-8 py-16 text-center text-lg leading-7 text-gray-500">${escapeHtml(text)}</p>`;

/** @param {{lastEntry: string, isCurrent: boolean}} chart @returns {string} */
const lastEntryHtml = ({ lastEntry, isCurrent }) => `<span class="block truncate leading-5 ${isCurrent ? 'text-brand-hover font-semibold' : 'text-gray-500'}">${escapeHtml(lastEntry)}</span>`;

const chartRow = chart => `<button type="button" data-act="open" data-value="${escapeHtml(chart.id)}" data-name="${escapeHtml(chart.searchText)}" class="flex items-center gap-3 w-full min-h-[76px] text-left border-b border-gray-100 active:bg-gray-50">
    <span class="flex-1 min-w-0"><span class="flex items-center gap-2"><span class="min-w-0 truncate text-lg leading-6 font-semibold">${escapeHtml(chart.name)}</span>${chart.newMessages ? NEW_DOT : ''}</span><span class="block mt-0.5 text-[15px]">${lastEntryHtml(chart)}</span></span>
    ${chart.note ? `<span class="max-w-[40%] truncate text-[15px] text-gray-500">${escapeHtml(chart.note)}</span>` : ''}</button>`;

const chartTile = chart => `<button type="button" data-act="open" data-value="${escapeHtml(chart.id)}" data-name="${escapeHtml(chart.searchText)}" class="min-w-0 overflow-hidden rounded-lg border border-gray-200 bg-white text-left active:border-brand">
    <span class="block h-[104px] p-1 bg-gray-50 border-b border-gray-100"><img class="chart-thumb invisible block w-full h-full object-contain" data-id="${escapeHtml(chart.id)}" alt=""></span>
    <span class="block px-2.5 pt-2 pb-2.5"><span class="flex items-center gap-1.5"><span class="min-w-0 truncate text-base leading-[22px] font-semibold">${escapeHtml(chart.name)}</span>${chart.newMessages ? NEW_DOT : ''}</span><span class="block text-sm">${lastEntryHtml(chart)}</span></span></button>`;

function chartsScreen(state) {
    const view = (pictures, name, label) => `<button type="button" data-act="view" data-value="${pictures ? 'pictures' : 'list'}" aria-label="${label}" aria-pressed="${state.pictures === pictures}" class="flex items-center justify-center w-12 h-11 rounded-md text-gray-500 aria-pressed:bg-white aria-pressed:text-gray-700 aria-pressed:shadow-sm">${icon(name, 'w-5 h-5')}</button>`;
    const list = state.pictures
        ? `<div class="grid grid-cols-2 gap-3 px-5 pt-0.5 pb-5">${state.charts.map(chartTile).join('')}</div>`
        : `<div class="px-5">${state.charts.map(chartRow).join('')}</div>`;
    return `<div class="shrink-0 flex items-center justify-between gap-3 px-5 pt-3.5 pb-2.5"><h1 class="m-0 text-2xl leading-8 font-semibold">Charts</h1>
        <div class="flex gap-0.5 p-0.5 rounded-lg bg-gray-100">${view(false, 'list', 'Show as a list')}${view(true, 'pictures', 'Show as pictures')}</div></div>
        ${searchBox(state.charts.length, state.search)}
        <main class="${SCROLLS}" data-scroll>${state.charts.length ? list : emptyNote(state.arriving ? 'Your charts are on their way.' : 'No charts yet. Make one on the computer.')}</main>
        ${state.isNewHere ? '<div data-home-screen class="shrink-0 px-5 [&_button]:mb-4"></div>' : ''}${tabBar('charts', state.requests.length)}`;
}

const countField = ({ id, name }, value) => `<label class="min-w-0"><span class="${LABEL} truncate">${escapeHtml(name)}</span>
    <input data-count="${escapeHtml(id)}" value="${escapeHtml(value ?? '')}" type="text" inputmode="decimal" autocomplete="off" placeholder="Number" class="${FIELD} h-16 px-4 text-[30px] leading-9 font-semibold placeholder:text-xl placeholder:font-normal placeholder:text-gray-400"></label>`;

const timeField = (part, unit, value) => `<span class="relative block"><input data-time="${part}" value="${escapeHtml(value)}" type="text" inputmode="decimal" autocomplete="off" aria-label="${unit === 'min' ? 'Minutes' : 'Seconds'}" class="${FIELD} h-[52px] pl-4 pr-14 text-xl">
    <span class="absolute right-4 inset-y-0 flex items-center text-base text-gray-500 pointer-events-none">${unit}</span></span>`;

const stepButton = (act, name, label, off) => `<button type="button" data-act="${act}" aria-label="${label}"${off ? ' disabled' : ''} class="flex items-center justify-center w-[52px] h-[52px] shrink-0 rounded-md border border-gray-300 bg-white active:bg-gray-100 disabled:opacity-40">${icon(name)}</button>`;

/** The date of the entry: pressing it opens the phone's own date picker. @param {object} form @returns {string} */
const dateField = ({ date, dateValue, today, isCurrent }) => `${stepButton('earlier', 'back', 'Earlier', false)}
    <label class="relative flex-1 min-w-0 flex items-center justify-center h-[52px] px-2 rounded-md border border-gray-400 bg-white text-lg font-semibold focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20"><span class="truncate" data-date-name>${escapeHtml(date)}</span>
        <input type="date" data-change="date" value="${dateValue}" max="${today}" aria-label="Date" class="absolute inset-0 w-full h-full opacity-0 text-base"></label>
    ${stepButton('later', 'later', 'Later', isCurrent)}`;

const entryRow = entry => (entry.isDeleted
    ? `<div class="flex items-center justify-between gap-3 min-h-[60px] pl-5 pr-3 border-b border-gray-100"><span class="text-[17px] text-gray-500">Deleted</span>
        <button type="button" data-act="undo" data-value="${escapeHtml(entry.key)}" class="h-12 px-3 rounded-md text-[17px] font-bold text-brand-hover active:bg-brand-light">Undo</button></div>`
    : `<div class="flex items-center gap-3 min-h-[60px] py-1.5 pl-5 pr-3 border-b border-gray-100 ${entry.isNew ? 'bg-brand-light' : ''}"><span class="flex-1 min-w-0 text-lg leading-6 font-semibold break-words">${escapeHtml(entry.values)}</span>
        <span class="shrink-0 text-[15px] leading-5 text-gray-500">${escapeHtml(entry.when)}</span>
        <button type="button" data-act="remove" data-value="${escapeHtml(entry.key)}" aria-label="Delete this entry" class="flex items-center justify-center w-12 h-12 shrink-0 rounded-md text-gray-500 active:bg-gray-100">${icon('trash')}</button></div>`);

/** @param {object} form @returns {string} */
export const entryRows = ({ rows, hasMore }) => `<h2 class="${HEADING} px-5 pt-5">Entries so far</h2>${rows.length ? '' : '<p class="m-0 px-5 py-3 text-base text-gray-500">None yet.</p>'}`
    + rows.map((entry, i) => (entry.period === rows[i - 1]?.period ? '' : `<h3 class="m-0 px-5 pt-4 pb-1 text-[15px] leading-5 font-semibold text-gray-500">${escapeHtml(entry.period)}</h3>`) + entryRow(entry)).join('') + (hasMore ? `<div class="p-5">${button('Earlier entries', 'more')}</div>` : '');

const TITLE_BUTTON = 'flex items-center gap-1.5 h-11 px-2 shrink-0 rounded-md text-[17px] font-semibold text-gray-700 active:bg-gray-100';

const viewButton = `<button type="button" data-act="look" aria-label="View chart" class="${TITLE_BUTTON}">${icon('charts')}View</button>`;

/** @param {object} form @param {object[]} charts @returns {string} the way to the chat of a shared chart */
function chatButton({ chartId, shared }, charts) {
    if (!shared) return '';
    const isNew = charts.find(chart => chart.id === chartId)?.newMessages > 0;
    return `<button type="button" data-act="chat" class="${TITLE_BUTTON}">${icon('chat')}Chat${NEW_DOT.replace('<span ', `<span data-chat-dot${isNew ? '' : ' hidden'} `)}</button>`;
}

function enterScreen({ sub: form, charts }) {
    const silos = form.silos.length < 2 ? '' : `<label><span class="${LABEL}">Silo</span><select data-change="silo" class="select w-full h-[52px] text-lg">${form.silos.map(({ id, name }) => `<option value="${id}"${id === form.siloId ? ' selected' : ''}>${escapeHtml(name)}</option>`).join('')}</select></label>`;
    const timing = !form.timed ? '' : `<div><span class="${LABEL}">Timing</span><div class="grid grid-cols-2 gap-3">${timeField('minutes', 'min', form.minutes)}${timeField('seconds', 'sec', form.seconds)}</div></div>`;
    return `${titleRow(form.name, `<span class="ml-auto flex shrink-0">${viewButton}${chatButton(form, charts)}</span>`)}<main class="${SCROLLS} scroll-pb-24" data-scroll>
        <div class="grid grid-cols-1 gap-4 px-5 pt-1">
            <h2 class="${HEADING}">New entry</h2>
            <div class="flex gap-2">${dateField(form)}</div>${silos}
            <div class="grid gap-3 ${form.counts.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}">${form.counts.map(count => countField(count, form.typed[count.id])).join('')}</div>${timing}
            <div class="sticky bottom-0 -mx-5 px-5 pt-1 pb-5 bg-white">${button('Add entry', 'save', { kind: 'primary', off: true })}</div>
        </div>
        <section aria-label="Entries" class="border-t border-gray-200 pb-[env(safe-area-inset-bottom)]" data-entries>${entryRows(form)}</section></main>`;
}

const personRow = ({ key, name, picture }, act, extra = '') => `<button type="button" data-act="${act}" data-value="${escapeHtml(key)}" data-name="${escapeHtml(name.toLowerCase())}" class="flex items-center gap-3.5 w-full min-h-[64px] text-left text-lg border-b border-gray-100 active:bg-gray-50">
    <img src="${picture}" alt="" class="w-11 h-11 ${ROUND}"><span class="flex-1 min-w-0 truncate">${escapeHtml(name)}</span>${extra}</button>`;

const requestCard = (picture, text, buttons) => `<div class="mx-5 mt-4 p-4 border border-gray-200 rounded-lg"><div class="flex items-center gap-3.5 text-lg leading-6">${picture}<span class="min-w-0 break-words">${text}</span></div>
    <div class="grid grid-cols-2 gap-3 mt-3">${buttons}</div></div>`;

/** @param {{requests: {key: string, name: string, picture: string}[], showsRequests: boolean}} state @returns {string} */
function contactRequests({ requests, showsRequests }) {
    if (requests.length > REQUESTS_AT_ONCE && !showsRequests) {
        return requestCard('', `<b class="font-semibold">${requests.length} people</b> who aren't in your contacts added you`,
            button('Decline all', 'declineContacts', { value: requests.map(({ key }) => key).join(' ') }) + button('Show', 'showRequests', { kind: 'primary' }));
    }
    return requests.map(({ key, name, picture }) => requestCard(`<img src="${picture}" alt="" class="w-11 h-11 ${ROUND}">`, `<b class="font-semibold">${escapeHtml(name)}</b> added you as a contact<span class="block text-base text-gray-500">Not in your contacts</span>`,
        button('Decline', 'declineContacts', { value: key }) + button('Accept', 'acceptContact', { kind: 'primary', value: key }))).join('');
}

function contactsScreen(state) {
    return `<main class="${SCROLLS}" data-scroll>
        ${state.added ? `<p class="m-0 px-5 py-3 bg-brand-light text-center text-base">${escapeHtml(state.added)}</p>` : ''}
        ${contactRequests(state)}
        <h1 class="${HEADING} px-5 pt-5 text-center">Your contact code</h1>
        <p class="m-0 mt-1 px-5 text-center text-base text-gray-600">Others scan this to add you as a contact.</p>
        <div class="w-[232px] h-[232px] mx-auto mt-4 mb-[18px]" role="img" aria-label="Your contact code">${state.code}</div>
        <div class="grid grid-cols-2 gap-3 px-5">${button('Share a code', 'send')}${button('Scan a code', 'scan', { kind: 'primary', value: 'contact' })}</div>
        <h2 class="${HEADING} px-5 pt-[22px] pb-1">Contacts</h2>${searchBox(state.contacts.length, state.search)}
        <div class="px-5 pb-5">${state.contacts.map(contact => personRow(contact, 'contact')).join('') || '<p class="m-0 py-3 text-base text-gray-500">Nobody yet. Scan someone\'s code to add them.</p>'}</div></main>${tabBar('contacts', state.requests.length)}`;
}

const accountsScreen = state => `${titleRow('Accounts')}<main class="${SCROLLS} px-5">${state.accounts.map(account => personRow(account, 'use', account.key === state.account.key ? `<span class="text-brand-hover">${icon('check')}</span>` : '')).join('')}</main>
    <div class="shrink-0 px-5 pt-3 pb-[max(env(safe-area-inset-bottom),1.25rem)]">${button('Connect a computer', 'scan', { value: 'device' })}<div data-home-screen></div><p class="m-0 mt-3 text-center text-sm text-gray-500">${escapeHtml(state.status)}</p></div>`;

const scanScreen = ({ sub }) => `<main class="flex-1 min-h-0 relative overflow-hidden bg-gray-800 text-white">
    <video data-camera class="absolute inset-0 w-full h-full object-cover" playsinline muted></video>
    <div class="absolute inset-0 flex flex-col items-center justify-between gap-6 px-5 pt-10 pb-[max(env(safe-area-inset-bottom),1.5rem)]">
        <h1 class="m-0 px-3 py-1 rounded-md bg-gray-900/60 text-center text-xl leading-7 font-semibold" data-scan-note>${escapeHtml(sub.note)}</h1>
        <div class="w-[min(72vw,290px)] aspect-square rounded-2xl border-4 border-white/90"></div>
        <div class="grid grid-cols-2 gap-3 w-full">${button('Paste a code', 'paste')}${button('Cancel', 'back')}</div></div></main>`;

const pasteScreen = ({ sub }) => `${titleRow('Paste a code')}<main class="${SCROLLS} px-5 pt-2"><label><span class="${LABEL}">${sub.expected === 'contact' ? 'Code they sent you' : 'Code from the computer'}</span>
    <input data-code value="${escapeHtml(sub.text)}" autocomplete="off" autocapitalize="off" spellcheck="false" class="${FIELD} h-14 px-4 text-lg"></label><div class="mt-4">${button('Continue', 'pasted', { kind: 'primary' })}</div></main>`;

const question = ({ picture, name, ask, more = '' }, yes, no) => `<main class="${SCROLLS} flex flex-col items-center px-5 pt-12 pb-[max(env(safe-area-inset-bottom),1.5rem)]">
    ${picture ? `<img src="${picture}" alt="" class="w-[200px] h-[200px] ${ROUND}">` : ''}<div class="mt-5 max-w-full text-[28px] leading-9 font-semibold text-center break-words">${escapeHtml(name)}</div>
    <h1 class="m-0 mt-2 text-[19px] leading-7 font-normal text-center text-gray-600">${escapeHtml(ask)}</h1>${more}<div class="w-full mt-auto pt-6 grid gap-3">${yes}${no}</div></main>`;

const addScreen = ({ sub }) => question({
    picture: sub.picture, name: sub.name || sub.shortKey, ask: 'Same picture on their phone?',
    more: sub.name ? '' : `<label class="w-full mt-6"><span class="${LABEL}">Name</span><input data-label autocomplete="off" maxlength="50" class="${FIELD} h-14 px-4 text-xl"></label>`,
}, button('Yes, add', 'add', { kind: 'primary' }), button('Cancel', 'back'));

const contactScreen = ({ sub }) => `${titleRow('Contact')}<main class="${SCROLLS} flex flex-col px-5 pt-3 pb-[max(env(safe-area-inset-bottom),1.5rem)]">
    <img src="${sub.picture}" alt="" class="w-[120px] h-[120px] mx-auto mb-7 ${ROUND}">
    <label><span class="${LABEL}">Name (only you see it)</span><input data-label value="${escapeHtml(sub.name)}" autocomplete="off" maxlength="50" class="${FIELD} h-14 px-4 text-xl"></label>
    <div class="mt-4">${button('Save', 'rename', { kind: 'primary' })}</div><div class="mt-auto pt-6">${button('Delete contact', 'forget', { kind: 'danger' })}</div></main>`;

const giveScreen = ({ sub }) => `<main class="${SCROLLS} flex flex-col items-center px-5 pt-12 pb-[max(env(safe-area-inset-bottom),1.5rem)]">
    <div class="text-[68px] leading-[1.2] font-bold tracking-wide">${sub.number}</div><h1 class="m-0 mt-2 text-2xl leading-8 font-semibold text-center">Same number on the computer?</h1>
    <p class="m-0 mt-2 text-[19px] leading-7 text-center text-gray-600">It gets all your accounts, charts and contacts.</p>
    <div class="w-full mt-auto pt-6 grid gap-3">${button('Yes, copy everything', 'give', { kind: 'primary' })}${button('Cancel', 'back')}</div></main>`;

const startScreen = ({ needsHomeScreen, icon: appIcon, appName }) => `<main class="${SCROLLS} flex flex-col items-center px-5 pt-[calc(env(safe-area-inset-top)+6rem)] pb-5">
    <img src="${appIcon}" alt="" class="w-[104px] h-[104px]"><h1 class="m-0 mt-5 text-[26px] leading-9 font-semibold text-center">${escapeHtml(appName)}</h1>
    ${needsHomeScreen
        ? '<ol class="m-0 mt-auto pl-6 grid gap-2 text-lg leading-7 text-gray-600 list-decimal"><li>Press <b class="font-semibold">Share</b> in Safari.</li><li>Choose <b class="font-semibold">Add to Home Screen</b>.</li><li>Open it from there.</li></ol>'
        : `<p class="m-0 mt-auto mb-4 text-[17px] leading-[26px] text-center text-gray-600">The code is on your computer, in App Settings under Connect phone.</p>${button('Scan the code', 'scan', { kind: 'primary', value: 'account' })}<div data-home-screen class="w-full"></div>`}</main>`;

const youScreen = ({ sub }) => question({
    picture: sub.accounts[0].picture, name: sub.accounts[0].name, ask: 'Is this you?',
    more: sub.accounts.length < 2 ? '' : `<div class="mt-7 max-w-full text-[17px] text-gray-600"><h2 class="m-0 text-base font-semibold">This also connects:</h2>
        ${sub.accounts.slice(1).map(({ name, picture }) => `<div class="mt-3 flex items-center gap-2.5"><img src="${picture}" alt="" class="w-8 h-8 ${ROUND}"><span class="min-w-0 truncate">${escapeHtml(name)}</span></div>`).join('')}</div>`,
}, button('Yes, connect', 'take', { kind: 'primary' }), button('No', 'back'));

/** The chat itself is one element that stays (phonePage.js), so that what is being written survives the screen being drawn again. */
const chatScreen = ({ sub }) => `${titleRow(sub.name)}<div data-chat class="flex-1 min-h-0 flex flex-col"></div>`;

const lookScreen = ({ sub }) => `${titleRow(sub.name)}<main data-picture class="relative flex-1 min-h-0 overflow-hidden touch-none">
    <img alt="${escapeHtml(sub.name)}" class="invisible absolute left-0 top-0 max-w-none origin-top-left pointer-events-none"></main>`;

const MESSAGE_ACTION = 'flex items-center justify-center w-11 h-11 shrink-0 rounded-md text-gray-500 active:bg-gray-100';

/** @type {import('./chatPane.js').MessageHtml} */
export function chatMessageHtml({ id, text, timestamp, edited }, { name, picture, mine, isNew, isEditing }) {
    const action = (act, label, name) => `<button type="button" class="${MESSAGE_ACTION}" data-act="${act}" data-value="${escapeHtml(String(id))}" aria-label="${label} message">${icon(name, 'w-5 h-5')}</button>`;
    const actions = mine && !isEditing ? `<span class="ml-auto -mr-2 flex">${action('edit', 'Edit', 'pencil')}${action('remove', 'Delete', 'trash')}</span>` : '';
    const body = isEditing
        ? `<form class="grid gap-2 mt-2" data-edit>
            <textarea class="${FIELD} block h-28 px-3 py-2 text-[17px] leading-6 resize-none" maxlength="${MAX_MESSAGE_LENGTH}" aria-label="Message"></textarea>
            <div class="text-sm text-gray-500 text-right empty:hidden" role="status" data-left></div>
            <div class="grid grid-cols-2 gap-3">${button('Cancel', 'cancel')}<button type="submit" class="${KINDS.primary}">Save</button></div></form>`
        : `<p class="m-0 mt-1.5 text-[17px] leading-6 whitespace-pre-wrap [overflow-wrap:anywhere] select-text">${escapeHtml(String(text ?? ''))}</p>`;
    return `<div class="py-3 border-b border-gray-100">
        <div class="flex items-center gap-2.5 min-h-11"><img src="${picture}" alt="" class="w-9 h-9 ${ROUND}">
            <div class="flex-1 min-w-0"><div class="flex items-center gap-2"><span class="min-w-0 truncate text-base leading-[22px] font-semibold">${escapeHtml(name)}</span>${isNew ? NEW_DOT : ''}</div>
                <div class="text-sm leading-5 text-gray-500">${formatDateTime(Number(timestamp))}${edited ? ', edited' : ''}</div></div>${actions}
        </div>${body}</div>`;
}

export const NO_MESSAGES = '<p class="m-0 py-12 text-center text-lg leading-7 text-gray-500">No messages yet.</p>';

/** @type {Record<string, (state: object) => string>} */
const SCREENS = {
    charts: chartsScreen, enter: enterScreen, contacts: contactsScreen, contact: contactScreen, accounts: accountsScreen,
    scan: scanScreen, paste: pasteScreen, add: addScreen, give: giveScreen, start: startScreen, you: youScreen, chat: chatScreen, look: lookScreen,
};

/** @param {string} screen @param {object} state @returns {string} */
export const screenHtml = (screen, state) => (state.account && screen !== 'you' ? topBar(state) : '') + SCREENS[screen](state);
