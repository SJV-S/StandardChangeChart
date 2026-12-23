import { eventBus, EVENTS } from '../eventBus.js';
import { buildCelHoverLabel, buildCelChartLabel, buildAimHoverLabel, buildPhaseHoverLabel } from '../lines/lineLabels.js';
import { ChartEngine } from './chartEngine.js';
import { LEGEND_OUTSIDE_INSET, isMobile } from '../config.js';
import { measureDefaultContainerHeight } from '../util/dom.js';

const TRIGGERS = [
    'DATA_CHART_REFRESH', 'CHART_WINDOW_CHANGED', 'Y_DECADES_CHANGED', 'CELERATION_ZOOM_CHANGED',
    'LINE_PHASE_SAVED', 'LINE_PHASE_STYLE_CHANGED', 'LINE_AIM_SAVED', 'LINE_AIM_STYLE_CHANGED',
    'LINE_CEL_SAVED', 'LINE_CEL_STYLE_CHANGED', 'LINE_CEL_SETTINGS_CHANGED', 'LINE_EDITED', 'LINE_REMOVED', 'NOTE_SAVED',
    'LINE_VISIBILITY_CHANGED', 'SERIES_VISIBILITY_CHANGED', 'CHART_GRID_VISIBILITY_CHANGED',
    'FAN_VISIBILITY_CHANGED', 'FAN_POSITION_CHANGED', 'CREDITS_UPDATED', 'CHART_URL_UPDATED',
    'SILO_ALLOCATION_CHANGED', 'SILO_ACTIVE_CHANGED', 'SILO_ADOPTED', 'SILO_LABEL_CHANGED',
    'SILO_LABEL_LAYOUT_CHANGED', 'SILO_MODE_CHANGED',
    'UI_LEGEND_RENDER', 'UI_LEGEND_VISIBILITY_CHANGED', 'STORAGE_CHART_LOADED',
    'UNDO_PERFORMED', 'REDO_PERFORMED', 'SYNC_CHART_UPDATED'
];

/** @type {ChartEngine|null} */
let engine = null;
let sizeObserver = null;

/** @returns {ChartEngine|null} */
export function getEngine() {
    return engine;
}

/**
 * @param {{rendered: object}} payload CHART_RENDERED payload
 * @returns {boolean} whether the render followed a data refresh
 */
export function isDataRender(payload) {
    return !!payload?.reasons?.includes(EVENTS.DATA_CHART_REFRESH);
}

/**
 * @param {string} seriesKey
 * @param {string} aggId
 * @returns {boolean}
 */
export function isSeriesRevealed(seriesKey, aggId) {
    return engine ? engine.isSeriesRevealed(seriesKey, aggId) : true;
}

/** Line traces of the current render, as the trace pipeline built them. */
export function currentTraces() {
    if (!engine) return [];
    engine.flush();
    return (engine.series || []).map(s => s.trace);
}

/**
 * @param {HTMLElement} scroller
 * @param {number|null} height
 * @returns {{containerWidth: number, containerHeight: number, naturalHeight: number, narrow: boolean}|null}
 */
function measure(scroller, height) {
    const width = scroller.clientWidth;
    const natural = measureDefaultContainerHeight();
    if (!width || !natural) return null;
    return { containerWidth: width, containerHeight: height || natural, naturalHeight: natural, narrow: isMobile() };
}

/** @param {HTMLElement} scroller */
function initialiseWhenSized(scroller) {
    if (sizeObserver) return;
    sizeObserver = new ResizeObserver(() => {
        if (scroller.clientWidth > 0 && scroller.clientHeight > 0) {
            sizeObserver.disconnect();
            sizeObserver = null;
            initialiseChart(engine.state);
        }
    });
    sizeObserver.observe(scroller);
}

/**
 * Creates the page's engine on first call; later calls re-measure it (height, fullscreen, type change).
 * @param {object} state
 * @returns {ChartEngine}
 */
export function initialiseChart(state) {
    const scroller = document.getElementById('chart-scroll');
    if (!engine) {
        const host = document.getElementById('chart');
        engine = new ChartEngine({
            state,
            host,
            scroller,
            legend: document.getElementById('custom-legend'),
            legendOutside: () => {
                const view = scroller.getBoundingClientRect();
                const chart = host.getBoundingClientRect();
                return {
                    left: view.left - scroller.scrollLeft - chart.left + LEGEND_OUTSIDE_INSET,
                    top: view.top - scroller.scrollTop - chart.top + LEGEND_OUTSIDE_INSET
                };
            },
            bus: eventBus,
            hoverLabels: { cel: buildCelHoverLabel, aim: buildAimHoverLabel, phase: buildPhaseHoverLabel },
            rateLabel: buildCelChartLabel
        });
        for (const name of TRIGGERS) eventBus.subscribe(EVENTS[name], () => engine.invalidate(EVENTS[name]));
        eventBus.subscribe(EVENTS.ACTIVE_CHART_CHANGED, active => engine.setState(active), true);
    }
    const viewport = measure(scroller, state.containerHeight);
    if (!viewport) {
        initialiseWhenSized(scroller);
        return engine;
    }
    state.containerHeight = viewport.containerHeight;
    if (isMobile()) state.fanVisible = false;
    engine.initialise(viewport);
    return engine;
}

function hostOffset() {
    const svg = engine.renderer.svg.getBoundingClientRect();
    const host = engine.host.getBoundingClientRect();
    return { svg, dx: svg.left - host.left, dy: svg.top - host.top };
}

/**
 * Data point under a pointer, x rounded to a whole unit; null off the chart's capacity.
 * @param {{clientX: number, clientY: number}} point
 * @param {{roundY?: Function}} [options]
 * @returns {{x: number, y: number}|null}
 */
export function dataPointAt(point, options = {}) {
    if (!engine?.frame) return null;
    const { svg } = hostOffset();
    const x = Math.round(engine.scales.x.fromPx(point.clientX - svg.left));
    if (x < 0 || x > engine.state.chartCapacity) return null;
    const y = engine.scales.y.fromPx(point.clientY - svg.top);
    return { x, y: options.roundY ? options.roundY(y) : y };
}

/**
 * Pointer position over the plot, in px of the chart element, with x snapped to a unit.
 * @param {{clientX: number, clientY: number}} point
 * @param {{snapPixel?: boolean}} [options]
 * @returns {{x: number, xPixel: number, yPixel: number}|null}
 */
export function plotPointAt(point, options = {}) {
    if (!engine?.frame) return null;
    const { svg, dx, dy } = hostOffset();
    const px = point.clientX - svg.left;
    const py = point.clientY - svg.top;
    const box = engine.plotBox;
    if (px < box.left || px > box.left + box.width || py < box.top || py > box.top + box.height) return null;
    const [x0, x1] = engine.frame.xRange;
    const value = x0 + (px - box.left) / box.width * (x1 - x0);
    const x = Math.round(value);
    const xPixel = options.snapPixel ? engine.scales.x.toPx(x) : px;
    return { x, xPixel: xPixel + dx, yPixel: py + dy };
}

/** @returns {{left: number, top: number, width: number, height: number}|null} the plot area in px of the chart element */
export function plotBoxInHost() {
    if (!engine?.frame) return null;
    const { dx, dy } = hostOffset();
    const box = engine.plotBox;
    return { left: box.left + dx, top: box.top + dy, width: box.width, height: box.height };
}

/**
 * Overlay builder for a straight line in data coordinates; a y of 'bottom' or 'top' follows the y range.
 * @param {number} x0 @param {number|string} y0 @param {number} x1 @param {number|string} y1
 * @param {{color: string, width: number, dash?: string}} style
 * @returns {Function}
 */
export function dataSegment(x0, y0, x1, y1, style) {
    return (frame, scales) => {
        const y = v => (v === 'bottom' ? 10 ** frame.yRange[0] : v === 'top' ? 10 ** frame.yRange[1] : v);
        return [{
            type: 'path', clip: 'xy', stroke: style.color, width: style.width, dash: style.dash || 'solid',
            d: `M${scales.x.toPx(x0)},${scales.y.toPx(y(y0))}L${scales.x.toPx(x1)},${scales.y.toPx(y(y1))}`
        }];
    };
}
