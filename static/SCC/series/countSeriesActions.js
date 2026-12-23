import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { createCountSeries, getCountSeriesIds, hideCountSeries, MAX_COUNT_SERIES } from './countSeries.js';
import { copyDependentRows } from './calculatedCopies.js';
import '../lines/allLines.js';

export function addCountSeries(options) {
    if (!canAddCountSeries()) return null;
    const id = createCountSeries(chartState, options);
    eventBus.emit(EVENTS.COUNT_SERIES_ADDED, { id });
    return id;
}

/**
 * @param {string} id
 * @returns {boolean|'no-room'}
 */
export function removeCountSeries(id) {
    if (!getCountSeriesIds(chartState).includes(id)) return false;
    const copies = copyDependentRows(chartState, id);
    if (copies === null) return 'no-room';
    for (const copy of copies) eventBus.emit(EVENTS.COUNT_SERIES_ADDED, { id: copy });
    eventBus.emit(EVENTS.COUNT_SERIES_REMOVING, { id });
    hideCountSeries(chartState, id);
    delete chartState.traceStyles[id];
    delete chartState.lineStyles.trend[id];
    delete chartState.seriesVisibility[id];
    eventBus.emit(EVENTS.COUNT_SERIES_REMOVED, { id });
    return true;
}

export function canAddCountSeries() {
    return getCountSeriesIds(chartState).length < MAX_COUNT_SERIES;
}
