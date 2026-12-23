import { chartHolder, writeOwn } from '../../Server/groupStore.js';
import { piecesOf } from '../storage/pieces.js';
import { nowUnixSeconds } from '../util/dates.js';
import { newRowId, rowIdAt } from './rowIds.js';

// Entries of a chart that is stored here but not open on the page.

const HAS_DATES = '["hasTimestamps"]';

/**
 * @typedef {{key: string, time: number, siloId: number, timing: number|null, counts: Record<string, number>}} Entry
 *     `key` is the entry's piece, `time` in Unix seconds and `timing` in minutes
 */

/** @param {object} chart expanded @returns {Entry[]} newest first */
export function entriesOf(chart) {
    return [...piecesOf(chart)].filter(([key]) => key.startsWith('["row",')).map(([key, value]) => {
        const [time, siloId, timing, counts] = JSON.parse(value);
        return { key, time, siloId, timing, counts };
    }).sort(newestFirst);
}

/** @param {Entry} a @param {Entry} b @returns {number} */
export const newestFirst = (a, b) => b.time - a.time || (a.key < b.key ? 1 : -1);

/** @param {Entry} entry @returns {string} */
const valueOf = ({ time, siloId, timing, counts }) => JSON.stringify([time, siloId, timing, counts]);

/** @param {string} chartId @param {(chart: object) => Map<string, string|null>} changesFor */
function change(chartId, changesFor) {
    return writeOwn(chartHolder(chartId), (chart) => {
        const changes = changesFor(chart);
        if (changes.size) chart.lastModified = nowUnixSeconds();
        return changes;
    });
}

/**
 * @param {string} chartId
 * @param {Omit<Entry, 'key'>} entry
 * @returns {Promise<{record: object, key: string}|null>} null when the chart is gone
 */
export async function addEntry(chartId, entry) {
    let key;
    const changed = await change(chartId, (chart) => {
        const { xValues, ids } = chart.series;
        key = JSON.stringify(['row', `${entry.time}:${newRowId(xValues.flatMap((x, i) => (x === entry.time ? [rowIdAt(ids, i)] : [])))}`]);
        return new Map([[key, valueOf(entry)], ...(chart.hasTimestamps ? [] : [[HAS_DATES, 'true']])]);
    });
    return changed && { record: changed.record, key };
}

/** @param {string} chartId @param {string} key @returns {Promise<{record: object}|null>} null when it was already gone */
export const removeEntry = (chartId, key) => change(chartId, chart => new Map(piecesOf(chart).has(key) ? [[key, null]] : []));

/** @param {string} chartId @param {Entry} entry one that `removeEntry` took away @returns {Promise<{record: object}|null>} */
export const putEntryBack = (chartId, entry) => change(chartId, () => new Map([[entry.key, valueOf(entry)]]));
