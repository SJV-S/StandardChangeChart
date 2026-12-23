import { resolveColor, COLOR_NONE, TRANSPARENT, HIDDEN_LINE_MAPS, LINE_DEFAULTS, TIMING, TREND_LABEL_DEFAULT_POSITION, RANGE_DIRECTION, RANGE_OPACITY } from '../config.js';
import { dateToXPosition } from '../util/dates.js';
import { chartGeometry, isDistributionMode, linesOnChart, resolveSilo } from '../util/silos.js';
import { FIT_METHODS, parseOriginToUtc, generatePowerLawPath, evaluatePowerLaw, daysAlongColumns } from '../util/fit_lines.js';
import { interpolateLinePoints } from '../util/lineInterpolation.js';
import { toPlotlyText } from '../util/format.js';
import { annotation } from './furniture.js';

const LABEL_FAMILY = 'Arial, sans-serif';
const FORECAST_COLOR = '#888888';
const HOVER_FALLBACK = 'rgba(0,0,0,0.85)';
const TREND_CASING = '#ffffff';
const RANGE_LABEL_GAP = 6;
const RATE_LABEL_SIZE = 10;
const RATE_LABEL_LIFT = Math.log10(2);
const RATE_LABEL_LINE_SPACING = 1.3;
const RATE_LABEL_ANCHORS = { start: 'left', middle: 'center', end: 'right' };
const BAND_OPACITY = [0.22, 0.15, 0.1, 0.07];

const isFitLine = line => line !== null && typeof line === 'object' && Number.isFinite(line.slope) && Number.isFinite(line.intercept);

/** @param {*} band @returns {boolean} */
function isUsableBand(band) {
    return band !== null && typeof band === 'object' && Number.isFinite(band.lower) && Number.isFinite(band.upper)
        && isFitLine(band.lowerFit) && isFitLine(band.upperFit);
}

/**
 * @param {object} meta
 * @returns {Array<object>|null}
 */
export function bandsOf(meta) {
    return Array.isArray(meta.bands) && meta.bands.length && meta.bands.every(isUsableBand) ? meta.bands : null;
}

/**
 * @param {object} meta
 * @returns {boolean}
 */
export function hasOneFixedBand(meta) {
    const bands = bandsOf(meta);
    return !bands || (bands.length === 1 && meta.bandShape !== 'fitted');
}

/**
 * @param {object} state
 * @param {object} meta
 * @returns {{isPowerLaw: boolean, originUtc: number}}
 */
function fitKind(state, meta) {
    const isPowerLaw = meta.fitMethod === FIT_METHODS.POWER_LAW && !!meta.fitParams?.origin;
    return { isPowerLaw, originUtc: isPowerLaw ? parseOriginToUtc(meta.fitParams.origin) : 0 };
}

/**
 * @param {object} scales
 * @param {number} x0
 * @param {number} log0
 * @param {number} x1
 * @param {number} log1
 * @returns {number}
 */
function screenAngle(scales, x0, log0, x1, log1) {
    const sign = x1 < x0 ? -1 : 1;
    const angle = Math.atan2(sign * (scales.y.toPxLog(log1) - scales.y.toPxLog(log0)), sign * (scales.x.toPx(x1) - scales.x.toPx(x0)));
    return Number.isFinite(angle) ? angle * 180 / Math.PI : 0;
}

const xOf = (state, date, siloId) => dateToXPosition(state, date, resolveSilo(state, siloId ?? 0));

/**
 * @param {object} state
 * @param {object} meta
 * @returns {number[]}
 */
export function phaseSpan(state, meta) {
    const x = xOf(state, meta.verticalLineDate, meta.verticalLineSiloId);
    const end = xOf(state, meta.horizontalEndDate, meta.horizontalEndSiloId);
    return [x, Number.isFinite(end) ? end : x + chartGeometry(state.chartType).unit];
}

/** @param {object} meta @returns {boolean} */
export const isRange = meta => meta.direction === RANGE_DIRECTION;

/**
 * @param {number} a
 * @param {number} b
 * @returns {[number, number]}
 */
function bandSpan(a, b) {
    return a === b ? [a - 0.5, a + 0.5] : [Math.min(a, b), Math.max(a, b)];
}

/**
 * @param {object} state
 * @param {object} frame
 * @param {'phase'|'aim'} type
 * @param {object} meta
 * @returns {{x0: number, x1: number, y0: number, y1: number}}
 */
function bandOf(state, frame, type, meta) {
    const [x0, x1] = type === 'phase'
        ? bandSpan(...phaseSpan(state, meta))
        : bandSpan(xOf(state, meta.date1, meta.siloId1), xOf(state, meta.date2, meta.siloId2));
    const [y0, y1] = type === 'phase'
        ? frame.yRange.map(log => 10 ** log)
        : [Math.min(meta.y1, meta.y2), Math.max(meta.y1, meta.y2)];
    return { x0, x1, y0, y1 };
}

/**
 * @param {object} state
 * @param {object} frame
 * @param {object} scales
 * @param {'phase'|'aim'} type
 * @param {object} meta
 * @returns {{band: object, label: object|null}}
 */
function rangeMarks(state, frame, scales, type, meta) {
    const { x0, x1, y0, y1 } = bandOf(state, frame, type, meta);
    const visible = lineVisible(state, type, meta.id);
    const key = `${type}:${meta.id}`;
    const [left, right] = [scales.x.toPx(x0), scales.x.toPx(x1)];
    const [top, bottom] = [scales.y.toPx(y1), scales.y.toPx(y0)];
    const band = {
        key, type: 'path', clip: 'xy', visible, band: true, stroke: null, width: 0,
        fill: resolveColor(meta.style.color), opacity: RANGE_OPACITY,
        d: `M${left},${top}H${right}V${bottom}H${left}Z`
    };
    if (!meta.text?.trim()) return { band, label: null };
    const ceiling = frame.yRange[1];
    const inside = Math.log10(y1) >= ceiling;
    const fontColor = resolveColor(meta.style.fontColor);
    const [viewStart, viewEnd] = frame.xRange;
    const inView = x1 > viewStart && x0 < viewEnd;
    const label = annotation(frame, scales, {
        key: `${key}:label`, markup: toPlotlyText(meta.text),
        xData: inView ? (Math.max(x0, viewStart) + Math.min(x1, viewEnd)) / 2 : (x0 + x1) / 2,
        yLog: Math.min(Math.log10(y1), ceiling), xanchor: 'center',
        yanchor: inside ? 'top' : 'bottom', yshift: inside ? -RANGE_LABEL_GAP : RANGE_LABEL_GAP, visible,
        font: { family: LABEL_FAMILY, size: meta.style.fontSize, color: fontColor },
        box: { bg: 'rgba(255, 255, 255, 0.9)', border: fontColor, borderWidth: 1, pad: 4 },
        meta: { lineType: type, lineId: meta.id }
    });
    return { band, label };
}

function lineVisible(state, type, id) {
    return state.lineVisibility?.[type] !== false && state.lineVisibility?.[HIDDEN_LINE_MAPS[type]]?.[id] !== true;
}

function dataLine(key, x0, y0, x1, y1, style, scales, visible) {
    return {
        key, type: 'path', clip: 'xy', visible,
        d: `M${scales.x.toPx(x0)},${scales.y.toPx(y0)}L${scales.x.toPx(x1)},${scales.y.toPx(y1)}`,
        stroke: resolveColor(style.color), width: style.width, dash: style.dash
    };
}

function powerLawLine(state, key, x1, x2, fit, offset, origin, daysAt, style, scales, visible) {
    const d = generatePowerLawPath(state, x1, x2, fit, offset, origin, daysAt).replace(/([ML])([^,]+),([^ ]+)/g,
        (_, cmd, x, y) => `${cmd}${scales.x.toPx(Number(x))},${scales.y.toPx(Number(y))}`).replace(/ /g, '');
    return { key, type: 'path', clip: 'xy', visible, d, stroke: resolveColor(style.color), width: style.width, dash: style.dash };
}

/**
 * @typedef {{fit: {slope: number, intercept: number}|null, offset: number, logAt: (x: number) => number}} CelCurve
 * @typedef {CelCurve & {id: string, side: 'upper'|'lower', band: object|null}} CelEdge
 */

/**
 * @param {object} state
 * @param {object} meta
 * @returns {{x1: number, x2: number, isPowerLaw: boolean, originUtc: number, trend: CelCurve, edges: CelEdge[]}}
 */
export function celCurves(state, meta) {
    const x1 = xOf(state, meta.date1, meta.siloId1);
    const x2 = xOf(state, meta.date2, meta.siloId2);
    const { isPowerLaw, originUtc } = fitKind(state, meta);
    const fitted = (fit, offset = 0) => ({
        fit, offset,
        logAt: x => (isPowerLaw ? evaluatePowerLaw(state, x, fit, originUtc) : fit.slope * x + fit.intercept) + offset
    });
    const between = (y1, y2) => {
        const [log1, log2] = [Math.log10(y1), Math.log10(y2)];
        return { fit: null, offset: 0, logAt: x => x === x1 || x1 === x2 ? log1 : x === x2 ? log2 : log1 + (log2 - log1) * (x - x1) / (x2 - x1) };
    };
    const trendFit = isPowerLaw ? { slope: meta.fitParams.slope, intercept: meta.fitParams.intercept } : null;
    const trend = isPowerLaw ? fitted(trendFit) : between(meta.y1, meta.y2);
    const bands = bandsOf(meta);
    const edges = [];
    if (bands) {
        bands.forEach((band, i) => edges.push(
            { id: `band${i}:upper`, side: 'upper', band, ...fitted(band.upperFit) },
            { id: `band${i}:lower`, side: 'lower', band, ...fitted(band.lowerFit) }
        ));
    } else {
        for (const [side, offset, y1, y2] of [
            ['upper', meta.bounceUpperOffset, meta.bounceUpperY1, meta.bounceUpperY2],
            ['lower', meta.bounceLowerOffset, meta.bounceLowerY1, meta.bounceLowerY2]
        ]) {
            if (isPowerLaw && offset != null) edges.push({ id: side, side, band: null, ...fitted(trendFit, offset) });
            if (!isPowerLaw && y1 != null && y2 != null) edges.push({ id: side, side, band: null, ...between(y1, y2) });
        }
    }
    return { x1, x2, isPowerLaw, originUtc, trend, edges };
}

/**
 * @param {object} state
 * @param {object} frame
 * @param {object} scales
 * @returns {{bands: object[], shapes: object[], labels: object[]}}
 */
export function phaseMarks(state, frame, scales) {
    const bands = [];
    const shapes = [];
    const labels = [];
    const [lo, hi] = [10 ** frame.yRange[0], 10 ** frame.yRange[1]];
    for (const meta of linesOnChart(state, 'PhaseLines')) {
        if (isRange(meta)) {
            const { band, label } = rangeMarks(state, frame, scales, 'phase', meta);
            bands.push(band);
            if (label) labels.push(label);
            continue;
        }
        const visible = lineVisible(state, 'phase', meta.id);
        const [vx, ex] = phaseSpan(state, meta);
        const y = meta.verticalLineY;
        const { width, dash, fontSize } = meta.style;
        const style = { color: meta.style.color, width, dash };
        const fontColor = resolveColor(meta.style.fontColor);
        const corner = dataLine(`phase:${meta.id}`, vx, meta.direction === 'top' ? lo : hi, vx, y, style, scales, visible);
        shapes.push({ ...corner, join: 'round', d: `${corner.d}L${scales.x.toPx(ex)},${scales.y.toPx(y)}` });
        labels.push(annotation(frame, scales, {
            key: `phase:${meta.id}:label`, markup: toPlotlyText(meta.text), xData: ex, yLog: Math.log10(y),
            xanchor: 'left', yanchor: 'middle', visible,
            font: { family: LABEL_FAMILY, size: fontSize, color: fontColor },
            box: { bg: 'rgba(255, 255, 255, 0.8)', border: fontColor, borderWidth: 1, pad: 4 },
            meta: { lineType: 'phase', lineId: meta.id }
        }));
    }
    return { bands, shapes, labels };
}

/**
 * @param {object} state
 * @param {object} frame
 * @param {object} scales
 * @returns {{bands: object[], shapes: object[], labels: object[]}}
 */
export function aimMarks(state, frame, scales) {
    const bands = [];
    const shapes = [];
    const labels = [];
    for (const meta of linesOnChart(state, 'AimLines')) {
        if (isRange(meta)) {
            const { band, label } = rangeMarks(state, frame, scales, 'aim', meta);
            bands.push(band);
            if (label) labels.push(label);
            continue;
        }
        const visible = lineVisible(state, 'aim', meta.id);
        const x1 = xOf(state, meta.date1, meta.siloId1);
        const x2 = xOf(state, meta.date2, meta.siloId2);
        const { width, dash, fontSize } = meta.style;
        const fontColor = resolveColor(meta.style.fontColor);
        shapes.push(dataLine(`aim:${meta.id}`, x1, meta.y1, x2, meta.y2, { color: meta.style.color, width, dash }, scales, visible));
        if (!meta.text || meta.text.trim() === '') continue;
        const [l1, l2] = [Math.log10(meta.y1), Math.log10(meta.y2)];
        labels.push(annotation(frame, scales, {
            key: `aim:${meta.id}:label`, markup: toPlotlyText(meta.text), xData: (x1 + x2) / 2,
            yLog: (l1 + l2) / 2, xanchor: 'center', yanchor: 'bottom', yshift: 5,
            angle: screenAngle(scales, x1, l1, x2, l2), rotatedOffsets: true, visible,
            font: { family: LABEL_FAMILY, size: fontSize, color: fontColor },
            box: { bg: 'rgba(255, 255, 255, 1.0)', border: fontColor, borderWidth: 1, pad: 4 },
            meta: { lineType: 'aim', lineId: meta.id }
        }));
    }
    return { bands, shapes, labels };
}

/**
 * @param {object} state
 * @param {object} meta
 * @returns {boolean}
 */
export function celLineVisible(state, meta) {
    return !isDistributionMode(state) && lineVisible(state, 'change', meta.id) &&
        state.seriesVisibility?.[meta.seriesKey]?.[meta.aggId] !== false;
}

/**
 * @param {object} meta
 * @param {number} x1
 * @param {number} x2
 * @param {number} fitEnd
 * @returns {number}
 */
function rateLabelX(meta, x1, x2, fitEnd) {
    const position = meta.style?.labelPosition ?? TREND_LABEL_DEFAULT_POSITION;
    if (position === 'start') return x1;
    if (position === 'end') return x2;
    return (x1 + (fitEnd > x1 && fitEnd < x2 ? fitEnd : x2)) / 2;
}

/** Another device can fit a line to a count series while this one deletes it. */
const hasSeries = (state, meta) => meta.seriesKey === TIMING || Array.isArray(state.series?.[meta.seriesKey]);

/**
 * @param {object} state
 * @param {object} frame
 * @param {object} scales
 * @param {Function} [rateLabel] (state, meta) => the line's rate text, with its bounce on a second line
 * @returns {{bands: object[], shapes: object[], labels: object[]}}
 */
export function celMarks(state, frame, scales, rateLabel) {
    const bandShapes = [];
    const shapes = [];
    const labels = [];
    const labelsShown = !!rateLabel && state.lineVisibility?.trendLabels !== false;
    for (const meta of linesOnChart(state, 'CelLines')) {
        if (!meta.id || !hasSeries(state, meta)) continue;
        const visible = celLineVisible(state, meta);
        const { x1, x2, isPowerLaw, originUtc, trend, edges } = celCurves(state, meta);
        const s = meta.style;
        const main = { color: s.color ?? LINE_DEFAULTS.TREND_COLOR, width: s.width, dash: s.dash };
        const bounce = { color: s.bounceColor ?? LINE_DEFAULTS.TREND_COLOR, width: s.bounceWidth, dash: s.bounceDash };
        const key = `cel:${meta.id}`;
        const fitEnd = x2 - (meta.forecast ?? 0);
        function addLine(lineKey, build, cased = false) {
            const segments = [];
            if (fitEnd > x1 && fitEnd < x2) {
                segments.push(build(lineKey, x1, fitEnd));
                const forecast = build(`${lineKey}:forecast`, fitEnd, x2);
                forecast.highlightKey = lineKey;
                forecast.forecast = true;
                if (forecast.stroke && forecast.stroke !== TRANSPARENT) forecast.stroke = FORECAST_COLOR;
                segments.push(forecast);
            } else {
                segments.push(build(lineKey, x1, x2));
            }
            for (const segment of segments) {
                if (cased && segment.stroke && segment.stroke !== TRANSPARENT) segment.casing = TREND_CASING;
                shapes.push(segment);
            }
        }
        const daysAt = isPowerLaw ? daysAlongColumns(state, originUtc) : null;
        const draw = (curve, style) => (id, from, to) => isPowerLaw
            ? powerLawLine(state, id, from, to, curve.fit, curve.offset, originUtc, daysAt, style, scales, visible)
            : dataLine(id, from, 10 ** curve.logAt(from), to, 10 ** curve.logAt(to), style, scales, visible);
        const bands = bandsOf(meta);
        if (bands && meta.bandShading === 'shaded') {
            const narrowestFirst = bands.map((band, i) => ({ band, i })).sort((a, b) => (a.band.upper - a.band.lower) - (b.band.upper - b.band.lower));
            narrowestFirst.forEach(({ i }, rank) => {
                const id = `${key}:band${i}:fill`;
                const upper = draw(edges[2 * i], bounce)(id, x1, x2).d;
                const lower = draw(edges[2 * i + 1], bounce)(id, x2, x1).d;
                bandShapes.push({
                    key: id, type: 'path', clip: 'xy', visible, band: true, stroke: null, width: 0,
                    fill: resolveColor(bounce.color === COLOR_NONE ? LINE_DEFAULTS.TREND_COLOR : bounce.color),
                    opacity: BAND_OPACITY[Math.min(rank, BAND_OPACITY.length - 1)],
                    d: `${upper}${lower.replace('M', 'L')}Z`
                });
            });
        }
        const addEdges = () => edges.forEach(edge => addLine(`${key}:${edge.id}`, draw(edge, bounce)));
        if (bands) addEdges();
        addLine(key, draw(trend, main), true);
        if (!bands) addEdges();
        if (!labelsShown) continue;
        const x = rateLabelX(meta, x1, x2, fitEnd);
        const yLog = trend.logAt(x);
        if (!Number.isFinite(x) || !Number.isFinite(yLog)) continue;
        const h = Math.abs(x2 - x1) / 100 || 1;
        const lift = scales.y.toPxLog(0) - scales.y.toPxLog(RATE_LABEL_LIFT);
        const raw = s.color ?? LINE_DEFAULTS.TREND_COLOR;
        const position = s.labelPosition ?? TREND_LABEL_DEFAULT_POSITION;
        const text = rateLabel(state, meta);
        const extraLines = text.split('\n').length - 1;
        labels.push(annotation(frame, scales, {
            key: `${key}:rate`, markup: toPlotlyText(text), xData: x, yLog,
            yshift: lift + extraLines * RATE_LABEL_SIZE * RATE_LABEL_LINE_SPACING / 2,
            xanchor: RATE_LABEL_ANCHORS[position] ?? 'center', yanchor: 'middle', visible,
            angle: screenAngle(scales, x - h, trend.logAt(x - h), x + h, trend.logAt(x + h)), rotatedOffsets: true,
            font: { family: LABEL_FAMILY, size: RATE_LABEL_SIZE, color: raw === COLOR_NONE ? LINE_DEFAULTS.TREND_COLOR : raw },
            box: { bg: 'rgba(0,0,0,0)', borderWidth: 0, pad: 1 },
            meta: { lineType: 'cel', lineId: meta.id }
        }));
    }
    return { bands: bandShapes, shapes, labels };
}

/**
 * @param {object} state
 * @param {object} frame
 * @param {object} scales
 * @returns {object[]}
 */
export function noteMarks(state, frame, scales) {
    return linesOnChart(state, 'TextNotes').map(meta => {
        const { color, fontSize, bgcolor, bordercolor } = meta.style;
        return annotation(frame, scales, {
            key: `note:${meta.id}`, markup: toPlotlyText(meta.text), xData: xOf(state, meta.date, meta.siloId), yLog: Math.log10(meta.y),
            xanchor: 'left', yanchor: 'middle',
            font: { family: LABEL_FAMILY, size: fontSize, color },
            box: { bg: bgcolor, border: bordercolor, borderWidth: 1, pad: 4 },
            meta: { lineType: 'note', lineId: meta.id }
        });
    });
}

function powerLawSamples(state, x1, x2, fit, offset, origin) {
    const n = Math.max(50, Math.ceil(x2 - x1) + 1);
    const step = (x2 - x1) / (n - 1);
    const x = [];
    const y = [];
    for (let i = 0; i < n; i++) {
        x.push(x1 + i * step);
        y.push(10 ** (evaluatePowerLaw(state, x1 + i * step, fit, origin) + offset));
    }
    return { x, y };
}

const hoverColor = raw => (!raw || raw === COLOR_NONE) ? HOVER_FALLBACK : raw;

/**
 * @param {object} state
 * @param {object} frame
 * @param {{cel: Function, aim: Function, phase: Function}} labelOf
 * @returns {Array<{key: string, x: number[], y: number[], label: string, color: string}>}
 */
export function hoverTargets(state, frame, labelOf) {
    const targets = [];
    for (const meta of linesOnChart(state, 'CelLines')) {
        if (!meta.id || !hasSeries(state, meta) || !celLineVisible(state, meta)) continue;
        const label = labelOf.cel(state, meta);
        const color = hoverColor(state.lineStyles?.trend?.[meta.seriesKey]?.color);
        const x1 = xOf(state, meta.date1, meta.siloId1);
        const x2 = xOf(state, meta.date2, meta.siloId2);
        const fp = meta.fitParams;
        const key = `cel:${meta.id}`;
        const bands = bandsOf(meta);
        if (bands) {
            const kind = fitKind(state, meta);
            const edgeTarget = (id, line) => {
                const samples = kind.isPowerLaw
                    ? powerLawSamples(state, x1, x2, line, 0, kind.originUtc)
                    : interpolateLinePoints(x1, 10 ** (line.slope * x1 + line.intercept), x2, 10 ** (line.slope * x2 + line.intercept), true);
                return { key: id, ...samples, label, color };
            };
            targets.push(edgeTarget(key, { slope: fp.slope, intercept: fp.intercept }));
            bands.forEach((band, i) => {
                targets.push(edgeTarget(`${key}:band${i}:upper`, band.upperFit), edgeTarget(`${key}:band${i}:lower`, band.lowerFit));
            });
            continue;
        }
        if (meta.fitMethod === FIT_METHODS.POWER_LAW && fp.origin) {
            const fit = { slope: fp.slope, intercept: fp.intercept };
            const origin = parseOriginToUtc(fp.origin);
            targets.push({ key, ...powerLawSamples(state, x1, x2, fit, 0, origin), label, color });
            if (meta.bounceUpperOffset != null) targets.push({ key: `${key}:upper`, ...powerLawSamples(state, x1, x2, fit, meta.bounceUpperOffset, origin), label, color });
            if (meta.bounceLowerOffset != null) targets.push({ key: `${key}:lower`, ...powerLawSamples(state, x1, x2, fit, meta.bounceLowerOffset, origin), label, color });
        } else {
            targets.push({ key, ...interpolateLinePoints(x1, meta.y1, x2, meta.y2, true), label, color });
            if (meta.bounceUpperY1 != null && meta.bounceUpperY2 != null) targets.push({ key: `${key}:upper`, ...interpolateLinePoints(x1, meta.bounceUpperY1, x2, meta.bounceUpperY2, true), label, color });
            if (meta.bounceLowerY1 != null && meta.bounceLowerY2 != null) targets.push({ key: `${key}:lower`, ...interpolateLinePoints(x1, meta.bounceLowerY1, x2, meta.bounceLowerY2, true), label, color });
        }
    }
    for (const meta of linesOnChart(state, 'AimLines')) {
        if (!meta.id || !lineVisible(state, 'aim', meta.id)) continue;
        if (isRange(meta)) {
            targets.push({ key: `aim:${meta.id}`, band: bandOf(state, frame, 'aim', meta), label: labelOf.aim(state, meta), color: hoverColor(meta.style?.color) });
            continue;
        }
        targets.push({
            key: `aim:${meta.id}`,
            ...interpolateLinePoints(xOf(state, meta.date1, meta.siloId1), meta.y1, xOf(state, meta.date2, meta.siloId2), meta.y2, true),
            label: labelOf.aim(state, meta), color: hoverColor(meta.style?.color)
        });
    }
    const [lo, hi] = [10 ** frame.yRange[0], 10 ** frame.yRange[1]];
    for (const meta of linesOnChart(state, 'PhaseLines')) {
        if (!meta.id || !lineVisible(state, 'phase', meta.id)) continue;
        if (isRange(meta)) {
            targets.push({ key: `phase:${meta.id}`, band: bandOf(state, frame, 'phase', meta), label: labelOf.phase(state, meta), color: hoverColor(meta.style?.color) });
            continue;
        }
        const [vx, ex] = phaseSpan(state, meta);
        const y = meta.verticalLineY;
        const label = labelOf.phase(state, meta);
        const color = hoverColor(meta.style?.color);
        targets.push({ key: `phase:${meta.id}:v`, ...interpolateLinePoints(vx, meta.direction === 'top' ? lo : hi, vx, y, true), label, color });
        targets.push({ key: `phase:${meta.id}:h`, ...interpolateLinePoints(vx, y, ex, y, true), label, color });
    }
    return targets;
}
