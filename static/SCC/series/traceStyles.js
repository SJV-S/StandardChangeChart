
import { chartState } from '../chartState.js';
import {
    TIMING, LIMITS, WINDOW_UNITS, getDefaultTraceConfig, MARKER_SYMBOL_OPTIONS, STROKE_ONLY_SYMBOLS,
    ON_X_AGGS, MINUTE_CHART_EXCLUDED_AGGS, ERROR_BAR_OPTIONS, ERROR_BAR_AGGS, DEFAULT_ERROR_BAR_PERCENTILES,
    DEFAULT_ERROR_BAR_CAP, onXAggLabel, errorBarLabel, errorBarsUnavailableReason, errorBarPercentiles
} from '../config.js';
import { addCountSeries, canAddCountSeries, removeCountSeries } from './countSeriesActions.js';
import { getCountSeriesIds, getSeriesName, renameCountSeries, previewNewSeriesConfigs, MAX_COUNT_SERIES } from './countSeries.js';
import { COMBINE_OPS, combineOf, rowsDependingOn, rowsToCalculateFrom } from './calculatedSeries.js';
import { copyDependentRows } from './calculatedCopies.js';
import { createToast } from '../ui/toaster.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { getMarkerSVG, toggleSeriesVisibility, isSeriesShown, setSeriesShown } from '../ui/customLegend.js';
import { icons } from '../ui/icons.js';
import { modalCloseButtonMarkup } from '../ui/modalHelpers.js';
import { escapeHtml } from '../util/dom.js';
import { getEngine } from '../engine/liveChart.js';
import { maxCandleWidth } from '../engine/series.js';

const MARKER_SIZE_MAX = 100;
const DEFAULT_CALCULATED_WINDOW = 12;

const ALL_SERIES = '__all__';
const CALCULATED = '__calculated__';
const CALCULATED_HEADING = 'Calculated';

const CHEVRON_RIGHT_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>';
const PEN_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/></svg>';

let currentSeries = null;
let currentAggId = '0';
const pendingEdits = new Map();
const editedInputs = new Set();
let editedChartId = null;

function deferEdit(key, fn, delay) {
    clearTimeout(pendingEdits.get(key)?.timer);
    const timer = setTimeout(() => {
        pendingEdits.delete(key);
        fn();
    }, delay);
    pendingEdits.set(key, { timer, fn });
}

function cancelPendingEdits() {
    pendingEdits.forEach(({ timer }) => clearTimeout(timer));
    pendingEdits.clear();
    editedInputs.clear();
}

function flushPendingEdits() {
    const edits = [...pendingEdits.values()];
    cancelPendingEdits();
    edits.forEach(({ fn }) => fn());
}

function getEditorModal() {
    return document.getElementById('series-editor-modal');
}

function isEditorOpen() {
    return getEditorModal()?.style.display === 'flex';
}

function onEditorKeydown(e) {
    if (e.key === 'Escape') closeSeriesEditor();
}

function openSeriesEditor() {
    const modal = getEditorModal();
    if (!modal || isEditorOpen()) return;
    modal.style.display = 'flex';
    document.addEventListener('keydown', onEditorKeydown);
    markActiveRow();
}

function closeSeriesEditor() {
    const modal = getEditorModal();
    if (!modal || !isEditorOpen()) return;
    if (modal.contains(document.activeElement)) document.activeElement.blur();
    flushPendingEdits();
    modal.style.display = 'none';
    document.removeEventListener('keydown', onEditorKeydown);
    markActiveRow();
}

function getEditorDeleteAction() {
    if (!currentSeries || currentSeries === ALL_SERIES || currentSeries === CALCULATED) return null;
    if (combineOf(getConfig(currentSeries, currentAggId))) return { label: 'Delete series', run: removeCurrentSelection };
    const isOnlyRow = isCountSeries(currentSeries) && ownRowCount(currentSeries) <= 1;
    if (currentAggId !== null && isAdvancedOpen() && !isOnlyRow) return { label: 'Remove aggregation', run: removeCurrentSelection };
    if (!isCountSeries(currentSeries)) return null;
    if (currentAggId !== null && ownRowCount(currentSeries) > 1) {
        return { label: `Delete ${getAggLabel(getConfig(currentSeries, currentAggId))}`, run: removeCurrentSelection };
    }
    return { label: 'Delete series', run: deleteCurrentSeries };
}

function updateEditorDeleteButton() {
    const btn = document.getElementById('series-editor-delete');
    if (!btn) return;
    const action = getEditorDeleteAction();
    btn.style.display = action ? '' : 'none';
    btn.parentElement.style.display = action ? '' : 'none';
    document.getElementById('series-editor-delete-label').textContent = action?.label ?? '';
}

function refreshEditorHeader() {
    updateEditorDeleteButton();
    const title = document.getElementById('series-editor-title');
    if (!title || !currentSeries) return;
    if (currentSeries === ALL_SERIES) {
        title.textContent = 'Aggregations';
        return;
    }
    if (currentSeries === CALCULATED) {
        title.textContent = CALCULATED_HEADING;
        return;
    }
    const config = currentAggId === null ? null : getConfig(currentSeries, currentAggId);
    const name = combineOf(config) ? config.seriesName : getSeriesDisplayName(currentSeries);
    title.textContent = config && isAdvancedOpen() && !combineOf(config) ? `${name}: ${getAggLabel(config)}` : name;
    title.title = title.textContent;
}

function getAvailableAggTypes() {
    return ON_X_AGGS.filter(a => !chartState.minuteChart || !MINUTE_CHART_EXCLUDED_AGGS.includes(a));
}

function isCountSeries(seriesName) {
    return getCountSeriesIds(chartState).includes(seriesName);
}

function getSeriesConfigs(seriesName) {
    return chartState.traceStyles[seriesName];
}

function setSeriesConfigs(seriesName, configs) {
    chartState.traceStyles[seriesName] = configs;
}

function getConfig(seriesName, aggId) {
    const configs = getSeriesConfigs(seriesName);
    return configs ? configs[aggId] : null;
}

function setConfig(seriesName, aggId, config) {
    const configs = getSeriesConfigs(seriesName) || {};
    configs[aggId] = config;
    setSeriesConfigs(seriesName, configs);
}

function deleteConfig(seriesName, aggId) {
    const configs = getSeriesConfigs(seriesName);
    if (configs && configs[aggId]) {
        delete configs[aggId];
    }
    delete chartState.seriesVisibility[seriesName]?.[aggId];
}

function getFirstConfig(seriesName) {
    const configs = chartState.traceStyles?.[seriesName];
    if (!configs) return null;
    const ownKey = Object.keys(configs).find(aggId => !combineOf(configs[aggId])) ?? Object.keys(configs)[0];
    return ownKey ? configs[ownKey] : null;
}

function getAggCount(seriesName) {
    const configs = getSeriesConfigs(seriesName);
    return configs ? Object.keys(configs).length : 0;
}

function getAggIds(seriesName) {
    const configs = getSeriesConfigs(seriesName);
    return configs ? Object.keys(configs) : [];
}

function getNextAggId(seriesName) {
    const configs = getSeriesConfigs(seriesName);
    if (!configs || Object.keys(configs).length === 0) return '0';
    return String(Math.max(...Object.keys(configs).map(Number)) + 1);
}

function getFirstAggId(seriesName) {
    const configs = getSeriesConfigs(seriesName);
    const keys = configs ? Object.keys(configs) : [];
    return keys.find(aggId => !combineOf(configs[aggId])) ?? keys[0] ?? '0';
}

function getNavSeries() {
    return [...getCountSeriesIds(chartState), TIMING];
}

function getVisibleNavSeries() {
    return getNavSeries().filter(s => s !== TIMING || chartState.minuteChart);
}

const SERIES_PANEL_IDS = ['add-agg-panel', 'series-config-panel', 'all-series-agg-panel', 'calculated-new-panel'];

function showSeriesPanel(panelId) {
    SERIES_PANEL_IDS.forEach(id => {
        const panel = document.getElementById(id);
        if (panel) panel.style.display = id === panelId ? '' : 'none';
    });
    if (panelId !== 'series-config-panel') {
        const preview = document.getElementById('series-config-preview');
        if (preview) preview.innerHTML = '';
    }
}

function selectDefaultSeries() {
    closeSeriesEditor();
    const seriesName = getVisibleNavSeries().find(s => getAggCount(s) > 0);
    if (seriesName) {
        selectAggregation(seriesName, getFirstAggId(seriesName));
        return;
    }
    currentSeries = null;
    currentAggId = null;
    showSeriesPanel(null);
}

function getAggLabel(config) {
    const bars = errorBarLabel(config);
    const onXLabel = onXAggLabel(config.onXAgg || 'raw') + (bars ? `, ${bars}` : '');

    const parts = [];
    if (config.acrossXAgg) {
        const acrossXLabel = config.acrossXAgg.fn === 'percentile'
            ? `P${config.acrossXAgg.p}`
            : config.acrossXAgg.fn.charAt(0).toUpperCase() + config.acrossXAgg.fn.slice(1);
        const unit = WINDOW_UNITS[chartState.chartType]?.abbrev || 'x';
        parts.push(`${acrossXLabel} ${unit}${config.acrossXAgg.window}`);
    }

    return parts.length > 0 ? `${onXLabel} (${parts.join(', ')})` : onXLabel;
}

function isSameAgg(cfg, onXAgg, acrossXAgg) {
    if ((cfg.onXAgg || 'raw') !== onXAgg) return false;
    if (!acrossXAgg && !cfg.acrossXAgg) return true;
    if (!acrossXAgg || !cfg.acrossXAgg) return false;
    return cfg.acrossXAgg.fn === acrossXAgg.fn && cfg.acrossXAgg.window === acrossXAgg.window && cfg.acrossXAgg.p === acrossXAgg.p;
}

function findAggIds(seriesName, onXAgg, acrossXAgg) {
    const configs = getSeriesConfigs(seriesName) || {};
    return Object.keys(configs).filter(aggId => !combineOf(configs[aggId]) && isSameAgg(configs[aggId], onXAgg, acrossXAgg));
}

export function isDuplicateAgg(seriesName, onXAgg, acrossXAgg) {
    return findAggIds(seriesName, onXAgg, acrossXAgg).length > 0;
}

function isAdvancedOpen() {
    return document.getElementById('series-advanced-details')?.open ?? false;
}

function isActiveRow(el) {
    if (!isEditorOpen() || el.dataset.series !== currentSeries) return false;
    if (el.classList.contains('series-agg-row') || el.dataset.calculated !== undefined) return el.dataset.agg === currentAggId;
    if (combineOf(getConfig(currentSeries, currentAggId))) return false;
    if (el.dataset.aggInline !== undefined) return true;
    return currentAggId === null || currentSeries === ALL_SERIES || !isAdvancedOpen();
}

function markActiveRow() {
    document.querySelectorAll('#series-flat-list .series-heading, #series-flat-list .series-agg-row, #series-advanced-list .series-heading').forEach(el => {
        el.classList.toggle('active', isActiveRow(el));
    });
}

function createEditButton(label, onEdit) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'series-edit-btn';
    btn.title = `Edit ${label}`;
    btn.setAttribute('aria-label', btn.title);
    btn.innerHTML = PEN_ICON;
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onEdit();
        openSeriesEditor();
    });
    return btn;
}

/** @param {HTMLButtonElement} btn @returns {boolean} */
function isEyeHidden(btn) {
    const { series, agg } = btn.dataset;
    return agg === undefined ? !isSeriesShown(series) : chartState.seriesVisibility[series]?.[agg] === false;
}

/** @param {HTMLButtonElement} btn */
function updateEyeButton(btn) {
    const hidden = isEyeHidden(btn);
    btn.title = `${hidden ? 'Show' : 'Hide'} ${btn.dataset.label}`;
    btn.setAttribute('aria-label', btn.title);
    btn.innerHTML = hidden ? icons.otherEyeSlash(20) : icons.otherEye(20);
}

function updateEyeButtons() {
    document.querySelectorAll('#series-flat-list .series-eye-btn').forEach(updateEyeButton);
}

/**
 * @param {string} label
 * @param {string} seriesName
 * @param {string} [aggId]
 * @returns {HTMLButtonElement}
 */
function createEyeButton(label, seriesName, aggId) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'series-edit-btn series-eye-btn';
    btn.dataset.series = seriesName;
    btn.dataset.label = label;
    if (aggId !== undefined) btn.dataset.agg = aggId;
    updateEyeButton(btn);
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (aggId === undefined) setSeriesShown(seriesName, !isSeriesShown(seriesName));
        else toggleSeriesVisibility(seriesName, aggId);
    });
    return btn;
}

function createNavLabel(text) {
    const nameSpan = document.createElement('span');
    nameSpan.className = 'series-name';
    nameSpan.textContent = text;
    nameSpan.title = text;
    return nameSpan;
}

function createNavMarker(seriesName, config) {
    const marker = document.createElement('span');
    marker.className = 'series-nav-marker';
    marker.innerHTML = getMarkerSVG(seriesName, config);
    return marker;
}

/**
 * @param {string} text
 * @param {string} title
 * @param {() => void} onOpen
 * @returns {HTMLButtonElement}
 */
function createAggValueButton(text, title, onOpen) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'series-agg-value';
    btn.textContent = text;
    btn.title = title;
    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onOpen();
        openSeriesEditor();
    });
    return btn;
}

/** @returns {string|null} */
function getSharedAggLabel() {
    const labels = new Set();
    getNavSeries().forEach(seriesName => {
        if (seriesName === TIMING && !chartState.minuteChart) return;
        Object.values(getSeriesConfigs(seriesName) || {}).filter(config => !combineOf(config)).forEach(config => labels.add(getAggLabel(config)));
    });
    return labels.size === 1 ? [...labels][0] : null;
}

function flashSeriesAggs(seriesName, aggIds) {
    aggIds.forEach(aggId => eventBus.emit(EVENTS.UI_SERIES_FLASH_REQUESTED, { seriesName, aggId }));
}

function renderSeriesNav() {
    const flatList = document.getElementById('series-flat-list');
    if (!flatList) return;

    flatList.innerHTML = '';
    const advancedList = document.getElementById('series-advanced-list');
    if (advancedList) advancedList.innerHTML = '';

    if (isAdvancedOpen() && advancedList) {
        const allHeading = document.createElement('div');
        allHeading.className = 'series-heading series-aggregations-heading';
        allHeading.dataset.series = ALL_SERIES;
        allHeading.append(createNavLabel('Aggregations'));
        const sharedLabel = getSharedAggLabel();
        if (sharedLabel) {
            const value = document.createElement('span');
            value.className = 'series-agg-summary';
            value.textContent = `All: ${sharedLabel}`;
            allHeading.append(value);
        }
        const openBtn = createEditButton('aggregations', selectAllSeries);
        openBtn.classList.add('series-open-btn');
        openBtn.innerHTML = CHEVRON_RIGHT_ICON;
        allHeading.append(openBtn);
        allHeading.addEventListener('click', () => {
            selectAllSeries();
            openSeriesEditor();
        });
        advancedList.appendChild(allHeading);

        const calculatedHeading = document.createElement('div');
        calculatedHeading.className = 'series-heading series-aggregations-heading';
        calculatedHeading.dataset.series = CALCULATED;
        calculatedHeading.append(createNavLabel(CALCULATED_HEADING));
        const calculatedOpen = createEditButton(CALCULATED_HEADING.toLowerCase(), selectCalculatedPanel);
        calculatedOpen.classList.add('series-open-btn');
        calculatedOpen.innerHTML = CHEVRON_RIGHT_ICON;
        calculatedHeading.append(calculatedOpen);
        calculatedHeading.addEventListener('click', () => {
            selectCalculatedPanel();
            openSeriesEditor();
        });
        advancedList.appendChild(calculatedHeading);
    }

    getNavSeries().forEach(seriesName => {
        const configs = getSeriesConfigs(seriesName);
        const aggIds = configs ? Object.keys(configs).filter(aggId => !combineOf(configs[aggId])) : [];
        const displayName = getSeriesDisplayName(seriesName);
        const hidden = seriesName === TIMING && !chartState.minuteChart;

        const heading = document.createElement('div');
        heading.className = 'series-heading';
        heading.dataset.series = seriesName;
        const headingConfig = configs?.[aggIds[0]];
        if (headingConfig) heading.append(createNavMarker(seriesName, headingConfig));
        heading.append(createNavLabel(displayName));
        const aggInline = isAdvancedOpen() && aggIds.length === 1 && !hidden;
        if (aggInline) {
            const label = getAggLabel(configs[aggIds[0]]);
            heading.dataset.aggInline = '';
            heading.append(createAggValueButton(label, `Edit ${displayName} ${label}`, () => selectAggregation(seriesName, aggIds[0])));
        }
        if (aggIds.length) heading.append(createEyeButton(displayName, seriesName));
        heading.append(createEditButton(displayName, () => selectSeriesHeading(seriesName)));
        if (seriesName === TIMING) heading.dataset.seriesType = 'timing';
        if (hidden) heading.style.display = 'none';
        heading.addEventListener('click', () => flashSeriesAggs(seriesName, aggIds));
        flatList.appendChild(heading);

        aggIds.forEach(aggId => {
            const label = getAggLabel(configs[aggId]);

            const row = document.createElement('div');
            row.className = 'series-row series-agg-row';
            row.dataset.series = seriesName;
            row.dataset.agg = aggId;
            if (hidden || !isAdvancedOpen() || aggInline) row.style.display = 'none';
            if (aggIds.length > 1) row.append(createNavMarker(seriesName, configs[aggId]));
            row.append(
                createNavLabel(label),
                createEyeButton(`${displayName} ${label}`, seriesName, aggId),
                createEditButton(`${displayName} ${label}`, () => selectAggregation(seriesName, aggId))
            );
            row.addEventListener('click', () => flashSeriesAggs(seriesName, [aggId]));
            flatList.appendChild(row);
        });

        Object.entries(configs || {}).filter(([, config]) => combineOf(config)).forEach(([aggId, config]) => {
            flatList.appendChild(createCalculatedHeading(seriesName, aggId, config));
        });
    });

    markActiveRow();
}

/**
 * @param {string} seriesName
 * @param {string} aggId
 * @param {object} config
 * @returns {HTMLDivElement}
 */
function createCalculatedHeading(seriesName, aggId, config) {
    const heading = document.createElement('div');
    heading.className = 'series-heading';
    heading.dataset.series = seriesName;
    heading.dataset.agg = aggId;
    heading.dataset.calculated = '';
    heading.append(createNavMarker(seriesName, config));
    heading.append(createNavLabel(config.seriesName));
    const tag = document.createElement('span');
    tag.className = 'shrink-0 text-xs font-semibold text-blue-700 border border-blue-300 rounded px-1';
    tag.textContent = `A${COMBINE_OPS[config.combine.op]}B`;
    tag.title = 'Calculated from two rows';
    heading.append(tag);
    heading.append(createEyeButton(config.seriesName, seriesName, aggId));
    heading.append(createEditButton(config.seriesName, () => selectAggregation(seriesName, aggId)));
    heading.addEventListener('click', () => flashSeriesAggs(seriesName, [aggId]));
    return heading;
}

function selectAggregation(seriesName, aggId) {
    flushPendingEdits();
    currentSeries = seriesName;
    currentAggId = aggId;

    markActiveRow();
    showSeriesPanel('series-config-panel');

    loadConfigPanel(seriesName, aggId);
    refreshEditorHeader();
}

function selectSeriesHeading(seriesName) {
    flushPendingEdits();
    if (ownRowCount(seriesName) === 1 || (!isAdvancedOpen() && getAggCount(seriesName) > 0)) {
        selectAggregation(seriesName, getFirstAggId(seriesName));
        return;
    }

    currentSeries = seriesName;
    currentAggId = null;

    markActiveRow();
    loadAddAggPanel(seriesName);
    refreshEditorHeader();
}

function setAggLabels() {
    const unit = (WINDOW_UNITS[chartState.chartType]?.name || 'Position').toLowerCase();
    document.querySelectorAll('[data-agg-label="on-x"]').forEach(l => { l.textContent = `For each ${unit}`; });
    document.querySelectorAll('[data-agg-label="across-x"]').forEach(l => { l.textContent = `Across ${unit}s`; });
}

function populateAggSelects(onXSelect, acrossXSelect) {
    const aggTypes = getAvailableAggTypes();

    if (onXSelect) {
        onXSelect.innerHTML = aggTypes.map(a => `<option value="${a}">${onXAggLabel(a)}</option>`).join('');
    }

    if (acrossXSelect) {
        const rollingAggs = aggTypes.filter(a => !['raw', 'first', 'last', 'count', 'ohlc'].includes(a));
        acrossXSelect.innerHTML =
            `<option value="none">None</option>` +
            rollingAggs.map(a =>
                `<option value="${a}">${a.charAt(0).toUpperCase() + a.slice(1)}</option>`
            ).join('') +
            `<option value="percentile-band">Percentile band</option>`;
    }
}

/**
 * @param {HTMLSelectElement|null} select
 */
function populateErrorBarSelect(select) {
    if (!select || select.dataset.populated) return;
    select.dataset.populated = 'true';
    select.innerHTML = ERROR_BAR_OPTIONS.map(o => `<option value="${o.value}">${o.label}</option>`).join('');
}

/**
 * @param {string} lowerId
 * @param {string} upperId
 * @returns {[number, number]}
 */
function readErrorBarPercentiles(lowerId, upperId) {
    return errorBarPercentiles({ errorBarPercentiles: [
        parseInt(document.getElementById(lowerId)?.value),
        parseInt(document.getElementById(upperId)?.value)
    ] });
}

/**
 * @param {{onX: string, acrossX: string, window: string, lower: string, upper: string, errorBars: string, barLower: string, barUpper: string}} ids
 * @returns {{onXAgg: string, acrossXAggs: Array<Object|null>, style: {errorBars: string, errorBarPercentiles: number[]}}}
 */
function readAggSelection(ids) {
    const selection = readAggCombination(ids);
    const errorBars = document.getElementById(ids.errorBars)?.value || 'none';
    const usable = selection.acrossXAggs.every(acrossXAgg => !errorBarsUnavailableReason({ onXAgg: selection.onXAgg, acrossXAgg }));
    return {
        ...selection,
        style: {
            errorBars: usable ? errorBars : 'none',
            errorBarPercentiles: readErrorBarPercentiles(ids.barLower, ids.barUpper)
        }
    };
}

/**
 * @param {{onX: string, acrossX: string, window: string, lower: string, upper: string}} ids
 * @returns {{onXAgg: string, acrossXAggs: Array<Object|null>}}
 */
function readAggCombination(ids) {
    const onXAgg = document.getElementById(ids.onX)?.value;
    const acrossXVal = document.getElementById(ids.acrossX)?.value;
    const window = Math.max(2, parseInt(document.getElementById(ids.window)?.value) || 7);

    if (onXAgg === 'raw' || onXAgg === 'ohlc' || !acrossXVal || acrossXVal === 'none') {
        return { onXAgg, acrossXAggs: [null] };
    }

    if (acrossXVal === 'percentile-band') {
        let lower = parseInt(document.getElementById(ids.lower)?.value);
        let upper = parseInt(document.getElementById(ids.upper)?.value);
        if (isNaN(lower)) lower = 5;
        if (isNaN(upper)) upper = 95;
        lower = Math.min(Math.max(lower, 0), 49);
        upper = Math.min(Math.max(upper, 51), 100);
        return {
            onXAgg,
            acrossXAggs: [{ fn: 'percentile', p: lower, window }, { fn: 'percentile', p: upper, window }]
        };
    }

    return { onXAgg, acrossXAggs: [{ fn: acrossXVal, window }] };
}

const ALL_SERIES_INPUT_IDS = {
    onX: 'all-on-x-agg-select',
    acrossX: 'all-across-x-agg-select',
    window: 'all-window-size-input',
    lower: 'all-percentile-band-lower',
    upper: 'all-percentile-band-upper',
    errorBars: 'all-error-bars-select',
    barLower: 'all-error-bar-lower',
    barUpper: 'all-error-bar-upper'
};

function resetAllSeriesRolling() {
    const setValue = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.value = value;
    };
    setValue(ALL_SERIES_INPUT_IDS.acrossX, 'none');
    setValue(ALL_SERIES_INPUT_IDS.window, WINDOW_UNITS[chartState.chartType]?.defaultWindow || 7);
    setValue(ALL_SERIES_INPUT_IDS.lower, 5);
    setValue(ALL_SERIES_INPUT_IDS.upper, 95);
    setValue(ALL_SERIES_INPUT_IDS.errorBars, 'none');
    setValue(ALL_SERIES_INPUT_IDS.barLower, DEFAULT_ERROR_BAR_PERCENTILES[0]);
    setValue(ALL_SERIES_INPUT_IDS.barUpper, DEFAULT_ERROR_BAR_PERCENTILES[1]);
}

function selectAllSeries() {
    flushPendingEdits();
    currentSeries = ALL_SERIES;
    currentAggId = null;

    markActiveRow();
    showSeriesPanel('all-series-agg-panel');
    refreshEditorHeader();

    populateAggSelects(
        document.getElementById(ALL_SERIES_INPUT_IDS.onX),
        document.getElementById(ALL_SERIES_INPUT_IDS.acrossX)
    );
    populateErrorBarSelect(document.getElementById(ALL_SERIES_INPUT_IDS.errorBars));
    resetAllSeriesRolling();
    setAggLabels();

    const unitConfig = WINDOW_UNITS[chartState.chartType];
    const windowLabel = document.querySelector('#all-window-size-row label');
    if (windowLabel) windowLabel.textContent = `${unitConfig?.name || 'Position'} Window`;

    updateAllSeriesPanel();
}

function selectCalculatedPanel() {
    flushPendingEdits();
    currentSeries = CALCULATED;
    currentAggId = null;
    markActiveRow();
    showSeriesPanel('calculated-new-panel');
    refreshEditorHeader();
    setAggLabels();
    loadNewCalculation();
}

function loadNewCalculation() {
    const rows = rowsToCalculateFrom(chartState);
    const leftRows = rows.filter(row => !combineOf(getConfig(row.seriesKey, row.aggId)));
    document.getElementById('calculated-new-left').innerHTML = rowOptions(leftRows);
    fillCalculationMenus('calculated-new', { op: 'divide', rows, right: rows[1] ?? rows[0], acrossXAgg: null });
    document.getElementById('calculated-create').disabled = leftRows.length === 0;
    const name = document.getElementById('calculated-new-name');
    name.value = leftRows.length ? suggestedCalculatedName() : '';
    delete name.dataset.typed;
}

/** @returns {string} */
function suggestedCalculatedName() {
    const left = rowFromValue(document.getElementById('calculated-new-left').value);
    return calculationName(left, readCalculation('calculated-new').combine);
}

/**
 * @param {{seriesKey: string, aggId: string}} left
 * @param {{op: string, series: string, agg: string}} combine
 * @returns {string}
 */
function calculationName(left, combine) {
    return clampSeriesName(`${rowLabel(left.seriesKey, left.aggId)} ${COMBINE_OPS[combine.op]} ${rowLabel(combine.series, combine.agg)}`);
}

function createCalculatedSeries() {
    const nameInput = document.getElementById('calculated-new-name');
    const name = nameInput.value.trim();
    if (!name) {
        nameInput.focus();
        return;
    }
    const left = rowFromValue(document.getElementById('calculated-new-left').value);
    const { combine, acrossXAgg } = readCalculation('calculated-new');
    const aggId = addCalculatedRow(left, combine.op, { seriesKey: combine.series, aggId: combine.agg }, name, acrossXAgg);
    if (aggId !== null) selectAggregation(left.seriesKey, aggId);
}

/** @param {string} onXAgg @returns {string} */
function errorBarsHint(onXAgg) {
    if (ERROR_BAR_AGGS.includes(onXAgg)) {
        const unit = (WINDOW_UNITS[chartState.chartType]?.name || 'Position').toLowerCase();
        return `To add error bars, set Across ${unit}s to None.`;
    }
    const names = ERROR_BAR_AGGS.map(onXAggLabel);
    return `To add error bars, choose ${names.slice(0, -1).join(', ')} or ${names.at(-1)} above.`;
}

function updateAllSeriesPanel() {
    const onXAgg = document.getElementById(ALL_SERIES_INPUT_IDS.onX)?.value;
    const isRaw = onXAgg === 'raw';
    const isCandle = onXAgg === 'ohlc';
    const acrossXVal = document.getElementById(ALL_SERIES_INPUT_IDS.acrossX)?.value;
    const hasRolling = !isRaw && !isCandle && acrossXVal && acrossXVal !== 'none';

    const setShown = (id, shown) => {
        const el = document.getElementById(id);
        if (el) el.style.display = shown ? '' : 'none';
    };
    setShown('all-across-x-agg-row', !isRaw && !isCandle);
    setShown('all-window-size-row', hasRolling);
    setShown('all-percentile-band-row', hasRolling && acrossXVal === 'percentile-band');

    const { acrossXAggs } = readAggCombination(ALL_SERIES_INPUT_IDS);
    const reason = errorBarsUnavailableReason({ onXAgg, acrossXAgg: acrossXAggs[0] });
    const errorBarSelect = document.getElementById(ALL_SERIES_INPUT_IDS.errorBars);
    if (errorBarSelect) {
        errorBarSelect.disabled = !!reason;
        if (reason) errorBarSelect.value = 'none';
    }
    const hintEl = document.getElementById('all-error-bars-hint');
    if (hintEl) hintEl.textContent = reason ? errorBarsHint(onXAgg) : '';
    setShown('all-error-bars-hint', !!reason);
    setShown('all-error-bars-select', !reason);
    setShown('all-error-bars-row', !isCandle);
    setShown('all-error-bar-percentiles-row', !reason && !isCandle && errorBarSelect?.value === 'percentile');

    renderAllSeriesChecklist();
}

function getAllSeriesRowStates() {
    const { onXAgg, acrossXAggs } = readAggSelection(ALL_SERIES_INPUT_IDS);
    return getVisibleNavSeries().map(seriesName => {
        const matchIds = acrossXAggs.flatMap(a => findAggIds(seriesName, onXAgg, a));
        const checked = acrossXAggs.every(a => isDuplicateAgg(seriesName, onXAgg, a));
        const isLastDisplay = checked && ownRowCount(seriesName) - matchIds.length <= 0;
        return { seriesName, checked, locked: isLastDisplay };
    });
}

const ACTIVE_ROLLING_PREFIX = 'active:';

function getActiveRollingCombos() {
    const combos = new Map();
    getVisibleNavSeries().forEach(seriesName => {
        Object.values(getSeriesConfigs(seriesName) || {}).forEach(cfg => {
            const across = cfg.acrossXAgg;
            if (!across || combineOf(cfg)) return;
            const onXAgg = cfg.onXAgg || 'raw';
            const key = JSON.stringify([onXAgg, across.fn, across.window]);
            if (!combos.has(key)) combos.set(key, { key, onXAgg, fn: across.fn, window: across.window, percentiles: new Set(), config: cfg });
            if (across.fn === 'percentile') combos.get(key).percentiles.add(across.p);
        });
    });

    return [...combos.values()].map(combo => {
        if (combo.fn !== 'percentile') return { ...combo, label: getAggLabel(combo.config) };
        const ps = [...combo.percentiles];
        const lower = Math.min(...ps.filter(p => p < 50), 5);
        const upper = Math.max(...ps.filter(p => p > 50), 95);
        const onXLabel = getAggLabel({ onXAgg: combo.onXAgg });
        const unit = WINDOW_UNITS[chartState.chartType]?.abbrev || 'x';
        return { ...combo, lower, upper, label: `${onXLabel} (P${lower}–P${upper} ${unit}${combo.window})` };
    });
}

function renderActiveRollingOptions() {
    const select = document.getElementById(ALL_SERIES_INPUT_IDS.onX);
    if (!select) return;

    select.querySelectorAll('option[data-active-rolling]').forEach(o => o.remove());
    const combos = getActiveRollingCombos();
    if (combos.length === 0) return;

    const separator = document.createElement('option');
    separator.disabled = true;
    separator.textContent = '---';
    separator.dataset.activeRolling = 'true';
    select.appendChild(separator);

    combos.forEach(combo => {
        const option = document.createElement('option');
        option.value = ACTIVE_ROLLING_PREFIX + combo.key;
        option.textContent = combo.label;
        option.dataset.activeRolling = 'true';
        select.appendChild(option);
    });
}

function applyActiveRollingCombo(key) {
    const combo = getActiveRollingCombos().find(c => c.key === key);
    if (!combo) return;
    const setValue = (id, value) => {
        const el = document.getElementById(id);
        if (el) el.value = value;
    };
    setValue(ALL_SERIES_INPUT_IDS.onX, combo.onXAgg);
    setValue(ALL_SERIES_INPUT_IDS.acrossX, combo.fn === 'percentile' ? 'percentile-band' : combo.fn);
    setValue(ALL_SERIES_INPUT_IDS.window, combo.window);
    if (combo.fn === 'percentile') {
        setValue(ALL_SERIES_INPUT_IDS.lower, combo.lower);
        setValue(ALL_SERIES_INPUT_IDS.upper, combo.upper);
    }
}

function renderAllSeriesChecklist() {
    renderActiveRollingOptions();

    const list = document.getElementById('all-series-checklist');
    if (!list) return;

    const rows = getAllSeriesRowStates();
    list.innerHTML = '';
    rows.forEach(({ seriesName, checked, locked }) => {
        const label = document.createElement('label');
        label.className = `flex items-center gap-2 text-sm ${locked ? 'text-gray-500 cursor-not-allowed' : 'text-gray-700 cursor-pointer'}`;
        if (locked) label.title = 'This is the only aggregation on this series.';

        const box = document.createElement('input');
        box.type = 'checkbox';
        box.dataset.series = seriesName;
        box.checked = checked;
        box.setAttribute('aria-disabled', String(locked));
        if (locked) box.dataset.locked = '';
        box.className = `w-4 h-4 shrink-0 ${locked ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`;

        const name = document.createElement('span');
        name.className = 'truncate';
        name.textContent = getSeriesDisplayName(seriesName);
        name.title = name.textContent;

        label.append(box, name);
        list.appendChild(label);
    });

    const applyAll = document.getElementById('all-series-apply-all');
    if (applyAll) {
        const editable = rows.filter(r => !r.locked);
        const checkedCount = rows.filter(r => r.checked).length;
        applyAll.checked = rows.length > 0 && checkedCount === rows.length;
        applyAll.indeterminate = checkedCount > 0 && checkedCount < rows.length;
        applyAll.setAttribute('aria-disabled', String(editable.length === 0));
    }
}

function syncApplyAllBox() {
    const applyAll = document.getElementById('all-series-apply-all');
    const boxes = [...document.querySelectorAll('#all-series-checklist input[type="checkbox"][data-series]')];
    if (!applyAll || boxes.length === 0) return;
    const checkedCount = boxes.filter(b => b.checked).length;
    applyAll.checked = checkedCount === boxes.length;
    applyAll.indeterminate = checkedCount > 0 && checkedCount < boxes.length;
}

function applyAllSeriesChecklist() {
    const current = new Map(getAllSeriesRowStates().map(r => [r.seriesName, r.checked]));
    const enable = [];
    const disable = [];
    const keep = [];
    document.querySelectorAll('#all-series-checklist input[type="checkbox"][data-series]').forEach(box => {
        if (box.checked && current.get(box.dataset.series)) keep.push(box.dataset.series);
        if (box.dataset.locked !== undefined || current.get(box.dataset.series) === box.checked) return;
        (box.checked ? enable : disable).push(box.dataset.series);
    });
    if (enable.length) setAggOnSeries(enable, true);
    if (disable.length) setAggOnSeries(disable, false);
    if (keep.length) applySpreadToExisting(keep);
    closeSeriesEditor();
}

/** @param {string[]} seriesNames */
function applySpreadToExisting(seriesNames) {
    if (document.getElementById(ALL_SERIES_INPUT_IDS.errorBars)?.disabled) return;
    const { onXAgg, acrossXAggs, style } = readAggSelection(ALL_SERIES_INPUT_IDS);
    let changed = false;
    seriesNames.forEach(seriesName => {
        acrossXAggs.forEach(acrossXAgg => {
            findAggIds(seriesName, onXAgg, acrossXAgg).forEach(aggId => {
                const config = getConfig(seriesName, aggId);
                const [lower, upper] = errorBarPercentiles(config);
                if (config.errorBars === style.errorBars
                    && lower === style.errorBarPercentiles[0] && upper === style.errorBarPercentiles[1]) return;
                setConfig(seriesName, aggId, { ...config, ...style });
                changed = true;
            });
        });
    });
    if (!changed) return;
    renderSeriesNav();
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
    eventBus.emit(EVENTS.UI_TRACE_STYLE_CHANGED);
}

/**
 * @param {string[]} seriesNames
 * @param {boolean} enabled
 */
function setAggOnSeries(seriesNames, enabled) {
    const { onXAgg, acrossXAggs, style } = readAggSelection(ALL_SERIES_INPUT_IDS);
    seriesNames.forEach(seriesName => {
        acrossXAggs.forEach(acrossXAgg => {
            const ids = findAggIds(seriesName, onXAgg, acrossXAgg);
            if (enabled && ids.length === 0) appendAggConfig(seriesName, onXAgg, acrossXAgg, null, style);
            if (!enabled) ids.forEach(aggId => releaseAndDeleteRow(seriesName, aggId));
        });
    });

    renderSeriesNav();
    renderAllSeriesChecklist();
    updateCounterLabels();
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
    eventBus.emit(EVENTS.UI_TRACE_STYLE_CHANGED);
}

function loadAddAggPanel(seriesName) {
    showSeriesPanel('add-agg-panel');

    const nameInput = document.getElementById('heading-series-name');
    if (nameInput) nameInput.value = getSeriesDisplayName(seriesName);
}

function updateFieldStates() {
    const lineDash = document.getElementById('config-line-dash')?.value;
    const markerSymbol = document.getElementById('config-marker-symbol')?.value;

    const lineDisabled = lineDash === 'none';
    const markerDisabled = markerSymbol === 'none';

    const setDisabled = (id, disabled) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.disabled = disabled;
        const wrapper = el.closest('div');
        if (wrapper) {
            wrapper.classList.toggle('opacity-40', disabled);
            wrapper.classList.toggle('pointer-events-none', disabled);
        }
    };

    setDisabled('config-line-width', lineDisabled);
    setDisabled('config-line-color', lineDisabled);
    setDisabled('config-marker-size', markerDisabled);
    setDisabled('config-marker-color', markerDisabled);
    setDisabled('config-marker-edge-color', markerDisabled || STROKE_ONLY_SYMBOLS.includes(markerSymbol));
}

function setRowShown(id, shown) {
    const el = document.getElementById(id);
    if (el) el.style.display = shown ? '' : 'none';
}

function updateSpreadFields(config) {
    const isCandle = config.onXAgg === 'ohlc' && !combineOf(config);
    const calculated = !!combineOf(config);
    const reason = errorBarsUnavailableReason(config);
    const select = document.getElementById('config-error-bars');
    if (select) select.disabled = !!reason;
    const method = reason ? 'none' : select?.value;
    setRowShown('config-error-bars-row', !reason && !calculated);
    setRowShown('config-error-bar-cap-row', !calculated && !!method && method !== 'none');
    setRowShown('config-error-bar-percentiles-row', !calculated && method === 'percentile');
    setRowShown('config-candle-colors-row', isCandle);
}

/** @param {boolean} redGreen */
function markActiveCandleOption(redGreen) {
    const label = document.getElementById('config-candle-red-green-label');
    label?.classList.toggle('font-semibold', redGreen);
    label?.classList.toggle('text-gray-700', redGreen);
    label?.classList.toggle('text-gray-600', !redGreen);
}

/** @param {boolean} isCandle @returns {number} */
function markerSizeLimit(isCandle) {
    const frame = getEngine()?.frame;
    return isCandle && frame ? maxCandleWidth(frame) : MARKER_SIZE_MAX;
}

/** @param {boolean} isCandle @param {number} fallback @returns {number} */
function readMarkerSize(isCandle, fallback) {
    const input = document.getElementById('config-marker-size');
    const limit = markerSizeLimit(isCandle);
    const size = Math.min(parseInt(input.value) || fallback, limit);
    if (parseInt(input.value) > limit) input.value = String(limit);
    return size;
}

let committingInput = false;

/** @param {string} id @param {number|string} value */
function setUnlessEditing(id, value) {
    const input = document.getElementById(id);
    if (input && (committingInput || input !== document.activeElement)) input.value = value;
}

function commitNumberInput() {
    committingInput = true;
    try { applyConfig(); } finally { committingInput = false; }
}

function loadConfigPanel(seriesName, aggId) {
    const config = getConfig(seriesName, aggId);
    if (!config) return;
    const isCandle = config.onXAgg === 'ohlc';

    setRowShown('marker-symbol-row', !isCandle);
    setRowShown('marker-edge-color-row', isAdvancedOpen() && !isCandle);
    setRowShown('line-width-row', isAdvancedOpen());
    setRowShown('marker-size-row', isAdvancedOpen() || isCandle);
    const markerLabel = document.getElementById('config-marker-label');
    if (markerLabel) markerLabel.textContent = isCandle ? 'Candle' : 'Marker';
    const sizeInput = document.getElementById('config-marker-size');
    if (sizeInput) {
        sizeInput.title = isCandle ? 'Body width' : 'Marker size';
        sizeInput.max = String(markerSizeLimit(isCandle));
    }

    const basicNameInput = document.getElementById('basic-series-name');
    if (basicNameInput) basicNameInput.value = combineOf(config) ? config.seriesName : getSeriesDisplayName(seriesName);
    setUnlessEditing('config-series-notes', config.notes || '');
    loadCalculatedRecipe(seriesName, aggId, config);

    const defaults = getDefaultTraceConfig(seriesName);
    setUnlessEditing('config-marker-size', Math.min(config.markerSize || defaults.markerSize, markerSizeLimit(isCandle)));
    setUnlessEditing('config-line-width', config.lineWidth || defaults.lineWidth);
    document.getElementById('config-line-color').value = config.lineColor || defaults.lineColor;
    document.getElementById('config-marker-color').value = config.markerColor || defaults.markerColor;
    document.getElementById('config-marker-edge-color').value = config.markerEdgeColor || defaults.markerEdgeColor;
    document.getElementById('config-marker-symbol').value = config.markerSymbol || defaults.markerSymbol;

    // Line style: "none" if showLine is false, otherwise the actual dash value
    const showLine = config.showLine ?? true;
    document.getElementById('config-line-dash').value = showLine ? (config.lineDash || 'solid') : 'none';

    const [barLower, barUpper] = errorBarPercentiles(config);
    document.getElementById('config-error-bars').value = ERROR_BAR_OPTIONS.some(o => o.value === config.errorBars) ? config.errorBars : 'none';
    setUnlessEditing('config-error-bar-lower', barLower);
    setUnlessEditing('config-error-bar-upper', barUpper);
    setUnlessEditing('config-error-bar-cap', Number.isFinite(config.errorBarCap) ? config.errorBarCap : DEFAULT_ERROR_BAR_CAP);
    const colouredCandles = config.candleColors !== 'mono';
    document.getElementById('config-candle-colors').checked = colouredCandles;
    setRowShown('marker-color-row', !(isCandle && colouredCandles));
    markActiveCandleOption(colouredCandles);
    updateSpreadFields(config);

    updateFieldStates();
    updateConfigPreview(seriesName, config);
}

function updateConfigPreview(seriesName, config) {
    const preview = document.getElementById('series-config-preview');
    if (preview) preview.innerHTML = getMarkerSVG(seriesName, config);
}

/** Apply what was just edited to a chart that has changed since: the other boxes still show how it was. */
function applyPendingToReceived() {
    const edited = editedChartId === chartState.id ? [...editedInputs].map(id => [id, document.getElementById(id).value]) : [];
    cancelPendingEdits();
    if (!edited.length || !getConfig(currentSeries, currentAggId)) return;
    committingInput = true;
    try { loadConfigPanel(currentSeries, currentAggId); } finally { committingInput = false; }
    for (const [id, value] of edited) document.getElementById(id).value = value;
    applyConfig();
}

function applyConfig() {
    cancelPendingEdits();
    const seriesName = currentSeries;
    const aggId = currentAggId;

    const existingConfig = getConfig(seriesName, aggId);
    if (!existingConfig) return;
    // Fallbacks guard an empty or unparseable input, and resolve to config.js's
    const defaults = getDefaultTraceConfig(seriesName);
    const lineDashRaw = document.getElementById('config-line-dash').value || defaults.lineDash;
    const showLine = lineDashRaw !== 'none';
    const config = {
        ...existingConfig,
        seriesName: existingConfig?.seriesName || seriesName,
        showLine,
        lineDash: showLine ? lineDashRaw : defaults.lineDash,
        lineWidth: parseFloat(document.getElementById('config-line-width').value) || defaults.lineWidth,
        lineColor: document.getElementById('config-line-color').value || defaults.lineColor,
        markerSize: readMarkerSize(existingConfig.onXAgg === 'ohlc', defaults.markerSize),
        markerColor: document.getElementById('config-marker-color').value || defaults.markerColor,
        markerEdgeColor: document.getElementById('config-marker-edge-color').value || defaults.markerEdgeColor,
        markerSymbol: document.getElementById('config-marker-symbol').value || defaults.markerSymbol,
        // Preserve aggregation properties from existing config
        onXAgg: existingConfig?.onXAgg || 'raw',
        acrossXAgg: existingConfig?.acrossXAgg || null,
        ...readSpreadInputs(existingConfig)
    };

    setConfig(seriesName, aggId, config);

    // Re-render flat nav and refresh
    renderSeriesNav();
    updateCounterLabels();
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
    eventBus.emit(EVENTS.UI_TRACE_STYLE_CHANGED);

    // Re-select to update active states
    selectAggregation(seriesName, aggId);
}

/**
 * @param {object} existingConfig
 * @returns {{errorBars: string, errorBarPercentiles: number[], errorBarCap: number, candleColors: string}}
 */
function readSpreadInputs(existingConfig) {
    const select = document.getElementById('config-error-bars');
    const cap = parseFloat(document.getElementById('config-error-bar-cap')?.value);
    return {
        errorBars: select && !select.disabled ? select.value : (existingConfig.errorBars ?? 'none'),
        errorBarPercentiles: readErrorBarPercentiles('config-error-bar-lower', 'config-error-bar-upper'),
        errorBarCap: Number.isFinite(cap) && cap >= 0 ? cap : DEFAULT_ERROR_BAR_CAP,
        candleColors: document.getElementById('config-candle-colors')?.checked === false ? 'mono' : 'redGreen'
    };
}

function clampSeriesName(name) {
    return String(name ?? '').slice(0, LIMITS.MAX_SERIES_NAME_LENGTH);
}

function renameSeries(seriesKey, newName) {
    if (!getAggCount(seriesKey)) return;
    newName = clampSeriesName(newName);
    renameCountSeries(chartState, seriesKey, newName);
    renderSeriesNav();
    refreshEditorHeader();
    updateCounterLabels();
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
    eventBus.emit(EVENTS.UI_TRACE_STYLE_CHANGED);
}

function getSeriesDisplayName(seriesName) {
    return getSeriesName(chartState, seriesName);
}

/** @param {{series?: string, agg?: string}} row what a name dialog is about, nothing for a new series */
function isStillThere({ series, agg }) {
    if (series === undefined) return true;
    return agg === undefined ? getNavSeries().includes(series) : !!getConfig(series, agg);
}

function showSeriesNameModal({ row = {}, title, initialValue = '', notes = null, confirmLabel, onConfirm, onDelete = null, hint = null }) {
    document.getElementById('series-name-modal')?.remove();

    const overlay = document.createElement('div');
    overlay.id = 'series-name-modal';
    Object.assign(overlay.dataset, row);
    overlay.className = 'fixed inset-0 bg-black/50 flex justify-center items-center z-[10000]';

    overlay.innerHTML = `
        <div class="modal-shell ${notes === null ? 'w-[320px]' : 'w-[360px]'} max-w-[90vw]">
            <div class="modal-header">
                <h3 class="modal-title">${title}</h3>
                ${modalCloseButtonMarkup('series-name-modal-close')}
            </div>
            <div class="flex flex-col gap-2">
                <label class="text-sm font-semibold text-gray-600">Name</label>
                <input id="series-name-modal-input" type="text" placeholder="e.g. Prompts" maxlength="40"
                    class="field w-full">
                ${hint ? `<p class="text-xs text-gray-500 mt-1">${hint}</p>` : ''}
                ${notes !== null ? `
                <label class="text-sm font-semibold text-gray-600 mt-2">Notes</label>
                <textarea id="series-name-modal-notes" rows="6" placeholder="Add notes about this series..."
                    class="field w-full resize-y"></textarea>` : ''}
            </div>
            <div class="modal-footer">
                ${onDelete ? `
                <button id="series-name-modal-delete" class="btn btn-danger modal-footer-start">
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0"/></svg>
                    Delete
                </button>` : ''}
                <button id="series-name-modal-cancel" class="btn btn-secondary">Cancel</button>
                <button id="series-name-modal-confirm" class="btn btn-primary">${confirmLabel}</button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);

    const nameInput = document.getElementById('series-name-modal-input');
    nameInput.value = initialValue;
    if (initialValue) nameInput.select(); else nameInput.focus();
    const notesInput = notes === null ? null : document.getElementById('series-name-modal-notes');
    if (notesInput) notesInput.value = notes;

    const closeModal = () => overlay.remove();

    const confirm = () => {
        const name = nameInput.value.trim();
        if (!name) { nameInput.focus(); return; }
        onConfirm(name, notesInput?.value.trim());
        closeModal();
    };

    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });

    const onKeydown = (e) => {
        if (e.key === 'Escape') {
            closeModal();
            document.removeEventListener('keydown', onKeydown);
        } else if (e.key === 'Enter' && e.target !== notesInput) {
            confirm();
        }
    };
    document.addEventListener('keydown', onKeydown);

    const observer = new MutationObserver(() => {
        if (!document.getElementById('series-name-modal')) {
            document.removeEventListener('keydown', onKeydown);
            observer.disconnect();
        }
    });
    observer.observe(document.body, { childList: true });

    document.getElementById('series-name-modal-cancel').addEventListener('click', closeModal);
    document.getElementById('series-name-modal-close').addEventListener('click', closeModal);
    document.getElementById('series-name-modal-confirm').addEventListener('click', confirm);

    if (onDelete) {
        document.getElementById('series-name-modal-delete').addEventListener('click', () => {
            closeModal();
            onDelete();
        });
    }
}

/**
 * @param {string} seriesKey
 * @param {string} aggId
 * @returns {string}
 */
function rowLabel(seriesKey, aggId) {
    const config = getConfig(seriesKey, aggId);
    if (combineOf(config)) return config.seriesName;
    const name = getSeriesDisplayName(seriesKey);
    return ownRowCount(seriesKey) > 1 && config ? `${name} (${getAggLabel(config)})` : name;
}

const rowValue = row => JSON.stringify([row.seriesKey, row.aggId]);
const rowFromValue = value => {
    const [seriesKey, aggId] = JSON.parse(value);
    return { seriesKey, aggId };
};

/** @param {Array<{seriesKey: string, aggId: string}>} rows @param {{seriesKey: string, aggId: string}|null} [chosen] @returns {string} */
function rowOptions(rows, chosen = null) {
    return rows.map(row => `<option value="${escapeHtml(rowValue(row))}"${chosen && rowValue(chosen) === rowValue(row) ? ' selected' : ''}>${escapeHtml(rowLabel(row.seriesKey, row.aggId))}</option>`).join('');
}

/**
 * @param {string} prefix
 * @param {{op: string, rows: Array<{seriesKey: string, aggId: string}>, right: {seriesKey: string, aggId: string}|undefined, acrossXAgg: object|null}} calculation
 */
function fillCalculationMenus(prefix, { op, rows, right, acrossXAgg }) {
    const isKnown = !right || rows.some(row => rowValue(row) === rowValue(right));
    const across = acrossXAgg?.fn ?? 'none';
    const choices = [...new Set(['none', ...(chartState.minuteChart ? [] : ['sum']), 'mean', 'median', across])];
    document.getElementById(`${prefix}-op`).innerHTML = Object.entries(COMBINE_OPS).map(([key, symbol]) => `<option value="${key}">${symbol}</option>`).join('');
    document.getElementById(`${prefix}-op`).value = op;
    document.getElementById(`${prefix}-right`).innerHTML = (isKnown ? '' : '<option value="" selected>(gone)</option>') + rowOptions(rows, right);
    document.getElementById(`${prefix}-across`).innerHTML = choices
        .map(fn => `<option value="${escapeHtml(fn)}">${escapeHtml(fn.charAt(0).toUpperCase() + fn.slice(1))}</option>`).join('');
    document.getElementById(`${prefix}-across`).value = across;
    setUnlessEditing(`${prefix}-window`, acrossXAgg?.window ?? DEFAULT_CALCULATED_WINDOW);
    document.getElementById(`${prefix}-window-unit`).textContent = `${(WINDOW_UNITS[chartState.chartType]?.name || 'Position').toLowerCase()}s`;
    setRowShown(`${prefix}-window-row`, across !== 'none');
}

/**
 * @param {string} prefix
 * @param {object} [current]
 * @returns {{combine: {op: string, series: string, agg: string}, acrossXAgg: object|null}}
 */
function readCalculation(prefix, current = {}) {
    const rightValue = document.getElementById(`${prefix}-right`).value;
    const right = rightValue ? rowFromValue(rightValue) : { seriesKey: current.combine.series, aggId: current.combine.agg };
    const fn = document.getElementById(`${prefix}-across`).value;
    const window = Math.max(2, parseInt(document.getElementById(`${prefix}-window`).value) || DEFAULT_CALCULATED_WINDOW);
    const kept = current.acrossXAgg?.fn === fn ? current.acrossXAgg : {};
    return {
        combine: { op: document.getElementById(`${prefix}-op`).value, series: right.seriesKey, agg: right.aggId },
        acrossXAgg: fn === 'none' ? null : { ...kept, fn, window }
    };
}

function emitRowsChanged() {
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
    eventBus.emit(EVENTS.UI_TRACE_STYLE_CHANGED);
}

/**
 * @param {{seriesKey: string, aggId: string}} left
 * @param {string} op
 * @param {{seriesKey: string, aggId: string}} right
 * @param {string} name
 * @param {object|null} acrossXAgg
 * @returns {?string}
 */
export function addCalculatedRow(left, op, right, name, acrossXAgg = null) {
    const leftConfig = getConfig(left.seriesKey, left.aggId);
    if (!isCountSeries(left.seriesKey) || !leftConfig || combineOf(leftConfig) || !getConfig(right.seriesKey, right.aggId) || !Object.hasOwn(COMBINE_OPS, op)) return null;
    const colours = previewNewSeriesConfigs(chartState, [undefined])[0];
    const { combine: _, notes: __, ...style } = leftConfig;
    const newId = getNextAggId(left.seriesKey);
    setConfig(left.seriesKey, newId, {
        ...style,
        seriesName: clampSeriesName(name),
        lineColor: colours.lineColor, markerColor: colours.markerColor, markerEdgeColor: colours.markerEdgeColor,
        onXAgg: leftConfig.onXAgg === 'ohlc' || !leftConfig.onXAgg ? 'median' : leftConfig.onXAgg,
        acrossXAgg,
        errorBars: 'none',
        combine: { op, series: right.seriesKey, agg: right.aggId },
    });
    renderSeriesNav();
    emitRowsChanged();
    return newId;
}

/**
 * @param {string} seriesName
 * @param {string} aggId
 * @param {object} config
 */
function loadCalculatedRecipe(seriesName, aggId, config) {
    const combine = combineOf(config);
    setRowShown('calculated-recipe-row', !!combine);
    setRowShown('calculated-across-row', !!combine);
    if (!combine) return;
    const agg = config.onXAgg && config.onXAgg !== 'raw' ? ` (${onXAggLabel(config.onXAgg)})` : '';
    document.getElementById('calculated-left').innerHTML = `<option>${escapeHtml(getSeriesDisplayName(seriesName) + agg)}</option>`;
    fillCalculationMenus('calculated', {
        op: combine.op,
        rows: rowsToCalculateFrom(chartState, { seriesKey: seriesName, aggId }),
        right: { seriesKey: combine.series, aggId: combine.agg },
        acrossXAgg: config.acrossXAgg
    });
}

function applyCalculatedRecipe() {
    const config = getConfig(currentSeries, currentAggId);
    if (!combineOf(config)) return;
    const calculation = readCalculation('calculated', config);
    const ownRow = findAggIds(currentSeries, config.onXAgg, null)[0] ?? getFirstAggId(currentSeries);
    const nameFor = combine => calculationName({ seriesKey: currentSeries, aggId: ownRow }, combine);
    const seriesName = config.seriesName === nameFor(config.combine) ? nameFor(calculation.combine) : config.seriesName;
    setConfig(currentSeries, currentAggId, { ...config, ...calculation, seriesName });
    renderSeriesNav();
    emitRowsChanged();
    selectAggregation(currentSeries, currentAggId);
}

/**
 * @param {object} config
 * @param {string} name
 */
function renameCalculatedRow(config, name) {
    if (!name || name === config.seriesName) return;
    config.seriesName = clampSeriesName(name);
    renderSeriesNav();
    refreshEditorHeader();
    emitRowsChanged();
}

function showNameSeriesModal({ showHint = true } = {}) {
    showSeriesNameModal({
        title: 'New Series',
        confirmLabel: 'Create',
        hint: showHint ? 'Go to Modify Counts to change how your data is displayed.' : null,
        onConfirm: (name) => addCountSeries({ name: clampSeriesName(name) }),
    });
}

export function showRenameSeriesModal(seriesKey, aggId = null) {
    const canDelete = isCountSeries(seriesKey);
    const hasDisplay = getAggCount(seriesKey) > 0;
    const config = aggId === null ? null : getSeriesConfigs(seriesKey)?.[aggId];
    const isCalculated = !!combineOf(config);
    const deletesRowOnly = isCalculated || (!!config && ownRowCount(seriesKey) > 1);
    const displayName = isCalculated ? config.seriesName : getSeriesDisplayName(seriesKey);
    const notes = config ? (config.notes || '') : null;
    showSeriesNameModal({
        row: { series: seriesKey, ...(config ? { agg: aggId } : {}) },
        title: 'Edit Data Series',
        initialValue: displayName,
        notes,
        confirmLabel: hasDisplay ? 'Save' : 'Restore display',
        onConfirm: (name, newNotes) => {
            const config = aggId === null ? null : getConfig(seriesKey, aggId);
            if (!hasDisplay) {
                addAggregation(seriesKey, 'raw', null, name);
                return;
            }
            if (config && newNotes !== notes) {
                config.notes = newNotes;
                eventBus.emit(EVENTS.UI_TRACE_STYLE_CHANGED);
                eventBus.emit(EVENTS.UI_LEGEND_RENDER);
            }
            if (name === displayName) return;
            if (isCalculated) renameCalculatedRow(config, name);
            else renameSeries(seriesKey, name);
        },
        onDelete: canDelete ? () => (deletesRowOnly ? removeAggregation(seriesKey, aggId) : deleteSeries(seriesKey)) : null,
    });
}

/**
 * @param {string} seriesName
 * @param {string} onXAgg
 * @param {Object|null} acrossXAgg
 * @param {string|null} name
 * @param {{errorBars?: string, errorBarPercentiles?: number[]}} [style]
 */
function appendAggConfig(seriesName, onXAgg, acrossXAgg, name = null, style = {}) {
    const { combine: _, ...firstConfig } = getFirstConfig(seriesName) || {};
    const newConfig = {
        ...(Object.keys(firstConfig).length ? firstConfig : { ...getDefaultTraceConfig(seriesName), seriesName }),
        seriesName: firstConfig.seriesName || clampSeriesName(name || getSeriesDisplayName(seriesName) || seriesName),
        onXAgg,
        acrossXAgg,
        errorBars: style.errorBars ?? 'none',
        errorBarPercentiles: style.errorBarPercentiles ?? [...DEFAULT_ERROR_BAR_PERCENTILES],
        notes: ''
    };
    if (onXAgg === 'ohlc') Object.assign(newConfig, { showLine: false, candleColors: 'redGreen' });

    const newId = getNextAggId(seriesName);
    setConfig(seriesName, newId, newConfig);
    return newId;
}

/** @returns {?string} the new row's aggId */
export function addAggregation(seriesName, onXAgg, acrossXAgg, name = null, style = {}) {
    if (isDuplicateAgg(seriesName, onXAgg, acrossXAgg)) {
        createToast({ message: 'This count already has a row like that.', type: 'refusal' });
        return null;
    }

    if (seriesName !== TIMING && !isCountSeries(seriesName)) return null;
    const newId = appendAggConfig(seriesName, onXAgg, acrossXAgg, name, style);

    renderSeriesNav();
    selectAggregation(seriesName, newId);

    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
    eventBus.emit(EVENTS.UI_TRACE_STYLE_CHANGED);
    return newId;
}

/**
 * @param {string} seriesKey
 * @param {string|null} aggId
 * @returns {string[]}
 */
function dependentNames(seriesKey, aggId) {
    return rowsDependingOn(chartState, seriesKey, aggId).map(row => `"${getConfig(row.seriesKey, row.aggId)?.seriesName}"`);
}

/** @param {string[]} names */
function refuseForCopies(names) {
    const one = names.length === 1;
    createToast({ message: `${names.join(', ')} would become ${one ? 'a series of its' : 'series of their'} own, but a chart holds at most ${MAX_COUNT_SERIES} counts.`, type: 'refusal' });
}

/** @param {string[]} names */
function noteCopies(names) {
    const one = names.length === 1;
    if (names.length) createToast({ message: `${names.join(', ')} ${one ? 'is now a series of its' : 'are now series of their'} own, with ${one ? 'its' : 'their'} values copied.`, duration: 6000 });
}

/** @param {string} seriesKey */
function deleteSeries(seriesKey) {
    const names = dependentNames(seriesKey, null);
    const outcome = removeCountSeries(seriesKey);
    if (outcome === 'no-room') refuseForCopies(names);
    else if (outcome) noteCopies(names);
}

/**
 * @param {string} seriesName
 * @param {string} aggId
 * @returns {boolean}
 */
function releaseAndDeleteRow(seriesName, aggId) {
    const names = dependentNames(seriesName, aggId);
    const copies = copyDependentRows(chartState, seriesName, aggId);
    if (copies === null) {
        refuseForCopies(names);
        return false;
    }
    for (const id of copies) eventBus.emit(EVENTS.COUNT_SERIES_ADDED, { id });
    noteCopies(names);
    deleteConfig(seriesName, aggId);
    return true;
}

/**
 * @param {string} seriesName
 * @param {string} aggId
 * @returns {boolean}
 */
export function removeAggregation(seriesName, aggId) {
    if (!releaseAndDeleteRow(seriesName, aggId)) return false;

    const remainingIds = getAggIds(seriesName);

    renderSeriesNav();

    if (currentSeries === seriesName && currentAggId === aggId) {
        if (remainingIds.length > 0) {
            selectAggregation(seriesName, remainingIds[0]);
        } else {
            selectSeriesHeading(seriesName);
        }
    }

    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
    eventBus.emit(EVENTS.UI_TRACE_STYLE_CHANGED);
    return true;
}

/** @param {string} seriesName @returns {number} */
function ownRowCount(seriesName) {
    return Object.values(getSeriesConfigs(seriesName) || {}).filter(config => !combineOf(config)).length;
}

function removeCurrentSelection() {
    const seriesName = currentSeries;
    const aggId = currentAggId;
    closeSeriesEditor();
    if (isCountSeries(seriesName) && !combineOf(getConfig(seriesName, aggId)) && ownRowCount(seriesName) <= 1) {
        deleteSeries(seriesName);
        return;
    }
    removeAggregation(seriesName, aggId);
}

function updateCounterLabels() {
    const labels = getCountSeriesIds(chartState).map(series => ({ id: `count-${series}-label`, series }));
    labels.push({ id: 'timing-series-label', series: TIMING });

    // Labels truncate in their narrow grid cell, so the full name goes in title.
    labels.forEach(({ id, series }) => {
        const el = document.getElementById(id);
        if (el) {
            el.textContent = getSeriesDisplayName(series);
            el.title = el.textContent;
        }
    });

}

function populateSpreadOptions() {
    populateErrorBarSelect(document.getElementById('config-error-bars'));
}

function populateSymbolOptions() {
    populateSpreadOptions();
    const select = document.getElementById('config-marker-symbol');
    if (!select || select.dataset.symbolsPopulated) return;
    select.dataset.symbolsPopulated = 'true';
    MARKER_SYMBOL_OPTIONS.forEach(({ value, label }) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        select.appendChild(option);
    });
}

function deleteCurrentSeries() {
    const seriesId = currentSeries;
    if (!seriesId || !isCountSeries(seriesId)) return;
    closeSeriesEditor();
    deleteSeries(seriesId);
}

function initializeSeriesNav() {
    populateSymbolOptions();

    const editorModal = getEditorModal();
    if (editorModal) {
        document.body.appendChild(editorModal);
        editorModal.addEventListener('click', (e) => { if (e.target === editorModal) closeSeriesEditor(); });
    }
    document.getElementById('series-editor-close')?.addEventListener('click', closeSeriesEditor);

    // Toggle agg row visibility when Advanced opens/closes
    document.getElementById('series-advanced-details')?.addEventListener('toggle', () => {
        renderSeriesNav();
        if (!currentSeries) return;
        if (currentSeries === ALL_SERIES || currentSeries === CALCULATED) {
            if (!isAdvancedOpen()) selectDefaultSeries();
            else if (currentSeries === ALL_SERIES) selectAllSeries();
            else selectCalculatedPanel();
        } else if (currentAggId !== null) {
            selectAggregation(currentSeries, currentAggId);
        } else {
            selectSeriesHeading(currentSeries);
        }
    });

    for (const id of ['basic-series-name', 'heading-series-name']) {
        const input = document.getElementById(id);
        input?.addEventListener('change', () => {
            if (!currentSeries || currentSeries === ALL_SERIES || currentSeries === CALCULATED) return;
            const config = getConfig(currentSeries, currentAggId);
            if (combineOf(config)) {
                renameCalculatedRow(config, input.value.trim());
                input.value = config.seriesName;
                return;
            }
            const newName = clampSeriesName(input.value.trim());
            if (!newName) input.value = getSeriesDisplayName(currentSeries);
            else if (newName !== getSeriesDisplayName(currentSeries)) renameSeries(currentSeries, newName);
        });
    }

    document.getElementById('config-series-notes')?.addEventListener('change', (e) => {
        const config = getConfig(currentSeries, currentAggId);
        const notes = e.target.value.trim();
        if (!config || notes === (config.notes || '')) return;
        config.notes = notes;
        eventBus.emit(EVENTS.UI_TRACE_STYLE_CHANGED);
        eventBus.emit(EVENTS.UI_LEGEND_RENDER);
    });

    for (const id of ['calculated-op', 'calculated-right', 'calculated-across', 'calculated-window']) {
        document.getElementById(id)?.addEventListener('change', applyCalculatedRecipe);
    }

    // Set up all "add series" buttons (series tab + data tab)
    const addSeriesButtons = document.querySelectorAll('[data-action="add-count-series"]');
    addSeriesButtons.forEach(btn => {
        btn.dataset.enabledTitle = btn.title;
        btn.addEventListener('click', () => {
            if (canAddCountSeries()) showNameSeriesModal({ showHint: btn.dataset.source !== 'style-series' });
        });
    });
    eventBus.subscribe(EVENTS.CHART_RENDERED, () => {
        const full = !canAddCountSeries();
        addSeriesButtons.forEach(btn => {
            btn.disabled = full;
            btn.title = full ? `A chart holds at most ${MAX_COUNT_SERIES} counts.` : btn.dataset.enabledTitle;
        });
    });

    function debouncedApplyConfig({ target }) {
        deferEdit('style', applyConfig, 300);
        editedInputs.add(target.id);
        editedChartId = chartState.id;
    }

    document.getElementById('config-line-dash')?.addEventListener('change', () => {
        updateFieldStates();
        applyConfig();
    });
    document.getElementById('config-marker-symbol')?.addEventListener('change', () => {
        updateFieldStates();
        applyConfig();
    });
    document.getElementById('config-error-bars')?.addEventListener('change', applyConfig);
    document.getElementById('config-candle-colors')?.addEventListener('change', applyConfig);
    ['config-error-bar-lower', 'config-error-bar-upper', 'config-error-bar-cap',
     'config-line-width', 'config-marker-size'].forEach(id => {
        const input = document.getElementById(id);
        input?.addEventListener('input', (e) => {
            if (input.value !== '' && input.checkValidity()) debouncedApplyConfig(e);
        });
        input?.addEventListener('change', commitNumberInput);
    });
    ['config-line-color', 'config-marker-color', 'config-marker-edge-color'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', debouncedApplyConfig);
    });

    document.getElementById('series-editor-delete')?.addEventListener('click', () => getEditorDeleteAction()?.run());

    Object.values(ALL_SERIES_INPUT_IDS).forEach(id => {
        const el = document.getElementById(id);
        el?.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => {
            if (el.value.startsWith(ACTIVE_ROLLING_PREFIX)) {
                applyActiveRollingCombo(el.value.slice(ACTIVE_ROLLING_PREFIX.length));
            } else if (id === ALL_SERIES_INPUT_IDS.onX) {
                resetAllSeriesRolling();
            }
            updateAllSeriesPanel();
        });
    });

    document.getElementById('all-series-checklist')?.addEventListener('click', (e) => {
        if (e.target.closest('input[type="checkbox"][data-locked]')) e.preventDefault();
    });
    document.getElementById('all-series-checklist')?.addEventListener('change', syncApplyAllBox);

    document.getElementById('all-series-apply-all')?.addEventListener('click', (e) => {
        if (e.target.getAttribute('aria-disabled') === 'true') e.preventDefault();
    });
    document.getElementById('all-series-apply-all')?.addEventListener('change', (e) => {
        document.querySelectorAll('#all-series-checklist input[type="checkbox"][data-series]').forEach(box => {
            if (box.dataset.locked === undefined) box.checked = e.target.checked;
        });
        syncApplyAllBox();
    });

    document.getElementById('all-series-apply')?.addEventListener('click', applyAllSeriesChecklist);
    document.getElementById('calculated-create')?.addEventListener('click', createCalculatedSeries);
    document.getElementById('calculated-cancel')?.addEventListener('click', closeSeriesEditor);
    for (const id of ['calculated-new-left', 'calculated-new-op', 'calculated-new-right']) {
        document.getElementById(id)?.addEventListener('change', () => {
            const name = document.getElementById('calculated-new-name');
            if (!name.dataset.typed) name.value = suggestedCalculatedName();
        });
    }
    document.getElementById('calculated-new-name')?.addEventListener('input', (e) => {
        if (e.target.value.trim()) e.target.dataset.typed = 'true';
        else delete e.target.dataset.typed;
    });
    document.getElementById('calculated-new-across')?.addEventListener('change', (e) => setRowShown('calculated-new-window-row', e.target.value !== 'none'));
    document.getElementById('all-series-cancel')?.addEventListener('click', closeSeriesEditor);

    // Initial render
    renderSeriesNav();

    selectDefaultSeries();
}

/** @param {{isReceived?: boolean}} [options] `isReceived` when the chart took in someone's changes: what is being edited here goes on */
function initializeAllSeriesInputs({ isReceived = false } = {}) {
    const nameModal = document.getElementById('series-name-modal');
    if (isReceived) applyPendingToReceived();
    else cancelPendingEdits();
    if (nameModal && !(isReceived && isStillThere(nameModal.dataset))) nameModal.remove();
    populateSymbolOptions();
    renderSeriesNav();

    const configs = getSeriesConfigs(currentSeries);
    if (currentSeries === ALL_SERIES && isAdvancedOpen()) {
        selectAllSeries();
    } else if (currentSeries === CALCULATED && isAdvancedOpen()) {
        selectCalculatedPanel();
    } else if (configs && configs[currentAggId]) {
        selectAggregation(currentSeries, currentAggId);
    } else {
        selectDefaultSeries();
    }
}

eventBus.subscribe(EVENTS.COUNT_SERIES_ADDED, ({ id }) => {
    renderSeriesNav();
    selectAggregation(id, getFirstAggId(id));
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
}, true);

eventBus.subscribe(EVENTS.COUNT_SERIES_REMOVED, ({ id }) => {
    cancelPendingEdits();
    document.getElementById('series-name-modal')?.remove();
    renderSeriesNav();
    if (currentSeries === id) {
        selectDefaultSeries();
    } else if (currentSeries === ALL_SERIES) {
        renderAllSeriesChecklist();
    }
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
}, true);

eventBus.subscribe(EVENTS.UI_SERIES_EDIT_REQUESTED, ({ seriesKey, aggId }) => {
    if (!getEditorModal() || !getConfig(seriesKey, aggId)) {
        showRenameSeriesModal(seriesKey, aggId);
        return;
    }
    selectAggregation(seriesKey, aggId);
    openSeriesEditor();
}, true);

eventBus.subscribe(EVENTS.STORAGE_CHART_LOADED, () => {
    initializeAllSeriesInputs({ isReceived: true });
}, true);

eventBus.subscribe(EVENTS.DATA_IMPORT_COMPLETED, () => {
    initializeAllSeriesInputs();
}, true);

eventBus.subscribe(EVENTS.SERIES_VISIBILITY_CHANGED, updateEyeButtons);

eventBus.subscribe(EVENTS.UNDO_PERFORMED, initializeAllSeriesInputs);
eventBus.subscribe(EVENTS.REDO_PERFORMED, initializeAllSeriesInputs);

export {
    initializeSeriesNav,
    getFirstConfig,
    getConfig,
    getAggLabel,
    rowLabel
};
