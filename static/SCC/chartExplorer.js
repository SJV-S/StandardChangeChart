import { initStorage, listCharts, listChartIds, deleteChart, deleteCharts, importChart, copyChart } from '/static/SCC/storage/chartStorage.js';
import { pruneThumbnails } from '/static/SCC/storage/thumbnailCache.js';
import { loadThumbnails } from '/static/SCC/ui/chartThumbnails.js';
import {
    labelsOfCharts, changeLabels, moveFoldersIntoLabels, distinctLabels, hasLabel, withLabel, withoutLabel, sameLabel, cleanLabel
} from '/static/SCC/storage/labelStorage.js';
import { icons } from '/static/SCC/ui/icons.js';
import '/static/SCC/debugGlobal.js';

import { refreshAll, renameIdentity, startSyncWatch } from '/static/Server/syncClient.js';
import { moveChart } from '/static/Server/sharing.js';
import { chartHolder, readHeld, recordsOf } from '/static/Server/groupStore.js';
import { readLinkFragment } from '/static/Server/groupFormats.js';
import { isOnline } from '/static/Server/onlineStatus.js';
import { shortKey } from '/static/Server/contacts.js';
import { initServerSync, isSyncEnabled, getUserPreferences, setUserPreference, getDisplayNameCached, getActiveIdentity, getPrimaryIdentity, getSubIdentities, setActiveIdentity, getIdentityKeyMaterial } from '/static/Server/init.js';
import { drawLifeHash } from '/static/SCC/util/lifehash.js';
import { BACKUP_NOT_SAVED, initSettingsModal, performBackupExport } from '/static/SCC/ui/settingsModal.js';
import { initIcons } from '/static/SCC/ui/initIcons.js';
import { createConfirmToast, createToast } from '/static/SCC/ui/toaster.js';
import { initInfoModal } from '/static/SCC/ui/infoModal.js';
import { initHelpModal } from '/static/SCC/ui/helpModal.js';
import { checkForSharedIdentityInvite } from '/static/SCC/ui/sharedIdentityInviteModal.js';
import { readCode } from '/static/SCC/util/codes.js';
import { escapeHtml } from '/static/SCC/util/dom.js';
import { eventBus, EVENTS } from '/static/SCC/eventBus.js';
import { chartUrl, currentJoinLink, homeUrl, setNewChartLabel } from '/static/SCC/util/pages.js';
import { createInbox, openJoinDialog, showNotices } from '/static/SCC/ui/sharingInbox.js';
import { formatDateTime } from '/static/SCC/util/dates.js';
import { openAddContact, messageBadge, openContacts, requestBadge } from '/static/SCC/ui/contactsDialog.js';
import { openShareDialog } from '/static/SCC/ui/shareDialogs.js';
import { dropFromGalleries, sendChangedCopies } from '/static/Server/galleries.js';
import { dropPublicLinks } from '/static/Server/publicLinks.js';
import { sendPublicImages } from '/static/SCC/ui/publicLinkDialog.js';
import { stoppedReason, waitingReason } from '/static/SCC/ui/sharePane.js';
import { askToUseServer, tellServerIsOff } from '/static/SCC/ui/serverDialog.js';
import { plural, ROLE_NAMES } from '/static/SCC/ui/dialog.js';

const titleEl = document.getElementById('explorer-title');
let infoModalChecked = false;

function updateTitle() {
    const name = getDisplayNameCached();
    const title = name ? `${name}'s Charts` : 'Charts';
    titleEl.textContent = title;
    // The heading clamps to two rows, so long names get cut — keep the full text on hover.
    titleEl.title = name ? `${title} — click to change username` : 'Click to change username';
}

async function renderLifeHash() {
    const pubKey = getActiveIdentity()?.avatarKey;
    if (!pubKey) return;
    const target = document.getElementById('user-lifehash');
    if (!target) return;
    await drawLifeHash(target, pubKey);
    target.style.display = '';
}

const identitySwitcherBtn = document.getElementById('identity-switcher-btn');
const identitySwitcherDropdown = document.getElementById('identity-switcher-dropdown');

async function renderIdentitySwitcher() {
    const primary = await getPrimaryIdentity();
    const subs = await getSubIdentities();
    const all = [primary, ...subs].filter(Boolean);

    identitySwitcherDropdown.classList.add('hidden');
    identitySwitcherDropdown.innerHTML = '';

    if (all.length < 2) {
        identitySwitcherBtn.classList.add('hidden');
        return;
    }
    identitySwitcherBtn.classList.remove('hidden');

    const activeUserId = getActiveIdentity()?.userId;
    for (const identity of all.filter(id => id.userId !== activeUserId)) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'w-full flex items-center gap-2 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 text-left';

        const canvas = document.createElement('canvas');
        canvas.className = 'rounded-full flex-shrink-0';
        canvas.style.width = '20px';
        canvas.style.height = '20px';
        drawLifeHash(canvas, identity.avatarKey);

        const label = document.createElement('span');
        label.className = 'truncate';
        label.textContent = identity.displayName || 'Unnamed';

        row.append(canvas, label);
        row.addEventListener('click', async () => {
            identitySwitcherDropdown.classList.add('hidden');
            await setActiveIdentity(identity.userId);
        });
        identitySwitcherDropdown.appendChild(row);
    }
}

async function refreshIdentityDisplay() {
    await renderLifeHash();
    updateTitle();
    await renderIdentitySwitcher();
}

async function refreshChartList() {
    charts = await listCharts(getActiveIdentity());
    chartLabels = await labelsOfCharts(charts);
    renderCharts();
}

let charts = [];
/** @type {Map<string, string[]>} */
let chartLabels = new Map();
const LABEL_FILTER_KEY = 'scc_label_filter';
let chosenLabel = localStorage.getItem(LABEL_FILTER_KEY) || null;
let labelModal = null;
const VIEW_MODE_KEY = 'scc_chart_view';
let viewMode = localStorage.getItem(VIEW_MODE_KEY) === 'grid' ? 'grid' : 'list';
const selectedChartIds = new Set();
let chartToDelete = null;
let searchQuery = '';
let searchDebounceTimer = null;
let sortColumn = 'date'; // 'date' | 'name'
let sortDir = 'desc';
let currentPage = 1;
const CHARTS_PER_PAGE = 20;
let renderedSignature = null;

/** @returns {string|null} */
function openLabel() {
    return chosenLabel && (distinctLabels(chartLabels.values()).find(label => sameLabel(label, chosenLabel)) ?? null);
}

/** @param {string|null} label */
function chooseLabel(label) {
    chosenLabel = label;
    localStorage.setItem(LABEL_FILTER_KEY, label ?? '');
    clearTimeout(searchDebounceTimer);
    document.getElementById('search-input').value = '';
    searchQuery = '';
    clearSelection();
    renderCharts(true);
}

/**
 * @param {string} name
 * @param {string|null} label
 * @param {number} count
 * @returns {HTMLButtonElement}
 */
function labelPanelButton(name, label, count) {
    const active = label === openLabel();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.title = name;
    btn.className = `flex items-center justify-between gap-2 min-h-9 px-2.5 rounded-lg text-sm text-left shrink-0 max-w-full ${active ? 'bg-brand-light text-brand-hover font-semibold' : 'text-gray-600 hover:bg-gray-100'}`;
    btn.setAttribute('aria-current', String(active));
    const nameEl = document.createElement('span');
    nameEl.className = 'truncate';
    nameEl.textContent = name;
    const countEl = document.createElement('span');
    countEl.className = 'text-xs font-normal text-gray-500';
    countEl.textContent = count;
    btn.append(nameEl, countEl);
    btn.addEventListener('click', () => chooseLabel(label));
    return btn;
}

function renderLabelPanel() {
    const panel = document.getElementById('label-panel');
    const labels = distinctLabels(chartLabels.values());
    for (const link of document.querySelectorAll('.new-chart-btn')) setNewChartLabel(link, openLabel());

    const heading = document.createElement('h2');
    heading.className = 'hidden lg:block px-2.5 pt-4 pb-1.5 text-[11px] font-semibold text-gray-500 uppercase tracking-wider';
    heading.textContent = 'Labels';
    const scrollTop = panel.scrollTop;
    panel.replaceChildren(
        labelPanelButton('All charts', null, charts.length),
        ...(labels.length ? [heading] : []),
        ...labels.map(label => labelPanelButton(label, label, charts.filter(c => hasLabel(chartLabels.get(c.id) ?? [], label)).length))
    );
    panel.scrollTop = scrollTop;
}

/**
 * The open label first, so that a chart always shows why it is in the list.
 * @param {string} chartId
 * @returns {string[]}
 */
function labelsInOrder(chartId) {
    const labels = chartLabels.get(chartId) ?? [];
    const open = openLabel();
    return open && hasLabel(labels, open) ? [open, ...withoutLabel(labels, open)] : labels;
}

const LABELS_IN_ROW = 2;

/** @param {string} chartId @returns {string} */
function labelCellHtml(chartId) {
    const labels = labelsInOrder(chartId);
    if (!labels.length) return '';
    const chips = labels.slice(0, LABELS_IN_ROW)
        .map(label => `<span class="truncate rounded-md bg-gray-100 px-2 py-0.5 text-[13px] text-gray-600 group-hover:bg-brand-light group-hover:text-brand-hover">${escapeHtml(label)}</span>`);
    if (labels.length > LABELS_IN_ROW) chips.push(`<span class="shrink-0 text-[13px] text-gray-500">+${labels.length - LABELS_IN_ROW}</span>`);
    return `<button class="edit-labels group flex items-center gap-1.5 max-w-full min-w-0 text-left" data-id="${escapeHtml(chartId)}" title="${escapeHtml(labels.join(', '))}">${chips.join('')}</button>`;
}

/** @param {string} chartId @returns {string} */
function addLabelButtonHtml(chartId) {
    return `<button class="add-label-btn edit-labels shrink-0 rounded-md px-2 py-0.5 text-[13px] font-semibold text-brand-hover hover:bg-brand-light whitespace-nowrap" data-id="${escapeHtml(chartId)}">+ Label</button>`;
}

function creditFields(line) {
    const labels = [...line.matchAll(/\b([A-Z]{2,}):/g)];
    if (!labels.length) return [{ label: '', value: line.trim() }];
    const fields = [];
    const lead = line.slice(0, labels[0].index).trim();
    if (lead) fields.push({ label: '', value: lead });
    labels.forEach((match, i) => {
        const end = labels[i + 1]?.index ?? line.length;
        const word = match[1].toLowerCase();
        fields.push({
            label: word.charAt(0).toUpperCase() + word.slice(1),
            value: line.slice(match.index + match[0].length, end).replace(/_+/g, '').trim(),
        });
    });
    return fields;
}

function creditFieldHtml({ label, value }) {
    const shown = escapeHtml(value || '—');
    if (!label) return `<div class="col-span-5 text-gray-700 break-words">${shown}</div>`;
    return `<div class="truncate" title="${escapeHtml(label)}: ${shown}"><span class="text-gray-500">${escapeHtml(label)}:</span> <span class="text-gray-700">${shown}</span></div>`;
}

/** @param {string} html @param {string} [title] @returns {string} */
const rowNote = (html, title = '') => `<span class="ml-2 shrink-0 text-xs text-gray-500" title="${escapeHtml(title)}">${html}</span>`;

/**
 * Who has a chart, and anything about it that needs attention, next to its name.
 * @param {object} chart
 * @returns {string}
 */
function sharingHtml(chart) {
    if (chart.ended) return rowNote('No longer shared with you');
    const notes = [];
    if (chart.stopped) notes.push(rowNote('Not syncing', stoppedReason(chart)));
    if (chart.waitsForOwner) notes.push(rowNote('Waiting for its owner', waitingReason(chart)));
    if (chart.requests) notes.push(`<span class="ml-2 shrink-0">${requestBadge(chart.requests)}</span>`);
    if (chart.newMessages) notes.push(`<span class="ml-2 shrink-0">${messageBadge(chart.newMessages)}</span>`);
    if (!chart.shared) return notes.join('');

    const withWhom = [...chart.teams.map(team => [team.name || 'A team', team.role]), ...chart.members.map(m => [m.name || shortKey(m.npub), m.role])];
    const edits = chart.isOwner ? withWhom.some(([, role]) => role === 'edit') : chart.acceptingEdits;
    const owner = chart.ownerName || shortKey(chart.owner);
    const lines = chart.isOwner ? ['You own this chart', ...withWhom.map(([name, role]) => `${name}: ${ROLE_NAMES[role]}`)]
        : [`Owner: ${owner}`, ROLE_NAMES[edits ? 'edit' : 'view']];
    const accessIcon = `<span class="inline-block w-4 h-4 ${edits ? 'text-brand' : 'text-gray-500'}" title="${escapeHtml(lines.join('\n'))}">${edits ? icons.sharedEdit(16) : icons.viewOnly(16)}</span>`;
    const from = chart.isOwner ? '' : rowNote(escapeHtml(chart.throughTeam || owner));
    return `<span class="inline-flex items-center gap-0.5 ml-1 shrink-0">${accessIcon}</span>${from}${notes.join('')}`;
}

function createChartRow(chart) {
    const credits = chart.credits.filter(Boolean);
    const hasCredits = credits.some(c => c.trim());

    const row = document.createElement('tr');
    row.className = 'table-row chart-item h-12';
    row.dataset.id = chart.id;
    row.innerHTML = `
        <td class="select-col py-3 pl-2">
            <input type="checkbox" class="row-select accent-brand w-4 h-4" data-id="${escapeHtml(chart.id)}">
        </td>
        <td class="py-3 pl-2 pr-3">
            ${hasCredits ? `
                <button class="expand-btn text-gray-500 hover:text-gray-600 p-1" data-id="${escapeHtml(chart.id)}">
                    <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M9 5l7 7-7 7"/>
                    </svg>
                </button>
            ` : '<span class="w-6 inline-block"></span>'}
        </td>
        <td class="py-3 pr-6">
            <div class="flex items-center min-w-0">
                <a href="${escapeHtml(chartUrl(chart.id))}" title="${escapeHtml(chart.chartName || 'Unnamed')}" class="chart-link text-gray-700 text-sm font-semibold hover:underline truncate min-w-0">${escapeHtml(chart.chartName || 'Unnamed')}</a>
                ${sharingHtml(chart)}
            </div>
        </td>
        <td class="py-3 md:pr-4"><div class="hidden md:block">${labelCellHtml(chart.id)}</div></td>
        <td class="w-36 py-3 text-gray-500 text-sm whitespace-nowrap">${formatDateTime(chart.updatedAt)}</td>
        <td class="py-3"><div class="hidden md:block">${addLabelButtonHtml(chart.id)}</div></td>
        <td class="py-3 pr-2 text-right">
            <button class="delete-btn text-gray-500 hover:text-red-600 p-1" data-id="${escapeHtml(chart.id)}" data-name="${escapeHtml(chart.chartName || 'Unnamed')}">
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/>
                </svg>
            </button>
        </td>
    `;

    const creditsRow = document.createElement('tr');
    creditsRow.className = 'credits-row';
    creditsRow.id = `credits-${chart.id}`;
    creditsRow.innerHTML = `
        <td class="select-col"></td>
        <td></td>
        <td colspan="5" class="pb-4 pt-1 pr-2">
            <div class="grid grid-cols-2 md:grid-cols-5 gap-x-6 gap-y-2 bg-gray-50 border border-gray-200 rounded-lg px-4 py-3 text-[13px] leading-5">
                ${credits.flatMap(creditFields).map(creditFieldHtml).join('')}
            </div>
        </td>
    `;

    return { row, creditsRow };
}

function createChartTile(chart) {
    const credits = chart.credits.filter(c => c.trim());
    const name = escapeHtml(chart.chartName || 'Unnamed');

    const tile = document.createElement('div');
    tile.className = 'chart-tile chart-item relative border border-gray-200 rounded-lg overflow-hidden';
    tile.dataset.id = chart.id;
    if (credits.length) tile.title = credits.join('\n');
    tile.innerHTML = `
        <div class="h-[150px] p-1 border-b border-gray-100 bg-gray-50">
            <img class="chart-thumb invisible w-full h-full object-contain" data-id="${escapeHtml(chart.id)}" alt="">
        </div>
        <label class="select-col absolute top-1 left-1 p-1">
            <input type="checkbox" class="row-select accent-brand w-4 h-4 block" data-id="${escapeHtml(chart.id)}">
        </label>
        <button class="delete-btn absolute top-1 right-1 p-1 rounded bg-white/90 text-gray-500 hover:text-red-600" data-id="${escapeHtml(chart.id)}" data-name="${name}">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/>
            </svg>
        </button>
        <div class="px-3 py-2">
            <div class="flex items-center min-w-0">
                <a href="${escapeHtml(chartUrl(chart.id))}" title="${name}" class="chart-link text-gray-700 text-sm font-semibold hover:underline truncate min-w-0">${name}</a>
                ${sharingHtml(chart)}
            </div>
            <div class="flex items-center justify-between gap-2 mt-1 text-xs">
                <span class="text-gray-500 whitespace-nowrap">${formatDateTime(chart.updatedAt)}</span>
                ${addLabelButtonHtml(chart.id)}
            </div>
        </div>
    `;
    return tile;
}

function searchCharts(allCharts) {
    const words = searchQuery.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return allCharts;
    return allCharts.filter(chart => {
        const texts = [chart.chartName, ...chart.credits, ...(chartLabels.get(chart.id) ?? [])].map(text => text.toLowerCase());
        return words.every(word => texts.some(text => text.includes(word)));
    });
}

function filterCharts(allCharts) {
    const filtered = searchCharts(allCharts);
    const label = openLabel();
    return label ? filtered.filter(chart => hasLabel(chartLabels.get(chart.id) ?? [], label)) : filtered;
}

function renderCharts(resetPage = false) {
    if (resetPage) currentPage = 1;
    const previousSignature = renderedSignature;
    renderedSignature = null;
    renderLabelPanel();
    const filteredCharts = filterCharts(charts);
    const listedIds = new Set(filteredCharts.map(chart => chart.id));
    for (const id of selectedChartIds) {
        if (!listedIds.has(id)) selectedChartIds.delete(id);
    }
    updateSelectionButtons();

    const emptyState = document.getElementById('empty-state');
    const noResults = document.getElementById('no-results');
    const chartsContainer = document.getElementById('charts-container');
    const chartsGrid = document.getElementById('charts-grid');
    const tableBody = document.getElementById('charts-table');
    const pagination = document.getElementById('pagination');

    if (charts.length === 0) {
        emptyState.classList.remove('hidden');
        noResults.classList.add('hidden');
        chartsContainer.classList.add('hidden');
        chartsGrid.classList.add('hidden');
        pagination.classList.add('hidden');
        return;
    }

    if (filteredCharts.length === 0) {
        emptyState.classList.add('hidden');
        noResults.classList.remove('hidden');
        chartsContainer.classList.add('hidden');
        chartsGrid.classList.add('hidden');
        pagination.classList.add('hidden');
        return;
    }

    filteredCharts.sort((a, b) => {
        let va, vb;
        if (sortColumn === 'date') {
            va = a.updatedAt || 0;
            vb = b.updatedAt || 0;
        } else {
            va = (a.chartName || '').toLowerCase();
            vb = (b.chartName || '').toLowerCase();
        }
        if (va < vb) return sortDir === 'asc' ? -1 : 1;
        if (va > vb) return sortDir === 'asc' ? 1 : -1;
        return 0;
    });

    const totalPages = Math.ceil(filteredCharts.length / CHARTS_PER_PAGE);
    if (currentPage > totalPages) currentPage = totalPages;
    const startIndex = (currentPage - 1) * CHARTS_PER_PAGE;
    const pageCharts = filteredCharts.slice(startIndex, startIndex + CHARTS_PER_PAGE);

    renderedSignature = JSON.stringify([viewMode, filteredCharts.length, pageCharts, pageCharts.map(c => labelsInOrder(c.id))]);
    if (renderedSignature === previousSignature) {
        updateSortHeaders();
        return;
    }

    emptyState.classList.add('hidden');
    noResults.classList.add('hidden');
    chartsContainer.classList.toggle('hidden', viewMode !== 'list');
    chartsGrid.classList.toggle('hidden', viewMode !== 'grid');
    tableBody.innerHTML = '';
    chartsGrid.innerHTML = '';

    for (const chart of pageCharts) {
        if (viewMode === 'grid') {
            chartsGrid.appendChild(createChartTile(chart));
        } else {
            const { row, creditsRow } = createChartRow(chart);
            tableBody.appendChild(row);
            tableBody.appendChild(creditsRow);
        }
    }

    attachRowListeners();
    loadThumbnails([...chartsGrid.querySelectorAll('.chart-thumb')]);
    updatePagination(filteredCharts.length, totalPages);
}

function updateSortHeaders() {
    document.querySelectorAll('.sort-header').forEach(btn => {
        const active = btn.dataset.col === sortColumn;
        btn.classList.toggle('text-gray-700', active);
        btn.classList.toggle('text-gray-500', !active);
        const chevron = btn.querySelector('.sort-chevron');
        chevron.classList.toggle('hidden', !active);
        chevron.classList.toggle('rotate-180', sortDir === 'asc');
    });
    document.getElementById('sort-select').value = sortColumn;
}

function updateViewToggle() {
    for (const btn of document.querySelectorAll('.view-mode-btn')) {
        const active = btn.dataset.view === viewMode;
        btn.setAttribute('aria-pressed', String(active));
    }
}

function updatePagination(totalCharts, totalPages) {
    const pagination = document.getElementById('pagination');
    const pageInfo = document.getElementById('page-info');
    const prevBtn = document.getElementById('prev-page');
    const nextBtn = document.getElementById('next-page');

    if (totalPages <= 1) {
        pagination.classList.add('hidden');
        return;
    }

    pagination.classList.remove('hidden');
    const start = (currentPage - 1) * CHARTS_PER_PAGE + 1;
    const end = Math.min(currentPage * CHARTS_PER_PAGE, totalCharts);
    pageInfo.textContent = `${start}-${end} of ${totalCharts}`;

    prevBtn.disabled = currentPage === 1;
    nextBtn.disabled = currentPage === totalPages;
}

function attachRowListeners() {
    document.querySelectorAll('.chart-item').forEach(row => {
        row.addEventListener('click', (e) => {
            if (e.target.closest('button, .row-select, .select-col')) return;
            const chartId = row.dataset.id;
            if (chartId) window.location.href = chartUrl(chartId);
        });
    });

    document.querySelectorAll('.expand-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const id = btn.dataset.id;
            const creditsRow = document.getElementById(`credits-${id}`);
            btn.classList.toggle('expanded');
            creditsRow.classList.toggle('expanded');
        });
    });

    document.querySelectorAll('.table-row td.select-col').forEach(td => {
        td.addEventListener('click', (e) => {
            if (e.target.classList.contains('row-select')) return;
            const cb = td.querySelector('.row-select');
            if (cb) { cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); }
        });
    });

    document.querySelectorAll('.delete-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const { throughTeam } = charts.find(c => c.id === btn.dataset.id) ?? {};
            if (throughTeam) {
                createToast({ message: `You have this chart through ${throughTeam}. Leave the team in Contacts to remove it.`, type: 'refusal', anchor: btn });
                return;
            }
            chartToDelete = btn.dataset.id;
            const nameEl = document.getElementById('delete-chart-name');
            nameEl.textContent = btn.dataset.name;
            nameEl.title = btn.dataset.name;
            const chart = charts.find(c => c.id === chartToDelete);
            document.getElementById('delete-shared-note').classList.toggle('hidden', !(chart?.shared && chart.isOwner));
            document.getElementById('delete-leave-note').classList.toggle('hidden', !chart || chart.owned || !!chart.ended);
            const open = openLabel();
            const otherLabels = open ? withoutLabel(chartLabels.get(chartToDelete) ?? [], open) : [];
            document.getElementById('delete-labels-note').textContent = otherLabels.length ? ` This also removes it from ${otherLabels.join(', ')}.` : '';
            document.getElementById('delete-modal').classList.remove('hidden');
            document.getElementById('delete-modal').classList.add('flex');
        });
    });

    document.querySelectorAll('.row-select').forEach(cb => {
        cb.addEventListener('change', () => {
            if (cb.checked) selectedChartIds.add(cb.dataset.id);
            else selectedChartIds.delete(cb.dataset.id);
            showSelection();
        });
    });
    showSelection();

    document.querySelectorAll('.edit-labels').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            openLabelsModal([btn.dataset.id]);
        });
    });

    updateSortHeaders();
}

function showSelection() {
    document.querySelectorAll('.row-select').forEach(cb => {
        cb.checked = selectedChartIds.has(cb.dataset.id);
        cb.closest('.chart-item')?.classList.toggle('selected', cb.checked);
    });
    updateSelectionButtons();
}

function clearSelection() {
    selectedChartIds.clear();
    showSelection();
}

function selectAll() {
    filterCharts(charts).forEach(chart => selectedChartIds.add(chart.id));
    showSelection();
}

function updateSelectionButtons() {
    const hasSelection = selectedChartIds.size > 0;
    document.getElementById('filter-row').classList.toggle('hidden', hasSelection);
    const selectionBar = document.getElementById('selection-bar');
    selectionBar.classList.toggle('hidden', !hasSelection);
    selectionBar.classList.toggle('flex', hasSelection);
    document.getElementById('selection-count').textContent = `${selectedChartIds.size} selected`;

    const shown = filterCharts(charts);
    const allSelected = shown.length > 0 && shown.every(chart => selectedChartIds.has(chart.id));
    const selectAllCheckbox = document.getElementById('select-all-checkbox');
    selectAllCheckbox.checked = allSelected;
    selectAllCheckbox.indeterminate = hasSelection && !allSelected;
    const selectAllBtn = document.getElementById('select-all-btn');
    selectAllBtn.textContent = `Select all ${shown.length}`;
    selectAllBtn.classList.toggle('hidden', allSelected);

    const advancedOn = getUserPreferences().advancedSettingsOn ?? false;
    const moveAccountBtn = document.getElementById('move-account-btn');
    const showMoveAccount = hasSelection && advancedOn;
    moveAccountBtn.classList.toggle('hidden', !showMoveAccount);
}

/** @param {Event} event */
function openBulkDeleteModal(event) {
    const picked = charts.filter(c => selectedChartIds.has(c.id));
    const ids = picked.filter(c => !c.throughTeam).map(c => c.id);
    if (!ids.length) {
        if (picked.length) createToast({ message: 'You have these charts through a team. Leave the team in Contacts to remove them.', type: 'refusal', anchor: event.currentTarget });
        return;
    }
    const names = ids.map(id => charts.find(c => c.id === id)?.chartName || 'Unnamed');

    const messageEl = document.getElementById('bulk-delete-message');
    if (names.length <= 5) {
        messageEl.innerHTML = `Are you sure you want to delete ${names.length > 1 ? `these ${names.length} charts` : 'this chart'}?<br><ul class="mt-2 list-disc pl-5 text-sm">${names.map(n => `<li class="font-semibold">${escapeHtml(n)}</li>`).join('')}</ul>`;
    } else {
        messageEl.textContent = `Are you sure you want to delete ${names.length} charts?`;
    }
    messageEl.append(' This cannot be undone.');
    const ownedShared = ids.filter(id => charts.find(c => c.id === id && c.shared && c.isOwner)).length;
    if (ownedShared > 0) {
        messageEl.append(` ${ownedShared === 1 ? 'One of them is shared' : `${ownedShared} of them are shared`}; deleting removes ${ownedShared === 1 ? 'it' : 'them'} for everyone you shared ${ownedShared === 1 ? 'it' : 'them'} with.`);
    }

    const staying = picked.length - ids.length;
    if (staying) messageEl.append(` ${plural(staying, 'chart', 'charts')} you have through a team ${staying === 1 ? 'stays' : 'stay'}.`);

    const open = openLabel();
    if (open && ids.some(id => withoutLabel(chartLabels.get(id) ?? [], open).length)) {
        messageEl.append(` This removes them from every label, not only ${open}.`);
    }

    document.getElementById('bulk-delete-modal').classList.remove('hidden');
    document.getElementById('bulk-delete-modal').classList.add('flex');
}

function closeBulkDeleteModal() {
    document.getElementById('bulk-delete-modal').classList.add('hidden');
    document.getElementById('bulk-delete-modal').classList.remove('flex');
}

let failedDeletions = 0;
eventBus.subscribe(EVENTS.STORAGE_ERROR, ({ operation }) => { if (operation === 'delete') failedDeletions++; }, true);

async function confirmBulkDelete() {
    failedDeletions = 0;
    await deleteCharts(charts.filter(c => selectedChartIds.has(c.id) && !c.throughTeam).map(c => c.id), getActiveIdentity());
    if (failedDeletions) {
        createToast({ message: `${plural(failedDeletions, 'chart wasn\'t', 'charts weren\'t')} removed. Check the connection and try again.`, type: 'error', position: 'top-right' });
    }
    closeBulkDeleteModal();
    clearSelection();
    await loadCharts();
}

/** @param {string[]} chartIds */
function openLabelsModal(chartIds) {
    const all = distinctLabels(chartLabels.values());
    const onPicked = chartIds.flatMap(id => chartLabels.get(id) ?? []);
    const used = all.filter(label => hasLabel(onPicked, label));
    const rest = all.filter(label => !hasLabel(onPicked, label));
    labelModal = { chartIds, used, rest, saving: Promise.resolve() };

    const picked = charts.filter(c => chartIds.includes(c.id));
    const target = document.getElementById('labels-modal-target');
    target.textContent = picked.length === 1 ? picked[0].chartName || 'Unnamed' : `${picked.length} charts`;
    target.title = target.textContent;
    document.getElementById('labels-device-note').classList.toggle('hidden', picked.every(c => c.owned));

    const input = document.getElementById('label-input');
    input.value = '';
    renderLabelChoices();
    document.getElementById('label-choices').scrollTop = 0;
    document.getElementById('labels-modal').classList.remove('hidden');
    document.getElementById('labels-modal').classList.add('flex');
    input.focus();
}

/** @param {string} label @returns {HTMLLabelElement} */
function labelChoice(label) {
    const { chartIds } = labelModal;
    const count = chartIds.filter(id => hasLabel(chartLabels.get(id) ?? [], label)).length;
    const row = document.createElement('label');
    row.className = 'flex items-center gap-2.5 px-2 py-2 rounded-md text-gray-700 cursor-pointer hover:bg-gray-100';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'accent-brand w-4 h-4 shrink-0';
    box.checked = count === chartIds.length;
    box.indeterminate = count > 0 && count < chartIds.length;
    box.addEventListener('change', () => setLabel(label, box.checked));
    const name = document.createElement('span');
    name.className = 'min-w-0 break-words';
    name.textContent = label;
    row.append(box, name);
    return row;
}

function renderLabelChoices() {
    const typed = cleanLabel(document.getElementById('label-input').value);
    const matches = label => label.toLowerCase().includes(typed.toLowerCase());
    const used = labelModal.used.filter(matches);
    const rest = labelModal.rest.filter(matches);
    const items = used.map(labelChoice);
    if (used.length && rest.length) {
        const line = document.createElement('div');
        line.className = 'mx-2 my-1.5 border-t border-gray-200';
        items.push(line);
    }
    items.push(...rest.map(labelChoice));
    if (typed && !hasLabel([...labelModal.used, ...labelModal.rest], typed)) {
        const create = document.createElement('button');
        create.type = 'button';
        create.className = 'w-full px-2 py-2 rounded-md text-left font-semibold text-brand-hover hover:bg-brand-light break-words';
        create.textContent = `+ Create "${typed}"`;
        create.addEventListener('click', addTypedLabel);
        items.push(create);
    }
    document.getElementById('label-choices').replaceChildren(...items);
}

/**
 * @param {string} label
 * @param {boolean} on
 */
function setLabel(label, on) {
    const { chartIds } = labelModal;
    const change = labels => on ? withLabel(labels, label) : withoutLabel(labels, label);
    for (const id of chartIds) chartLabels.set(id, change(chartLabels.get(id) ?? []));
    const identity = getActiveIdentity();
    labelModal.saving = labelModal.saving.then(() => changeLabels(chartIds, change, identity)).catch(err => {
        console.error('[Labels] Save failed:', err);
        createToast({ message: 'The labels couldn\'t be saved on this device.', type: 'error', position: 'top-right' });
    });
    renderLabelChoices();
}

function addTypedLabel() {
    const input = document.getElementById('label-input');
    const typed = cleanLabel(input.value);
    if (!typed) return;
    let label = [...labelModal.used, ...labelModal.rest].find(existing => sameLabel(existing, typed));
    if (!label) {
        label = typed;
        labelModal.used.push(label);
    }
    input.value = '';
    setLabel(label, true);
    input.focus();
}

async function closeLabelsModal() {
    if (!labelModal) return;
    const { saving } = labelModal;
    labelModal = null;
    document.getElementById('labels-modal').classList.add('hidden');
    document.getElementById('labels-modal').classList.remove('flex');
    if (!openLabel()) {
        chosenLabel = null;
        localStorage.setItem(LABEL_FILTER_KEY, '');
    }
    clearSelection();
    renderCharts();
    await saving;
    await refreshChartList();
    sendPublished(getActiveIdentity());
}

/** @param {HTMLElement} anchor */
async function shareSelected(anchor) {
    const picked = charts.filter(c => selectedChartIds.has(c.id) && c.owned && !c.ended);
    if (picked.length && !await askToUseServer('share')) return;
    const refusal = !picked.length ? 'Only charts you own can be shared.'
        : !isOnline() ? 'No connection. The charts can\'t be shared now.' : null;
    if (refusal) {
        createToast({ message: refusal, type: 'refusal', anchor });
        return;
    }
    await openShareDialog(picked.map(c => ({ id: c.id, name: c.chartName || 'Unnamed' })), getActiveIdentity());
}

async function buildAccountList() {
    const list = document.getElementById('account-move-list');
    list.innerHTML = '';

    const primary = await getPrimaryIdentity();
    const subs = await getSubIdentities();
    const activeUserId = getActiveIdentity()?.userId;
    const targets = [primary, ...subs].filter(id => id && id.userId !== activeUserId);

    for (const identity of targets) {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-gray-100 text-left';

        const canvas = document.createElement('canvas');
        canvas.className = 'rounded-full flex-shrink-0';
        canvas.style.width = '20px';
        canvas.style.height = '20px';
        drawLifeHash(canvas, identity.avatarKey);

        const label = document.createElement('span');
        label.className = 'flex-1 truncate text-sm text-gray-700';
        label.textContent = identity.displayName || 'Unnamed';

        item.append(canvas, label);
        item.addEventListener('click', () => transferSelected(identity.userId, accountMoveMode()));
        list.appendChild(item);
    }

    if (targets.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'px-3 py-2 text-sm text-gray-500';
        empty.textContent = 'You have no other accounts.';
        list.appendChild(empty);
    }
}

const ACCOUNT_MOVE_NOTES = {
    move: 'Only charts you own are moved. People you shared one with keep the copy they have, without updates. Chat messages are not moved.',
    copy: 'The charts also stay in this account. The copies are separate charts, not shared with anyone.',
};

const accountMoveMode = () => document.querySelector('input[name="account-move-mode"]:checked').value;

function showAccountMoveNote() {
    document.getElementById('account-move-note').textContent = ACCOUNT_MOVE_NOTES[accountMoveMode()];
}

function openMoveAccountModal() {
    buildAccountList();
    document.querySelector('input[name="account-move-mode"][value="move"]').checked = true;
    showAccountMoveNote();
    document.getElementById('move-account-modal').classList.remove('hidden');
    document.getElementById('move-account-modal').classList.add('flex');
}

function closeMoveAccountModal() {
    document.getElementById('move-account-modal').classList.add('hidden');
    document.getElementById('move-account-modal').classList.remove('flex');
}

/** @param {string} targetUserId @param {'move'|'copy'} mode */
async function transferSelected(targetUserId, mode) {
    closeMoveAccountModal();

    const copying = mode === 'copy';
    const syncs = (await recordsOf(getActiveIdentity())).some(r => selectedChartIds.has(r.id) && r.group && !r.ended);
    if (!copying && syncs && !await askToUseServer('change')) return;
    const chartIds = [...selectedChartIds].filter(id => {
        const chart = charts.find(c => c.id === id);
        return chart && (copying || (chart.owned && !chart.ended));
    });
    const skipped = selectedChartIds.size - chartIds.length;

    clearSelection();

    if (chartIds.length === 0) {
        createToast({ message: 'No owned charts to move — shared charts you do not own were skipped.', type: 'refusal', position: 'top-right' });
        return;
    }

    const targetIdentity = await getIdentityKeyMaterial(targetUserId);
    const sourceIdentity = getActiveIdentity();

    let succeeded = 0;
    let failed = 0;
    for (const chartId of chartIds) {
        try {
            if (copying) await copyChart((await readHeld(chartHolder(chartId))).content, targetIdentity);
            else {
                await moveChart(chartId, targetIdentity, sourceIdentity, importChart);
                await stopPublishing(sourceIdentity, [chartId]);
            }
            succeeded++;
        } catch (err) {
            console.warn(`[MoveToAccount] Transfer failed for ${chartId}:`, err);
            failed++;
        }
    }

    const parts = [`${copying ? 'Copied' : 'Moved'} ${succeeded} chart${succeeded === 1 ? '' : 's'} to ${targetIdentity.displayName || 'account'}.`];
    if (failed > 0) parts.push(`${failed} could not be ${copying ? 'copied' : 'moved'}.`);
    if (skipped > 0) parts.push(`${skipped} shared chart${skipped === 1 ? '' : 's'} skipped (not owned).`);
    createToast({ message: parts.join(' '), type: failed > 0 ? 'error' : 'info', duration: 8000, position: 'top-right' });

    await loadCharts();
    await refreshAll(targetIdentity).catch(err => console.warn('[MoveToAccount] Will sync later:', err));
}

const UNIT_SECONDS = { days: 86400, weeks: 604800, months: 2592000 };

function checkBackupReminder() {
    const prefs = getUserPreferences();
    if (!prefs.backupRemindersEnabled) return;

    const intervalSec = (prefs.backupReminderInterval || 1) * (UNIT_SECONDS[prefs.backupReminderUnit] || UNIT_SECONDS.weeks);
    const nextDue = (prefs.lastBackupTimestamp || 0) + intervalSec;

    if (Math.floor(Date.now() / 1000) < nextDue) return;

    createConfirmToast({
        message: "It's time to back up your charts.",
        yesLabel: 'Download backup',
        noLabel: 'Dismiss',
        onYes: async () => {
            try {
                await performBackupExport();
            } catch (e) {
                console.error('[BackupReminder]', e);
                createToast({ message: BACKUP_NOT_SAVED, type: 'error', position: 'top-right' });
            }
        },
        onNo: () => {
            setUserPreference('lastBackupTimestamp', Math.floor(Date.now() / 1000));
        }
    });
}

/** A copy of a chart this account can no longer get, or of one that changed in two places. */
const keepCopy = chart => copyChart(chart, getActiveIdentity(), `${chart.chartName || 'Unnamed'} \u2013 copy`);

const inbox = createInbox(document.getElementById('inbox'), {
    onChange: showSharing, openChart: (chartId) => { window.location.href = chartUrl(chartId); },
});

/** Draw what depends on sharing: the list, the cards above it and the requests waiting in teams. */
async function showSharing() {
    await refreshChartList();
    await inbox.draw();
    const waiting = (await recordsOf(getActiveIdentity())).filter(r => r.kind === 'team' && !r.ended).reduce((n, r) => n + r.requests.length, 0);
    const badge = document.getElementById('team-requests');
    badge.textContent = waiting || '';
    badge.hidden = !waiting;
    badge.title = plural(waiting, 'person wants to join a team', 'people want to join your teams');
}

let showTimer = null;

/** Sync reports each group it touches; the list is drawn once they stop coming. */
function showSharingSoon() {
    clearTimeout(showTimer);
    showTimer = setTimeout(() => {
        showSharing().then(tellNews).catch(err => console.error('[Sharing] Could not draw the list:', err));
    }, 200);
}

const tellNews = () => showNotices(getActiveIdentity(), { keepCopy, onChange: showSharing }).catch(err => console.error('[Sharing] Could not show a notice:', err));

/** @param {object} identity */
async function syncNow(identity) {
    startSyncWatch(identity);
    try {
        await refreshAll(identity);
    } catch (err) {
        console.warn('[Sync] Refresh on load failed:', err);
    }
    await showSharing();
    await tellNews();
}

const JOIN_ANSWERS = {
    ok: 'You asked to join. The chart or team appears here once you are let in.',
    link: 'This link has expired or was deleted. Ask for a new one.',
    too_many: 'Too many people are waiting on this link. Try again later.',
};

/** A join link opens this page; it is asked about once and then leaves the address bar. */
async function followJoinLink(identity) {
    const join = currentJoinLink();
    if (!join) return;
    const target = readLinkFragment(window.location.hash.slice(1));
    window.history.replaceState({}, '', homeUrl());
    if (!target) {
        createToast({ message: 'This link is incomplete. Copy the whole link and open it again.', type: 'error', position: 'top-right' });
        return;
    }
    const held = (await recordsOf(identity)).find(r => r.group === join.group && !r.ended);
    if (held) {
        if (held.kind === 'chart') window.location.href = chartUrl(held.id);
        return;
    }
    if (!await askToUseServer(target.kind === 'team' ? 'teamLink' : 'chartLink')) return;
    const answer = await openJoinDialog({ ...join, target }, identity);
    if (!answer) return;
    updateTitle();
    if (answer === 'member') await syncNow(identity);
    else createToast({ message: JOIN_ANSWERS[answer] ?? 'This didn\'t work. Try again later.', type: answer === 'ok' ? 'info' : 'error', duration: 8000, position: 'top-right' });
    await inbox.draw();
}

/** Someone's contact code opens this page too, and leaves the address bar before anything is asked. */
async function followContactLink(identity) {
    const code = readCode(window.location.href);
    if (code?.kind !== 'contact') return;
    window.history.replaceState({}, '', homeUrl());
    if (await askToUseServer('contactLink')) openAddContact(identity, showSharing, code);
}

async function loadCharts() {
    await initStorage();
    await initServerSync();
    const identity = getActiveIdentity();
    await moveFoldersIntoLabels(identity).catch(err => console.error('[Labels] Moving folders into labels failed:', err));
    await showSharing();
    pruneThumbnails(new Set(await listChartIds())).catch(err => console.warn('[Thumbnails] Prune failed:', err));

    checkForSharedIdentityInvite();
    renderLifeHash();
    updateTitle();
    renderIdentitySwitcher();
    checkBackupReminder();

    await followJoinLink(identity);
    await followContactLink(identity);
    if (!infoModalChecked) {
        infoModalChecked = true;
        initInfoModal();
    }
    await tellServerIsOff();
    await syncNow(identity);
    sendPublished(identity);
}

// Delete single chart
document.getElementById('cancel-delete').addEventListener('click', () => {
    chartToDelete = null;
    document.getElementById('delete-modal').classList.add('hidden');
    document.getElementById('delete-modal').classList.remove('flex');
});

document.getElementById('confirm-delete').addEventListener('click', async () => {
    if (chartToDelete) {
        if (!await deleteChart(chartToDelete, getActiveIdentity())) {
            createToast({ message: 'The chart wasn\'t removed. Check the connection and try again.', type: 'error', position: 'top-right' });
        }
        chartToDelete = null;
        document.getElementById('delete-modal').classList.add('hidden');
        document.getElementById('delete-modal').classList.remove('flex');
        await loadCharts();
    }
});

document.getElementById('delete-modal').addEventListener('click', (e) => {
    if (e.target.id === 'delete-modal') {
        chartToDelete = null;
        document.getElementById('delete-modal').classList.add('hidden');
        document.getElementById('delete-modal').classList.remove('flex');
    }
});

document.getElementById('bulk-delete-btn').addEventListener('click', openBulkDeleteModal);
document.getElementById('clear-selection-btn').addEventListener('click', clearSelection);
document.getElementById('select-all-btn').addEventListener('click', selectAll);
document.getElementById('select-all-checkbox').addEventListener('change', (e) => {
    if (e.target.checked) selectAll();
    else clearSelection();
});
document.getElementById('confirm-bulk-delete').addEventListener('click', confirmBulkDelete);
document.getElementById('cancel-bulk-delete').addEventListener('click', closeBulkDeleteModal);
document.getElementById('bulk-delete-modal').addEventListener('click', (e) => {
    if (e.target.id === 'bulk-delete-modal') closeBulkDeleteModal();
});

document.getElementById('share-charts-btn').addEventListener('click', e => shareSelected(e.currentTarget));
/** @param {object} identity */
function sendPublished(identity) {
    sendChangedCopies(identity).catch(err => console.warn('[Galleries] Copies not sent:', err));
    sendPublicImages(identity);
}

let stillPublicToast = null;

/** @param {object} identity @param {string[]} chartIds */
async function stopPublishing(identity, chartIds) {
    try {
        await Promise.all([dropFromGalleries(identity, chartIds), dropPublicLinks(identity, chartIds)]);
    } catch (err) {
        console.warn('[Published]', err);
        stillPublicToast?.remove();
        const retry = isSyncEnabled() ? 'when it\'s online' : 'once you turn on Use our server';
        stillPublicToast = createToast({ message: `A chart you removed is still public, because the server couldn't be told. The app will try again ${retry}.`, type: 'error', position: 'top-right' });
    }
}
eventBus.subscribe(EVENTS.STORAGE_CHART_DELETED, ({ id }) => stopPublishing(getActiveIdentity(), [id]), true);
document.getElementById('contacts-btn').addEventListener('click', async () => {
    if (!await askToUseServer('contacts')) return;
    openContacts(getActiveIdentity(), { keepCopy: async chartId => keepCopy((await readHeld(chartHolder(chartId))).content) });
});

document.getElementById('edit-labels-btn').addEventListener('click', () => openLabelsModal([...selectedChartIds]));
document.getElementById('done-labels').addEventListener('click', closeLabelsModal);
document.getElementById('close-labels').addEventListener('click', closeLabelsModal);
document.getElementById('labels-modal').addEventListener('mousedown', (e) => {
    if (e.target.id === 'labels-modal') closeLabelsModal();
});
document.getElementById('labels-modal').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeLabelsModal();
});
document.getElementById('label-input').addEventListener('input', renderLabelChoices);
document.getElementById('label-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addTypedLabel();
});

document.getElementById('move-account-btn').addEventListener('click', openMoveAccountModal);
document.getElementById('account-move-mode').addEventListener('change', showAccountMoveNote);
document.getElementById('cancel-move-account').addEventListener('click', closeMoveAccountModal);
document.getElementById('close-move-account').addEventListener('click', closeMoveAccountModal);
document.getElementById('move-account-modal').addEventListener('click', (e) => {
    if (e.target.id === 'move-account-modal') closeMoveAccountModal();
});

document.querySelectorAll('.sort-header').forEach(btn => {
    btn.addEventListener('click', () => {
        const col = btn.dataset.col;
        if (col === sortColumn) {
            sortDir = sortDir === 'asc' ? 'desc' : 'asc';
        } else {
            sortColumn = col;
            sortDir = col === 'date' ? 'desc' : 'asc';
        }
        renderCharts(true);
    });
});

document.getElementById('sort-select').addEventListener('change', (e) => {
    sortColumn = e.target.value;
    sortDir = sortColumn === 'date' ? 'desc' : 'asc';
    renderCharts(true);
});

document.querySelectorAll('.view-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        if (btn.dataset.view === viewMode) return;
        viewMode = btn.dataset.view;
        localStorage.setItem(VIEW_MODE_KEY, viewMode);
        updateViewToggle();
        renderCharts();
    });
});
updateViewToggle();

document.getElementById('search-input').addEventListener('input', (e) => {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(() => {
        searchQuery = e.target.value;
        clearSelection();
        renderCharts(true);
    }, 200);
});

// Pagination
document.getElementById('prev-page').addEventListener('click', () => {
    if (currentPage > 1) {
        currentPage--;
        clearSelection();
        renderCharts();
    }
});

document.getElementById('next-page').addEventListener('click', () => {
    currentPage++;
    clearSelection();
    renderCharts();
});

// Share-link error banner
function showShareError() {
    const msg = sessionStorage.getItem('scc-share-error');
    if (!msg) return;
    sessionStorage.removeItem('scc-share-error');

    const banner = document.createElement('div');
    banner.className = 'fixed top-4 left-1/2 -translate-x-1/2 z-50 bg-red-50 border border-red-300 text-red-600 px-5 py-3 rounded-lg shadow-md text-sm flex items-center gap-3';
    banner.innerHTML = `<span>${escapeHtml(msg)}</span><button class="btn-icon text-lg text-red-600 hover:bg-red-100">&times;</button>`;
    banner.querySelector('button').addEventListener('click', () => banner.remove());
    document.body.appendChild(banner);
    setTimeout(() => banner.remove(), 8000);
}
showShareError();

window.addEventListener('pageshow', loadCharts);

eventBus.subscribe(EVENTS.ACTIVE_IDENTITY_CHANGED, () => {
    refreshIdentityDisplay();
    if (infoModalChecked) showSharing().then(() => syncNow(getActiveIdentity()));
});

for (const event of [EVENTS.SYNC_CHART_UPDATED, EVENTS.SYNC_CHART_REMOVED, EVENTS.SYNC_GROUPS_CHANGED]) eventBus.subscribe(event, showSharingSoon);
eventBus.subscribe(EVENTS.SYNC_SERVER_RECONNECTED, () => {
    const identity = getActiveIdentity();
    syncNow(identity);
    sendPublished(identity);
});

eventBus.subscribe(EVENTS.IDENTITY_KEYS_MIGRATED, () => {
    refreshIdentityDisplay();
    refreshChartList();
});
eventBus.subscribe(EVENTS.IDENTITY_RENAMED, refreshIdentityDisplay);

initSettingsModal({ onChartsChanged: loadCharts, onDisplayNameChanged: updateTitle, onIdentitiesChanged: refreshIdentityDisplay, onAdvancedSettingsChanged: updateSelectionButtons });
initHelpModal();
initIcons();

// Inline username editor
const usernamePopup = document.getElementById('username-popup');
const usernamePopupInput = document.getElementById('username-popup-input');

document.getElementById('explorer-title').addEventListener('click', () => {
    identitySwitcherDropdown.classList.add('hidden');
    usernamePopupInput.value = getDisplayNameCached() || '';
    usernamePopup.classList.remove('hidden');
    usernamePopupInput.focus();
    usernamePopupInput.select();
});

async function saveUsername() {
    await renameIdentity(getActiveIdentity(), usernamePopupInput.value.trim());
    usernamePopup.classList.add('hidden');
    updateTitle();
}

document.getElementById('username-popup-save').addEventListener('click', saveUsername);

usernamePopupInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveUsername();
    if (e.key === 'Escape') usernamePopup.classList.add('hidden');
});

identitySwitcherBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    usernamePopup.classList.add('hidden');
    identitySwitcherDropdown.classList.toggle('hidden');
});

document.addEventListener('click', (e) => {
    if (!usernamePopup.classList.contains('hidden') &&
        !usernamePopup.contains(e.target) &&
        e.target.id !== 'explorer-title') {
        usernamePopup.classList.add('hidden');
    }
    if (!identitySwitcherDropdown.classList.contains('hidden') &&
        !identitySwitcherDropdown.contains(e.target) &&
        !identitySwitcherBtn.contains(e.target)) {
        identitySwitcherDropdown.classList.add('hidden');
    }
});
