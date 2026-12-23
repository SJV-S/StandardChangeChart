
import {
    TIMING,
    COLORS, LINE_DEFAULTS,
    defaultTimingTraceConfig,
    DEFAULT_LEGEND_CONFIG, DEFAULT_BIN_DAY, SILO_MODE_TIME_SLICE, SILO_UNDIVIDED,
    SILO_LABEL_DEFAULT_ORIENTATION, SILO_LABEL_DEFAULT_POSITION, defaultYDecades, DEFAULT_CELERATION_ZOOM
} from './config.js';
import { CURRENT_SCHEMA_VERSION } from './import/jsonBackwardsCompatibility.js';
import { createDefaultSeriesState } from './series/countSeries.js';
import { eventBus, EVENTS } from './eventBus.js';

/** @returns {object} */
export function createChartState() {
    const defaultSeries = createDefaultSeriesState();
    return structuredClone({
        id: null,  // UUID assigned on first save
        chartKey: null,
        shared: false,  // Others have this chart too
        lastModified: null,  // Unix timestamp of last modification
        publicKey: null,  // Owner's Nostr public key
        ownerName: null,  // Human-readable name of chart owner (display only, not for auth)
        acceptingEdits: false,  // This account may change the chart
        memberNames: {},  // { [public key]: name }, written by the owner's browser
        teamNames: {},  // { [team ID]: name }, for the teams the chart is shared with
        _schemaVersion: CURRENT_SCHEMA_VERSION,  // Schema migration version (see jsonBackwardsCompatibility.js)

        // Raw data series (append-only arrays, all same length)
        series: defaultSeries.series,

        chartType: 'Daily',
        minuteChart: true,
        chartName: 'Unnamed',
        tags: [],  // The chart's labels in the chart list; written only by labelStorage.js
        hasTimestamps: true, // If true, xValues are timestamps that need conversion; if false, xValues are direct x-positions

        siloMode: SILO_MODE_TIME_SLICE,

        siloWidthUnits: SILO_UNDIVIDED,

        Silos: [{
            id: 0,
            label: null,
            startDate: null,
            labelOrientation: SILO_LABEL_DEFAULT_ORIENTATION,
            labelPosition: SILO_LABEL_DEFAULT_POSITION,
            // Free-dragged centre point, as fractions of the silo's own box. Null
            // means the label is parked on the named anchor above.
            labelCustomPosition: null
        }],

        // Weekly charts only: weekday each week's bin starts on (0=Sun … 6=Sat).
        binDay: DEFAULT_BIN_DAY,

        chartCapacity: 280, // Max X positions the chart can hold (Daily: 280, Weekly: 200, Monthly: 240, Yearly: 200)
        chartWindow: 140,   // Currently visible X range (always <= chartCapacity, defaults to capacity / 2)
        yDecades: defaultYDecades(true),
        celerationZoom: DEFAULT_CELERATION_ZOOM,

        // Container height in px (null = use flex layout default; width is derived from height)
        containerHeight: null,

        legend: {
            show: true,
            position: 'top-right', // a key of LEGEND_POSITION_LABELS
            customPosition: null, // { xFrac, yFrac } of the plot; null = use position
            width: null, // unscaled px; null = fit the labels
            config: { ...DEFAULT_LEGEND_CONFIG }
        },

        // Drawn lines, keyed by ID
        LineCuts: {},
        PhaseLines: {},
        AimLines: {},
        CelLines: {},
        fitDefaults: {},  // Chart-level defaults keyed by fit method: { 'Power law': { origin: '2009-01-03' } }

        TextNotes: {},

        lineVisibility: {
            phase: true,
            aim: true,
            change: true,
            trendLabels: true,
            hiddenTrendlines: {},
            hiddenAimLines: {},
            hiddenPhaseLines: {},
            grid: { dateLines: false, countLines: false, minorGrid: false }
        },

        // Series visibility (by unique key, e.g. "corrects_0": true/false)
        seriesVisibility: {},

        fanVisible: true,

        // Celeration fan manual position offset (paper coordinates, relative to default position)
        fanOffset: { x: 0, y: 0 },

        // Zero handling: when true, zeros are placed below floor; when false, zeros become NaN (not rendered)
        placeZerosBelowFloor: true,

        lineStyles: {
            phase: {
                color: COLORS.PHASE_LINE,
                width: LINE_DEFAULTS.PHASE_WIDTH
            },
            aim: {
                color: COLORS.AIM_LINE,
                width: LINE_DEFAULTS.AIM_WIDTH
            },
            trend: {
                ...defaultSeries.lineStyles.trend,
                [TIMING]: {
                    color: COLORS.TREND_TIMING,
                    width: LINE_DEFAULTS.TREND_WIDTH,
                }
            }
        },

        // Trace styling per series/aggregation (keys are counter IDs: "0", "1", ...)
        traceStyles: {
            ...defaultSeries.traceStyles,
            [TIMING]: {
                "0": { ...defaultTimingTraceConfig }
            }
        },

        // Credit information (two display rows)
        credits: {
            0: 'SUPERVISOR: ________________    PERFORMER: ________________       TIMER: ________________     COUNTED: ________________     ADVISOR: ________________',
            1: 'ORGANIZATION: ________________     MANAGER: ________________     COUNTER: ________________     CHARTER: ________________     ROOM: ________________'
        },

        creditColor: COLORS.CREDIT_TEXT,

        // URL displayed in the top-right corner of the chart
        chartUrl: 'measurementcounts.com',

        notes: []
    });
}

// Reassigned by setActiveChart: read it when needed, never keep a reference to it.
export let chartState = createChartState();

const perChartMaps = [];

// A WeakMap whose entries setActiveChart carries over to a reload of the same chart.
/** @returns {WeakMap<object, *>} */
export function perChartMap() {
    const map = new WeakMap();
    perChartMaps.push(map);
    return map;
}

/** @param {object} state */
export function setActiveChart(state) {
    const previous = chartState;
    if (state === previous) return;
    if (state.id && state.id === previous.id) {
        for (const map of perChartMaps) {
            if (map.has(previous) && !map.has(state)) map.set(state, map.get(previous));
        }
    }
    chartState = state;
    eventBus.emit(EVENTS.ACTIVE_CHART_CHANGED, state);
}
