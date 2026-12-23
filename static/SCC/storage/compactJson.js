import { isCountSeriesId } from '../series/countSeries.js';

const UNIFIED_SERIES_SCHEMA_VERSION = 24;

export function compactChart(chart) {
    if (!chart.series) return;
    const series = { ...chart.series };
    chart.series = series;
    for (const [id, values] of Object.entries(series)) {
        if (id === 'xValues' || !Array.isArray(values) || !values.length) continue;
        if (values.every(value => value === values[0])) series[id] = values[0];
    }
}

export function expandChart(chart) {
    const series = chart.series;
    if (!series) return;
    const length = series.xValues?.length || 0;
    const legacy = (chart._schemaVersion || 0) < UNIFIED_SERIES_SCHEMA_VERSION;
    const keys = new Set(['siloIds', 'timing', ...Object.keys(series).filter(isCountSeriesId)]);
    if (legacy) { keys.add('corrects'); keys.add('errors'); }
    for (const id of keys) {
        if (!Object.hasOwn(series, id)) series[id] = Array(length).fill(id === 'siloIds' ? 0 : null);
        else if (!Array.isArray(series[id])) series[id] = Array(length).fill(series[id]);
    }
    if (legacy && series.misc) {
        for (const id of Object.keys(series.misc)) {
            if (!Array.isArray(series.misc[id])) series.misc[id] = Array(length).fill(series.misc[id]);
        }
    }
}
