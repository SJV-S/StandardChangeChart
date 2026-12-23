import { getCountSeriesIds, getSeriesName } from './countSeries.js';

export const COMBINE_OPS = Object.freeze({ divide: '÷', multiply: '×', add: '+', subtract: '−' });

/** @param {*} combine @returns {boolean} */
export function isUsableCombine(combine) {
    return combine !== null && typeof combine === 'object' && !Array.isArray(combine)
        && Object.hasOwn(COMBINE_OPS, combine.op) && typeof combine.series === 'string' && typeof combine.agg === 'string';
}

/**
 * @param {object|null|undefined} config
 * @returns {{op: string, series: string, agg: string}|null}
 */
export function combineOf(config) {
    return isUsableCombine(config?.combine) ? config.combine : null;
}

/**
 * @param {string} op
 * @param {number} a
 * @param {number} b
 * @returns {number|null}
 */
export function combineValues(op, a, b) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    const result = op === 'divide' ? (b === 0 ? NaN : a / b)
        : op === 'multiply' ? a * b
        : op === 'add' ? a + b
        : a - b;
    return Number.isFinite(result) && result > 0 ? result : null;
}

/**
 * @param {object} state
 * @param {string} seriesKey
 * @param {string} aggId
 * @returns {string}
 */
export function rowName(state, seriesKey, aggId) {
    const config = state.traceStyles?.[seriesKey]?.[aggId];
    return combineOf(config) ? config.seriesName : getSeriesName(state, seriesKey);
}

/**
 * @param {object} state
 * @param {string} seriesKey
 * @param {string} aggId
 * @param {{op: string, series: string, agg: string}} combine
 * @returns {string}
 */
export function calculatedName(state, seriesKey, aggId, combine) {
    return `${rowName(state, seriesKey, aggId)} ${COMBINE_OPS[combine.op]} ${rowName(state, combine.series, combine.agg)}`;
}

/** @param {object} state @returns {Array<{seriesKey: string, aggId: string, combine: object}>} */
export function calculatedRows(state) {
    return getCountSeriesIds(state).flatMap(seriesKey => Object.entries(state.traceStyles?.[seriesKey] || {})
        .flatMap(([aggId, config]) => combineOf(config) ? [{ seriesKey, aggId, combine: config.combine }] : []));
}

/**
 * @param {object} state
 * @param {{seriesKey: string, aggId: string}} from
 * @param {(row: {seriesKey: string, aggId: string}) => boolean} matches
 * @returns {boolean}
 */
function uses(state, from, matches) {
    const seen = new Set();
    for (let row = from; ;) {
        const combine = combineOf(state.traceStyles?.[row.seriesKey]?.[row.aggId]);
        const key = `${row.seriesKey}\0${row.aggId}`;
        if (!combine || seen.has(key)) return false;
        seen.add(key);
        row = { seriesKey: combine.series, aggId: combine.agg };
        if (matches(row)) return true;
    }
}

/**
 * @param {object} state
 * @param {{seriesKey: string, aggId: string}} from
 * @param {{seriesKey: string, aggId: string}} target
 * @returns {boolean}
 */
export function usesRow(state, from, target) {
    return uses(state, from, row => row.seriesKey === target.seriesKey && row.aggId === target.aggId);
}

/**
 * @param {object} state
 * @param {string} seriesKey
 * @param {string|null} [aggId]
 * @returns {Array<{seriesKey: string, aggId: string}>}
 */
export function rowsDependingOn(state, seriesKey, aggId = null) {
    const isRemoved = row => row.seriesKey === seriesKey && (aggId === null || row.aggId === aggId);
    return calculatedRows(state).filter(row => isRemoved(row) ? aggId === null : uses(state, row, isRemoved));
}

/**
 * @param {object} state
 * @param {{seriesKey: string, aggId: string}|null} row
 * @returns {Array<{seriesKey: string, aggId: string}>}
 */
export function rowsToCalculateFrom(state, row = null) {
    return getCountSeriesIds(state).flatMap(seriesKey => Object.keys(state.traceStyles?.[seriesKey] || {})
        .map(aggId => ({ seriesKey, aggId })))
        .filter(candidate => !row || !(candidate.seriesKey === row.seriesKey && candidate.aggId === row.aggId))
        .filter(candidate => !row || !usesRow(state, candidate, row));
}
