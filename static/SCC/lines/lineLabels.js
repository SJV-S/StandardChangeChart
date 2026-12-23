import { dateToXPosition, formatDateISO, parseLocalDate } from '../util/dates.js';
import { resolveSilo } from '../util/silos.js';
import { CHART_TYPE_CONFIG, WINDOW_UNITS, celerationPeriodLabel } from '../config.js';
import { formatCelerationLabel, formatDoublingTimeLabel, formatLevelLabel, formatPowerLawLabel, isLevelFit, FIT_METHODS, BAND_SHAPES, BOUNCE_ENVELOPES } from '../util/fit_lines.js';
import { getCelLineSettings } from '../ui/celSettingsModal.js';
import { formatValue } from '../util/format.js';
import { isRange, bandsOf, hasOneFixedBand } from '../engine/lines.js';

export const EDIT_HINT = 'Click to edit.';
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * @param {object} state
 * @param {Object} celLine
 * @returns {string}
 */
export function buildCelRateLabel(state, celLine) {
    const fp = celLine.fitParams;
    if (celLine.fitMethod === FIT_METHODS.POWER_LAW) return formatPowerLawLabel(fp.slope);
    if (isLevelFit(celLine.fitMethod)) return formatLevelLabel(fp.intercept);
    const config = CHART_TYPE_CONFIG[state.chartType] || CHART_TYPE_CONFIG.Daily;
    const { labelFormat } = getCelLineSettings();
    const wu = WINDOW_UNITS[state.chartType];
    const unitName = wu ? wu.name.toLowerCase() : 'day';
    return labelFormat === 'doubling'
        ? formatDoublingTimeLabel(fp.slope, config.unit, unitName)
        : formatCelerationLabel(fp.slope, config.unit);
}

/** @param {Object} celLine @returns {string} */
export function celMethodName(celLine) {
    const fitMethod = celLine.fitMethod || 'Unknown';
    return celLine.powerLawFit === FIT_METHODS.LEAST_SQUARES ? `${fitMethod} (least-squares)` : fitMethod;
}

/** @param {Object} line @returns {import('./celLine.js').FitOptions} */
export function fitOptionsOf(line) {
    const [main, ...extra] = bandsOf(line) ?? [{ lower: line.bouncePercentileLower ?? 5, upper: line.bouncePercentileUpper ?? 95 }];
    const origin = line.fitParams?.origin;
    return {
        fitMethod: line.fitMethod,
        bounceEnvelope: line.bounceEnvelope ?? BOUNCE_ENVELOPES.NONE,
        bouncePercentileLower: main.lower,
        bouncePercentileUpper: main.upper,
        forecast: line.forecast ?? 0,
        labelFormat: getCelLineSettings().labelFormat,
        extraBands: extra.map(band => [band.lower, band.upper]),
        bandShape: line.bandShape ?? BAND_SHAPES.FIXED,
        bandShading: line.bandShading ?? 'lines',
        powerLawFit: line.powerLawFit ?? FIT_METHODS.THEIL_SEN,
        powerLawOrigin: origin ? formatDateISO(parseLocalDate(origin)) : null,
    };
}

/**
 * @param {Date} date
 * @param {string} chartType
 * @param {boolean} withYear
 * @returns {string}
 */
function formatStretchDate(date, chartType, withYear) {
    const year = withYear ? ` ${date.getFullYear()}` : '';
    if (chartType === 'Monthly') return `${MONTH_NAMES[date.getMonth()]}${year}`;
    return `${date.getDate()} ${MONTH_NAMES[date.getMonth()]}${year}`;
}

/**
 * @param {object} state
 * @param {Object} line
 * @returns {string|null}
 */
function buildStretchLabel(state, line) {
    if (!line.date1 || !line.date2) return null;
    const start = parseLocalDate(line.date1);
    const end = parseLocalDate(line.date2);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) return null;
    const projected = line.forecast > 0 ? ' (forecast)' : '';
    if (state.chartType === 'Yearly') return `${start.getFullYear()} – ${end.getFullYear()}${projected}`;
    const sameYear = start.getFullYear() === end.getFullYear();
    return `${formatStretchDate(start, state.chartType, !sameYear)} – ${formatStretchDate(end, state.chartType, true)}${projected}`;
}

/**
 * @param {number} logOffset
 * @returns {string}
 */
function formatOffsetFactor(logOffset) {
    return `${logOffset < 0 ? '÷' : '×'}${Math.pow(10, Math.abs(logOffset)).toFixed(2)}`;
}

/**
 * @param {Object} celLine
 * @param {{up: string, down: string}} words
 * @returns {string|null}
 */
function buildCelBounceLabel(celLine, words) {
    if (!celLine.bounceEnvelope || celLine.bounceEnvelope === BOUNCE_ENVELOPES.NONE) return null;
    if (!hasOneFixedBand(celLine)) return null;
    let upperOffset = celLine.bounceUpperOffset;
    let lowerOffset = celLine.bounceLowerOffset;
    if (upperOffset == null && celLine.bounceUpperY1 != null && celLine.y1 > 0) {
        upperOffset = Math.log10(celLine.bounceUpperY1) - Math.log10(celLine.y1);
    }
    if (lowerOffset == null && celLine.bounceLowerY1 != null && celLine.y1 > 0) {
        lowerOffset = Math.log10(celLine.bounceLowerY1) - Math.log10(celLine.y1);
    }
    if (!Number.isFinite(upperOffset) || !Number.isFinite(lowerOffset)) return null;
    return `${words.up}${formatOffsetFactor(upperOffset)} / ${words.down}${formatOffsetFactor(lowerOffset)}`;
}

const BOUNCE_ARROWS = { up: '▲', down: '▼' };
const BOUNCE_WORDS = { up: 'up ', down: 'down ' };

/**
 * @param {object} state
 * @param {Object} celLine
 * @returns {string}
 */
export function buildCelChartLabel(state, celLine) {
    const bounce = buildCelBounceLabel(celLine, BOUNCE_ARROWS);
    const rate = buildCelRateLabel(state, celLine);
    return bounce ? `${rate}\n${bounce}` : rate;
}

/**
 * @param {number} count
 * @returns {string}
 */
export function zerosLeftOutLabel(count) {
    return `${count} zero${count === 1 ? '' : 's'} left out`;
}

/**
 * @param {object} state
 * @param {Object} celLine
 * @returns {string}
 */
export function buildCelHoverLabel(state, celLine) {
    const { fitMethod } = celLine;
    const lines = [`${celMethodName(celLine)}: ${buildCelRateLabel(state, celLine)}`];

    const stretch = buildStretchLabel(state, celLine);
    if (stretch) lines.push(stretch);

    if (fitMethod !== FIT_METHODS.POWER_LAW && !isLevelFit(fitMethod) && celLine.y1 > 0 && celLine.y2 > 0) {
        let totalFactor = celLine.y2 / celLine.y1;
        let totalSymbol = '×';
        if (totalFactor < 1) {
            totalSymbol = '÷';
            totalFactor = 1 / totalFactor;
        }
        lines.push(`${totalSymbol}${totalFactor.toFixed(2)} from start to end`);
    }

    const bounce = buildCelBounceLabel(celLine, BOUNCE_WORDS);
    if (bounce) {
        const bounceName = celLine.bounceEnvelope === BOUNCE_ENVELOPES.PERCENTILE_5_95
            ? `${celLine.bouncePercentileLower ?? 5}-${celLine.bouncePercentileUpper ?? 95} percentile`
            : celLine.bounceEnvelope;
        lines.push(`${bounceName}: ${bounce}`);
    }

    if (!hasOneFixedBand(celLine)) {
        const method = celLine.bandShape === 'fitted' ? 'quantile regression' : 'residual percentiles';
        lines.push(`Bands, ${method}: ${bandsOf(celLine).map(band => `${band.lower}–${band.upper}%`).join(', ')}`);
    }

    if (celLine.zerosLeftOut > 0) lines.push(zerosLeftOutLabel(celLine.zerosLeftOut));

    return lines.join('<br>');
}

const ENVELOPE_EDGE_LABELS = Object.freeze({
    [BOUNCE_ENVELOPES.STD_DEV]: { upper: '+1 SD', lower: '-1 SD' },
    [BOUNCE_ENVELOPES.CONFIDENCE_90]: { upper: '95% CI', lower: '5% CI' }
});
const ORDINALS = new Intl.PluralRules('en', { type: 'ordinal' });
const ORDINAL_SUFFIXES = Object.freeze({ one: 'st', two: 'nd', few: 'rd', other: 'th' });

/**
 * @param {Object} celLine
 * @param {import('../engine/lines.js').CelEdge} edge
 * @returns {number|null}
 */
function edgePercentile(celLine, { band, side }) {
    if (band) return band[side];
    if (celLine.bounceEnvelope === BOUNCE_ENVELOPES.INTERQUARTILE) return side === 'upper' ? 75 : 25;
    if (celLine.bounceEnvelope !== BOUNCE_ENVELOPES.PERCENTILE_5_95) return null;
    return side === 'upper' ? celLine.bouncePercentileUpper ?? 95 : celLine.bouncePercentileLower ?? 5;
}

/**
 * @param {Object} celLine
 * @param {Array<import('../engine/lines.js').CelEdge>} edges
 * @returns {Array<{label: string, logAt: (x: number) => number}>} the highest percentile first, each once
 */
export function labelledBandEdges(celLine, edges) {
    return listedEdges(celLine, edges.map(edge => ({ ...edge, percentile: edgePercentile(celLine, edge) })));
}

/**
 * A timing row is drawn as a rate, so the upper edge of its rate is the lower edge of its minutes.
 * @param {Object} celLine
 * @param {Array<import('../engine/lines.js').CelEdge>} edges
 * @returns {Array<{label: string, logAt: (x: number) => number}>} as labelledBandEdges, in minutes
 */
export function bandEdgesInMinutes(celLine, edges) {
    return listedEdges(celLine, [...edges].reverse().map(edge => {
        const percentile = edgePercentile(celLine, edge);
        return {
            percentile: percentile === null ? null : 100 - percentile,
            side: edge.side === 'upper' ? 'lower' : 'upper',
            logAt: x => -edge.logAt(x),
        };
    }));
}

/**
 * @param {Object} celLine
 * @param {Array<{percentile: number|null, side: string, logAt: (x: number) => number}>} edges
 * @returns {Array<{label: string, logAt: (x: number) => number}>}
 */
function listedEdges(celLine, edges) {
    const listed = new Map();
    const ranked = [...edges]
        .sort((a, b) => (b.percentile ?? 0) - (a.percentile ?? 0));
    for (const { side, logAt, percentile } of ranked) {
        const label = percentile === null
            ? ENVELOPE_EDGE_LABELS[celLine.bounceEnvelope]?.[side] ?? (side === 'upper' ? 'Upper' : 'Lower')
            : `${percentile}${ORDINAL_SUFFIXES[ORDINALS.select(percentile)]} pctl`;
        if (!listed.has(label)) listed.set(label, { label, logAt });
    }
    return [...listed.values()];
}

const SPAN_UNITS = Object.freeze(['day', 'week', 'month', 'year']);
const SMALLEST_SPAN_UNIT = Object.freeze({ Daily: 'day', Weekly: 'week', Monthly: 'month', Yearly: 'year' });

/**
 * @param {Date} start
 * @param {Date} end
 * @param {string} chartType
 * @returns {string}
 */
function formatSpan(start, end, chartType) {
    const days = Math.round((end - start) / 86400000);
    const months = (end.getFullYear() - start.getFullYear()) * 12 + end.getMonth() - start.getMonth() + (end.getDate() - start.getDate()) / 30;
    const counts = { day: days, week: days / 7, month: months, year: months / 12 };
    const smallest = SPAN_UNITS.indexOf(SMALLEST_SPAN_UNIT[chartType] ?? 'day');
    let unit = SPAN_UNITS[smallest];
    for (const candidate of SPAN_UNITS.slice(smallest + 1)) {
        if (counts[candidate] >= 2) unit = candidate;
    }
    const count = Number(counts[unit].toFixed(1));
    return `${count.toLocaleString()} ${unit}${count === 1 ? '' : 's'}`;
}

/**
 * @param {number} factor
 * @returns {string}
 */
function formatFactor(factor) {
    return factor < 1 ? `÷${(1 / factor).toFixed(2)}` : `×${factor.toFixed(2)}`;
}

/**
 * @param {object} state
 * @param {Object} aimLine
 * @returns {string}
 */
export function buildAimHoverLabel(state, aimLine) {
    if (isRange(aimLine)) {
        const [low, high] = [aimLine.y1, aimLine.y2].sort((a, b) => a - b);
        return [`Goal range ${formatValue(low)} to ${formatValue(high)}`, buildStretchLabel(state, aimLine)].filter(Boolean).join('<br>');
    }
    if (aimLine.direction !== 'diagonal') return `Level goal at ${formatValue(aimLine.y1)}`;

    const x1 = dateToXPosition(state, aimLine.date1, resolveSilo(state, aimLine.siloId1 ?? 0));
    const x2 = dateToXPosition(state, aimLine.date2, resolveSilo(state, aimLine.siloId2 ?? 0));
    const dx = x2 - x1;
    if (!(dx > 0 && aimLine.y1 > 0 && aimLine.y2 > 0)) return EDIT_HINT;

    const logSlope = (Math.log10(aimLine.y2) - Math.log10(aimLine.y1)) / dx;
    const config = CHART_TYPE_CONFIG[state.chartType] || CHART_TYPE_CONFIG.Daily;
    const { labelFormat } = getCelLineSettings();
    const wu = WINDOW_UNITS[state.chartType];
    const unitName = wu ? wu.name.toLowerCase() : 'day';
    const rate = labelFormat === 'doubling'
        ? formatDoublingTimeLabel(logSlope, config.unit, unitName)
        : `${formatCelerationLabel(logSlope, config.unit)} ${celerationPeriodLabel(state.chartType)}`;
    const span = formatSpan(parseLocalDate(aimLine.date1), parseLocalDate(aimLine.date2), state.chartType);

    return [
        `From ${formatValue(aimLine.y1)} to ${formatValue(aimLine.y2)} in ${span}`,
        `Celeration needed: ${rate}`,
        `Total change: ${formatFactor(aimLine.y2 / aimLine.y1)}`
    ].join('<br>');
}

/**
 * @param {object} state
 * @param {object} phaseLine
 * @returns {string}
 */
export function buildPhaseHoverLabel(state, phaseLine) {
    const range = isRange(phaseLine) && buildStretchLabel(state, { date1: phaseLine.verticalLineDate, date2: phaseLine.horizontalEndDate });
    return range || EDIT_HINT;
}

/**
 * @param {Date|string} from
 * @param {Date|string|null} [to]
 * @returns {string}
 */
export function listedDates(from, to = null) {
    return (to ? [from, to] : [from]).map(value => {
        const date = parseLocalDate(value);
        return isNaN(date.getTime()) ? '?' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }).join(' – ');
}
