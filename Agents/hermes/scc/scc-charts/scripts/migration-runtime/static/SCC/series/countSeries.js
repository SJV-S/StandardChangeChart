import { MISSING, LIMITS, COLORS, LINE_DEFAULTS, CORRECTS, ERRORS, MISC_COLORS, getDefaultTraceConfig } from '../config.js';
import { fillRowIds, rowIdGiver, withoutRowId } from './rowIds.js';

// A fixed list, since every client has to refuse the same names.
export const NAMES_OBJECTS_HAVE = Object.freeze([
    'constructor', '__defineGetter__', '__defineSetter__', 'hasOwnProperty', '__lookupGetter__', '__lookupSetter__', 'isPrototypeOf',
    'propertyIsEnumerable', 'toString', 'valueOf', '__proto__', 'toLocaleString',
]);
export const RESERVED_SERIES_KEYS = new Set(['xValues', 'siloIds', 'timing', 'ids', 'misc', ...NAMES_OBJECTS_HAVE]);
export const MAX_COUNT_SERIES = LIMITS.MAX_MISC_SERIES + 2;

export function isCountSeriesId(id) {
    return typeof id === 'string' && id.length > 0 && !RESERVED_SERIES_KEYS.has(id) && !/^\d+$/.test(id);
}

export function getCountSeriesIds(chart) {
    return Object.keys(chart.series || {}).filter(id => isCountSeriesId(id) && Array.isArray(chart.series[id]));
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

export function createCountSeries(chart, { id = newCountSeriesId(), preset, name, config, trend } = {}) {
    if (!isCountSeriesId(id) || Object.hasOwn(chart.series, id)) throw new Error(`Invalid or existing series ID: ${id}`);
    if (getCountSeriesIds(chart).length >= MAX_COUNT_SERIES) throw new Error(`Maximum of ${MAX_COUNT_SERIES} count series reached`);
    const defaults = countSeriesPreset(preset, nextPaletteIndex(chart));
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
