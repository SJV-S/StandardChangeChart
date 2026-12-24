
import { expandChart } from '../storage/compactJson.js';
import { getCountSeriesIds } from '../series/countSeries.js';
import { ROW_ID, fillRowIds, rowIdAt } from '../series/rowIds.js';
import { showFromStartDate } from '../util/dates.js';
import { migrateChart } from './jsonBackwardsCompatibility.js';

/**
 * @param {object} json
 * @returns {boolean}
 */
export function isNativeFormat(json) {
    if (!json || typeof json !== 'object') {
        return false;
    }

    return 'id' in json && 'chartKey' in json && 'shared' in json;
}

/** @param {*} x @returns {number} NaN for what isn't one */
const numberFrom = x => (typeof x === 'number' || (typeof x === 'string' && x.trim() !== '') ? Number(x) : NaN);

/** @param {{xValues: number[], ids: string}} series @returns {boolean} */
function hasGoodRowIds({ xValues, ids }) {
    const rows = xValues.map((x, i) => `${x}:${rowIdAt(ids, i)}`);
    return new Set(rows).size === rows.length && xValues.every((x, i) => ROW_ID.test(rowIdAt(ids, i)));
}

/**
 * Before there were silos, entries on a chart's first column were drawn too.
 * @param {object} chart
 */
export async function migrateFromFirstColumn(chart) {
    const isBeforeSilos = !Array.isArray(chart.Silos);
    await migrateChart(chart);
    if (isBeforeSilos) showFromStartDate(chart);
}

/**
 * A chart from a file at the current schema, with rows that can be stored and synced.
 * @param {object} json
 * @returns {Promise<object>}
 * @throws when its entries can't be read
 */
export async function readNativeChart(json) {
    const chart = structuredClone(json);
    const { series } = chart;
    if (!Array.isArray(series?.xValues)) throw new Error('The chart has no list of dates');
    series.xValues = series.xValues.map(numberFrom);
    if (!series.xValues.every(Number.isFinite)) throw new Error('A date is not a number');
    if (series.ids !== undefined && typeof series.ids !== 'string') series.ids = '';

    expandChart(chart);
    await migrateFromFirstColumn(chart);

    const rows = chart.series;
    const count = rows.xValues.length;
    for (const id of ['siloIds', 'timing', ...getCountSeriesIds(chart)]) {
        if (rows[id].slice(count).some(value => value !== null)) throw new Error(`"${id}" has more values than there are dates`);
        rows[id] = Array.from({ length: count }, (_, i) => rows[id][i] ?? (id === 'siloIds' ? 0 : null));
    }
    if (!hasGoodRowIds({ xValues: rows.xValues, ids: rows.ids ?? '' })) {
        rows.ids = '';
        fillRowIds(rows);
    }
    return chart;
}
