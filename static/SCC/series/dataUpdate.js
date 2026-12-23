
import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { MISSING, SKIP } from '../config.js';
import { isMissing, parseTypedNumber, formatTypedNumber } from '../util/format.js';
import { getCountSeriesIds, getSeriesName, removeObservation } from './countSeries.js';
import { escapeHtml } from '../util/dom.js';
import { dateToTimestamp, dateToXPosition, timestampsToXPositions } from '../util/dates.js';
import { rowIdAt } from './rowIds.js';
import { getEntryDate, keepNumberCharacters, flagUnreadableNumber, markTimingInputs, refusePastedText } from './dataEntry.js';
import { getActiveSiloId, siloIdOf, resolveSilo } from '../util/silos.js';

const ENTRY_GONE = 'The entry you were looking at is no longer here.';

// Track current state
let currentDataForDate = [];
let currentTimestampIndex = 0;
let goneKey = null;

/**
 * Entries drawn at the date's chart position: its day, week, month or year. Minute charts keep the calendar day.
 * @param {Date} date
 * @param {number} siloId
 * @returns {(index: number) => boolean}
 */
function entryMatcher(date, siloId) {
    const chartType = (chartState.chartType || 'Daily').toLowerCase();
    const { xValues, siloIds } = chartState.series;
    if (chartType === 'minutexunit' || chartType === 'intraday') {
        const startOfDay = dateToTimestamp(date);
        return i => xValues[i] >= startOfDay && xValues[i] < startOfDay + 24 * 60 * 60;
    }
    const position = Math.round(dateToXPosition(chartState, date, resolveSilo(chartState, siloId)));
    const positions = timestampsToXPositions(chartState, xValues, siloIds);
    return i => Math.round(positions[i]) === position;
}

/** @param {{stay?: boolean, keepTyped?: boolean}} [options] `stay` on the entry that is shown, wherever it is in the list now */
function loadDataForDate({ stay = false, keepTyped = false } = {}) {
    const selectedDate = getEntryDate();
    if (!selectedDate) return;

    const siloId = getActiveSiloId(chartState);
    const atSelectedDate = entryMatcher(selectedDate, siloId);
    const shownKey = stay ? goneKey ?? currentDataForDate[currentTimestampIndex]?.key : undefined;
    const typed = keepTyped ? typedFields() : [];

    currentDataForDate = [];
    for (let i = 0; i < chartState.series.xValues.length; i++) {
        const timestamp = chartState.series.xValues[i];
        const entrySiloId = siloIdOf(chartState.series.siloIds?.[i]);
        if (entrySiloId === siloId && atSelectedDate(i)) {
            const entry = {
                index: i,
                key: `${timestamp}:${rowIdAt(chartState.series.ids || '', i)}`,
                timestamp: timestamp,
                timing: chartState.series.timing[i],
                counts: {}
            };
            getCountSeriesIds(chartState).forEach(id => {
                entry.counts[id] = chartState.series[id][i];
            });
            currentDataForDate.push(entry);
        }
    }

    const shownIndex = currentDataForDate.findIndex(entry => entry.key === shownKey);
    goneKey = shownKey !== undefined && shownIndex < 0 ? shownKey : null;
    if (goneKey === null) currentTimestampIndex = Math.max(shownIndex, 0);

    renderCurrentEntry();
    if (goneKey === null) putBack(typed);
}

const fieldSelector = ({ countSeries, field }) => (field ? `[data-field="${field}"]` : `[data-count-series="${countSeries}"]`);

/** @returns {{selector: string, value: string, isEdited: boolean, caret: number[]|null}[]} the boxes with something typed in them, and the one in use */
function typedFields() {
    return [...document.querySelectorAll('#data-entry-block input')]
        .filter(input => input.dataset.edited === 'true' || input === document.activeElement)
        .map(input => ({
            selector: fieldSelector(input.dataset), value: input.value, isEdited: input.dataset.edited === 'true',
            caret: input === document.activeElement ? [input.selectionStart, input.selectionEnd] : null,
        }));
}

/** @param {ReturnType<typeof typedFields>} typed */
function putBack(typed) {
    for (const { selector, value, isEdited, caret } of typed) {
        const input = document.querySelector(`#data-entry-block ${selector}`);
        if (!input) continue;
        if (isEdited) {
            input.value = value;
            input.dataset.edited = 'true';
        }
        if (caret) {
            input.focus({ preventScroll: true });
            input.setSelectionRange(...caret);
        }
    }
}

/** @param {number} offset */
export function adjustTimestamp(offset) {
    if (currentDataForDate.length === 0) return;

    if (goneKey === null || offset < 0) currentTimestampIndex += offset;
    goneKey = null;

    // Wrap around
    if (currentTimestampIndex < 0) {
        currentTimestampIndex = currentDataForDate.length - 1;
    } else if (currentTimestampIndex >= currentDataForDate.length) {
        currentTimestampIndex = 0;
    }

    renderCurrentEntry();
}

/**
 * @param {number} totalMinutes
 * @returns {Array<number>}
 */
function splitTiming(totalMinutes) {
    const totalSeconds = Math.round(totalMinutes * 60000) / 1000;
    return [Math.floor(totalSeconds / 3600), Math.floor(totalSeconds % 3600 / 60), Math.round(totalSeconds % 60 * 1000) / 1000];
}

function renderCurrentEntry() {
    const container = document.getElementById('data-entry-block');
    const timestampSelector = document.getElementById('timestamp-selector-container');
    const timestampDisplay = document.getElementById('current-timestamp-display');

    if (!container) return;

    container.innerHTML = '';

    if (currentDataForDate.length === 0) {
        if (timestampSelector) timestampSelector.style.display = 'none';
        container.innerHTML = `<div class="py-2 text-sm text-gray-500">${goneKey === null ? 'No data available for this date' : ENTRY_GONE}</div>`;
        return;
    }

    if (timestampSelector) timestampSelector.style.display = 'block';

    const timestampPrevBtn = document.querySelector('[data-action="adjust-timestamp"][data-offset="-1"]');
    const timestampNextBtn = document.querySelector('[data-action="adjust-timestamp"][data-offset="1"]');
    const singleEntry = currentDataForDate.length === 1 && goneKey === null;

    if (timestampPrevBtn) {
        timestampPrevBtn.style.display = singleEntry ? 'none' : '';
    }
    if (timestampNextBtn) {
        timestampNextBtn.style.display = singleEntry ? 'none' : '';
    }

    if (goneKey !== null) {
        if (timestampDisplay) timestampDisplay.textContent = currentDataForDate.length === 1 ? '1 other entry' : `${currentDataForDate.length} other entries`;
        container.innerHTML = `<div class="py-2 text-sm text-gray-500">${ENTRY_GONE}</div>`;
        return;
    }

    const point = currentDataForDate[currentTimestampIndex];

    const date = new Date(point.timestamp * 1000);
    const timeString = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });

    if (timestampDisplay) {
        timestampDisplay.textContent = singleEntry
            ? timeString
            : `${timeString} (${currentTimestampIndex + 1} of ${currentDataForDate.length})`;
    }

    const [hoursValue, minutesValue, secondsValue] = splitTiming(point.timing)
        .map(part => Number.isFinite(part) ? formatTypedNumber(part) : '');

    const seriesIds = getCountSeriesIds(chartState);

    let countFieldsHtml = '';
    if (seriesIds.length > 0) {
        countFieldsHtml = '<div class="grid grid-cols-2 gap-x-2 gap-y-4">';
        seriesIds.forEach(seriesId => {
            const label = getSeriesName(chartState, seriesId);
            const stored = point.counts[seriesId];
            const value = isMissing(stored) || stored === SKIP ? '' : formatTypedNumber(stored);
            countFieldsHtml += `
                <div class="min-w-0">
                    <label class="panel-label truncate" title="${escapeHtml(label)}">${escapeHtml(label)}</label>
                    <input type="text" inputmode="decimal"
                           value="${escapeHtml(value)}"
                           class="field w-full py-3 text-sm"
                           data-count-series="${escapeHtml(seriesId)}"
                           placeholder="">
                </div>
            `;
        });
        countFieldsHtml += '</div>';
    }

    const block = document.createElement('div');
    block.dataset.index = point.index;

    block.innerHTML = `
        <div class="space-y-4">
            ${countFieldsHtml}

            ${chartState.minuteChart ? `
            <div>
                <label class="panel-label">Timing</label>
                <div class="grid grid-cols-3 gap-2">
                    <div>
                        <label class="block text-xs text-gray-500 mb-1.5">Hour</label>
                        <input type="text" inputmode="decimal"
                               value="${hoursValue}"
                               class="field w-full px-2 py-3 text-sm"
                               data-field="hours"
                               placeholder="">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1.5">Min</label>
                        <input type="text" inputmode="decimal"
                               value="${minutesValue}"
                               class="field w-full px-2 py-3 text-sm"
                               data-field="minutes"
                               placeholder="">
                    </div>
                    <div>
                        <label class="block text-xs text-gray-500 mb-1.5">Sec</label>
                        <input type="text" inputmode="decimal"
                               value="${secondsValue}"
                               class="field w-full px-2 py-3 text-sm"
                               data-field="seconds"
                               placeholder="">
                    </div>
                </div>
            </div>
            ` : ''}
        </div>
    `;

    container.appendChild(block);

    const timingInputs = [...block.querySelectorAll('[data-field]')];
    block.querySelectorAll('input').forEach(input => {
        input.addEventListener('beforeinput', refusePastedText);
        input.addEventListener('input', () => {
            keepNumberCharacters(input);
            input.dataset.edited = 'true';
            if (timingInputs.includes(input)) markTimingInputs(timingInputs, false);
        });
    });
}

export function updateCurrentEntry() {
    if (currentDataForDate.length === 0 || goneKey !== null) return;

    const point = currentDataForDate[currentTimestampIndex];
    const container = document.getElementById('data-entry-block');
    if (!container) return;

    const edited = input => input?.dataset.edited === 'true';
    const timingInputs = ['hours', 'minutes', 'seconds'].map(field => container.querySelector(`[data-field="${field}"]`));
    const countInputs = [...container.querySelectorAll('[data-count-series]')];
    const unreadable = [...countInputs, ...timingInputs]
        .find(input => edited(input) && Number.isNaN(parseTypedNumber(input.value)));
    if (unreadable) {
        flagUnreadableNumber(unreadable);
        return;
    }

    let timingMinutes = point.timing;
    if (!chartState.minuteChart) {
        timingMinutes = 1;
    } else if (timingInputs.some(edited)) {
        const [hours, minutes, seconds] = timingInputs.map(input => parseTypedNumber(input.value));
        timingMinutes = (hours ?? 0) * 60 + (minutes ?? 0) + (seconds ?? 0) / 60;
    }
    if (chartState.minuteChart) {
        const refused = !(timingMinutes > 0);
        markTimingInputs(timingInputs, refused);
        if (refused) return;
    }

    const dataIndex = point.index;
    chartState.series.timing[dataIndex] = timingMinutes;
    point.timing = timingMinutes;

    getCountSeriesIds(chartState).forEach(seriesId => {
        const input = countInputs.find(field => field.dataset.countSeries === seriesId);
        if (!edited(input)) return;
        const value = parseTypedNumber(input.value) ?? MISSING;
        while (chartState.series[seriesId].length < dataIndex) chartState.series[seriesId].push(MISSING);
        chartState.series[seriesId][dataIndex] = value;
        point.counts[seriesId] = value;
    });
    for (const input of [...countInputs, ...timingInputs]) if (input) delete input.dataset.edited;

    eventBus.emit(EVENTS.DATA_ENTRY_UPDATED, { index: dataIndex });
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
}

export function deleteCurrentEntry() {
    if (currentDataForDate.length === 0 || goneKey !== null) return;

    const dataIndex = currentDataForDate[currentTimestampIndex].index;
    removeObservation(chartState, dataIndex);
    currentDataForDate.splice(currentTimestampIndex, 1);
    for (const entry of currentDataForDate) {
        if (entry.index > dataIndex) entry.index--;
    }
    if (currentTimestampIndex >= currentDataForDate.length && currentDataForDate.length > 0) {
        currentTimestampIndex = currentDataForDate.length - 1;
    }

    renderCurrentEntry();
    eventBus.emit(EVENTS.DATA_ENTRY_DELETED, { index: dataIndex });
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
}

export function init() {
    for (const event of [EVENTS.COUNT_SERIES_ADDED, EVENTS.COUNT_SERIES_REMOVED, EVENTS.UI_TRACE_STYLE_CHANGED, EVENTS.STORAGE_CHART_LOADED]) {
        eventBus.subscribe(event, () => reloadIfShowing({ stay: true, keepTyped: true }));
    }
    for (const event of [EVENTS.UNDO_PERFORMED, EVENTS.REDO_PERFORMED]) {
        eventBus.subscribe(event, () => reloadIfShowing({ stay: true }));
    }
    eventBus.subscribe(EVENTS.NAV_DATA_SUBTAB_SWITCH, (data) => {
        if (data.subtab === 'previous') {
            loadDataForDate();
        }
    }, true);

    // Also reload when entry date changes while on previous sub-tab
    eventBus.subscribe(EVENTS.COUNTER_ENTRY_DATE_CHANGED, () => {
        reloadIfShowing();
    });

    // The pane lists one silo's entries, so changing the silo changes what
    // it should be showing just as much as changing the date does.
    eventBus.subscribe(EVENTS.SILO_ACTIVE_CHANGED, () => {
        reloadIfShowing();
    });
    eventBus.subscribe(EVENTS.SILO_ALLOCATION_CHANGED, () => {
        reloadIfShowing();
    });
}

/** @param {{stay?: boolean, keepTyped?: boolean}} [options] */
function reloadIfShowing(options) {
    const previousPane = document.getElementById('previous-subpane');
    if (previousPane && previousPane.classList.contains('active')) {
        loadDataForDate(options);
    }
}
