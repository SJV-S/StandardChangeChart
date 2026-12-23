
import { chartState } from '../chartState.js';
import { peek } from '../util/dom.js';
import { CORRECTS, ERRORS, COLOR_NONE, STROKE_ONLY_SYMBOLS, STROKE_MARKER_WIDTH, resolveColor, activeErrorBars } from '../config.js';
import { markerSvg } from '../engine/overlays.js';
import { getCountSeriesIds, getSeriesName, newCountSeriesId, MAX_COUNT_SERIES, previewNewSeriesConfigs, renameCountSeries } from '../series/countSeries.js';
import { eventBus, EVENTS } from '../eventBus.js';
import {
    prepareImport,
    cleanImportData,
    importToChartState,
    sampleValues,
    MAX_VALUE_COLUMNS,
    ImportProblem
} from './dataImport.js';
import { icons } from '../ui/icons.js';
import { attachTooltip } from '../ui/initIcons.js';
import { createToast } from '../ui/toaster.js';
import { downloadFile } from '../util/download.js';
import { openFilePicker } from '../util/filePicker.js';
import { getActiveSiloId, getSiloCount, siloDisplayName, siloIdOf } from '../util/silos.js';
import { chooseSilo, adoptSilo } from '../ui/siloControls.js';

const COLUMNS_PER_PAGE = 6;
const OTHER = 'other';
const TARGET_LABELS = [[CORRECTS, 'Corrects'], [ERRORS, 'Incorrects'], [OTHER, 'Other']];
const CORRECTS_NAME_HINTS = ['correct', 'right'];
const ERRORS_NAME_HINTS = ['incorrect', 'error', 'wrong', 'mistake'];
const TIMING_NAME_HINTS = ['minute', 'timing', 'floor'];

let fileData = null;
let dateKey = '';
let timingKey = '';
let selectedKeys = [];
let availablePage = 0;
let assignments = new Map();
let markerMenu = null;
let elements = {};

export function initImportUI() {
    cacheElements();
    attachTooltip(elements.keywordHelp, keywordGuideHTML, { html: true, maxWidth: 360, light: true });
    setupToggleButton();
    setupDropZone();
    setupMappingControls();
    setupHelpers();
    setupEventSubscriptions();
}

function cacheElements() {
    elements = {
        dropzoneState: document.getElementById('import-dropzone-state'),
        columnsState: document.getElementById('import-columns-state'),
        progressState: document.getElementById('import-progress-state'),

        dropzone: document.getElementById('import-dropzone'),
        columnsHeading: document.getElementById('import-columns-heading'),

        selectedList: document.getElementById('import-selected-list'),
        availableList: document.getElementById('import-available-list'),
        availableHeading: document.getElementById('import-available-heading'),
        selectAll: document.getElementById('import-select-all'),
        pager: document.getElementById('import-pager'),
        pagePrev: document.getElementById('import-page-prev'),
        pageNext: document.getElementById('import-page-next'),
        pageLabel: document.getElementById('import-page-label'),
        columnsNotes: document.getElementById('import-columns-notes'),
        keywordHelp: document.getElementById('import-keyword-help'),
        droppedNote: document.getElementById('import-dropped-note'),
        cancelBtn: document.getElementById('import-cancel-btn'),
        seriesLimit: document.getElementById('import-series-limit'),
        rowCheck: document.getElementById('import-row-check'),
        rowCount: document.getElementById('import-row-count'),
        rowNotes: document.getElementById('import-row-notes'),
        rowProblems: document.getElementById('import-row-problems'),
        replaceOption: document.getElementById('import-replace-option'),
        replaceCheckbox: document.getElementById('import-replace-checkbox'),
        replaceLabel: document.getElementById('import-replace-label'),
        confirmBtn: document.getElementById('import-confirm-btn'),

        downloadTemplateBtn: document.getElementById('import-download-template'),
        copyAiPromptBtn: document.getElementById('import-copy-ai-prompt')
    };
}

async function openModal() {
    const modal = document.getElementById('import-modal');
    if (!modal) return;

    const siloId = await chooseSilo('Choose which silo to import data');
    if (siloId === null) return;

    adoptSilo(siloId);

    const title = document.getElementById('import-modal-title');
    if (title) {
        title.textContent = getSiloCount(chartState) > 1
            ? `Put data on ${siloDisplayName(chartState, siloId).replace(/\s+/g, ' ').trim()}`
            : 'Import from spreadsheet';
    }

    modal.classList.remove('hidden');
    modal.classList.add('flex');
}

function closeModal() {
    closeMarkerMenu();
    const modal = document.getElementById('import-modal');
    if (!modal) return;
    modal.classList.add('hidden');
    modal.classList.remove('flex');
}

function setupToggleButton() {
    const btn = document.getElementById('import-toggle-btn');
    const closeBtn = document.getElementById('import-modal-close-btn');
    if (!btn) return;

    btn.addEventListener('click', openModal);
    closeBtn?.addEventListener('click', closeModal);
}

const SPREADSHEET_PICKER_TYPES = [{
    description: 'Spreadsheet',
    accept: {
        'text/csv': ['.csv'],
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
        'application/vnd.ms-excel': ['.xls'],
        'application/vnd.oasis.opendocument.spreadsheet': ['.ods'],
    }
}];

function setupDropZone() {
    const dropzone = elements.dropzone;
    if (!dropzone) return;

    dropzone.addEventListener('click', async () => {
        let file;
        try {
            file = await openFilePicker('filePathSpreadsheetImport', SPREADSHEET_PICKER_TYPES, '.csv,.xlsx,.xls,.ods');
        } catch (err) {
            console.error('File picker error:', err);
            createToast({
                message: 'Couldn\'t open the file browser. Drag the file onto the box instead.',
                type: 'error',
                anchor: dropzone,
            });
            return;
        }
        if (file) handleFile(file);
    });

    dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add('drag-over');
    });

    dropzone.addEventListener('dragleave', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('drag-over');
    });

    dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove('drag-over');

        const files = e.dataTransfer?.files;
        if (files && files.length > 0) {
            handleFile(files[0]);
        }
    });
}

function setupHelpers() {
    elements.downloadTemplateBtn?.addEventListener('click', downloadTemplate);
    elements.copyAiPromptBtn?.addEventListener('click', copyAiPrompt);
}

function downloadTemplate() {
    const isMinute = chartState.minuteChart;
    const headers = isMinute
        ? 'Date,Corrects,Errors,Minutes,Prompts'
        : 'Date,Corrects,Errors,Prompts';

    const dates = templateDates();
    const rows = isMinute
        ? [
            `${dates[0]},45,3,1,5`,
            `${dates[1]},52,1,1,3`,
            `${dates[2]},,2,1,`,
            `${dates[3]},60,,1,4`
        ]
        : [
            `${dates[0]},45,3,5`,
            `${dates[1]},52,1,3`,
            `${dates[2]},,2,`,
            `${dates[3]},60,,4`
        ];

    const csv = [headers, ...rows].join('\n');
    downloadFile(csv, 'scc-import-template.csv', 'text/csv');
}

function templateDates() {
    const type = (chartState.chartType || 'Daily').toLowerCase();
    switch (type) {
        case 'weekly':
            return ['2024-01-08', '2024-01-15', '2024-01-22', '2024-01-29'];
        case 'monthly':
            return ['2024-01-15', '2024-02-15', '2024-03-15', '2024-04-15'];
        case 'yearly':
            return ['2021-06-15', '2022-06-15', '2023-06-15', '2024-06-15'];
        default:
            return ['2024-01-15', '2024-01-16', '2024-01-17', '2024-01-18'];
    }
}

function buildAiPrompt() {
    const base = `I need you to format my data as a CSV for import into a Standard Celeration Chart (SCC). Here are the rules:

**Required columns:**
- Date — use YYYY-MM-DD format
- At least one of: Corrects, Errors, or another numeric column

**Optional columns:**
- Corrects — non-negative numbers (behavioral count/frequency data)
- Errors — non-negative numbers (error count/frequency data)
- Additional numeric columns (up to ${MAX_VALUE_COLUMNS} numeric columns in all) each become their own data series, named after the column header, plotted alongside corrects/errors (e.g. prompts, trials, dosage)`;

    const minuteLine = `
- Minutes — positive number, the timing floor for each observation`;

    const rules = `

**Formatting rules:**
- Leave cells empty for missing data (do NOT use 0, N/A, or dashes)
- All numeric values must be non-negative
- Dates must be parseable (YYYY-MM-DD preferred)
- First row must be column headers

**Before formatting, ask me to clarify:**
1. Which column is "corrects" vs "errors" if it's ambiguous
2. Whether any additional numeric columns should be included as their own series`;

    const minuteClarify = `
3. What the timing floor is (in minutes) if a Minutes column is needed`;

    const warnings = `

**Warn me if:**
- Any values are negative
- Any cells contain non-numeric data in numeric columns
- Any dates can't be parsed
`;

    const isMinute = chartState.minuteChart;
    return base + (isMinute ? minuteLine : '') + rules + (isMinute ? minuteClarify : '') + warnings;
}

function copyAiPrompt() {
    const btn = elements.copyAiPromptBtn;
    if (!btn) return;

    navigator.clipboard.writeText(buildAiPrompt()).then(() => {
        const original = btn.textContent;
        btn.textContent = 'Copied ✓';
        btn.classList.add('copied');
        setTimeout(() => {
            btn.textContent = original;
            btn.classList.remove('copied');
        }, 2000);
    });
}

/**
 * @param {object} chart
 * @returns {number}
 */
function siloEntryCount(chart) {
    const siloId = getActiveSiloId(chart);
    return chart.series.siloIds
        .slice(0, chart.series.xValues.length)
        .filter(id => siloIdOf(id) === siloId).length;
}

function updateReplaceOption() {
    if (!elements.replaceOption) return;
    const count = siloEntryCount(chartState);
    elements.replaceOption.style.display = count > 0 ? '' : 'none';
    if (elements.replaceLabel) {
        elements.replaceLabel.textContent = `Replace all ${count} ${count === 1 ? 'entry' : 'entries'}`;
    }
}

async function handleFile(file) {
    const validExtensions = ['.csv', '.xlsx', '.xls', '.ods'];
    const ext = '.' + file.name.split('.').pop().toLowerCase();

    if (!validExtensions.includes(ext)) {
        createToast({
            message: 'This isn\'t a spreadsheet. Use a CSV or Excel file.',
            type: 'error',
            anchor: elements.dropzone,
        });
        return;
    }

    try {
        showState('progress');

        fileData = await prepareImport(file);
        selectedKeys = [];
        availablePage = 0;
        assignments = new Map();

        elements.columnsHeading.textContent = `Pick columns from ${file.name}`;
        if (elements.replaceCheckbox) elements.replaceCheckbox.checked = false;
        updateReplaceOption();

        dateKey = guessDateKey();
        timingKey = guessTimingKey();
        renderColumnLists();
        showState('columns');

        if (fileData.droppedValueColumns > 0) {
            createToast({
                message: `Only ${MAX_VALUE_COLUMNS} columns with values can be imported. The other ${fileData.droppedValueColumns} were left out.`,
                duration: 5000,
            });
        }
    } catch (err) {
        console.error('Import error:', err);
        showState('dropzone');
        createToast({
            message: err instanceof ImportProblem ? err.message : 'This file couldn\'t be read. Use a CSV or Excel file.',
            type: 'error',
            anchor: elements.dropzone,
        });
    }
}

function setupMappingControls() {
    elements.availableList?.addEventListener('change', (e) => {
        const key = e.target.dataset.key;
        if (key) pickColumn(key);
    });

    elements.selectedList?.addEventListener('click', (e) => {
        const marker = e.target.closest('[data-marker]');
        if (marker) {
            if (markerMenu?.dataset.markerMenu === marker.dataset.marker) closeMarkerMenu();
            else openMarkerMenu(marker.dataset.marker, marker);
            return;
        }
        const remove = e.target.closest('[data-remove]')?.dataset.remove;
        if (!remove) return;
        if (remove === 'date') dateKey = '';
        else if (remove === 'timing') timingKey = '';
        else selectedKeys = selectedKeys.filter(key => key !== remove);
        renderColumnLists();
    });

    elements.selectAll?.addEventListener('change', () => {
        selectedKeys = elements.selectAll.checked && !pendingSlot() ? selectableKeys() : [];
        renderColumnLists();
    });

    elements.pagePrev?.addEventListener('click', () => {
        availablePage--;
        renderColumnLists();
    });
    elements.pageNext?.addEventListener('click', () => {
        availablePage++;
        renderColumnLists();
    });

    elements.cancelBtn?.addEventListener('click', resetImportUI);

    document.addEventListener('mousedown', (e) => {
        if (markerMenu && !markerMenu.contains(e.target) && !e.target.closest('[data-marker]')) closeMarkerMenu();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeMarkerMenu();
    });

    elements.confirmBtn?.addEventListener('click', performImport);
}

function columnByKey(key) {
    return fileData.columns.find(column => column.key === key);
}

function guessDateKey() {
    return fileData.dateColumns[0]?.key ?? '';
}

function guessTimingKey() {
    if (!chartState.minuteChart) return '';
    const guess = fileData.valueColumns.find(column => TIMING_NAME_HINTS.some(hint => column.label.toLowerCase().includes(hint)));
    return guess?.key ?? '';
}

function pendingSlot() {
    if (!dateKey) return 'date';
    if (chartState.minuteChart && !timingKey) return 'timing';
    return null;
}

function pickColumn(key) {
    const slot = pendingSlot();
    if (slot === 'date') dateKey = key;
    else if (slot === 'timing') timingKey = key;
    else selectedKeys = [...selectedKeys, key];
    renderColumnLists();
}

function selectableKeys() {
    return fileData.valueColumns.map(column => column.key).filter(key => key !== timingKey);
}

function selectedColumns() {
    return fileData.valueColumns.filter(column => selectedKeys.includes(column.key));
}

function availableColumns() {
    if (pendingSlot() === 'date') return fileData.dateColumns;
    return fileData.valueColumns.filter(column => column.key !== timingKey && !selectedKeys.includes(column.key));
}

function renderAvailableHeading() {
    const slot = pendingSlot();
    const heading = elements.availableHeading;
    heading.classList.toggle('text-gray-700', !!slot);
    heading.classList.toggle('text-gray-500', !slot);
    heading.innerHTML = slot === 'date' ? 'Pick the date column <span class="import-required">*</span>'
        : slot === 'timing' ? 'Pick the minutes column <span class="import-required">*</span>'
        : 'Available columns';
}

function sampleHint(column) {
    const hint = document.createElement('span');
    hint.className = 'inline-flex shrink-0 text-gray-400 cursor-help hover:text-gray-500';
    hint.innerHTML = icons.helpCircle(14);
    attachTooltip(hint, () => sampleValues(fileData.rows, column.key).join('\n'));
    hint.addEventListener('click', e => e.preventDefault());
    return hint;
}

function columnName(column) {
    const name = document.createElement('span');
    name.className = 'truncate';
    name.textContent = column.label;
    return name;
}

function removeButton(target) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.remove = target;
    button.className = 'ml-auto shrink-0 px-1 text-base leading-none text-gray-500 invisible group-hover:visible hover:text-red-600';
    button.innerHTML = '&times;';
    return button;
}

function selectedItem(column, config) {
    const remove = removeButton(column.key);
    remove.classList.remove('ml-auto');

    const item = document.createElement('li');
    item.className = 'group flex items-center gap-2 min-h-[2rem] px-2 py-1 text-sm text-gray-700 rounded hover:bg-gray-50';
    item.append(columnName(column));
    if (!column.named) item.append(sampleHint(column));
    item.append(markerButton(column.key, config), remove);
    return item;
}

function columnItem(column) {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.dataset.key = column.key;
    box.className = 'w-4 h-4 shrink-0 cursor-pointer';

    const label = document.createElement('label');
    label.className = 'flex items-center gap-2 min-h-[2rem] px-2 py-1 text-sm text-gray-700 rounded cursor-pointer hover:bg-gray-50';
    label.append(box, columnName(column));
    if (!column.named) label.append(sampleHint(column));

    const item = document.createElement('li');
    item.append(label);
    return item;
}

function slotItem(title, slot, column, emptyText) {
    const role = document.createElement('span');
    role.className = 'shrink-0 text-xs text-gray-500';
    role.innerHTML = `${column ? `used as ${title}` : title} <span class="import-required">*</span>`;

    const item = document.createElement('li');
    item.className = 'flex items-center gap-2 min-h-[2rem] px-2 py-1 text-sm text-gray-700';

    if (!column) {
        const empty = document.createElement('span');
        empty.className = 'truncate text-xs text-gray-500';
        empty.textContent = emptyText;
        item.append(role, empty);
        return item;
    }

    item.classList.add('group', 'rounded', 'hover:bg-gray-50');
    role.classList.add('ml-auto');
    const remove = removeButton(slot);
    remove.classList.remove('ml-auto');
    item.append(columnName(column));
    if (!column.named) item.append(sampleHint(column));
    item.append(role, remove);
    return item;
}

function renderColumnLists() {
    if (!fileData) return;

    resolveAssignments();
    const { resolved, previews } = seriesPreviews();

    elements.selectedList.replaceChildren(
        slotItem('Date', 'date', dateKey && columnByKey(dateKey), 'Pick on the right'),
        ...(chartState.minuteChart ? [slotItem('Minutes', 'timing', timingKey && columnByKey(timingKey), 'Pick on the right')] : []),
        ...selectedColumns().map(column => selectedItem(column, previews.get(column.key)))
    );

    const available = availableColumns();
    const pageCount = Math.max(1, Math.ceil(available.length / COLUMNS_PER_PAGE));
    availablePage = Math.max(0, Math.min(availablePage, pageCount - 1));
    const start = availablePage * COLUMNS_PER_PAGE;
    elements.availableList.replaceChildren(
        ...available.slice(start, start + COLUMNS_PER_PAGE).map(columnItem)
    );

    elements.pager.classList.toggle('hidden', pageCount < 2);
    elements.pageLabel.textContent = `Page ${availablePage + 1} of ${pageCount}`;
    elements.pagePrev.disabled = availablePage === 0;
    elements.pageNext.disabled = availablePage >= pageCount - 1;

    renderAvailableHeading();
    renderColumnNotes();
    const selectable = selectableKeys();
    elements.selectAll.checked = selectable.length > 0 && selectable.every(key => selectedKeys.includes(key));
    elements.selectAll.disabled = !!pendingSlot() || selectable.length === 0;
    const overLimit = renderSeriesLimit(resolved);
    const importable = renderRowCheck();
    elements.confirmBtn.disabled = !canContinue() || overLimit || !importable;
}

function importColumnMap(counts) {
    return { date: dateKey, timing: timingKey || null, counts };
}

function plural(count, one, many) {
    return `${count} ${count === 1 ? one : many}`;
}

function renderRowCheck() {
    if (!canContinue()) {
        elements.rowCheck.classList.add('hidden');
        elements.rowProblems.replaceChildren();
        return false;
    }

    const counts = Object.fromEntries(selectedKeys.map(key => [key, key]));
    const { valid, invalid, partial, notes } = cleanImportData(fileData.rows, importColumnMap(counts), fileData.firstRowNumber);
    const total = valid.length + invalid.length;

    const problems = [];
    if (invalid.length > 0) problems.push(invalid.length === 1 ? '1 row won\'t' : `${invalid.length} rows won't`);
    if (partial.length > 0) problems.push(partial.length === 1 ? '1 row has a cell that won\'t' : `${partial.length} rows have cells that won't`);

    const imported = valid.length === total ? (total === 1 ? '1 row will be imported.' : `All ${total} rows will be imported.`)
        : `${valid.length} of ${total} rows will be imported.`;
    elements.rowCount.textContent = total === 0 ? 'This file has no rows of data.'
        : valid.length === 0 ? `None of the ${plural(total, 'row', 'rows')} can be imported:`
        : problems.length === 0 ? imported
        : `${imported} ${problems.join(', and ')}:`;
    elements.rowNotes.textContent = notes.join(' ');
    elements.rowCount.classList.toggle('text-red-600', valid.length === 0);
    elements.rowCount.classList.toggle('text-gray-700', valid.length > 0);

    const lines = [
        ...invalid.map(({ row, error }) => ({ row, text: `Row ${row}: ${error}` })),
        ...partial.map(({ row, problems: cells }) => ({
            row,
            text: `Row ${row}: ${cells.map(({ id, error }) => `${error}, ${columnByKey(id).label} left blank`).join('; ')}`
        }))
    ].sort((a, b) => a.row - b.row);

    elements.rowProblems.replaceChildren(...lines.map(({ text }) => {
        const item = document.createElement('li');
        item.textContent = text;
        return item;
    }));
    elements.rowCheck.classList.remove('hidden');
    return valid.length > 0;
}

function presetStyle(preset) {
    return getCountSeriesIds(chartState).includes(preset)
        ? Object.values(chartState.traceStyles[preset] || {})[0]
        : previewNewSeriesConfigs(chartState, [preset])[0];
}

function guideRow(text, styles, more = false) {
    const row = document.createElement('div');
    row.className = 'flex items-center gap-2';
    const words = document.createElement('span');
    words.textContent = `${text}:`;
    row.append(words);
    for (const style of styles) {
        const marker = document.createElement('span');
        marker.className = 'inline-flex shrink-0';
        marker.innerHTML = markerPreviewSVG(style);
        row.append(marker);
    }
    if (more) row.append('…');
    return row;
}

function keywordGuideHTML() {
    const quoted = hints => hints.map(hint => `"${hint}"`).join(', ');
    const guide = document.createElement('div');
    guide.className = 'flex flex-col gap-1';
    const heading = document.createElement('p');
    heading.className = 'm-0 font-semibold';
    heading.textContent = 'Column names containing these words get this style:';
    guide.append(
        heading,
        guideRow(quoted(CORRECTS_NAME_HINTS), [presetStyle(CORRECTS)]),
        guideRow(quoted(ERRORS_NAME_HINTS), [presetStyle(ERRORS)]),
        guideRow('Any other words', previewNewSeriesConfigs(chartState, [undefined, undefined, undefined]), true),
    );
    return guide.outerHTML;
}

function renderColumnNotes() {
    const { columns, dateColumns, valueColumns, droppedValueColumns, hasHeaderRow } = fileData;
    const notes = [];

    if (dateColumns.length === 0) notes.push({ text: 'No column with dates was found.' });

    const leftOut = columns.length - dateColumns.length - valueColumns.length - droppedValueColumns;
    if (valueColumns.length === 0) notes.push({ text: 'No columns with values were found.' });

    const showDropped = valueColumns.length > 0 && leftOut > 0;
    elements.droppedNote.textContent = showDropped ? `${leftOut} ${leftOut === 1 ? 'column' : 'columns'} dropped due to having no values.` : '';
    elements.droppedNote.classList.toggle('hidden', !showDropped);

    if (droppedValueColumns > 0) notes.push({ text: `Only the first ${MAX_VALUE_COLUMNS} columns with values are shown.` });
    if (!hasHeaderRow) notes.push({ text: 'No header row found, so columns are named by their spreadsheet letter.' });

    elements.columnsNotes.replaceChildren(...notes.map(({ text }) => {
        const note = document.createElement('p');
        note.className = 'm-0';
        note.textContent = text;
        return note;
    }));
}

function canContinue() {
    return !!fileData
        && !!dateKey
        && (!chartState.minuteChart || !!timingKey)
        && selectedKeys.length > 0;
}

function existingSeries() {
    return getCountSeriesIds(chartState).map(id => ({ id, name: getSeriesName(chartState, id) }));
}

function guessTarget(column) {
    const label = column.label.toLowerCase();
    if (ERRORS_NAME_HINTS.some(hint => label.includes(hint))) return ERRORS;
    if (CORRECTS_NAME_HINTS.some(hint => label.includes(hint))) return CORRECTS;
    return OTHER;
}

function resolveAssignments() {
    const claimed = new Set();
    const resolved = new Map();

    for (const column of selectedColumns()) {
        let target = assignments.get(column.key) ?? guessTarget(column);
        if (target !== OTHER && claimed.has(target)) target = OTHER;
        if (target !== OTHER) claimed.add(target);
        resolved.set(column.key, target);
    }

    assignments = resolved;
}

function withTarget(key, target) {
    const targets = new Map(assignments);
    if (target !== OTHER) {
        for (const [other, value] of targets) {
            if (value === target) targets.set(other, OTHER);
        }
    }
    targets.set(key, target);
    return targets;
}

function resolveSeriesIds(targets = assignments) {
    const seriesIds = getCountSeriesIds(chartState);
    const presetIds = new Set([CORRECTS, ERRORS]);
    const otherSeries = existingSeries().filter(s => !presetIds.has(s.id));
    const claimed = new Set();
    const resolved = [];

    for (const column of selectedColumns()) {
        const target = targets.get(column.key);
        if (target !== OTHER) {
            resolved.push(seriesIds.includes(target)
                ? { column, id: target, rename: column.label }
                : { column, id: newCountSeriesId(), create: { preset: target, name: column.label } });
            continue;
        }
        const wanted = column.label.trim().toLowerCase();
        const match = otherSeries.find(s => !claimed.has(s.id) && s.name.trim().toLowerCase() === wanted);
        if (match) {
            claimed.add(match.id);
            resolved.push({ column, id: match.id });
        } else {
            resolved.push({ column, id: newCountSeriesId(), create: { name: column.label } });
        }
    }

    return resolved;
}

function seriesPreviews(targets = assignments) {
    const resolved = resolveSeriesIds(targets);
    const created = resolved.filter(series => series.create);
    const configs = previewNewSeriesConfigs(chartState, created.map(series => series.create.preset));
    const previews = new Map(created.map((series, i) => [series.column.key, configs[i]]));
    for (const series of resolved) {
        if (!series.create) previews.set(series.column.key, Object.values(chartState.traceStyles[series.id] || {})[0]);
    }
    return { resolved, previews };
}

const SQRT3 = Math.sqrt(3);

const PLOTLY_SYMBOL_PATHS = {
    circle: r => `M${r},0A${r},${r} 0 1,1 0,-${r}A${r},${r} 0 0,1 ${r},0Z`,
    square: r => `M${r},${r}H-${r}V-${r}H${r}Z`,
    diamond: r => { const n = 1.3 * r; return `M${n},0L0,${n}L-${n},0L0,-${n}Z`; },
    cross: r => {
        const n = 0.4 * r, i = 1.2 * r;
        return `M${i},${n}H${n}V${i}H-${n}V${n}H-${i}V-${n}H-${n}V-${i}H${n}V-${n}H${i}Z`;
    },
    x: r => {
        const n = 0.8 * r / Math.SQRT2;
        const se = `l${n},${n}`, ne = `l${n},-${n}`, nw = `l-${n},-${n}`, sw = `l-${n},${n}`;
        return `M0,${n}${se}${ne}${nw}${ne}${nw}${sw}${nw}${sw}${se}${sw}${se}Z`;
    },
    'triangle-up': r => { const n = 2 * r / SQRT3; return `M-${n},${r / 2}H${n}L0,-${r}Z`; },
    'triangle-down': r => { const n = 2 * r / SQRT3; return `M-${n},-${r / 2}H${n}L0,${r}Z`; },
    'triangle-left': r => { const n = 2 * r / SQRT3; return `M${r / 2},-${n}V${n}L-${r},0Z`; },
    'triangle-right': r => { const n = 2 * r / SQRT3; return `M-${r / 2},-${n}V${n}L${r},0Z`; },
    pentagon: r => {
        const n = 0.951 * r, i = 0.588 * r, o = -0.309 * r;
        return `M${n},${o}L${i},${0.809 * r}H-${i}L-${n},${o}L0,${-r}Z`;
    },
    hexagon: r => { const i = r / 2, a = r * SQRT3 / 2; return `M${a},-${i}V${i}L0,${r}L-${a},${i}V-${i}L0,-${r}Z`; },
    hexagon2: r => { const i = r / 2, a = r * SQRT3 / 2; return `M-${i},${a}H${i}L${r},0L${i},-${a}H-${i}L-${r},0Z`; },
    octagon: r => {
        const n = 0.924 * r, i = 0.383 * r;
        return `M-${i},-${n}H${i}L${n},-${i}V${i}L${i},${n}H-${i}L-${n},${i}V-${i}Z`;
    },
    star: r => {
        const s = 1.4 * r;
        const i = 0.225 * s, a = 0.951 * s, o = 0.363 * s, m = 0.588 * s, h = -0.309 * s, f = 0.118 * s, p = 0.809 * s;
        return `M${i},${h}H${a}L${o},${f}L${m},${p}L0,${0.382 * s}L-${m},${p}L-${o},${f}L-${a},${h}H-${i}L0,${-s}Z`;
    },
    'x-thin': r => `M${r},${r}L-${r},-${r}M${r},-${r}L-${r},${r}`,
    'line-ew': r => { const n = 1.4 * r; return `M${n},0H-${n}`; },
    'line-ns': r => { const n = 1.4 * r; return `M0,${n}V-${n}`; }
};

function svgColor(value) {
    return String(resolveColor(value)).replace(/[^#\w(),.%\s-]/g, '');
}

export function markerPreviewSVG(config) {
    if (config.onXAgg === 'ohlc' || activeErrorBars(config)) return markerSvg('', config);
    const symbol = PLOTLY_SYMBOL_PATHS[config.markerSymbol] ? config.markerSymbol : 'circle';
    const r = (config.markerSize || 8) / 2;
    const height = Math.max(20, Math.ceil(r * 2.8) + 4);
    const width = Math.max(40, height * 2);

    const parts = [];
    if (config.showLine && config.lineColor !== COLOR_NONE) {
        parts.push(`<line x1="4" y1="${height / 2}" x2="${width - 4}" y2="${height / 2}" stroke="${svgColor(config.lineColor)}" stroke-width="${Number(config.lineWidth) || 1}"/>`);
    }
    if (config.markerSymbol !== 'none') {
        const color = svgColor(config.markerColor);
        const paint = STROKE_ONLY_SYMBOLS.includes(symbol)
            ? `fill="none" stroke="${color}" stroke-width="${STROKE_MARKER_WIDTH}"`
            : config.markerEdgeColor && config.markerEdgeColor !== COLOR_NONE
                ? `fill="${color}" stroke="${svgColor(config.markerEdgeColor)}" stroke-width="1"`
                : `fill="${color}"`;
        parts.push(`<path transform="translate(${width / 2},${height / 2})" d="${PLOTLY_SYMBOL_PATHS[symbol](r)}" ${paint}/>`);
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join('')}</svg>`;
}

function markerButton(key, config) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.marker = key;
    button.className = 'ml-auto shrink-0 inline-flex rounded cursor-pointer hover:bg-gray-200';
    button.innerHTML = markerPreviewSVG(config);
    attachTooltip(button, () => 'Click to change how this column is plotted.');
    return button;
}

function openMarkerMenu(key, anchor) {
    closeMarkerMenu();

    const menu = document.createElement('div');
    menu.dataset.markerMenu = key;
    menu.className = 'fixed flex flex-col py-1 bg-white border border-gray-200 rounded-md shadow-lg';
    menu.style.zIndex = '10000';

    for (const [target, label] of TARGET_LABELS) {
        const option = document.createElement('button');
        option.type = 'button';
        option.className = 'flex items-center gap-2 px-3 py-1 text-sm text-left text-gray-700 hover:bg-gray-50';
        if (assignments.get(key) === target) option.classList.add('font-semibold', 'bg-gray-50');
        option.innerHTML = markerPreviewSVG(seriesPreviews(withTarget(key, target)).previews.get(key));
        option.append(label);
        option.addEventListener('click', () => {
            assignments = withTarget(key, target);
            closeMarkerMenu();
            renderColumnLists();
        });
        menu.append(option);
    }

    document.body.append(menu);
    const rect = anchor.getBoundingClientRect();
    const below = rect.bottom + 4;
    menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${below + menu.offsetHeight > window.innerHeight ? rect.top - menu.offsetHeight - 4 : below}px`;
    markerMenu = menu;
}

function closeMarkerMenu() {
    markerMenu?.remove();
    markerMenu = null;
}

function renderSeriesLimit(resolved) {
    const newCount = resolved.filter(series => series.create).length;
    const room = MAX_COUNT_SERIES - getCountSeriesIds(chartState).length;
    const overLimit = newCount > room;

    elements.seriesLimit.textContent = room > 0
        ? `This chart has room for ${room} more series.`
        : 'This chart has no room for more series.';
    elements.seriesLimit.classList.toggle('hidden', !overLimit);
    return overLimit;
}

async function performImport() {
    if (!fileData || !canContinue()) return;
    const chart = chartState;

    const counts = {};
    const create = {};
    const renames = [];
    for (const { column, id, create: config, rename } of resolveSeriesIds()) {
        counts[id] = column.key;
        if (config) create[id] = config;
        if (rename) renames.push([id, rename]);
    }
    const columnMap = importColumnMap(counts);

    try {
        showState('progress');

        const { valid, errors } = cleanImportData(fileData.rows, columnMap, fileData.firstRowNumber);

        if (valid.length === 0) {
            throw new ImportProblem(errors.join(' ') || 'This file has no rows of data.');
        }

        const shouldReplace = siloEntryCount(chart) > 0 && elements.replaceCheckbox?.checked === true;
        const result = importToChartState(chart, valid, { replace: shouldReplace, create });

        if (!result.success) {
            throw new ImportProblem(result.message);
        }

        for (const [id, name] of renames) renameCountSeries(chart, id, name);

        eventBus.emit(EVENTS.DATA_IMPORT_COMPLETED, {
            count: result.count,
            replaced: shouldReplace
        });
        eventBus.emit(EVENTS.DATA_CHART_REFRESH);

        createToast({
            message: `Imported ${plural(result.count, 'entry', 'entries')}`,
            duration: 5000,
        });

        resetImportUI();
    } catch (err) {
        console.error('Import error:', err);
        showState('columns');
        createToast({
            message: err instanceof ImportProblem ? err.message : 'The data couldn\'t be added to the chart.',
            type: 'error',
            anchor: elements.confirmBtn,
        });
    }
}

function showState(state) {
    const states = {
        dropzone: elements.dropzoneState,
        columns: elements.columnsState,
        progress: elements.progressState
    };

    Object.entries(states).forEach(([key, el]) => {
        if (el) {
            el.style.display = key === state ? 'flex' : 'none';
        }
    });
}

function resetImportUI() {
    fileData = null;
    dateKey = '';
    timingKey = '';
    selectedKeys = [];
    availablePage = 0;
    assignments = new Map();
    closeMarkerMenu();

    elements.selectedList?.replaceChildren();
    elements.availableList?.replaceChildren();

    showState('dropzone');
    closeModal();
}

function setupEventSubscriptions() {
    eventBus.subscribe(EVENTS.DATA_IMPORT_FAILED, (data) => {
        console.error('[ImportUI] Import failed:', data);
    }, true);

    eventBus.subscribe(EVENTS.DATA_CHART_REFRESH, () => {
        if (fileData) updateReplaceOption();
    }, true);
}

export function peekImport() {
    const btn = document.getElementById('import-toggle-btn');
    if (!btn) return;

    const show = () => { btn.style.backgroundColor = '#f3f4f6'; btn.style.color = '#1f2937'; };
    const hide = () => { btn.style.backgroundColor = ''; btn.style.color = ''; };

    peek(show, hide);
}
