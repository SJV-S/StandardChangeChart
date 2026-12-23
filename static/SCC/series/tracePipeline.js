
import { getCountSeriesIds } from './countSeries.js';
import { combineOf, combineValues } from './calculatedSeries.js';
import {
    resolveSilos, siloIdOf, groupBySilo,
    isDistributionMode, siloIdForX, siloUsableRange
} from '../util/silos.js';
import {
    CHART_MATH, MISSING, SKIP, resolveColor, TRANSPARENT, STROKE_MARKER_WIDTH, STROKE_ONLY_SYMBOLS,
    activeErrorBars, errorBarPercentiles, DEFAULT_ERROR_BAR_CAP, getDefaultTraceConfig
} from '../config.js';
import { fitLineEwSize } from '../engine/series.js';
import { isMissing } from '../util/format.js';
import {
    median, mean, min, max, first, last, sum, count, p5, p25, p75, p95, percentileOf, aggregateByX, rollingWindow,
    ohlc, spreadRange, spreadPercentile, spreadSd
} from '../util/agg.js';

const STYLE_OBJECTS = ['acrossXAgg', 'combine', 'errorBarPercentiles', 'highlightStyle'];
const isObject = value => value !== null && typeof value === 'object';
const isRollingWindow = value => isObject(value) && typeof value.fn === 'string' && !isObject(value.window) && !isObject(value.p);

/**
 * @param {string} seriesKey
 * @param {*} config
 * @returns {object|null} the style with defaults for what can't be drawn, which someone else's client may have written
 */
export function drawableStyle(seriesKey, config) {
    if (!isObject(config) || Array.isArray(config)) return null;
    const broken = Object.keys(config).filter(field => isObject(config[field]) && !STYLE_OBJECTS.includes(field));
    if (config.onXAgg && typeof config.onXAgg !== 'string') broken.push('onXAgg');
    if (config.acrossXAgg && !isRollingWindow(config.acrossXAgg)) broken.push('acrossXAgg');
    if (!broken.length) return config;
    const defaults = getDefaultTraceConfig(seriesKey);
    return { ...config, ...Object.fromEntries(broken.map(field => [field, defaults[field]])) };
}

/**
 * @param {object} state
 * @param {string} seriesKey
 * @returns {Array<[string, object]>}
 */
export function drawableRows(state, seriesKey) {
    return Object.entries(state.traceStyles?.[seriesKey] || {})
        .map(([aggId, config]) => [aggId, drawableStyle(seriesKey, config)])
        .filter(([, config]) => config);
}

const showsLine = (state, config) => config.showLine && !isDistributionMode(state);


/**
 * @param {Object} config
 * @param {Object|null} frame
 * @returns {number}
 */
function displayedMarkerSize(config, frame) {
    return config.markerSymbol === 'line-ew' && frame ? fitLineEwSize(config.markerSize, frame) : config.markerSize;
}

function seriesTrace(state, xValues, yValues, config, connectgaps = config.connectGaps ?? true) {
    const hasLine = showsLine(state, config);
    const hasMarkers = config.markerSymbol !== 'none';
    const strokeOnly = STROKE_ONLY_SYMBOLS.includes(config.markerSymbol);
    const hasEdge = hasMarkers && !strokeOnly && config.markerEdgeColor !== 'none';
    const mode = hasLine && hasMarkers ? 'lines+markers'
        : hasLine ? 'lines'
        : 'markers';
    return {
        x: xValues,
        y: yValues,
        mode,
        line: {
            color: resolveColor(config.lineColor),
            width: config.lineWidth,
            dash: config.lineDash || 'solid'
        },
        marker: {
            symbol: hasMarkers ? config.markerSymbol : 'circle',
            size: hasMarkers ? config.markerSize : 0,
            color: resolveColor(config.markerColor),
            line: strokeOnly
                ? { color: resolveColor(config.markerColor), width: STROKE_MARKER_WIDTH }
                : {
                    color: hasEdge ? resolveColor(config.markerEdgeColor) : TRANSPARENT,
                    width: hasEdge ? 1 : 0
                }
        },
        name: config.seriesName,
        connectgaps,
        hoverinfo: 'none',
        meta: { markerSize: config.markerSize }
    };
}

/**
 * @param {object} trace
 * @param {object} config
 * @param {Array<object|null>|undefined} values
 */
function attachSpread(trace, config, values) {
    if (!values) return;
    trace.meta.values = values;
    if (config.onXAgg === 'ohlc') {
        trace.meta.kind = 'candles';
        trace.mode = trace.mode.includes('lines') ? 'lines' : 'none';
        trace.candles = {
            width: config.markerSize,
            color: resolveColor(config.markerColor),
            scheme: config.candleColors === 'mono' ? 'mono' : 'redGreen'
        };
    } else {
        trace.meta.kind = 'bars';
        trace.bars = {
            cap: Number.isFinite(config.errorBarCap) ? config.errorBarCap : DEFAULT_ERROR_BAR_CAP,
            color: resolveColor(config.lineColor)
        };
    }
}

function createFloorShadowTrace(state, xValues, yValues, config) {
    const trace = seriesTrace(state, xValues, yValues, config);
    trace.mode = trace.mode.replace('lines+', '').replace('+lines', '');
    trace.showlegend = false;
    return trace;
}

// Module-level map of aggregation name → function (shared by per-position and rolling window)
const AGG_FUNCTIONS = {
    __proto__: null,
    median, mean, min, max, first, last, sum, count, p5, p25, p75, p95
};

const isReading = v => typeof v === 'number' && Number.isFinite(v);

/**
 * @param {Array<number>} xPositions
 * @param {Array<*>} yData
 * @param {(value: *, index: number) => boolean} keep
 * @returns {Map<number, Array<number>>}
 */
function readingsByX(xPositions, yData, keep) {
    const groups = new Map();
    for (let i = 0; i < xPositions.length; i++) {
        if (!groups.has(xPositions[i])) groups.set(xPositions[i], []);
        if (keep(yData[i], i)) groups.get(xPositions[i]).push(yData[i]);
    }
    return groups;
}

/**
 * @param {Array<number>} readings
 * @param {string} method
 * @param {[number, number]} percentiles
 * @param {number} point
 * @returns {?{lower: number, upper: number, n: number}}
 */
function spreadOf(readings, method, percentiles, point) {
    const n = readings.length;
    if (n === 0 || !isReading(point)) return null;
    if (n === 1) return { lower: NaN, upper: NaN, n };
    if (method === 'range') return spreadRange(readings);
    if (method === 'percentile') return spreadPercentile(readings, ...percentiles);
    const { sd } = spreadSd(readings);
    return { lower: point - sd, upper: point + sd, n };
}

/**
 * @param {Array<number>} xPositions
 * @param {Array<*>} yData readings sorted by timestamp within each position
 * @param {(value: number, index: number) => boolean} keep
 * @returns {{x: Array<number>, y: Array<number|null>, values: Array<object|null>}}
 */
function candleAggregation(xPositions, yData, keep) {
    const groups = readingsByX(xPositions, yData, (v, i) => isReading(v) && v > 0 && keep(v, i));
    const x = [...groups.keys()].sort((a, b) => a - b);
    const values = x.map(position => ohlc(groups.get(position)));
    return { x, y: values.map(v => v ? v.close : MISSING), values };
}

/**
 * @param {object} state
 * @param {Array<number>} xPositions
 * @param {Array<number>} yData
 * @param {object} config the entry's trace style
 * @param {(value: number, index: number) => boolean} [keepCandle]
 * @returns {{x: Array<number>, y: Array<number>, values?: Array<object|null>}}
 */
function applyAggregation(state, xPositions, yData, config, keepCandle = () => true) {
    const aggType = config.onXAgg || 'raw';
    if (aggType === 'ohlc') return candleAggregation(xPositions, yData, keepCandle);

    if (aggType === 'raw') {
        return { x: xPositions, y: yData };
    }

    if (aggType === 'sum' && state.minuteChart) {
        return { x: xPositions, y: yData };
    }

    const aggFn = AGG_FUNCTIONS[aggType];
    if (!aggFn) {
        return { x: xPositions, y: yData };
    }

    const result = aggregateByX(xPositions, yData, aggFn);
    const method = activeErrorBars(config);
    if (!method) return result;
    const groups = readingsByX(xPositions, yData, isReading);
    const percentiles = errorBarPercentiles(config);
    result.values = result.x.map((x, i) => spreadOf(groups.get(x) ?? [], method, percentiles, result.y[i]));
    return result;
}

/**
 * @param {Array<{value: number, minutes: number}>} readings
 * @param {string} onXAgg
 * @returns {number}
 */
function minutesOf(readings, onXAgg) {
    const counted = readings.filter(({ value }) => !isMissing(value) && !isNaN(value));
    if (!counted.length) return NaN;
    if (onXAgg === 'first') return counted[0].minutes;
    if (onXAgg === 'last') return counted.at(-1).minutes;
    if (onXAgg !== 'min' && onXAgg !== 'max') return AGG_FUNCTIONS[onXAgg](counted.map(({ minutes }) => minutes));
    const picked = AGG_FUNCTIONS[onXAgg](counted.map(({ value }) => value));
    return Math.max(...counted.filter(({ value }) => value === picked).map(({ minutes }) => minutes));
}

/**
 * @param {object} state
 * @param {Array<number>} xPositions
 * @param {Array<*>} yData
 * @param {Array<number>} timing
 * @param {string} onXAgg
 * @returns {Array<number>} the minutes that give each value of applyAggregation its record floor
 */
function aggregatedMinutes(state, xPositions, yData, timing, onXAgg) {
    if (!AGG_FUNCTIONS[onXAgg] || (onXAgg === 'sum' && state.minuteChart)) return timing;
    const readings = yData.map((value, i) => ({ value, minutes: timing[i] }));
    return aggregateByX(xPositions, readings, group => minutesOf(group, onXAgg)).y;
}

/**
 * @param {Array<object|null>|undefined} values
 * @param {Array<*>} y
 * @returns {Array<object|null>|undefined}
 */
function dropUndrawn(values, y) {
    return values && values.map((v, i) => isReading(y[i]) && y[i] > 0 ? v : null);
}

/**
 * @param {number} freq
 * @returns {number}
 */
function snapToGridline(freq) {
    if (!Number.isFinite(freq) || freq <= 0) return freq;

    const log = Math.log10(freq);
    const decade = Math.floor(log);
    const logMantissa = log - decade;

    let bestM = 1;
    let bestGap = Infinity;
    for (let m = 1; m <= 10; m++) {
        const gap = Math.abs(logMantissa - Math.log10(m));
        if (gap < bestGap) {
            bestGap = gap;
            bestM = m;
        }
    }
    return Number((bestM * Math.pow(10, decade)).toPrecision(12));
}

/**
 * @param {object} state
 * @param {Array<number>} xArr
 * @param {Array<number>} yArr
 * @param {Object} [options]
 * @param {boolean} [options.snap=true]
 * @returns {{x: Array<number>, y: Array<number>}}
 */
function applyTally(state, xArr, yArr, { snap = true } = {}) {
    if (!isDistributionMode(state)) return { x: xArr, y: yArr };

    const ranges = resolveSilos(state).map(siloUsableRange);
    const filled = new Map();   // `${siloId}:${bin}` -> dots already placed
    const x = [];
    const y = [];

    for (let i = 0; i < yArr.length; i++) {
        const value = yArr[i];
        if (!Number.isFinite(value)) continue;

        const siloId = siloIdForX(state, xArr[i]);
        const range = ranges[siloId];
        if (!range) continue;

        const bin = snap ? snapToGridline(value) : value;
        const key = `${siloId}:${bin}`;
        const slot = filled.get(key) || 0;
        filled.set(key, slot + 1);

        const position = range.firstX + slot;
        if (position > range.lastX) continue;   // overflow: unrevealed, not clipped

        x.push(position);
        y.push(bin);
    }

    return { x, y };
}

function filterSkip(xPositions, yData, extraArrays = []) {
    const x = [];
    const y = [];
    const extras = extraArrays.map(() => []);
    for (let i = 0; i < yData.length; i++) {
        if (yData[i] !== SKIP) {
            x.push(xPositions[i]);
            y.push(yData[i]);
            extraArrays.forEach((arr, j) => extras[j].push(arr[i]));
        }
    }
    return { x, y, extras };
}

/**
 * @param {object} state
 * @param {Array<number>} xArr
 * @param {Array<number>} yArr
 * @param {Object|null} acrossXAgg
 * @returns {{x: Array<number>, y: Array<number>}}
 */
function applyRollingWindow(state, xArr, yArr, acrossXAgg) {
    const aggFn = rollingAggFn(state, acrossXAgg);
    if (!aggFn) return { x: xArr, y: yArr };

    // Filter out null y-values so Plotly doesn't draw connecting lines through gaps
    const filteredX = [];
    const filteredY = [];

    // Groups come back in ascending silo order, so appending each one in turn
    // restores x order across the whole chart.
    for (const group of groupBySilo(state, xArr, yArr).values()) {
        const rolled = rollingWindow(group.x, group.y, aggFn, acrossXAgg.window);
        for (let i = 0; i < rolled.y.length; i++) {
            if (rolled.y[i] !== null && rolled.y[i] !== undefined && !isNaN(rolled.y[i])) {
                filteredX.push(rolled.x[i]);
                filteredY.push(rolled.y[i]);
            }
        }
    }

    return { x: filteredX, y: filteredY };
}

/**
 * @param {object} state
 * @param {Object|null} acrossXAgg
 * @returns {Function|null}
 */
function rollingAggFn(state, acrossXAgg) {
    if (isDistributionMode(state) || !acrossXAgg?.fn) return null;
    if (acrossXAgg.fn === 'sum' && state.minuteChart) return null;
    const aggFn = acrossXAgg.fn === 'percentile'
        ? (arr) => percentileOf(arr, acrossXAgg.p)
        : AGG_FUNCTIONS[acrossXAgg.fn];
    return aggFn || null;
}

/**
 * @param {Array<number>} x
 * @param {Array<number|null>} y
 * @param {(index: number) => number} [zeroFloor]
 * @returns {{x: Array<number>, y: Array<number>, floor: Array<number|null>}}
 */
function fitPointsOf(x, y, zeroFloor) {
    const points = { x: [], y: [], floor: [] };
    y.forEach((value, i) => {
        if (!isReading(value) || value < 0) return;
        const floor = value === 0 && zeroFloor ? zeroFloor(i) : null;
        if (value === 0 && !(Number.isFinite(floor) && floor > 0)) return;
        points.x.push(x[i]);
        points.y.push(value);
        points.floor.push(floor);
    });
    return points;
}

/**
 * @param {object} state
 * @param {Array<number>} x
 * @param {Array<number|null>} y
 * @param {Object} acrossXAgg
 * @returns {{x: Array<number>, y: Array<number>}}
 */
function rollAboveZero(state, x, y, acrossXAgg) {
    return applyRollingWindow(state, x, y.map(v => isReading(v) && v > 0 ? v : MISSING), acrossXAgg);
}

/**
 * @param {object} state
 * @param {Array<number>} x
 * @param {Array<number|null>} y
 * @param {Array<number|null>} timing
 * @param {Object} config
 * @returns {{x: Array<number>, y: Array<number>, floor: Array<number|null>}}
 */
function countFitPoints(state, x, y, timing, config) {
    if (rollingAggFn(state, config.acrossXAgg)) {
        const rolled = rollAboveZero(state, x, y, config.acrossXAgg);
        return fitPointsOf(rolled.x, rolled.y);
    }
    return fitPointsOf(x, y, i => state.minuteChart ? 1 / timing[i] : 1);
}

function timingToFrequency(timingArray) {
    return timingArray.map(t => isMissing(t) ? MISSING : 1 / t);
}

/** @param {object} state @returns {number} */
function visibleFloor(state) {
    return 10 ** state.yDecades[0];
}

/** @param {object} state @param {number} timing @returns {number} */
function effectiveFloor(state, timing) {
    return state.minuteChart ? Math.max(1 / timing, visibleFloor(state)) : visibleFloor(state);
}

const FLOOR_ROUNDING = 1e-9;

/** @param {number} value @param {number} floor @returns {boolean} */
const isUnder = (value, floor) => value < floor * (1 - FLOOR_ROUNDING);

function isBelowFloor(state, freq, timing) {
    if (isMissing(freq) || isMissing(timing) || timing <= 0) return false;
    return isUnder(freq, effectiveFloor(state, timing));
}

function placeBelowFloor(state, freq, timing) {
    if (!isBelowFloor(state, freq, timing)) return freq;
    return effectiveFloor(state, timing) * CHART_MATH.FLOOR_MULTIPLIER;
}

/** @param {object} state @param {number[]} yArr @returns {number[]} */
function placeBelowVisibleFloor(state, yArr) {
    const floor = visibleFloor(state);
    return yArr.map(y => isMissing(y) || !isUnder(y, floor) ? y : floor * CHART_MATH.FLOOR_MULTIPLIER);
}

/** @param {object} state @param {Function} [sort] */
function calculateFrequencies(state, sort = (arr) => arr) {
    const timingMinutes = state.minuteChart
        ? sort(state.series.timing)
        : sort(state.series.timing).map(() => 1);
    const freq = (count, i) => isMissing(count) || isMissing(timingMinutes[i]) ? MISSING : count / timingMinutes[i];
    const counts = Object.fromEntries(getCountSeriesIds(state).map(id => [id,
        sort(state.series[id]).map((value, i) => value === SKIP ? SKIP : freq(value, i))
    ]));
    return { timingMinutes, counts };
}

function createSegments(state, xArray, yArray, cutXPositions, seriesName, values) {
    if (isDistributionMode(state) || cutXPositions.length === 0) {
        return [{x: xArray, y: yArray, seriesName: seriesName, values}];
    }

    const segments = [];
    let segmentX = [];
    let segmentY = [];
    let segmentValues = [];

    for (let i = 0; i < xArray.length; i++) {
        let crossed = false;
        if (i > 0) {
            for (const cutX of cutXPositions) {
                if (xArray[i-1] < cutX && xArray[i] > cutX) {
                    crossed = true;
                    break;
                }
            }
        }

        if (crossed && segmentX.length > 0) {
            segments.push({
                x: segmentX,
                y: segmentY,
                seriesName: seriesName,
                values: values && segmentValues
            });
            segmentX = [];
            segmentY = [];
            segmentValues = [];
        }

        segmentX.push(xArray[i]);
        segmentY.push(yArray[i]);
        if (values) segmentValues.push(values[i]);
    }

    if (segmentX.length > 0) {
        segments.push({
            x: segmentX,
            y: segmentY,
            seriesName: seriesName,
            values: values && segmentValues
        });
    }

    return segments;
}

function createTimingTraces(state, xPositions, sortedTiming) {
    if (!state.minuteChart) {
        return [];
    }

    const timingTraces = [];
    const timingFrequencies = timingToFrequency(sortedTiming);

    drawableRows(state, 'timing').forEach(([aggId, config]) => {
        const onXAgg = config.onXAgg || 'raw';
        const floor = visibleFloor(state);
        const { x, y, values } = applyAggregation(state, xPositions, timingFrequencies, config, v => !isUnder(v, floor));
        const rolled = onXAgg === 'ohlc' ? { x, y } : applyRollingWindow(state, x, y, config.acrossXAgg);
        const fitSource = onXAgg === 'ohlc' ? candleAggregation(xPositions, timingFrequencies, () => true) : rolled;
        const fitPoints = fitPointsOf(fitSource.x, fitSource.y);
        // snap: false — a record floor is a placement, not a measurement. One
        // floor level is one row, at the level itself.
        const placed = applyTally(state, rolled.x, placeBelowVisibleFloor(state, rolled.y), { snap: false });
        const trace = seriesTrace(state, placed.x, placed.y, config);
        trace.meta = { ...trace.meta, seriesName: 'timing', aggId, onXAgg, acrossXAgg: config.acrossXAgg || null, fitPoints };
        if (!isDistributionMode(state)) {
            trace.meta.actual = rolled.y;
            attachSpread(trace, config, values && values.map((v, i) => isUnder(rolled.y[i], floor) ? null : v));
        }
        timingTraces.push(trace);
    });

    return timingTraces;
}

function createFloorShadowTraces(state, xPositions, frequencies) {
    const floorShadowTraces = [];
    if (!state.placeZerosBelowFloor) return floorShadowTraces;
    getCountSeriesIds(state).forEach(id => {
        drawableRows(state, id).forEach(([aggId, config]) => {
            if (combineOf(config)) return;
            const onXAgg = config.onXAgg || 'raw';
            const { x: skipX, y: skipY, extras: [skipTiming] } =
                filterSkip(xPositions, frequencies.counts[id], [frequencies.timingMinutes]);
            const shadowConfig = { onXAgg: onXAgg === 'ohlc' ? 'raw' : onXAgg };
            const { x, y: rawY } = applyAggregation(state, skipX, skipY, shadowConfig);
            const timY = aggregatedMinutes(state, skipX, skipY, skipTiming, shadowConfig.onXAgg);
            const y = rawY.map((freq, i) => isBelowFloor(state, freq, timY[i]) ? placeBelowFloor(state, freq, timY[i]) : MISSING);
            const placed = applyTally(state, x, y, { snap: false });
            const trace = createFloorShadowTrace(state, placed.x, placed.y, config);
            trace.meta = { ...trace.meta, seriesName: `${id}FloorShadow`, aggId, onXAgg, acrossXAgg: config.acrossXAgg || null };
            if (!isDistributionMode(state)) trace.meta.actual = rawY;
            floorShadowTraces.push(trace);
        });
    });

    return floorShadowTraces;
}

/**
 * @param {object} state
 * @param {Array<number>} x
 * @param {Array<*>} y
 * @param {string} onXAgg
 * @returns {{x: Array<number>, y: Array<number|null>}}
 */
function valuesPerX(state, x, y, onXAgg) {
    if (onXAgg === 'ohlc') return candleAggregation(x, y, () => true);
    const aggFn = onXAgg === 'raw' || (onXAgg === 'sum' && state.minuteChart) ? median : AGG_FUNCTIONS[onXAgg] ?? median;
    const result = aggregateByX(x, y.map(v => isReading(v) ? v : MISSING), aggFn);
    return { x: result.x, y: result.y.map(v => isReading(v) ? v : MISSING) };
}

/**
 * @param {object} state
 * @param {Array<number>} xPositions
 * @param {Object} frequencies
 * @returns {(seriesKey: string, aggId: string) => ({x: Array<number>, y: Array<number|null>}|null)}
 */
function rowValueReader(state, xPositions, frequencies) {
    const known = new Map();
    const IN_PROGRESS = Symbol('in progress');
    const read = (seriesKey, aggId) => {
        const key = `${seriesKey}\0${aggId}`;
        if (known.has(key)) {
            const value = known.get(key);
            return value === IN_PROGRESS ? null : value;
        }
        known.set(key, IN_PROGRESS);
        const result = computeRowValues(state, xPositions, frequencies, seriesKey, aggId, read);
        known.set(key, result);
        return result;
    };
    return read;
}

function computeRowValues(state, xPositions, frequencies, seriesKey, aggId, read) {
    const config = drawableStyle(seriesKey, state.traceStyles?.[seriesKey]?.[aggId]);
    const counts = frequencies.counts[seriesKey];
    if (!config || !counts) return null;
    const { x: skipX, y: skipY } = filterSkip(xPositions, counts);
    const own = valuesPerX(state, skipX, skipY, config.onXAgg || 'raw');
    const combine = combineOf(config);
    if (!combine) return config.onXAgg === 'ohlc' ? own : applyRollingWindow(state, own.x, own.y, config.acrossXAgg);
    const other = read(combine.series, combine.agg);
    if (!other) return null;
    const otherAt = new Map(other.x.map((x, i) => [x, other.y[i]]));
    const y = own.x.map((x, i) => (otherAt.has(x) ? combineValues(combine.op, own.y[i], otherAt.get(x)) : null) ?? MISSING);
    const rolled = applyRollingWindow(state, own.x, y, config.acrossXAgg);
    const keep = rolled.y.map(v => isReading(v) && v > 0);
    return { x: rolled.x.filter((_, i) => keep[i]), y: rolled.y.filter((_, i) => keep[i]) };
}

/**
 * @param {object} state
 * @param {Array<number>} xPositions
 * @param {Object} frequencies
 * @param {Function} timestampsToXPositions
 * @returns {Array}
 */
function createFrequencyTraces(state, xPositions, frequencies, timestampsToXPositions) {
    const dataTraces = [];

    const siloBoundaries = resolveSilos(state).slice(1).map(silo => silo.startX);

    let cutXPositions = [...siloBoundaries];
    if (state.LineCuts && Object.keys(state.LineCuts).length > 0) {
        const cuts = Object.values(state.LineCuts);
        const cutTimestamps = cuts.map(cut => {
            if (typeof cut.date === 'number') return cut.date;
            if (cut.date instanceof Date) return Math.floor(cut.date.getTime() / 1000);
            return Math.floor(new Date(cut.date).getTime() / 1000); // ISO string after JSON round-trip
        });
        const cutSiloIds = cuts.map(cut => siloIdOf(cut.siloId));
        cutXPositions.push(
            ...timestampsToXPositions(cutTimestamps, cutSiloIds)
                .map(x => x - 0.5)
                .filter(Number.isFinite)
        );
    }
    cutXPositions.sort((a, b) => a - b);
    const rowValues = rowValueReader(state, xPositions, frequencies);

    getCountSeriesIds(state).forEach(id => {
        drawableRows(state, id).forEach(([aggId, config]) => {
            const onXAgg = config.onXAgg || 'raw';
            if (combineOf(config)) {
                const calculated = rowValues(id, aggId) ?? { x: [], y: [] };
                const placed = applyTally(state, calculated.x, calculated.y);
                createSegments(state, placed.x, placed.y, cutXPositions, id).forEach((seg, i) => {
                    const trace = seriesTrace(state, seg.x, seg.y, config);
                    trace.meta = { ...trace.meta, seriesName: seg.seriesName, aggId, onXAgg, acrossXAgg: config.acrossXAgg || null, calculated: true };
                    if (i === 0) trace.meta.fitPoints = fitPointsOf(calculated.x, calculated.y);
                    dataTraces.push(trace);
                });
                return;
            }
            const { x: skipX, y: skipY, extras: [skipTiming] } =
                filterSkip(xPositions, frequencies.counts[id], [frequencies.timingMinutes]);
            const keepCandle = (freq, i) => !isBelowFloor(state, freq, skipTiming[i]);
            const { x, y: rawY, values } = applyAggregation(state, skipX, skipY, config, keepCandle);
            let rolled;
            let fitPoints;
            if (onXAgg === 'ohlc') {
                rolled = { x, y: rawY, values };
                const candles = candleAggregation(skipX, skipY, () => true);
                fitPoints = fitPointsOf(candles.x, candles.y);
            } else {
                const timY = aggregatedMinutes(state, skipX, skipY, skipTiming, onXAgg);
                if (rollingAggFn(state, config.acrossXAgg)) {
                    const floor = visibleFloor(state);
                    rolled = rollAboveZero(state, x, rawY, config.acrossXAgg);
                    rolled.y = rolled.y.map(v => isUnder(v, floor) ? MISSING : v);
                } else {
                    const y = rawY.map((freq, i) => isBelowFloor(state, freq, timY[i]) ? MISSING : freq);
                    rolled = { x, y, values: dropUndrawn(values, y) };
                }
                fitPoints = countFitPoints(state, x, rawY, timY, config);
            }
            const placed = applyTally(state, rolled.x, rolled.y);
            const segments = createSegments(state, placed.x, placed.y, cutXPositions, id,
                isDistributionMode(state) ? undefined : rolled.values);

            segments.forEach((seg, i) => {
                const trace = seriesTrace(state, seg.x, seg.y, config);
                trace.meta = { ...trace.meta, seriesName: seg.seriesName, aggId, onXAgg, acrossXAgg: config.acrossXAgg || null };
                if (i === 0) trace.meta.fitPoints = fitPoints;
                attachSpread(trace, config, seg.values);
                dataTraces.push(trace);
            });
        });
    });

    return dataTraces;
}

/**
 * @param {string} seriesName
 * @param {string} aggId
 * @returns {string}
 */
const revealedKey = (seriesName, aggId) => `${seriesName}\0${aggId}`;

/**
 * @param {Array<Object>} traces
 * @returns {Set<string>}
 */
function revealedSeries(traces) {
    const revealed = new Set();
    for (const trace of traces) {
        if (!trace?.meta?.seriesName || !trace.y) continue;
        const seriesName = trace.meta.seriesName.replace(/FloorShadow$/, '');
        if (trace.y.some(v => Number.isFinite(v))) revealed.add(revealedKey(seriesName, trace.meta.aggId));
    }
    return revealed;
}

export {
    revealedKey,
    revealedSeries,
    displayedMarkerSize,
    calculateFrequencies,
    createTimingTraces,
    createFloorShadowTraces,
    createFrequencyTraces
};
