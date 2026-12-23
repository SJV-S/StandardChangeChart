import {
    CHART_TYPE_CONFIG, RESIZE, LAYOUT, CHART_MATH, Y_DECADES, CELERATION_ZOOMS, DEFAULT_CELERATION_ZOOM,
    defaultYDecades, yAxisRange, yAxisSpan, clampYDecades
} from '../config.js';

const TAN_ANGLE = Math.tan(CHART_MATH.ANGLE_DEGREES * Math.PI / 180);
const PAD = LAYOUT.X_AXIS_MARGIN_OFFSET;
const FIT_EPSILON = 1e-9;

/** d3.round(v, 2), the rounding Plotly applies to every data-to-pixel conversion */
export const round2 = v => Math.round(v * 100) / 100;

/**
 * @param {string} chartType
 * @returns {object}
 */
export function typeConfig(chartType) {
    return CHART_TYPE_CONFIG[chartType]?.spec ? CHART_TYPE_CONFIG[chartType] : CHART_TYPE_CONFIG.Daily;
}

/**
 * Margin fractions of a height of 1, before crop shifts.
 * @param {object} config
 * @param {boolean} minute
 * @param {boolean} narrow
 * @returns {{t: number, b: number, l: number, r: number}}
 */
export function marginFractions(config, minute, narrow) {
    const literal = config.spec.literalMargin[minute ? 'minute' : 'count'];
    const ref = RESIZE.MARGIN_REFERENCE_HEIGHT;
    let above = 0;
    let below = 0;
    for (const [name, settings] of Object.entries(config.annotations)) {
        if (settings.skipPosition || !settings.offsetMultiplier) continue;
        if (narrow && name === 'top_x_title') continue;
        const base = settings.useTitle ? RESIZE.TITLE_FONT_SCALE : RESIZE.GENERAL_FONT_SCALE;
        const extent = base * settings.offsetMultiplier + (base * (settings.fontScale ?? 1)) / 2;
        if (settings.yDirection === 'below') below = Math.max(below, extent);
        else above = Math.max(above, extent);
    }
    below = Math.max(below, config.creditRow0Y + RESIZE.CREDIT_FONT_SCALE / 2);
    const left = minute ? config.yAxisTitleXOffsetMultiplier + RESIZE.TITLE_FONT_SCALE / 2 : 0;
    const right = config.countingTimesXOffsetMultiplier + RESIZE.GENERAL_FONT_SCALE / 2;
    const fan = narrow ? 0 : (minute ? config.fanMarginMinute : config.fanMarginCount);
    const band = (content, px) => Math.max(content + RESIZE.MARGIN_PADDING, px / ref);
    return {
        t: band(above, literal.t),
        b: band(below, literal.b),
        l: band(left, literal.l) + (minute ? fan : 0),
        r: band(right, literal.r) + (minute ? 0 : fan)
    };
}

function outerLabelShifts(config, th, hs, cropScale, narrow) {
    const shrink = 1 - cropScale;
    const general = th * RESIZE.GENERAL_FONT_SCALE * hs;
    const titleBox = th * RESIZE.TITLE_FONT_SCALE * hs * RESIZE.ANNOTATION_LINE_BOX;
    let innerAbove = general * Math.max(
        config.shapes.topXTickMultiplier ?? 0,
        config.shapes.topXTickFullMultiplier ?? 0,
        0
    );
    let innerBelow = Math.round(th * hs / RESIZE.X_TICKS_DOWN)
        + general * RESIZE.TICK_FONT_SCALE * RESIZE.TICK_LABEL_LINE_BOX;
    let titleAbove = null;
    let titleBelow = null;
    for (const settings of Object.values(config.annotations)) {
        if (settings.skipPosition || !settings.offsetMultiplier) continue;
        const below = settings.yDirection === 'below';
        if (settings.useTitle) {
            const offset = th * RESIZE.TITLE_FONT_SCALE * hs * settings.offsetMultiplier;
            if (below) titleBelow = offset;
            else titleAbove = offset;
        } else if (below) {
            innerBelow = Math.max(innerBelow, general * settings.offsetMultiplier);
        } else {
            innerAbove = Math.max(innerAbove, general * settings.offsetMultiplier);
        }
    }
    const gap = (nearEdge, inner) => Math.max(0, nearEdge - inner) * shrink;
    const top = (titleAbove === null || narrow) ? 0 : gap(titleAbove - titleBox, innerAbove);
    const bottomTitle = titleBelow === null ? 0 : gap(titleBelow - titleBox, innerBelow);
    const creditBox = th * RESIZE.CREDIT_FONT_SCALE * hs * RESIZE.ANNOTATION_LINE_BOX;
    const nearCreditCenter = th * hs * (config.creditRow0Y - config.creditRowSpacing);
    const credits = bottomTitle + gap(nearCreditCenter - creditBox / 2, titleBelow ?? innerBelow);
    return { top, bottomTitle, credits };
}

/**
 * @param {number} [zoom]
 * @returns {number}
 */
function validCelerationZoom(zoom) {
    return CELERATION_ZOOMS.includes(zoom) ? zoom : DEFAULT_CELERATION_ZOOM;
}

/**
 * @param {number} [zoom]
 * @returns {number}
 */
export function fanMinYDecades(zoom) {
    return Math.ceil(RESIZE.FAN_MIN_Y_DECADES / validCelerationZoom(zoom) - FIT_EPSILON);
}

/**
 * @param {object} state
 * @param {number} [celerationZoom]
 * @returns {{chartWindow: number, yDecades: number[], celerationZoom: number}}
 */
export function normalisedDimensions(state, celerationZoom = state.celerationZoom) {
    const config = typeConfig(state.chartType);
    const minWindow = config.minXmax || config.snapTo;
    let chartWindow = Number(state.chartWindow);
    if (!Number.isFinite(chartWindow) || chartWindow <= 0) chartWindow = config.capacity / 2;
    chartWindow = Math.min(config.capacity, Math.max(minWindow, chartWindow));
    const zoom = validCelerationZoom(celerationZoom);
    const clamped = Array.isArray(state.yDecades) && state.yDecades.length === 2 && clampYDecades(state.yDecades);
    const yDecades = clamped || defaultYDecades(state.minuteChart, zoom);
    return { chartWindow, yDecades, celerationZoom: zoom };
}

/**
 * @param {object} state
 * @param {{containerWidth: number, containerHeight: number, naturalHeight: number, narrow: boolean}} viewport
 * @param {{panStart?: number}} [view]
 * @param {{chartWindow?: number, yDecades?: number[], containerHeight?: number, celerationZoom?: number}} [options]
 * @returns {object}
 */
export function buildFrame(state, viewport, view = {}, options = {}) {
    const type = CHART_TYPE_CONFIG[state.chartType]?.spec ? state.chartType : 'Daily';
    const config = typeConfig(type);
    const minute = !!state.minuteChart;
    const narrow = !!viewport.narrow;
    const dims = normalisedDimensions(state, options.celerationZoom ?? state.celerationZoom);
    const chartWindow = options.chartWindow ?? dims.chartWindow;
    const yDecades = options.yDecades ?? dims.yDecades;

    const Hc = options.containerHeight ?? viewport.containerHeight;
    const Hn = viewport.naturalHeight || Hc;
    const h = Hc * LAYOUT.CHART_HEIGHT_MULTIPLIER;
    const th = Hn * LAYOUT.CHART_HEIGHT_MULTIPLIER;

    const f = marginFractions(config, minute, narrow);
    const basePlot = h - (h * f.t + h * f.b);
    const textPlot = th - (th * f.t + th * f.b);
    const hs = Math.min(1, basePlot / textPlot);

    const zoom = dims.celerationZoom;
    const celerationPeriod = zoom * config.unit;
    const paddingLog = Y_DECADES.PADDING_LOG / zoom;
    const defaultSpan = yAxisSpan(defaultYDecades(minute));
    const span = yAxisSpan(yDecades, paddingLog);
    const standardPxPerDecade = basePlot / defaultSpan;
    const pxPerDecade = standardPxPerDecade * zoom;
    const standardDecadesTall = span * zoom;
    const plotHeight = basePlot * standardDecadesTall / defaultSpan;
    const cropScale = Math.min(1, standardDecadesTall / defaultSpan);
    const fanFits = standardDecadesTall >= RESIZE.FAN_MIN_Y_DECADES - Y_DECADES.PADDING_LOG - FIT_EPSILON;
    const shifts = outerLabelShifts(config, th, hs, cropScale, narrow);

    const margin = {
        t: th * f.t - shifts.top,
        b: th * f.b - shifts.credits,
        l: th * f.l,
        r: th * f.r
    };

    const pxPerUnit = pxPerDecade * Math.log10(2) / (celerationPeriod * TAN_ANGLE);
    const plotWidth = (chartWindow + 2 * PAD) * pxPerUnit;
    const width = plotWidth + (margin.l + margin.r);
    const height = plotHeight + margin.t + margin.b;

    const maxPan = config.capacity - chartWindow;
    const panStart = Math.min(Math.max(0, view.panStart ?? 0), Math.max(0, maxPan));
    const xRange = [panStart - PAD, panStart + chartWindow + PAD];
    const yRange = yAxisRange(yDecades, paddingLog);

    // Plotly sizes the plot area in whole pixels
    const left = Math.round(margin.l);
    const top = Math.round(margin.t);
    const plot = {
        left,
        top,
        width: Math.round(width) - left - Math.round(margin.r),
        height: Math.round(height) - top - Math.round(margin.b)
    };

    const general = th * RESIZE.GENERAL_FONT_SCALE * hs;
    const title = th * RESIZE.TITLE_FONT_SCALE * hs;
    const plotScale = Math.min(1, plotHeight / textPlot);

    return {
        chartType: type, config, spec: config.spec, minute, narrow,
        chartWindow, yDecades, capacity: config.capacity, unit: config.unit,
        celerationPeriod, zoom, paddingLog, standardPxPerDecade, fanFits,
        Hc, Hn, h, th, hs, basePlot, textPlot, pxPerDecade, pxPerUnit, defaultSpan, span, cropScale,
        margin, width, height, plotWidth, plotHeight, plot, shifts,
        layoutPlotWidth: width - margin.l - margin.r,
        layoutPlotHeight: height - margin.t - margin.b,
        panStart, xRange, yRange,
        bottomAxisPx: textPlot * hs,
        fonts: {
            general,
            title,
            tick: general * RESIZE.TICK_FONT_SCALE,
            yTitle: Math.min(title, plotHeight * RESIZE.Y_TITLE_MAX_FONT_PER_PLOT_PX),
            countingTimes: th * RESIZE.GENERAL_FONT_SCALE * plotScale,
            credit: th * hs * RESIZE.CREDIT_FONT_SCALE,
            xTickStandoff: Math.round(th * hs / RESIZE.X_TICKS_DOWN)
        },
        plotScale
    };
}

/**
 * @param {object} frame
 * @param {number} celeration
 * @param {number} [period]
 * @returns {number}
 */
export function angleOf(frame, celeration, period = frame.unit) {
    return Math.atan(Math.log10(celeration) * frame.pxPerDecade / (period * frame.pxPerUnit));
}

/**
 * Pixel conversions with Plotly's rounding: data positions are rounded to 0.01 px relative to the plot edge.
 * @param {object} frame
 * @returns {object}
 */
export function buildScales(frame) {
    const { plot, xRange, yRange } = frame;
    const mx = plot.width / (xRange[1] - xRange[0]);
    const bx = -mx * xRange[0];
    const my = -plot.height / (yRange[1] - yRange[0]);
    const by = -my * yRange[1];
    const scales = {
        x: {
            rel: v => round2(mx * v + bx),
            toPx: v => plot.left + round2(mx * v + bx),
            fromPx: px => (px - plot.left - bx) / mx,
            fraction: v => (v - xRange[0]) / (xRange[1] - xRange[0]),
            inRange: v => v >= xRange[0] && v <= xRange[1]
        },
        y: {
            relLog: l => round2(my * l + by),
            rel: v => round2(my * Math.log10(v) + by),
            toPxLog: l => plot.top + round2(my * l + by),
            toPx: v => plot.top + round2(my * Math.log10(v) + by),
            fromPx: px => 10 ** ((px - plot.top - by) / my),
            fraction: v => (Math.log10(v) - yRange[0]) / (yRange[1] - yRange[0]),
            inRangeLog: l => l >= yRange[0] && l <= yRange[1]
        },
        paper: {
            x: f => plot.left + plot.width * f,
            y: f => plot.top + plot.height * (1 - f)
        }
    };
    return scales;
}

/**
 * @param {object} state
 * @param {object} viewport
 * @param {object} overrides
 * @returns {object}
 */
export function predictFrame(state, viewport, overrides = {}) {
    return buildFrame(state, viewport, {}, overrides);
}
