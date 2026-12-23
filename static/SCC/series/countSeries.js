import { MISSING, LIMITS, COLORS, LINE_DEFAULTS, CORRECTS, ERRORS, MISC_COLORS, getDefaultTraceConfig } from '../config.js';
import { fillRowIds, rowIdAt, rowIdGiver, withoutRowId } from './rowIds.js';

// A fixed list, since every client has to refuse the same names.
export const NAMES_OBJECTS_HAVE = Object.freeze([
    'constructor', '__defineGetter__', '__defineSetter__', 'hasOwnProperty', '__lookupGetter__', '__lookupSetter__', 'isPrototypeOf',
    'propertyIsEnumerable', 'toString', 'valueOf', '__proto__', 'toLocaleString',
]);
export const RESERVED_SERIES_KEYS = new Set(['xValues', 'siloIds', 'timing', 'ids', 'misc', ...NAMES_OBJECTS_HAVE]);
export const MAX_COUNT_SERIES = LIMITS.MAX_MISC_SERIES + 2;
// In `series`, under a name no count series can have: older versions leave it alone.
const APART = 'misc';

export function isCountSeriesId(id) {
    return typeof id === 'string' && id.length > 0 && !RESERVED_SERIES_KEYS.has(id) && !/^\d+$/.test(id);
}

export function getCountSeriesIds(chart) {
    return Object.keys(chart.series || {}).filter(id => isCountSeriesId(id) && Array.isArray(chart.series[id]));
}

/** @typedef {{series: string[], counts: Record<string, Record<string, number|string>>}} Apart */

/**
 * What a chart holds but doesn't show: count series beyond MAX_COUNT_SERIES, and by row key the counts of series it doesn't show.
 * @param {object} chart
 * @returns {Apart}
 */
export function apartOf(chart) {
    const { series, counts } = chart.series?.[APART] ?? {};
    return { series: Array.isArray(series) ? series : [], counts: counts && typeof counts === 'object' && !Array.isArray(counts) ? counts : {} };
}

/** @param {object} chart @param {Apart} apart */
export function setApart(chart, { series, counts }) {
    if (series.length || Object.keys(counts).length) chart.series[APART] = { series, counts };
    else delete chart.series?.[APART];
}

/** @param {object} chart */
export function dropApart(chart) {
    delete chart.series?.[APART];
}

/** @param {object} series @param {number} index @returns {string} */
export const rowKeyAt = (series, index) => `${series.xValues[index]}:${rowIdAt(series.ids ?? '', index)}`;

/**
 * Stop showing a count series. Its counts stay apart, for when it comes back.
 * @param {object} chart
 * @param {string} id
 */
export function hideCountSeries(chart, id) {
    const { series, counts } = apartOf(chart);
    chart.series[id].forEach((value, i) => {
        if (value !== MISSING && i < chart.series.xValues.length) (counts[rowKeyAt(chart.series, i)] ??= {})[id] = value;
    });
    delete chart.series[id];
    setApart(chart, { series, counts });
}

/**
 * Show a count series with the counts kept apart for it.
 * @param {object} chart
 * @param {string} id
 */
export function showCountSeries(chart, id) {
    const { series, counts } = apartOf(chart);
    chart.series[id] = chart.series.xValues.map((x, i) => {
        const kept = counts[rowKeyAt(chart.series, i)];
        return kept && Object.hasOwn(kept, id) ? kept[id] : MISSING;
    });
    forgetCounts(counts, id);
    setApart(chart, { series: series.filter(other => other !== id), counts });
}

/** @param {Apart['counts']} counts changed in place @param {string} id */
function forgetCounts(counts, id) {
    for (const [key, kept] of Object.entries(counts)) {
        delete kept[id];
        if (!Object.keys(kept).length) delete counts[key];
    }
}

export function getSeriesName(chart, id) {
    const configured = Object.values(chart.traceStyles?.[id] || {}).find(config => config?.seriesName && !config.combine)?.seriesName;
    if (configured) return configured;
    return id === CORRECTS || id === ERRORS ? getDefaultTraceConfig(id).seriesName : id;
}

export function newCountSeriesId() {
    return `series-${crypto.randomUUID()}`;
}

function usedMarkerColors(chart) {
    return new Set(getCountSeriesIds(chart).flatMap(id => Object.values(chart.traceStyles[id] || {}).map(config => config?.markerColor)));
}

function paletteIndex(used, seriesCount) {
    const free = MISC_COLORS.findIndex(color => !used.has(color));
    return free === -1 ? seriesCount : free;
}

function nextPaletteIndex(chart) {
    return paletteIndex(usedMarkerColors(chart), getCountSeriesIds(chart).length);
}

/**
 * @param {object} chart
 * @param {(string|undefined)[]} presets
 * @returns {object[]}
 */
export function previewNewSeriesConfigs(chart, presets) {
    const used = usedMarkerColors(chart);
    let seriesCount = getCountSeriesIds(chart).length;
    return presets.map(preset => {
        const { config } = countSeriesPreset(preset, paletteIndex(used, seriesCount));
        used.add(config.markerColor);
        seriesCount++;
        return config;
    });
}

export function countSeriesPreset(preset, index = 0) {
    const config = getDefaultTraceConfig(preset, index);
    const trendColor = preset === CORRECTS ? COLORS.TREND_CORRECTS : preset === ERRORS ? COLORS.TREND_ERRORS : config.markerColor;
    return { config, trend: { color: trendColor, width: LINE_DEFAULTS.TREND_WIDTH } };
}

export function createCountSeries(chart, { id = newCountSeriesId(), preset, name, config, trend, most = MAX_COUNT_SERIES } = {}) {
    if (!isCountSeriesId(id) || Object.hasOwn(chart.series, id)) throw new Error(`Invalid or existing series ID: ${id}`);
    if (getCountSeriesIds(chart).length >= most) throw new Error(`Maximum of ${MAX_COUNT_SERIES} count series reached`);
    const defaults = countSeriesPreset(preset, nextPaletteIndex(chart));
    const { series, counts } = apartOf(chart);
    forgetCounts(counts, id);
    setApart(chart, { series: series.filter(other => other !== id), counts });
    chart.series[id] = Array(chart.series.xValues.length).fill(MISSING);
    chart.traceStyles[id] = { '0': { ...defaults.config, ...config, ...(name ? { seriesName: name } : {}) } };
    chart.lineStyles.trend[id] = { ...defaults.trend, ...trend };
    return id;
}

export function createDefaultSeriesState() {
    const chart = { series: { xValues: [], siloIds: [], timing: [], ids: '' }, traceStyles: {}, lineStyles: { trend: {} } };
    createCountSeries(chart, { id: CORRECTS, preset: CORRECTS });
    createCountSeries(chart, { id: ERRORS, preset: ERRORS });
    return chart;
}

export function renameCountSeries(chart, id, name) {
    for (const config of Object.values(chart.traceStyles[id] || {})) if (!config?.combine) config.seriesName = name;
}

/** @param {object} chart @param {{xValue: number, siloId: number, timing: number, counts: object}} observation */
export function appendObservation(chart, observation) {
    appendObservations(chart, [observation]);
}

/** @param {object} chart @param {{xValue: number, siloId: number, timing: number, counts: object}[]} observations */
export function appendObservations(chart, observations) {
    const { series } = chart;
    fillRowIds(series);
    const giveId = rowIdGiver(series);
    const countIds = getCountSeriesIds(chart);
    for (const id of countIds) while (series[id].length < series.xValues.length) series[id].push(MISSING);
    for (const { xValue, siloId, timing, counts } of observations) {
        for (const id of countIds) series[id].push(counts[id] ?? MISSING);
        series.ids += giveId(xValue);
        series.xValues.push(xValue);
        series.siloIds.push(siloId);
        series.timing.push(timing);
    }
}

export function removeObservation(chart, index) {
    for (const id of ['xValues', 'siloIds', 'timing', ...getCountSeriesIds(chart)]) chart.series[id].splice(index, 1);
    chart.series.ids = withoutRowId(chart.series.ids ?? '', index);
}
