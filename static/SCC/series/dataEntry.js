
import { chartState } from '../chartState.js';
import { MISSING, TIMING } from '../config.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { snapToChartBoundary, xPositionToDate, dateToXPosition, dateToTimestamp, adjustDateByChartUnit, clampDateToSilo, dateAtSiloEdge } from '../util/dates.js';
import { showRenameSeriesModal } from './traceStyles.js';
import { getCountSeriesIds, getSeriesName, appendObservation } from './countSeries.js';
import { escapeHtml } from '../util/dom.js';
import { parseTypedNumber } from '../util/format.js';
import { createToast } from '../ui/toaster.js';
import { getEngine } from '../engine/liveChart.js';
import { offerToShowEntry, offerToShowHidden } from './entryVisibility.js';
import {
    getActiveSiloId, setActiveSiloId, setSiloStartDate, resolveSilo, siloIdForX,
    siloUsableRange, hasAnySiloStartDate
} from '../util/silos.js';

// Ephemeral flash line shown on the chart when the entry date changes
const FLASH_LINE_NAME = 'entry-date-flash';
let flashLineShowing = false;
let flashLineTimer = null;

// Track whether the Data tab is currently active (for click-to-set-date feature)
// Initialized in init() based on DOM state
let dataTabActive = false;

// The selected entry date as a Date object, decoupled from the display
let selectedEntryDate = null;

const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

/** @param {Date} date */
function setEntryDate(date) {
    selectedEntryDate = date;
    const el = document.getElementById('entry-date');
    if (!el) return;

    const chartType = (chartState.chartType || 'Daily').toLowerCase();
    switch (chartType) {
        case 'yearly':
            el.textContent = `${date.getFullYear()}`;
            break;
        case 'monthly':
            el.textContent = `${MONTH_NAMES[date.getMonth()]}-${date.getFullYear()}`;
            break;
        case 'minutexunit':
        case 'intraday': {
            const hh = String(date.getHours()).padStart(2, '0');
            const mm = String(date.getMinutes()).padStart(2, '0');
            el.textContent = `${date.getDate()}-${MONTH_NAMES[date.getMonth()]}-${date.getFullYear()} ${hh}:${mm}`;
            break;
        }
        default:
            el.textContent = `${date.getDate()}-${MONTH_NAMES[date.getMonth()]}-${date.getFullYear()}`;
    }
}

/**
 * @param {Date} date
 * @param {number} siloId
 * @returns {boolean}
 */
function setEntryDateInSilo(date, siloId) {
    const clamped = clampDateToSilo(chartState, date, resolveSilo(chartState, siloId));
    if (!clamped) return false;
    setEntryDate(clamped.date);
    return true;
}

/**
 * @param {Date} date
 * @returns {boolean}
 */
function setEntryDateInActiveSilo(date) {
    return setEntryDateInSilo(date, getActiveSiloId(chartState));
}

function keepEntryDateInActiveSilo() {
    if (!selectedEntryDate) return;
    const before = selectedEntryDate;
    if (setEntryDateInActiveSilo(before) && selectedEntryDate !== before) {
        eventBus.emit(EVENTS.COUNTER_ENTRY_DATE_CHANGED, { date: selectedEntryDate });
    }
}

/** @param {number} siloId */
function resetEntryDateToSiloStart(siloId) {
    const first = dateAtSiloEdge(chartState, resolveSilo(chartState, siloId), 'first');
    if (!first) return;
    setEntryDate(first);
    eventBus.emit(EVENTS.COUNTER_ENTRY_DATE_CHANGED, { date: selectedEntryDate });
}

/** @param {number} offset */
function stepEntryDate(offset) {
    if (!selectedEntryDate || !Number.isFinite(offset) || offset === 0) return;

    // Resolved once, here, and passed down — never re-read after this point.
    const siloId = getActiveSiloId(chartState);
    const silo = resolveSilo(chartState, siloId);
    if (!silo) return;

    const range = siloUsableRange(silo);
    const inRange = (x) => !!range && Number.isFinite(x) && x >= range.firstX && x <= range.lastX;

    if (!inRange(dateToXPosition(chartState, selectedEntryDate, silo))) {
        if (!setEntryDateInSilo(selectedEntryDate, siloId)) return;
        eventBus.emit(EVENTS.COUNTER_ENTRY_DATE_CHANGED, { date: selectedEntryDate });
        showFlashLine(selectedEntryDate, siloId);
        return;
    }

    const candidate = adjustDateByChartUnit(chartState, selectedEntryDate, offset);
    const x = dateToXPosition(chartState, candidate, silo);

    // Still inside the active silo — an ordinary step.
    if (inRange(x)) {
        if (!setEntryDateInSilo(candidate, siloId)) return;
        eventBus.emit(EVENTS.COUNTER_ENTRY_DATE_CHANGED, { date: selectedEntryDate });
        showFlashLine(selectedEntryDate, siloId);
        return;
    }

    // computed position, which can be non-finite on a silo with no origin.
    const direction = offset > 0 ? 1 : -1;
    const neighbour = resolveSilo(chartState, siloId + direction);
    if (!neighbour) return;   // the chart's own outer edge — nothing to cross into

    const landing = dateAtSiloEdge(chartState, neighbour, direction > 0 ? 'first' : 'last');
    if (!landing) return;

    setEntryDate(landing);
    if (setActiveSiloId(chartState, neighbour.id)) {
        eventBus.emit(EVENTS.SILO_ACTIVE_CHANGED, { siloId: neighbour.id });
    }
    eventBus.emit(EVENTS.COUNTER_ENTRY_DATE_CHANGED, { date: selectedEntryDate });
    showFlashLine(selectedEntryDate, neighbour.id);
}

/** @param {string} seriesId @returns {HTMLElement} */
function createCountCell(seriesId) {
    const id = escapeHtml(seriesId);
    const cell = document.createElement('div');
    cell.dataset.countCell = seriesId;
    cell.innerHTML = `
        <label id="count-${id}-label" class="panel-label truncate series-label-clickable" data-series-key="${id}" for="count-${id}"></label>
        <input type="text" inputmode="decimal" id="count-${id}" class="field w-full py-3 text-sm" placeholder="">
    `;
    return cell;
}

function generateCountInputs() {
    const container = document.getElementById('count-inputs-container');
    if (!container) return;
    const seriesIds = getCountSeriesIds(chartState);

    container.style.display = seriesIds.length ? 'grid' : 'none';

    const cells = new Map([...container.children].map(cell => [cell.dataset.countCell, cell]));
    for (const [seriesId, cell] of cells) {
        if (!seriesIds.includes(seriesId)) cell.remove();
    }

    // An input loses focus when it is moved in the page, so cells already in place stay untouched.
    let next = container.firstElementChild;
    for (const seriesId of seriesIds) {
        const cell = cells.get(seriesId) ?? createCountCell(seriesId);
        const label = cell.querySelector('label');
        label.textContent = getSeriesName(chartState, seriesId);
        label.title = label.textContent;
        if (cell === next) next = next.nextElementSibling;
        else container.insertBefore(cell, next);
    }
    updateSubmitState();
}

/** @returns {Array<[string, HTMLInputElement|null]>} */
function countInputPairs() {
    return getCountSeriesIds(chartState).map(seriesId => [seriesId, document.getElementById(`count-${seriesId}`)]);
}

/** @param {Array<[string, HTMLInputElement|null]>} countInputs */
function anyCountTyped(countInputs) {
    return countInputs.some(([, input]) => input?.value.trim());
}

function updateSubmitState() {
    const button = document.querySelector('[data-action="submit-entry"]');
    if (button) button.disabled = !anyCountTyped(countInputPairs());
}

const NOT_NUMBER_CHARACTERS = /[^0-9.,]/g;
const GROUPED_BY_SPACES = /^[0-9]{1,3}(?:[ \u00a0\u2009\u202f'\u2019][0-9]{3})+(?![0-9 ])/;
const SHOWN_TEXT_LENGTH = 40;
const ERROR_COLOR = '#dc2626';

/** @param {HTMLInputElement} input */
export function keepNumberCharacters(input) {
    const kept = input.value.replace(NOT_NUMBER_CHARACTERS, '');
    if (kept !== input.value) input.value = kept;
    input.style.borderColor = '';
}

/**
 * @param {(HTMLInputElement|null)[]} inputs
 * @param {boolean} flagged
 */
export function markTimingInputs(inputs, flagged) {
    inputs.forEach(input => { if (input) input.style.borderColor = flagged ? ERROR_COLOR : ''; });
}

/** @param {HTMLInputElement} input @param {string} [text] */
export function flagUnreadableNumber(input, text = input.value) {
    input.style.borderColor = ERROR_COLOR;
    input.focus();
    const shown = text.length > SHOWN_TEXT_LENGTH ? `${text.slice(0, SHOWN_TEXT_LENGTH)}…` : text;
    createToast({ message: `Can't read "${shown}" as a number.`, type: 'refusal', anchor: input });
}

/**
 * Listens to `beforeinput`: pasted or dropped text that isn't a number stays out.
 * @param {InputEvent} event
 */
export function refusePastedText(event) {
    const text = (event.data ?? event.dataTransfer?.getData('text/plain') ?? '').trim();
    if (text.length < 2 || !event.cancelable) return;
    if (!Number.isNaN(parseTypedNumber(text.replace(GROUPED_BY_SPACES, group => group.replace(/[^0-9]/g, ''))))) return;
    event.preventDefault();
    flagUnreadableNumber(event.target, text);
}

function submitEntry() {
    if (!selectedEntryDate) return;

    const countInputs = countInputPairs();
    if (!anyCountTyped(countInputs)) return;
    const timingInputs = chartState.minuteChart ? ['hours', 'minutes', 'seconds'].map(id => document.getElementById(id)) : [];
    const unreadable = [...countInputs.map(([, input]) => input), ...timingInputs]
        .find(input => input && Number.isNaN(parseTypedNumber(input.value)));
    if (unreadable) {
        flagUnreadableNumber(unreadable);
        return;
    }

    let timingMinutes = 1;
    if (chartState.minuteChart) {
        const [hours, minutes, seconds] = timingInputs.map(input => parseTypedNumber(input?.value));
        timingMinutes = (hours ?? 0) * 60 + (minutes ?? 0) + (seconds ?? 0) / 60;
        if (!(timingMinutes > 0)) {
            markTimingInputs(timingInputs, true);
            return;
        }
        markTimingInputs(timingInputs, false);
    }

    const siloId = getActiveSiloId(chartState);

    // Manual entry always uses timestamps (not raw x-positions)
    chartState.hasTimestamps = true;

    const isSubMinuteChart = chartState.chartType === 'MinuteXUnit' || chartState.chartType === 'Intraday';
    let dateForTimestamp;
    if (isSubMinuteChart) {
        dateForTimestamp = new Date(selectedEntryDate.getTime());
    } else {
        const now = new Date();
        dateForTimestamp = new Date(selectedEntryDate.getTime());
        dateForTimestamp.setHours(now.getHours(), now.getMinutes(), now.getSeconds(), now.getMilliseconds());
    }
    const timestamp = dateToTimestamp(dateForTimestamp);

    const counts = {};
    for (const [seriesId, input] of countInputs) {
        counts[seriesId] = input ? parseTypedNumber(input.value) ?? MISSING : MISSING;
        if (input) input.value = '';
    }
    updateSubmitState();

    appendObservation(chartState, { xValue: timestamp, siloId, timing: timingMinutes, counts });
    eventBus.emit(EVENTS.DATA_ENTRY_SUBMITTED);

    // Defer chart refresh so the browser can paint the counter being hidden first
    setTimeout(() => eventBus.emit(EVENTS.DATA_CHART_REFRESH), 0);

    offerToShowEntry({ date: dateForTimestamp, siloId, timing: timingMinutes, counts }, keepEntryDate);
}

/** @param {Function} change */
function keepEntryDate(change) {
    const date = selectedEntryDate;
    const siloId = getActiveSiloId(chartState);
    change();
    if (date && setEntryDateInSilo(date, siloId)) {
        eventBus.emit(EVENTS.COUNTER_ENTRY_DATE_CHANGED, { date: selectedEntryDate });
    }
}

function offerToShowHiddenEntries() {
    offerToShowHidden(keepEntryDate);
}

/**
 * @param {Date} newStartDate
 * @param {number} siloId
 */
function setStartDate(newStartDate, siloId) {
    setSiloStartDate(chartState, siloId, newStartDate);
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
}

function updateTimingVisibility() {
    const timingSection = document.getElementById('timing-series-label')?.parentElement;
    if (timingSection) {
        timingSection.style.display = chartState.minuteChart ? '' : 'none';
    }
}

/**
 * @param {Date} date
 * @param {number} siloId
 */
function showFlashLine(date, siloId) {
    const engine = getEngine();
    if (!engine?.frame) return;

    if (flashLineShowing) {
        clearTimeout(flashLineTimer);
        flashLineTimer = null;
        engine.setOverlay(FLASH_LINE_NAME, null);
        flashLineShowing = false;
    }

    const xPos = dateToXPosition(chartState, date, resolveSilo(chartState, siloId));
    if (!Number.isFinite(xPos)) return;
    engine.setOverlay(FLASH_LINE_NAME, (frame, scales) => {
        const x = scales.x.toPx(xPos);
        return [{
            type: 'path', clip: 'x', stroke: 'rgba(168, 85, 247, 0.5)', width: 2,
            d: `M${x},${frame.plot.top + frame.plot.height}L${x},${frame.plot.top}`
        }];
    });
    flashLineShowing = true;
    flashLineTimer = setTimeout(clearFlashLine, 1000);
}

function clearFlashLine() {
    if (flashLineTimer) { clearTimeout(flashLineTimer); flashLineTimer = null; }
    if (!flashLineShowing) return;
    flashLineShowing = false;
    getEngine()?.setOverlay(FLASH_LINE_NAME, null);
}

function init() {
    // Initialize dataTabActive based on current DOM state
    const dataTabContent = document.getElementById('data-content');
    dataTabActive = dataTabContent?.classList.contains('active') ?? false;

    eventBus.subscribe(EVENTS.DATA_START_DATE_CHANGED, (data) => {
        setStartDate(data.date, data.siloId);
        if (data.siloId === getActiveSiloId(chartState)) resetEntryDateToSiloStart(data.siloId);
    }, true);

    eventBus.subscribe(EVENTS.SILO_ADOPTED, (data) => {
        resetEntryDateToSiloStart(data.siloId);
    }, true);

    eventBus.subscribe(EVENTS.DATA_IMPORT_COMPLETED, () => {
        resetEntryDateToSiloStart(getActiveSiloId(chartState));
    }, true);

    for (const event of [EVENTS.SILO_ALLOCATION_CHANGED, EVENTS.STORAGE_CHART_LOADED, EVENTS.UNDO_PERFORMED, EVENTS.REDO_PERFORMED]) {
        eventBus.subscribe(event, keepEntryDateInActiveSilo);
    }

    eventBus.subscribe(EVENTS.DATA_BIN_DAY_CHANGED, () => {
        if (!selectedEntryDate) return;
        if (!setEntryDateInSilo(snapToChartBoundary(chartState, selectedEntryDate), getActiveSiloId(chartState))) return;
        eventBus.emit(EVENTS.COUNTER_ENTRY_DATE_CHANGED, { date: selectedEntryDate });
    }, true);

    eventBus.subscribe(EVENTS.COUNT_SERIES_ADDED, () => {
        generateCountInputs();
    });

    eventBus.subscribe(EVENTS.COUNT_SERIES_REMOVED, () => {
        generateCountInputs();
    });

    eventBus.subscribe(EVENTS.STORAGE_CHART_LOADED, () => {
        generateCountInputs();
        updateTimingVisibility();
    }, true);

    for (const event of [EVENTS.UI_TRACE_STYLE_CHANGED, EVENTS.DATA_IMPORT_COMPLETED, EVENTS.UNDO_PERFORMED, EVENTS.REDO_PERFORMED]) {
        eventBus.subscribe(event, generateCountInputs);
    }
    generateCountInputs();

    const timingInputs = ['hours', 'minutes', 'seconds'].map(id => document.getElementById(id)).filter(Boolean);
    timingInputs.forEach(input => {
        input.addEventListener('beforeinput', refusePastedText);
        input.addEventListener('input', () => {
            keepNumberCharacters(input);
            markTimingInputs(timingInputs, false);
        });
    });

    document.getElementById('count-inputs-container')?.addEventListener('beforeinput', refusePastedText);
    document.getElementById('count-inputs-container')?.addEventListener('input', (e) => {
        if (!e.target.matches('input')) return;
        keepNumberCharacters(e.target);
        updateSubmitState();
    });

    [
        { id: 'timing-series-label',   key: TIMING },
    ].forEach(({ id, key }) => {
        document.getElementById(id)?.addEventListener('click', () => showRenameSeriesModal(key));
    });

    document.getElementById('count-inputs-container')?.addEventListener('click', (e) => {
        const label = e.target.closest('.series-label-clickable[data-series-key]');
        if (label) showRenameSeriesModal(label.dataset.seriesKey);
    });

    // Track data tab state when counter overlay opens
    eventBus.subscribe(EVENTS.COUNTER_SHOW, () => {
        const dataTabContent = document.getElementById('data-content');
        dataTabActive = dataTabContent?.classList.contains('active') ?? false;
    });

    // Clear flash line when counter overlay closes
    eventBus.subscribe(EVENTS.COUNTER_HIDE, () => {
        clearFlashLine();
        const dataTabContent = document.getElementById('data-content');
        dataTabActive = dataTabContent?.classList.contains('active') ?? false;
    });

    // Handle tab switching - track state and clear flash line when leaving data tab
    eventBus.subscribe(EVENTS.NAV_TAB_SWITCH, (data) => {
        dataTabActive = (data.tab === 'data');
        if (dataTabActive) {
            generateCountInputs();
        } else {
            clearFlashLine();
        }
    }, true);

    eventBus.subscribe(EVENTS.CHART_CLICKED, (data) => {
        if (data.fromDrag || data.target !== 'plot' || data.x === null) return;
        if (!dataTabActive || !hasAnySiloStartDate(chartState)) return;
        setEntryDateAtX(data.x);
    }, true);

    eventBus.subscribe(EVENTS.UI_ENTRY_EDIT_REQUESTED, ({ x }) => setEntryDateAtX(x), true);

    // Listen for arrow button clicks - adjust date and update display.
    document.querySelectorAll('[data-action="adjust-date"]').forEach(button => {
        button.addEventListener('click', () => {
            stepEntryDate(parseInt(button.dataset.offset));
        });
    });
}

/** @param {number} x */
function setEntryDateAtX(x) {
    const clickedX = Math.round(x);
    const clickedSiloId = siloIdForX(chartState, clickedX);
    if (setActiveSiloId(chartState, clickedSiloId)) {
        eventBus.emit(EVENTS.SILO_ACTIVE_CHANGED, { siloId: clickedSiloId });
    }
    const clickedDate = xPositionToDate(chartState, clickedX);
    if (!clickedDate) return;
    if (!setEntryDateInSilo(snapToChartBoundary(chartState, clickedDate), clickedSiloId)) return;
    eventBus.emit(EVENTS.COUNTER_ENTRY_DATE_CHANGED, { date: selectedEntryDate });
    showFlashLine(selectedEntryDate, clickedSiloId);
}

/** @returns {Date|null} */
function getEntryDate() {
    return selectedEntryDate;
}

export {
    submitEntry,
    setEntryDateInActiveSilo,
    getEntryDate,
    updateTimingVisibility,
    offerToShowHiddenEntries,
    init
};
