import { buildSeries, entryPositions } from '../engine/series.js';
import { createCountSeries, getCountSeriesIds, MAX_COUNT_SERIES } from './countSeries.js';
import { rowsDependingOn } from './calculatedSeries.js';

/**
 * @param {object} state
 * @param {string} seriesKey
 * @param {string|null} [aggId]
 * @returns {string[]|null}
 */
export function copyDependentRows(state, seriesKey, aggId = null) {
    const rows = rowsDependingOn(state, seriesKey, aggId);
    if (!rows.length) return [];
    const remaining = getCountSeriesIds(state).length - (aggId === null ? 1 : 0);
    if (remaining + rows.length > MAX_COUNT_SERIES) return null;

    const pointsOf = new Map();
    for (const s of buildSeries(state)) {
        const points = s.role === 'main' && s.trace.meta.fitPoints;
        if (points) pointsOf.set(`${s.seriesKey}\0${s.aggId}`, points);
    }
    const positions = entryPositions(state);
    const firstIndexAt = new Map();
    positions.forEach((x, i) => { if (x !== null && !firstIndexAt.has(x)) firstIndexAt.set(x, i); });

    const copies = rows.map(row => ({ row, config: state.traceStyles[row.seriesKey][row.aggId], points: pointsOf.get(`${row.seriesKey}\0${row.aggId}`) ?? { x: [], y: [] } }));
    const created = [];
    for (const { row, config, points } of copies) {
        const { combine: _, notes: __, ...style } = config;
        const id = createCountSeries(state, {
            name: config.seriesName,
            config: { ...style, onXAgg: 'raw', acrossXAgg: null, errorBars: 'none' },
            trend: state.lineStyles.trend?.[row.seriesKey],
            most: aggId === null ? MAX_COUNT_SERIES + 1 : MAX_COUNT_SERIES,
        });
        const values = state.series[id];
        points.x.forEach((x, j) => {
            const i = firstIndexAt.get(x);
            if (i === undefined) return;
            values[i] = state.minuteChart ? points.y[j] * state.series.timing[i] : points.y[j];
        });
        if (state.seriesVisibility?.[row.seriesKey]?.[row.aggId] === false) state.seriesVisibility[id] = { '0': false };
        for (const line of Object.values(state.CelLines || {})) {
            if (line?.seriesKey === row.seriesKey && line.aggId === row.aggId) Object.assign(line, { seriesKey: id, aggId: '0' });
        }
        created.push(id);
    }
    for (const { row } of copies) {
        if (row.seriesKey === seriesKey && aggId === null) continue;
        delete state.traceStyles[row.seriesKey][row.aggId];
        delete state.seriesVisibility?.[row.seriesKey]?.[row.aggId];
    }
    return created;
}
