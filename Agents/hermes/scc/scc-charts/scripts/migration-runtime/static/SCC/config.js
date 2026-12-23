
// Mirror of DEVELOPER_MODE in service-worker.js (SW scope is isolated)
export const DEVELOPER_MODE = true;

// Synced from config.py APP_VERSION by scripts/bump_version.sh (same as SW_VERSION)
export const APP_VERSION = '0.13.1';

export const APP_NAME = 'Standard Change Chart';

// Series name constants (used as keys in chartState)
export const CORRECTS = 'corrects';
export const ERRORS = 'errors';
export const TIMING = 'timing';  // Series name identifier

// Missing-data sentinel — used in series arrays for "no observation"
export const MISSING = null;

export const SKIP = '__SKIP__';

const MOBILE_BREAKPOINT = 768;

export function isMobile() {
    return window.innerWidth < MOBILE_BREAKPOINT;
}

export const TIMING_MS = Object.freeze({
    RESIZE_DEBOUNCE: 100,
    CHART_WINDOW_DEBOUNCE: 150,
    MENU_HINT_DELAY: 500,
    TOOLTIP_FADE_IN: 10,
    TOOLTIP_FADE_DURATION: 300,
    TOOLTIP_DISPLAY: 4000,
    TOAST_ANIMATION: 300,
    REFUSAL_MESSAGE: 4000,
    HEALTH_PING_INTERVAL: 60_000,
    HEALTH_PING_TIMEOUT: 5_000,
    LINE_FLASH_DURATION: 700,
    SERIES_FLASH_DURATION: 400,
    PEEK_SCHEDULE: [1200, 1800, 3000],
});

export const HIDDEN_LINE_MAPS = Object.freeze({ change: 'hiddenTrendlines', aim: 'hiddenAimLines', phase: 'hiddenPhaseLines' });

export const COLORS = Object.freeze({
    PRIMARY: '#6ad1e3',
    BRAND: '#0891b2',
    FAN: '#05c3de',
    FAN_HIGHLIGHT: 'rgba(5, 195, 222, 0.1)',
    CREDIT_TEXT: '#05c3de', // Default credit text — the chart's original credit colour (same value as FAN)

    ERROR: '#dc2626',

    PHASE_LINE: 'black',
    AIM_LINE: 'black',
    RANGE: '#f59e0b',

    // Trend lines
    TREND_CORRECTS: 'green',
    TREND_ERRORS: 'red',
    TREND_TIMING: 'orange',

    CANDLE_UP: '#1a9850',
    CANDLE_DOWN: '#d73027',

    LEGEND_BG: 'rgba(255, 255, 255, 0.8)',
    LEGEND_BORDER: 'black',
});

export const CREDIT_TEXT_SWATCHES = Object.freeze([
    '#05c3de', '#000000', '#424242', '#616161', '#9e9e9e',
]);

export const SERIES_MARKER_STYLES = Object.freeze({
    corrects: { color: '#22c55e', shape: 'circle', sizeMultiplier: 1.0 },
    errors: { color: '#ef4444', shape: 'circle', sizeMultiplier: 1.0 },
    timing: { color: '#a855f7', shape: 'triangle-down', sizeMultiplier: 1.0 },
    misc: { color: '#f97316', shape: 'square', sizeMultiplier: 1.3 }
});

// Flat pixel padding added on top of (config.markerSize * sizeMultiplier) —
// see getMarkerSize() in crosshair.js and flashSeries() in seriesFlash.js.
export const SERIES_MARKER_PADDING = 8;

// Opacity for the crosshair's synthetic markers and the series flash effect —
// both draw a plain fill with no border at this alpha, nothing more.
export const SERIES_MARKER_OPACITY = 0.4;

export const LAYOUT = Object.freeze({
    TOAST_GAP: 10,
    TOAST_EXPECTED_HEIGHT: 60,
    CROSSHAIR_FONT_SIZE: '13px',
    PICTURE_ZOOM_SCALE: 2,

    X_AXIS_MARGIN_OFFSET: 0.2,
    CHART_HEIGHT_MULTIPLIER: 0.98,
    CHART_PEEL_MULTIPLIER: 0.90,
});

export const CHART_MATH = Object.freeze({
    ANGLE_DEGREES: 34,
    FLOOR_MULTIPLIER: 0.75,        // Below-floor placement
});

export const Y_DECADES = Object.freeze({
    PADDING_LOG: Math.log10(0.69),
    MINUTE: Object.freeze([-3, 3]),
    COUNT: Object.freeze([0, 6]),
});

export const CELERATION_ZOOMS = Object.freeze([1, 2, 3, 6]);
export const DEFAULT_CELERATION_ZOOM = 1;

/** @param {boolean} minuteChart @param {number} [zoom] @returns {number[]} */
export function defaultYDecades(minuteChart, zoom = DEFAULT_CELERATION_ZOOM) {
    const [min, max] = minuteChart ? Y_DECADES.MINUTE : Y_DECADES.COUNT;
    const count = (max - min) / (CELERATION_ZOOMS.includes(zoom) ? zoom : DEFAULT_CELERATION_ZOOM);
    const low = min + Math.floor((max - min - count) / 2);
    return [low, low + count];
}

/** @param {number[]} decades @param {number} [paddingLog] @returns {number[]} */
export function yAxisRange([min, max], paddingLog = Y_DECADES.PADDING_LOG) {
    return [min + paddingLog, max];
}

/** @param {number[]} decades @param {number} [paddingLog] @returns {number} */
export function yAxisSpan([min, max], paddingLog = Y_DECADES.PADDING_LOG) {
    return max - min - paddingLog;
}

/** @param {number[]} decades @returns {number[]|null} */
export function clampYDecades([min, max]) {
    const lo = Y_DECADES.MINUTE[0];
    const hi = Y_DECADES.COUNT[1];
    const clamped = [Math.min(hi, Math.max(lo, Math.round(min))), Math.min(hi, Math.max(lo, Math.round(max)))];
    return clamped[0] < clamped[1] ? clamped : null;
}

export const WINDOW_UNITS = Object.freeze({
    Daily:                { abbrev: 'd', name: 'Day',      defaultWindow: 7 },
    Weekly:               { abbrev: 'w', name: 'Week',     defaultWindow: 5 },
    Monthly:              { abbrev: 'm', name: 'Month',    defaultWindow: 6 },
    Yearly:               { abbrev: 'y', name: 'Year',     defaultWindow: 5 },
    MinuteXUnit:          { abbrev: 'n', name: 'Minute',   defaultWindow: 5 },
    Intraday:             { abbrev: 'i', name: 'Bin',      defaultWindow: 6 },
});

export const ON_X_AGGS = Object.freeze(['raw', 'mean', 'median', 'min', 'max', 'first', 'last', 'count', 'sum', 'ohlc']);
export const MINUTE_CHART_EXCLUDED_AGGS = Object.freeze(['sum']);

export const ERROR_BAR_OPTIONS = Object.freeze([
    { value: 'none', label: 'None' },
    { value: 'range', label: 'Range' },
    { value: 'percentile', label: 'Percentiles' },
    { value: 'sd', label: '± SD' }
]);
export const ERROR_BAR_AGGS = Object.freeze(['mean', 'median', 'min', 'max', 'first', 'last']);
export const DEFAULT_ERROR_BAR_PERCENTILES = Object.freeze([25, 75]);
export const ERROR_BAR_PERCENTILE_LIMITS = Object.freeze({ lower: [0, 49], upper: [51, 100] });
export const DEFAULT_ERROR_BAR_CAP = 6;
export const CANDLE_COLOR_SCHEMES = Object.freeze([
    { value: 'redGreen', label: 'Red/green' },
    { value: 'mono', label: 'Mono' }
]);

/**
 * @param {string} onXAgg
 * @returns {string}
 */
export function onXAggLabel(onXAgg) {
    if (onXAgg === 'raw') return 'Stacked';
    if (onXAgg === 'ohlc') return 'Candlestick';
    return onXAgg.charAt(0).toUpperCase() + onXAgg.slice(1);
}

/**
 * @param {{onXAgg?: string, acrossXAgg?: object|null}} config
 * @returns {?string} why error bars cannot be shown, or null when they can
 */
export function errorBarsUnavailableReason(config) {
    const onXAgg = config.onXAgg || 'raw';
    if (onXAgg === 'raw') return 'Stacked already draws every reading.';
    if (onXAgg === 'sum' || onXAgg === 'count') return 'A sum or count is not on the scale of a single reading.';
    if (config.acrossXAgg) return 'A rolling entry summarises several positions.';
    if (!ERROR_BAR_AGGS.includes(onXAgg)) return 'Not available for this aggregation.';
    return null;
}

/**
 * @param {{onXAgg?: string, acrossXAgg?: object|null, errorBars?: string}} config
 * @returns {?string} the error-bar method that is drawn, or null
 */
export function activeErrorBars(config) {
    const method = config.errorBars;
    if (!method || method === 'none' || !ERROR_BAR_OPTIONS.some(o => o.value === method)) return null;
    return errorBarsUnavailableReason(config) ? null : method;
}

/**
 * @param {object} config
 * @returns {[number, number]}
 */
export function errorBarPercentiles(config) {
    const [lower, upper] = Array.isArray(config.errorBarPercentiles) ? config.errorBarPercentiles : DEFAULT_ERROR_BAR_PERCENTILES;
    const clamp = (v, [lo, hi], fallback) => Number.isFinite(v) ? Math.min(Math.max(v, lo), hi) : fallback;
    return [
        clamp(lower, ERROR_BAR_PERCENTILE_LIMITS.lower, DEFAULT_ERROR_BAR_PERCENTILES[0]),
        clamp(upper, ERROR_BAR_PERCENTILE_LIMITS.upper, DEFAULT_ERROR_BAR_PERCENTILES[1])
    ];
}

/**
 * @param {object} config
 * @returns {string} e.g. "range", "P25–P75", "± SD"; empty without error bars
 */
export function errorBarLabel(config) {
    switch (activeErrorBars(config)) {
        case 'range': return 'range';
        case 'percentile': {
            const [lower, upper] = errorBarPercentiles(config);
            return `P${lower}–P${upper}`;
        }
        case 'sd': return '± SD';
        default: return '';
    }
}

export const DEFAULT_BIN_DAY = 1;

export const BIN_DAY_NAMES = Object.freeze([
    'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'
]);

// Standard celeration period per chart type — the fixed "natural" period a
// ×/÷ celeration rate is conventionally reported over (matches CHART_TYPE_CONFIG.unit).
const CELERATION_PERIOD_NAMES = Object.freeze({
    Daily: [1, 'week', 'weeks'],
    Weekly: [1, 'month', 'months'],
    Monthly: [6, 'month', 'months'],
    Yearly: [5, 'year', 'years'],
});

/** @param {string} chartType @param {number} [zoom] @returns {string} */
export function celerationPeriodLabel(chartType, zoom = 1) {
    const [count, singular, plural] = CELERATION_PERIOD_NAMES[chartType] || CELERATION_PERIOD_NAMES.Daily;
    const n = count * zoom;
    return n === 1 ? `per ${singular}` : `per ${n} ${plural}`;
}

export const SILO_BLOCK_UNITS = 2;

export const SILO_UNDIVIDED = 0;

// Silo length naming: `units` = how many CHART_TYPE_CONFIG.unit make one period.
export const SILO_PERIOD_LABELS = Object.freeze({
    Daily:   { units: 1, singular: 'week',   plural: 'weeks' },
    Weekly:  { units: 1, singular: 'month',  plural: 'months' },
    Monthly: { units: 2, singular: 'year',   plural: 'years' },
    Yearly:  { units: 2, singular: 'decade', plural: 'decades' },
});

// Default mode for a new chart. 'distribution' lays the same data out as a dot
export const SILO_MODE_TIME_SLICE = 'timeSlice';
export const SILO_MODE_DISTRIBUTION = 'distribution';

export const DISTRIBUTION_AXIS_TITLES = Object.freeze({
    y: 'FREQUENCY',
    bottomX: 'COUNTS'
});

export const SILO_LABEL_HORIZONTAL = 'horizontal';
export const SILO_LABEL_VERTICAL = 'vertical';

export const SILO_LABEL_POSITIONS = Object.freeze([
    'top-left', 'top-right',
    'center-left', 'center-right',
    'bottom-left', 'bottom-right'
]);

export const SILO_LABEL_POSITION_LABELS = Object.freeze({
    'top-left': 'Top left',
    'top-right': 'Top right',
    'center-left': 'Centre left',
    'center-right': 'Centre right',
    'bottom-left': 'Bottom left',
    'bottom-right': 'Bottom right'
});

export const SILO_LABEL_POSITION_CUSTOM = 'custom';

// A new silo's label layout. Vertical and low-left is what both reference charts
// do, and it is the corner that stays clear of a rising run.
export const SILO_LABEL_DEFAULT_ORIENTATION = SILO_LABEL_VERTICAL;
export const SILO_LABEL_DEFAULT_POSITION = 'bottom-left';

export const SILO_UNNAMED_PREFIX = 'Unnamed Silo';

export const SILO_LABEL_DEFAULT_FONT_SIZE = 13;
export const SILO_LABEL_MIN_FONT_SIZE = 8;
export const SILO_LABEL_MAX_FONT_SIZE = 36;
export const SILO_LABEL_DEFAULT_COLOR = COLORS.CREDIT_TEXT;

// Gap in pixels between an anchored label and the edges of its silo.
export const SILO_LABEL_INSET = 10;

export const SILO_LABEL_SNAP_PX = 40;

export const SILO_COUNTER_DIVISOR = Object.freeze({
    Daily: 7,     // weeks
    Weekly: 5,    // months
    Monthly: 12,  // years
    Yearly: 10,   // decades
});

export const CHART_TYPE_CONFIG = Object.freeze({
    Daily: {
        spec: {
            literalMargin: { count: { l: 140, r: 105, t: 120, b: 90 }, minute: { l: 110, r: 120, t: 120, b: 90 } },
            minorVerticalLast: 279,
            bottomTickStep: 14,
            topTickStep: 28,
            topTick: { plotFraction: 0.012 },
            titles: { bottom: 'SUCCESSIVE CALENDAR DAYS', top: 'SUCCESSIVE CALENDAR WEEKS', y: 'COUNT PER DAY' },
            dateRow: { name: 'date-text', kind: 'date', first: 0, step: 28, count: 11 },
            counterRow: { name: 'week-count', first: 0, step: 28, count: 11 }
        },
        unit: 7,
        snapTo: 14,
        snapInterval: 7,
        minXmax: 28,
        capacity: 280,
        siloWidthStepUnits: 4,
        maxSiloWidthUnits: 20,
        creditRow0Y: 0.19,
        creditRowSpacing: 0.035,
        fanMarginMinute: 0.10,
        fanMarginCount: 0.07,
        fanXOffsetMultiplier: 0.04,
        fanXOffsetMultiplierMinute: 0.2,
        fanYPosition: 1000,
        fanYPositionMinute: 0.01,
        fanLineLengthMultiplier: 0.13,
        fanLabelSizeMultiplier: 0.012,
        fanHeaderSizeMultiplier: 0.013,
        countingTimesXOffsetMultiplier: 0.045,
        yAxisTitleXOffsetMultiplier: 0.105,
        yAxisTitlePosition: 0.5,
        yAxisTitlePositionMinute: 0.7,
        annotations: {
            'date-text': { offsetMultiplier: 3.6, useGeneral: true, prefix: true },
            'week-count': { offsetMultiplier: 2.0833, useGeneral: true },
            'top_x_title': { offsetMultiplier: 4.5, useTitle: true, yDirection: 'above' },
            'bottom_x_title': { offsetMultiplier: 4.1666, useTitle: true, yDirection: 'below' }
        },
        shapes: {
            hasDateLine: true,
            dateLineOffsetMultiplier: 2.4305
        }
    },
    Weekly: {
        spec: {
            literalMargin: { count: { l: 140, r: 105, t: 145, b: 90 }, minute: { l: 110, r: 120, t: 145, b: 90 } },
            minorVerticalLast: null,
            bottomTickStep: 10,
            topTickStep: 5,
            topTick: { generalMultiplier: 3 },
            titles: { bottom: 'SUCCESSIVE CALENDAR WEEKS', top: 'SUCCESSIVE CALENDAR MONTHS', y: 'COUNT PER WEEK' },
            dateRow: { name: 'month-label', kind: 'month', first: 2.5, step: 5, count: 40 },
            counterRow: { name: 'month-count', first: 0, step: 10, count: 21 }
        },
        unit: 5,
        snapTo: 10,
        snapInterval: 5,
        minXmax: 10,
        capacity: 200,
        maxSiloWidthUnits: 20,
        creditRow0Y: 0.19,
        creditRowSpacing: 0.035,
        fanMarginMinute: 0.10,
        fanMarginCount: 0.07,
        fanXOffsetMultiplier: 0.04,
        fanXOffsetMultiplierMinute: 0.2,
        fanYPosition: 1000,
        fanYPositionMinute: 0.01,
        fanLineLengthMultiplier: 0.13,
        fanLabelSizeMultiplier: 0.012,
        fanHeaderSizeMultiplier: 0.013,
        countingTimesXOffsetMultiplier: 0.045,
        yAxisTitleXOffsetMultiplier: 0.09,
        yAxisTitlePosition: 0.5,
        yAxisTitlePositionMinute: 0.7,
        annotations: {
            'month-label': { offsetMultiplier: 2.8, useGeneral: true, fontScale: 0.85, prefix: true },
            'month-count': { offsetMultiplier: 5, useGeneral: true },
            'top_x_title': { offsetMultiplier: 5.5, useTitle: true, yDirection: 'above' },
            'bottom_x_title': { offsetMultiplier: 4.44, useTitle: true, yDirection: 'below' }
        },
        shapes: {
            hasTopXTick: true,
            topXTickMultiplier: 3
        }
    },
    Monthly: {
        spec: {
            literalMargin: { count: { l: 140, r: 105, t: 130, b: 90 }, minute: { l: 110, r: 120, t: 130, b: 90 } },
            minorVerticalLast: 240,
            bottomTickStep: 12,
            topTickStep: 12,
            topTick: { generalMultiplier: 3.3 },
            titles: { bottom: 'SUCCESSIVE CALENDAR MONTHS', top: 'SUCCESSIVE CALENDAR YEARS', y: 'COUNT PER MONTH' },
            dateRow: { name: 'year-label', kind: 'monthlyYear', first: 6, step: 12, count: 20 },
            counterRow: { name: 'year-count', first: 0, step: 12, count: 21 }
        },
        unit: 6,
        snapTo: 12,
        snapInterval: 6,
        minXmax: 24,
        capacity: 240,
        minSiloWidthUnits: 4,
        maxSiloWidthUnits: 20,
        creditRow0Y: 0.19,
        creditRowSpacing: 0.035,
        fanMarginMinute: 0.15,
        fanMarginCount: 0.07,
        fanXOffsetMultiplier: 0.04,
        fanXOffsetMultiplierMinute: 0.2,
        fanYPosition: 1000,
        fanYPositionMinute: 0.01,
        fanLineLengthMultiplier: 0.13,
        fanLabelSizeMultiplier: 0.012,
        fanHeaderSizeMultiplier: 0.013,
        countingTimesXOffsetMultiplier: 0.045,
        yAxisTitleXOffsetMultiplier: 0.09,
        yAxisTitlePosition: 0.5,
        yAxisTitlePositionMinute: 0.7,
        annotations: {
            'year-label': { offsetMultiplier: 3, useGeneral: true, fontScale: 1.5, prefix: true },
            'year-count': { offsetMultiplier: 5.2, useGeneral: true },
            'top_x_title': { offsetMultiplier: 5.5, useTitle: true, yDirection: 'above' },
            'bottom_x_title': { offsetMultiplier: 4.44, useTitle: true, yDirection: 'below' }
        },
        shapes: {
            hasTopXTick: true,
            topXTickMultiplier: 3.3
        }
    },
    Yearly: {
        spec: {
            literalMargin: { count: { l: 140, r: 105, t: 145, b: 90 }, minute: { l: 110, r: 120, t: 145, b: 90 } },
            minorVerticalLast: 200,
            bottomTickStep: 10,
            topTickStep: 5,
            topTick: { decadeMultipliers: { full: 1.4, half: 0.8 } },
            titles: { bottom: 'SUCCESSIVE CALENDAR YEARS', top: 'SUCCESSIVE CALENDAR DECADES', y: 'COUNT PER YEAR' },
            dateRow: { name: 'year-label', kind: 'year', first: 0, step: 10, count: 21 },
            counterRow: { name: 'decade-count', first: 0, step: 50, count: 5, singleSiloOnly: true }
        },
        unit: 5,
        snapTo: 10,
        snapInterval: 5,
        minXmax: 20,
        capacity: 200,
        minSiloWidthUnits: 4,
        maxSiloWidthUnits: 20,
        creditRow0Y: 0.19,
        creditRowSpacing: 0.035,
        fanMarginMinute: 0.10,
        fanMarginCount: 0.07,
        fanXOffsetMultiplier: 0.04,
        fanXOffsetMultiplierMinute: 0.2,
        fanYPosition: 1000,
        fanYPositionMinute: 0.01,
        fanLineLengthMultiplier: 0.13,
        fanLabelSizeMultiplier: 0.012,
        fanHeaderSizeMultiplier: 0.013,
        countingTimesXOffsetMultiplier: 0.045,
        yAxisTitleXOffsetMultiplier: 0.09,
        yAxisTitlePosition: 0.5,
        yAxisTitlePositionMinute: 0.7,
        annotations: {
            'year-label': { offsetMultiplier: 3, useGeneral: true, fontScale: 1, prefix: true },
            'decade-count': { offsetMultiplier: 4.7, useGeneral: true, fontScale: 1 },
            'top_x_title': { offsetMultiplier: 5, useTitle: true, yDirection: 'above' },
            'bottom_x_title': { offsetMultiplier: 4.44, useTitle: true, yDirection: 'below' }
        },
        shapes: {
            hasTopXTick: true,
            topXTickFullMultiplier: 1.4,
            topXTickHalfMultiplier: 0.8,
            useDecadeTicks: true
        }
    },
    MinuteXUnit: {
        unit: 5,
        snapTo: 10,
        snapInterval: 5,
        minXmax: 20,
        capacity: 120,
        creditRow0Y: 0.19,
        creditRowSpacing: 0.035,
        fanMarginMinute: 0.10,
        fanMarginCount: 0.07,
        fanXOffsetMultiplier: 0.04,
        fanXOffsetMultiplierMinute: 0.2,
        fanYPosition: 1000,
        fanYPositionMinute: 0.01,
        fanLineLengthMultiplier: 0.13,
        fanLabelSizeMultiplier: 0.012,
        fanHeaderSizeMultiplier: 0.013,
        countingTimesXOffsetMultiplier: 0.06,
        yAxisTitleXOffsetMultiplier: 0.105,
        yAxisTitlePosition: 0.5,
        yAxisTitlePositionMinute: 0.7,
        annotations: {
            'time-label': { offsetMultiplier: 2.6, useGeneral: true, prefix: true },
            'top_x_title': { offsetMultiplier: 4.4, useTitle: true, yDirection: 'above' },
            'bottom_x_title': { offsetMultiplier: 4.1666, useTitle: true, yDirection: 'below' }
        },
        shapes: {}
    },
    Intraday: {
        unit: 6,
        snapTo: 12,
        snapInterval: 6,
        minXmax: 24,
        capacity: 144,
        creditRow0Y: 0.19,
        creditRowSpacing: 0.035,
        fanMarginMinute: 0.10,
        fanMarginCount: 0.07,
        fanXOffsetMultiplier: 0.04,
        fanXOffsetMultiplierMinute: 0.2,
        fanYPosition: 1000,
        fanYPositionMinute: 0.01,
        fanLineLengthMultiplier: 0.13,
        fanLabelSizeMultiplier: 0.012,
        fanHeaderSizeMultiplier: 0.013,
        countingTimesXOffsetMultiplier: 0.06,
        yAxisTitleXOffsetMultiplier: 0.105,
        yAxisTitlePosition: 0.5,
        yAxisTitlePositionMinute: 0.7,
        annotations: {
            'time-label': { offsetMultiplier: 1, useGeneral: true, prefix: true },
            'top_x_title': { offsetMultiplier: 5, useTitle: true, yDirection: 'above' },
            'bottom_x_title': { offsetMultiplier: 4.1666, useTitle: true, yDirection: 'below' }
        },
        shapes: {}
    },
});

export const RESIZE = Object.freeze({
    GENERAL_FONT_SCALE: 0.017,
    TITLE_FONT_SCALE: 0.025,
    X_TICKS_DOWN: 36,
    Y_TICK_LENGTH_PX: 6,
    BOTTOM_SPINE_OFFSET: 0.03,
    X_TICK_TOP: 0.02,
    X_TICK_BOTTOM: 0.04,
    TICK_FONT_SCALE: 1.5,
    DATE_LINE_LEN_SCALE: 0.8,
    CREDIT_FONT_SCALE: 0.014,
    ANNOTATION_LINE_BOX: 1.5,
    TICK_LABEL_LINE_BOX: 1.36,
    SHORT_X_TITLE_WIDTH_RATIO: 0.78,
    SHORTEST_X_TITLE_WIDTH_RATIO: 0.63,
    URL_MIN_WIDTH_RATIO: 0.49,
    COUNTING_TIMES_MIN_HEIGHT_RATIO: 0.4,
    Y_TITLE_MAX_FONT_PER_PLOT_PX: 0.1,
    FAN_MIN_Y_DECADES: 4,

    MARGIN_REFERENCE_HEIGHT: 800,
    MARGIN_PADDING: 0.02,
});

export const LIMITS = Object.freeze({
    MAX_MISC_SERIES: 48,
    MAX_TAB_NAME_LENGTH: 17,
    MAX_SERIES_NAME_LENGTH: 40,
    MAX_CREDIT_LENGTH: 160,
    TEXT_INPUT_MAX_LENGTH: 300,
    UNDO_STACK_MAX_DEPTH: 100,
});

export const LINE_DEFAULTS = Object.freeze({
    PHASE_WIDTH: 1.5,
    AIM_WIDTH: 2,
    TREND_WIDTH: 2,
    TREND_COLOR: '#333333',
    TRACE_LINE_WIDTH: 0.7,
});

export const RANGE_DIRECTION = 'range';
export const RANGE_OPACITY = 0.25;

export const TREND_LABEL_POSITIONS = Object.freeze({ start: 'Start', middle: 'Middle', end: 'End' });
export const TREND_LABEL_DEFAULT_POSITION = 'middle';

export const STROKE_MARKER_WIDTH = 2;
export const LINE_EW_GAP_PX = 2;
export const STROKE_ONLY_SYMBOLS = Object.freeze(['x-thin', 'line-ew', 'line-ns']);

export const THUMBNAIL_DEFAULT_HEIGHT = 800;

export const FONTS = Object.freeze({
    PRIMARY: '"Open Sans", sans-serif',
});

export const FONT_SIZES = Object.freeze({
    LEGEND: 12,
});

export const SPREAD_DEFAULTS = Object.freeze({
    errorBars: 'none',
    errorBarPercentiles: DEFAULT_ERROR_BAR_PERCENTILES,
    errorBarCap: DEFAULT_ERROR_BAR_CAP,
    candleColors: 'redGreen'
});

const TRACE_PROP = Object.freeze({
    SERIES_NAME: 'seriesName',
    SHOW_LINE: 'showLine',
    LINE_WIDTH: 'lineWidth',
    LINE_COLOR: 'lineColor',
    MARKER_SIZE: 'markerSize',      // Size of marker or text
    MARKER_COLOR: 'markerColor',    // Primary color (fill for markers, color for text)
    MARKER_EDGE_COLOR: 'markerEdgeColor',  // Outline color (markers only)
    MARKER_SYMBOL: 'markerSymbol'   // Shape (markers only)
});

export const defaultCorrectTraceConfig = Object.freeze({
    seriesName: 'correct',
    showLine: true,
    lineDash: 'solid',
    lineWidth: LINE_DEFAULTS.TRACE_LINE_WIDTH,
    lineColor: 'black',
    markerSize: 8,
    markerSymbol: 'circle',
    markerColor: 'black',
    markerEdgeColor: 'none',
    onXAgg: 'raw',
    acrossXAgg: null,
    ...SPREAD_DEFAULTS,
    notes: ''
});

export const defaultErrorTraceConfig = Object.freeze({
    seriesName: 'incorrect',
    showLine: true,
    lineDash: 'solid',
    lineWidth: LINE_DEFAULTS.TRACE_LINE_WIDTH,
    lineColor: 'black',
    markerSize: 9,
    markerSymbol: 'x-thin',
    markerColor: 'black',
    markerEdgeColor: 'black',
    onXAgg: 'raw',
    acrossXAgg: null,
    ...SPREAD_DEFAULTS,
    notes: ''
});

export const defaultTimingTraceConfig = Object.freeze({
    seriesName: 'Timing',
    showLine: false,
    lineDash: 'solid',
    lineWidth: LINE_DEFAULTS.TRACE_LINE_WIDTH,
    lineColor: 'black',
    markerSize: 12,
    markerSymbol: 'line-ew',
    markerColor: 'black',
    markerEdgeColor: 'black',
    onXAgg: 'raw',
    acrossXAgg: null,
    ...SPREAD_DEFAULTS,
    notes: ''
});

export const MISC_COLORS = Object.freeze([
    '#FFA500', // orange
    '#FF0000', // red
    '#00AA00', // green
    '#0000FF', // blue
    '#FF00FF', // magenta
    '#00CCCC', // cyan
    '#800080', // purple
    '#008080', // teal
    '#FFD700', // gold
    '#8B4513'  // saddle brown
]);

export const MARKER_SYMBOL_OPTIONS = Object.freeze([
    { value: 'circle', label: 'Circle' },
    { value: 'square', label: 'Square' },
    { value: 'diamond', label: 'Diamond' },
    { value: 'triangle-up', label: 'Triangle Up' },
    { value: 'triangle-down', label: 'Triangle Down' },
    { value: 'triangle-left', label: 'Triangle Left' },
    { value: 'triangle-right', label: 'Triangle Right' },
    { value: 'pentagon', label: 'Pentagon' },
    { value: 'hexagon', label: 'Hexagon' },
    { value: 'hexagon2', label: 'Hexagon (rotated)' },
    { value: 'octagon', label: 'Octagon' },
    { value: 'star', label: 'Star' },
    { value: 'cross', label: 'Cross' },
    { value: 'x', label: 'X' },
    { value: 'x-thin', label: 'Thin X' },
    { value: 'line-ew', label: 'Horizontal Line' },
    { value: 'line-ns', label: 'Vertical Line' }
]);

const MISC_SYMBOLS = Object.freeze([
    'square',
    'triangle-up',
    'diamond',
    'star',
    'cross',
    'triangle-down',
    'pentagon',
    'hexagon',
    'octagon',
    'hexagon2'
]);

/**
 * @param {number} index
 * @returns {Object}
 */
export function createMiscTraceConfig(index) {
    return {
        seriesName: `Misc ${index + 1}`,
        showLine: true,
        lineDash: 'solid',
        lineWidth: LINE_DEFAULTS.TRACE_LINE_WIDTH,
        lineColor: 'black',
        markerSize: 8,
        markerSymbol: MISC_SYMBOLS[(index + Math.floor(index / MISC_COLORS.length)) % MISC_SYMBOLS.length],
        markerColor: MISC_COLORS[index % MISC_COLORS.length],
        markerEdgeColor: 'none',
        onXAgg: 'raw',
        acrossXAgg: null,
        ...SPREAD_DEFAULTS,
        errorBarPercentiles: [...SPREAD_DEFAULTS.errorBarPercentiles],
        notes: ''
    };
}

export const COLOR_NONE = 'none';

export const TRANSPARENT = 'rgba(0,0,0,0)';

/**
 * @param {string} value
 * @returns {string}
 */
export function resolveColor(value) {
    return value === COLOR_NONE ? TRANSPARENT : value;
}

/**
 * @param {string} seriesName
 * @param {number} [miscIndex]
 * @returns {Object}
 */
export function getDefaultTraceConfig(seriesName, miscIndex = 0) {
    if (seriesName === TIMING) return { ...defaultTimingTraceConfig };
    if (seriesName === CORRECTS) return { ...defaultCorrectTraceConfig, connectGaps: true, highlightStyle: { ...SERIES_MARKER_STYLES.corrects } };
    if (seriesName === ERRORS) return { ...defaultErrorTraceConfig, connectGaps: true, highlightStyle: { ...SERIES_MARKER_STYLES.errors } };
    return { ...createMiscTraceConfig(miscIndex), connectGaps: false, highlightStyle: { ...SERIES_MARKER_STYLES.misc } };
}

export const DASH_OPTIONS = Object.freeze([
    { value: 'solid', label: 'Solid' },
    { value: 'dash', label: 'Dash' },
    { value: 'dot', label: 'Dot' },
    { value: 'dashdot', label: 'Dash-Dot' },
    { value: 'longdash', label: 'Long Dash' },
    { value: 'longdashdot', label: 'Long Dash-Dot' }
]);

export const LEGEND_POSITION_OUTSIDE = 'outside';

export const LEGEND_POSITION_LABELS = Object.freeze({
    'top-left': 'Top left',
    'top-right': 'Top right',
    'bottom-left': 'Bottom left',
    'bottom-right': 'Bottom right',
    [LEGEND_POSITION_OUTSIDE]: 'Outside chart'
});

export const LEGEND_INSET = 8;
export const LEGEND_OUTSIDE_INSET = 12;
export const LEGEND_SNAP_PX = 40;
export const LEGEND_MIN_WIDTH = 120;

export const DEFAULT_LEGEND_CONFIG = Object.freeze({
    x: 1,
    y: 1,
    xanchor: 'right',
    yanchor: 'top',
    bgcolor: COLORS.LEGEND_BG,
    bordercolor: COLORS.LEGEND_BORDER,
    borderwidth: 1,
    font: {
        size: FONT_SIZES.LEGEND,
        family: 'Arial',
        color: 'black'
    }
});
