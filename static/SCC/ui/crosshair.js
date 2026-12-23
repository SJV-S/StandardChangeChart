
import { chartState } from '../chartState.js';
import { celCurves, celLineVisible } from '../engine/lines.js';
import { bandEdgesInMinutes, labelledBandEdges } from '../lines/lineLabels.js';
import { LAYOUT, TIMING, WINDOW_UNITS, SERIES_MARKER_STYLES, SERIES_MARKER_PADDING, SERIES_MARKER_OPACITY, errorBarLabel } from '../config.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { xPositionToDate } from '../util/dates.js';
import { isDistributionMode, isLineOnChart } from '../util/silos.js';
import { formatValue } from '../util/format.js';
import { getConfig, getAggLabel } from '../series/traceStyles.js';
import { getSeriesName } from '../series/countSeries.js';
import { combineOf } from '../series/calculatedSeries.js';
import { getChartDiv } from '../util/dom.js';
import { displayedMarkerSize, drawableStyle } from '../series/tracePipeline.js';
import { getEngine, currentTraces, plotBoxInHost } from '../engine/liveChart.js';
import { markerSvg } from '../engine/overlays.js';
import { MAX_BANDS } from '../util/fit_lines.js';

const state = {
    active: false,
    shiftHeld: false,
    lockedOn: false,
    zoomActive: false,
    domReady: false,
    lastXRounded: null,
    rafPending: null,
    lastEvent: null,
    previousActiveTab: null,

    // Handler references for cleanup
    mouseMoveHandler: null,
    mouseLeaveHandler: null,

    // Cached geometry (rebuilt on activate/relayout)
    cache: null,

    // DOM references (created once, reused)
    elements: null,

    // Trace data from last x-change lookup
    currentTraceData: null,

    // Cel line data from last x-change lookup
    celLineCache: null,
    currentCelData: null,

    // Current cursor position for redraw
    currentXPixel: null,
    currentYPixel: null,

    // Timestamp guard for cache rebuilds (prevents rapid-fire from relayout events)
    lastCacheRebuild: 0,

    // Whether the crosshair sidebar tab is currently shown
    // Tab is only shown when cursor is inside the coordinate field, not the whole chart div
    tabVisible: false
};

const MARKER_STYLES = SERIES_MARKER_STYLES;

const MARKER_PADDING = SERIES_MARKER_PADDING;
const MARKER_OPACITY = SERIES_MARKER_OPACITY;

const DASH_PATTERN = [4, 4];
const LINE_COLOR = 'gray';
const MAX_CANVAS_PIXELS = 16e6;
const SHADOW_SUFFIX = /FloorShadow$/;

/** @param {string} seriesName @param {string} aggId @returns {object|null} */
const styleOf = (seriesName, aggId) => drawableStyle(seriesName, getConfig(seriesName, aggId));

/** @param {boolean} force */
function rebuildCache(force = false) {
    // Timestamp guard: prevent rapid-fire rebuilds from relayout events
    // (max once per 100ms unless forced)
    const now = performance.now();
    if (!force && now - state.lastCacheRebuild < 100) return;
    state.lastCacheRebuild = now;

    const chartDiv = state.elements?.chart;
    const engine = getEngine();
    const box = plotBoxInHost();
    if (!chartDiv || !box) return;

    const rect = chartDiv.getBoundingClientRect();
    const plotWidth = box.width;
    const plotHeight = box.height;
    const { xRange, yRange } = engine.frame;

    state.cache = {
        rect,
        offsetX: box.left - engine.plotBox.left,
        offsetY: box.top - engine.plotBox.top,
        plotLeft: box.left,
        plotTop: box.top,
        plotWidth,
        plotHeight,
        plotBottom: box.top + plotHeight,
        plotRight: box.left + plotWidth,
        xRange,
        yRange,
        xScale: plotWidth / (xRange[1] - xRange[0]),
        yScale: plotHeight / (yRange[1] - yRange[0])
    };

    // Resize canvas to match chart dimensions
    const canvas = state.elements?.canvas;
    if (canvas) {
        const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_CANVAS_PIXELS / (rect.width * rect.height))));
        canvas.width = rect.width * dpr;
        canvas.height = rect.height * dpr;

        const ctx = state.elements.ctx;
        if (ctx) {
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
    }
}

function buildDOMElements() {
    const chartDiv = getChartDiv();
    if (!chartDiv) return false;

    state.elements = {
        chart: chartDiv,
        eventOverlay: null,
        canvas: null,
        ctx: null,
        infoPanel: null,
        infoPanelRefs: {},
        seriesConfigs: new Map()
    };

    const eventOverlay = document.createElement('div');
    eventOverlay.id = 'crosshair-event-overlay';
    eventOverlay.style.cssText = `
        position: absolute;
        top: 0; left: 0;
        width: 100%; height: 100%;
        pointer-events: none;
        z-index: 60;
    `;
    chartDiv.appendChild(eventOverlay);
    state.elements.eventOverlay = eventOverlay;

    // Canvas for crosshair lines and markers
    const canvas = document.createElement('canvas');
    canvas.id = 'crosshair-canvas';
    canvas.style.cssText = `
        position: absolute;
        top: 0; left: 0;
        width: 100%; height: 100%;
        pointer-events: none;
        z-index: 50;
    `;
    chartDiv.appendChild(canvas);
    state.elements.canvas = canvas;
    state.elements.ctx = canvas.getContext('2d');

    buildInfoPanel();

    state.domReady = true;
    return true;
}

const SERIES_ROW_CLASS = 'flex flex-wrap items-center gap-x-2 py-1';
const MAX_CEL_LINES = 10;
const MAX_CEL_ROWS = MAX_CEL_LINES * (1 + 2 * MAX_BANDS);
const CEL_ROW_CLASS = 'flex items-center gap-2 py-0.5 pl-10 text-xs text-gray-500';
const SVG_NS = 'http://www.w3.org/2000/svg';
const CAPTION_CLASS = 'text-[11px] font-semibold uppercase tracking-wider text-gray-500';

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
}

function buildInfoPanel() {
    const infoContent = document.getElementById('crosshair-info');
    if (!infoContent) return;

    state.elements.infoPanel = infoContent;
    infoContent.style.fontSize = LAYOUT.CROSSHAIR_FONT_SIZE;
    infoContent.innerHTML = '';

    const refs = state.elements.infoPanelRefs;

    const BIG_VALUE_CLASS = 'font-semibold leading-tight text-gray-700 tabular-nums whitespace-nowrap';
    // Fixed em widths fit the longest date ("28 May 2026") and y value ("1,000,000"), so nothing reflows as values change
    const header = el('div', 'flex flex-wrap items-start justify-between gap-x-4 gap-y-3 pb-4 border-b border-gray-200 text-[clamp(14px,1.05vw,20px)]');
    const dateBlock = refs.dateBlock = el('div', 'w-[6.2em] shrink-0');
    refs.weekdayLabel = dateBlock.appendChild(el('div', CAPTION_CLASS));
    refs.dateLabel = dateBlock.appendChild(el('div', BIG_VALUE_CLASS));
    refs.isoDateLabel = dateBlock.appendChild(el('div', 'mt-0.5 text-xs text-gray-500 tabular-nums'));
    header.appendChild(dateBlock);

    const cursorBlock = refs.cursorBlock = el('div', 'flex shrink-0 gap-3 ml-auto text-right');
    const cursorCell = (caption, width) => {
        const cell = cursorBlock.appendChild(el('div', width));
        const captionDiv = cell.appendChild(el('div', CAPTION_CLASS, caption));
        return [captionDiv, cell.appendChild(el('div', BIG_VALUE_CLASS))];
    };
    [refs.xCaption, refs.xLabel] = cursorCell('', 'w-[max(3rem,1.8em)]');
    [, refs.yLabel] = cursorCell('Count', 'w-[4.7em]');
    header.appendChild(cursorBlock);
    infoContent.appendChild(header);

    const seriesSection = refs.seriesSection = el('div', 'pt-4');
    refs.seriesContainer = seriesSection.appendChild(el('div', 'flex flex-col w-full max-w-[14rem] mx-auto'));
    refs.seriesEmpty = seriesSection.appendChild(el('div', 'py-1 text-xs text-gray-500', 'No data at this position'));
    refs.seriesRows = new Map();
    infoContent.appendChild(seriesSection);

    // Repositioned under their series row in updateInfoPanel
    refs.celRowPool = [];
    for (let i = 0; i < MAX_CEL_ROWS; i++) {
        const row = el('div', CEL_ROW_CLASS);
        row.style.display = 'none';
        const swatch = row.appendChild(document.createElementNS(SVG_NS, 'svg'));
        swatch.setAttribute('class', 'w-4 h-1 shrink-0');
        swatch.setAttribute('viewBox', '0 0 16 4');
        const swatchLine = swatch.appendChild(document.createElementNS(SVG_NS, 'line'));
        for (const [k, v] of Object.entries({ x1: 0, y1: 2, x2: 16, y2: 2, 'stroke-width': 2 })) swatchLine.setAttribute(k, v);
        const labelSpan = row.appendChild(el('span', 'min-w-0 flex-1 truncate'));
        const valueSpan = row.appendChild(el('span', 'shrink-0 tabular-nums text-gray-700'));
        refs.seriesContainer.appendChild(row);
        refs.celRowPool.push({ row, swatchLine, labelSpan, valueSpan });
    }
}

function buildSeriesConfigs() {
    if (!state.elements?.chart) return;

    state.elements.seriesConfigs.clear();

    // seriesConfigs: Map<baseKey, Map<aggId, {color, shape, size}>>
    for (const trace of currentTraces()) {
        if (!trace.meta) continue;
        const { seriesName, aggId } = trace.meta;
        if (!seriesName || seriesName.includes('FloorShadow')) continue;

        if (state.elements.seriesConfigs.get(seriesName)?.has(aggId)) continue;

        const style = styleOf(seriesName, aggId)?.highlightStyle || MARKER_STYLES[seriesName === 'timing' ? 'timing' : 'misc'];
        const size = getMarkerSize(seriesName, aggId, style);

        if (!state.elements.seriesConfigs.has(seriesName)) {
            state.elements.seriesConfigs.set(seriesName, new Map());
        }
        state.elements.seriesConfigs.get(seriesName).set(aggId, {
            color: style.color,
            shape: style.shape,
            size: size
        });
    }

    // seriesRows: Map<baseKey, Map<aggId, {row, nameSpan, aggSpan, valueSpan}>>
    const refs = state.elements.infoPanelRefs;
    if (!refs.seriesContainer) return;

    refs.seriesContainer.innerHTML = '';
    refs.seriesRows.clear();

    for (const [seriesName, aggMap] of state.elements.seriesConfigs) {
        for (const aggId of aggMap.keys()) {
            const row = el('div', SERIES_ROW_CLASS);
            row.style.display = 'none';

            const glyph = row.appendChild(el('span', 'flex shrink-0 w-8'));
            const config = styleOf(seriesName, aggId);
            if (config) {
                glyph.innerHTML = markerSvg(seriesName, config);
                glyph.firstElementChild.setAttribute('class', 'w-8 h-4');
            }

            const label = row.appendChild(el('span', 'min-w-0 flex-1 truncate text-gray-700'));
            const nameSpan = label.appendChild(el('span'));
            const aggSpan = label.appendChild(el('span', 'ml-1.5 text-xs text-gray-500'));
            const valueSpan = row.appendChild(el('span', 'shrink-0 font-semibold tabular-nums text-gray-700'));
            const detailSpan = row.appendChild(el('span', 'basis-full pl-10 text-xs text-gray-500 tabular-nums'));
            detailSpan.style.display = 'none';

            refs.seriesContainer.appendChild(row);
            if (!refs.seriesRows.has(seriesName)) {
                refs.seriesRows.set(seriesName, new Map());
            }
            refs.seriesRows.get(seriesName).set(aggId, { row, label, nameSpan, aggSpan, valueSpan, detailSpan });
        }
    }

    for (const poolEntry of refs.celRowPool ?? []) {
        refs.seriesContainer.appendChild(poolEntry.row);
    }
}

function getMarkerSize(seriesId, aggId, style) {
    const config = styleOf(seriesId, aggId);
    return (displayedMarkerSize(config, getEngine()?.frame) * style.sizeMultiplier) + MARKER_PADDING;
}

function buildCelLineCache() {
    state.celLineCache = [];
    const chartDiv = state.elements?.chart;
    if (!chartDiv) return;

    for (const [id, meta] of Object.entries(chartState.CelLines)) {
        if (id === 'settings' || !isLineOnChart(chartState, meta) || !celLineVisible(chartState, meta)) continue;

        const { x1, x2, trend, edges } = celCurves(chartState, meta);
        state.celLineCache.push({
            seriesKey: meta.seriesKey,
            aggId: meta.aggId,
            x1, x2,
            trendLogAt: trend.logAt,
            inMinutes: meta.seriesKey === TIMING,
            bandEdges: meta.seriesKey === TIMING ? bandEdgesInMinutes(meta, edges) : labelledBandEdges(meta, edges),
            color: chartState.lineStyles.trend[meta.seriesKey]?.color || 'black',
            fitMethod: meta.fitMethod
        });
    }
}

/** @returns {boolean} */
function isCrosshairAvailable() {
    return !state.zoomActive && !isDistributionMode(chartState);
}

function syncToggleAvailability() {
    const btn = document.getElementById('crosshair-toggle');
    if (btn) btn.disabled = !isCrosshairAvailable();
}

function activateCrosshair() {
    if (state.active) return;
    // Guards the Shift-held path, which reaches this without touching the
    // button the sync above disables.
    if (!isCrosshairAvailable()) return;

    // Lazy DOM initialization
    if (!state.domReady) {
        if (!buildDOMElements()) return;
    }

    state.active = true;

    // Rebuild geometry cache (forced - always rebuild on activation)
    rebuildCache(true);

    // Rebuild series configs in case traces changed
    buildSeriesConfigs();

    buildCelLineCache();

    const chartDiv = state.elements.chart;

    getEngine()?.setHoverEnabled(false);

    // Enable event capture on overlay
    state.elements.eventOverlay.style.pointerEvents = 'auto';

    state.mouseMoveHandler = handleMouseMove;
    state.elements.eventOverlay.addEventListener('mousemove', state.mouseMoveHandler);

    // Attach mouseleave handler - the only reliable signal that the cursor is
    // gone for good (see handleMouseLeave)
    state.mouseLeaveHandler = handleMouseLeave;
    state.elements.eventOverlay.addEventListener('mouseleave', state.mouseLeaveHandler);
}

// Tab switching is deferred to showCrosshairTab() / hideCrosshairTab(),
// called from processFrame() only when the cursor is inside the coordinate field.

function deactivateCrosshair() {
    if (!state.active) return;

    state.active = false;
    state.lastXRounded = null;
    state.currentXPixel = null;
    state.currentYPixel = null;
    state.currentTraceData = null;
    state.celLineCache = null;
    state.currentCelData = null;

    if (state.rafPending) {
        cancelAnimationFrame(state.rafPending);
        state.rafPending = null;
    }
    state.lastEvent = null;

    getEngine()?.setHoverEnabled(true);

    // Disable event capture
    if (state.elements?.eventOverlay) {
        if (state.mouseMoveHandler) {
            state.elements.eventOverlay.removeEventListener('mousemove', state.mouseMoveHandler);
        }
        if (state.mouseLeaveHandler) {
            state.elements.eventOverlay.removeEventListener('mouseleave', state.mouseLeaveHandler);
        }
        state.elements.eventOverlay.style.pointerEvents = 'none';
    }
    state.mouseMoveHandler = null;
    state.mouseLeaveHandler = null;

    // Clear canvas
    const ctx = state.elements?.ctx;
    const canvas = state.elements?.canvas;
    if (ctx && canvas) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    hideCrosshairTab();
}

function showCrosshairTab() {
    if (state.tabVisible) return;
    state.tabVisible = true;

    const activeTab = document.querySelector('.chart-menu-tab-pane.active');
    if (activeTab) state.previousActiveTab = activeTab.id;

    const tabs = document.querySelector('.chart-menu-tabs');
    if (tabs) tabs.style.display = 'none';

    document.querySelectorAll('.chart-menu-tab-pane').forEach(pane => {
        pane.classList.remove('active');
    });

    const crosshairContent = document.getElementById('crosshair-content');
    if (crosshairContent) crosshairContent.classList.add('active');
}

function hideCrosshairTab() {
    if (!state.tabVisible) return;
    state.tabVisible = false;

    const crosshairContent = document.getElementById('crosshair-content');
    if (crosshairContent) crosshairContent.classList.remove('active');

    const tabs = document.querySelector('.chart-menu-tabs');
    if (tabs) tabs.style.display = '';

    if (state.previousActiveTab) {
        const previousPane = document.getElementById(state.previousActiveTab);
        if (previousPane) previousPane.classList.add('active');

        const tabName = state.previousActiveTab.replace('-content', '');
        const tabButton = document.querySelector(`[data-tab="${tabName}"]`);
        if (tabButton) tabButton.classList.add('active');
    }
}

function handleMouseMove(event) {
    // CRITICAL: Stop propagation to prevent Plotly's document-level
    // mousemove listeners (dragElement system) from running O(n) hover detection
    event.stopPropagation();
    event.preventDefault();

    state.lastEvent = event;

    if (!state.rafPending) {
        state.rafPending = requestAnimationFrame(processFrame);
    }
}

function handleMouseLeave() {
    // Drop the queued frame too - it holds an in-bounds event that would
    // otherwise re-show the tab after we have just taken it down.
    if (state.rafPending) {
        cancelAnimationFrame(state.rafPending);
        state.rafPending = null;
    }
    state.lastEvent = null;
    state.lastXRounded = null; // force Tier 2 refresh on re-entry
    state.currentXPixel = null;
    state.currentYPixel = null;

    const ctx = state.elements?.ctx;
    const canvas = state.elements?.canvas;
    if (ctx && canvas) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    hideCrosshairTab();
}

function processFrame() {
    state.rafPending = null;

    const event = state.lastEvent;
    if (!event || !state.cache) return;

    const cache = state.cache;

    // Read cursor position (no layout forcing)
    const xPixel = event.clientX - cache.rect.left;
    const yPixel = event.clientY - cache.rect.top;

    // Boundary check
    if (xPixel < cache.plotLeft || xPixel > cache.plotRight ||
        yPixel < cache.plotTop || yPixel > cache.plotBottom) {
        // Outside coordinate field — hide tab and clear canvas
        hideCrosshairTab();
        state.lastXRounded = null; // force Tier 2 refresh on re-entry
        const ctx = state.elements?.ctx;
        const canvas = state.elements?.canvas;
        if (ctx && canvas) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
        state.currentXPixel = null;
        state.currentYPixel = null;
        return;
    }

    // Inside coordinate field — show tab on first entry or re-entry
    showCrosshairTab();

    // Store current position
    state.currentXPixel = xPixel;
    state.currentYPixel = yPixel;

    readAtCursor();
}

function readAtCursor() {
    const { cache, currentXPixel: xPixel, currentYPixel: yPixel } = state;

    // Compute data values from pixel position
    const xValue = cache.xRange[0] + (xPixel - cache.plotLeft) / cache.xScale;
    const yLogValue = cache.yRange[1] - (yPixel - cache.plotTop) / cache.yScale;

    // --- Tier 2: Only run when x changes (data lookup, date, series) ---
    const xRounded = Math.round(xValue);
    if (xRounded !== state.lastXRounded) {
        state.lastXRounded = xRounded;

        const traceData = findTraceDataAtX(xRounded);
        state.currentTraceData = traceData;

        const celData = findCelLinesAtX(xRounded, yLogValue);
        state.currentCelData = celData;

        updateInfoPanel(xRounded, yLogValue, traceData, celData);
    }

    updateCursorY(yLogValue);

    // --- Tier 1: Draw crosshair and markers ---
    drawCanvas();
}

function drawCanvas() {
    const ctx = state.elements?.ctx;
    const canvas = state.elements?.canvas;
    if (!ctx || !canvas || !state.cache) return;

    const cache = state.cache;
    const xPixel = state.currentXPixel;
    const yPixel = state.currentYPixel;

    if (xPixel === null || yPixel === null) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Draw dashed crosshair lines
    ctx.strokeStyle = LINE_COLOR;
    ctx.lineWidth = 1;
    ctx.setLineDash(DASH_PATTERN);

    // Vertical line - snapped to rounded x position (matches info panel)
    // Uses Plotly's internal axis mapping for pixel-perfect gridline alignment
    const { scales } = getEngine();
    const xSnapped = state.lastXRounded !== null
        ? scales.x.toPx(state.lastXRounded) + cache.offsetX
        : xPixel;
    ctx.beginPath();
    ctx.moveTo(xSnapped, cache.plotTop);
    ctx.lineTo(xSnapped, cache.plotBottom);
    ctx.stroke();

    // Horizontal line
    ctx.beginPath();
    ctx.moveTo(cache.plotLeft, yPixel);
    ctx.lineTo(cache.plotRight, yPixel);
    ctx.stroke();

    // Reset line dash for markers
    ctx.setLineDash([]);

    // Draw markers at data points
    if (state.currentTraceData && state.lastXRounded !== null) {
        const xMarkerPixel = scales.x.toPx(state.lastXRounded) + cache.offsetX;

        for (const [seriesName, aggMap] of state.currentTraceData) {
        for (const [aggId, data] of aggMap) {
            if (!data) continue;

            const config = state.elements.seriesConfigs.get(seriesName)?.get(aggId);
            if (!config) continue;

            // Calculate y pixel position using Plotly's axis mapping (log scale)
            const yMarkerPixel = scales.y.toPx(data.drawnY) + cache.offsetY;

            // Draw marker
            ctx.globalAlpha = MARKER_OPACITY;
            ctx.fillStyle = config.color;

            const size = config.size;
            const halfSize = size / 2;

            if (config.shape === 'circle') {
                ctx.beginPath();
                ctx.arc(xMarkerPixel, yMarkerPixel, halfSize, 0, Math.PI * 2);
                ctx.fill();
            } else if (config.shape === 'square') {
                ctx.fillRect(xMarkerPixel - halfSize, yMarkerPixel - halfSize, size, size);
            } else if (config.shape === 'triangle-down') {
                ctx.beginPath();
                ctx.moveTo(xMarkerPixel, yMarkerPixel + halfSize);
                ctx.lineTo(xMarkerPixel - halfSize, yMarkerPixel - halfSize);
                ctx.lineTo(xMarkerPixel + halfSize, yMarkerPixel - halfSize);
                ctx.closePath();
                ctx.fill();
            }
        }
        }

        ctx.globalAlpha = 1;
    }
}

/** @returns {Map} */
function findTraceDataAtX(xRounded) {
    if (!state.elements?.chart) return new Map();

    const traces = currentTraces();
    const result = new Map();

    for (const trace of traces) {
        if (!trace.meta) continue;

        const { seriesName: tracedAs, aggId, onXAgg, acrossXAgg, actual } = trace.meta;
        if (!tracedAs) continue;
        const seriesName = tracedAs.replace(SHADOW_SUFFIX, '');
        const belowFloor = seriesName !== tracedAs;

        // Skip series the user has hidden via the legend
        if (chartState.seriesVisibility[seriesName]?.[aggId] === false) continue;

        const xArray = trace.x;
        const yArray = trace.y;
        if (!xArray || !yArray || xArray.length === 0) continue;

        const index = firstDrawnAt(xArray, yArray, xRounded);
        if (index < 0 || result.get(seriesName)?.has(aggId)) continue;
        if (!result.has(seriesName)) result.set(seriesName, new Map());
        result.get(seriesName).set(aggId, {
            seriesName, aggId,
            onXAgg: belowFloor && onXAgg === 'ohlc' ? 'raw' : onXAgg,
            acrossXAgg: belowFloor ? null : acrossXAgg,
            value: actual?.[index] ?? yArray[index],
            drawnY: yArray[index],
            kind: trace.meta.kind, spread: trace.meta.values?.[index] ?? null
        });
    }

    return result;
}

/**
 * @param {number[]} xs ascending
 * @param {Array<number|null>} ys
 * @param {number} column
 * @returns {number} index of the column's first drawn value, -1 without one
 */
function firstDrawnAt(xs, ys, column) {
    let lo = 0;
    let hi = xs.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (xs[mid] < column - 0.5) lo = mid + 1;
        else hi = mid;
    }
    for (let i = lo; i < xs.length && xs[i] <= column + 0.5; i++) {
        if (Number.isFinite(ys[i]) && ys[i] > 0) return i;
    }
    return -1;
}

/**
 * @param {number} xRounded
 * @param {number} yLogValue
 * @returns {Array}
 */
function findCelLinesAtX(xRounded, yLogValue) {
    if (!state.celLineCache || state.celLineCache.length === 0) return [];

    // Evaluate all matching cel lines
    const candidates = [];

    for (const line of state.celLineCache) {
        if (xRounded < line.x1 || xRounded > line.x2) continue;

        // Live visibility guard — cache may be stale after visibility toggles
        const aggVisible = chartState.seriesVisibility[line.seriesKey]?.[line.aggId] !== false;
        if (!aggVisible) continue;

        const logY = line.trendLogAt(xRounded);
        candidates.push({
            seriesKey: line.seriesKey,
            aggId: line.aggId,
            trendY: 10 ** (line.inMinutes ? -logY : logY),
            bandValues: line.bandEdges.map(({ label, logAt }) => ({ label, value: 10 ** logAt(xRounded) })),
            color: line.color,
            fitMethod: line.fitMethod,
            _logDist: Math.abs(logY - yLogValue)
        });
    }

    const nearest = new Map();
    for (const c of candidates) {
        const row = `${c.seriesKey}\0${c.aggId}`;
        const existing = nearest.get(row);
        if (!existing || c._logDist < existing._logDist) nearest.set(row, c);
    }

    return [...nearest.values()];
}

function updateCursorY(yLogValue) {
    const refs = state.elements?.infoPanelRefs;
    if (!refs?.yLabel) return;
    const yValue = Math.pow(10, yLogValue);
    refs.yLabel.textContent = formatValue(yValue);
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = n => String(n).padStart(2, '0');

/**
 * @param {{kind?: string, spread: ?object}} data
 * @param {(v: number) => number} asShown timing is plotted as a rate; the panel shows the time
 * @returns {string}
 */
function spreadDetail(data, asShown) {
    const v = data.spread;
    if (!v) return '';
    if (data.kind === 'candles') {
        const [high, low] = [asShown(v.high), asShown(v.low)].sort((a, b) => b - a);
        return `Open ${formatValue(asShown(v.open))} · High ${formatValue(high)} · Low ${formatValue(low)} · Close ${formatValue(asShown(v.close))}`;
    }
    if (v.n < 2) return `n = ${v.n}, too few readings for a bar`;
    const [upper, lower] = [asShown(v.upper), asShown(v.lower)].sort((a, b) => b - a);
    return `${formatValue(lower)} to ${formatValue(upper)} · n = ${v.n}`;
}

function aggSuffix(onXAgg, acrossXAgg, config) {
    const parts = [];
    if (onXAgg && onXAgg !== 'raw') parts.push(onXAgg === 'ohlc' ? 'candlestick' : onXAgg);
    const bars = config ? errorBarLabel(config) : '';
    if (bars) parts.push(bars);
    if (acrossXAgg) {
        const unit = WINDOW_UNITS[chartState.chartType]?.abbrev || 'x';
        const fn = acrossXAgg.fn === 'percentile' ? `P${acrossXAgg.p}` : acrossXAgg.fn;
        parts.push(`${fn} ${unit}${acrossXAgg.window}`);
    }
    return parts.join(', ');
}

function setSeriesLabel(rowRefs, name, suffix) {
    rowRefs.nameSpan.textContent = name;
    rowRefs.aggSpan.textContent = suffix;
    rowRefs.label.title = suffix ? `${name} (${suffix})` : name;
}

/** @returns {boolean} */
function updateDate(refs, xRounded) {
    // null means dead zone (Weekly 5-per-month gap)
    const date = xPositionToDate(chartState, xRounded);
    if (!date) return false;
    const [caption, main, sub] = formatCursorDate(date, chartState.chartType);
    refs.weekdayLabel.textContent = caption;
    refs.dateLabel.textContent = main;
    refs.isoDateLabel.textContent = sub || '\u00a0';
    return true;
}

/** @returns {[string, string, string]} */
function formatCursorDate(date, chartType) {
    const year = date.getFullYear();
    const month = MONTH_NAMES[date.getMonth()];
    const isoMonth = `${year}-${pad2(date.getMonth() + 1)}`;
    const isoDay = `${isoMonth}-${pad2(date.getDate())}`;
    const fullDate = `${date.getDate()} ${month} ${year}`;
    switch (chartType) {
        case 'Yearly': return ['Year', String(year), ''];
        case 'Monthly': return ['Month', `${month} ${year}`, isoMonth];
        case 'Weekly': return ['Week', fullDate, isoDay];
        case 'MinuteXUnit':
        case 'Intraday':
            return [DAY_NAMES[date.getDay()], fullDate, `${isoDay} · ${pad2(date.getHours())}:${pad2(date.getMinutes())}`];
        default: return [DAY_NAMES[date.getDay()], fullDate, isoDay];
    }
}

function updateInfoPanel(xRounded, yLogValue, traceData, celData) {
    const refs = state.elements?.infoPanelRefs;
    if (!refs) return;

    const visibility = updateDate(refs, xRounded) ? '' : 'hidden';
    for (const block of [refs.dateBlock, refs.cursorBlock, refs.seriesSection]) block.style.visibility = visibility;
    refs.xCaption.textContent = WINDOW_UNITS[chartState.chartType]?.name ?? 'x';
    refs.xLabel.textContent = xRounded;
    refs.yLabel.textContent = formatValue(Math.pow(10, yLogValue));

    const celHeadingKeys = new Map();
    if (celData) {
        for (const cel of celData) {
            if (!celHeadingKeys.has(cel.seriesKey)) celHeadingKeys.set(cel.seriesKey, new Set());
            celHeadingKeys.get(cel.seriesKey).add(cel.aggId);
        }
    }

    let visibleRows = 0;
    for (const [baseKey, aggMap] of refs.seriesRows ?? []) {
        for (const [aggId, rowRefs] of aggMap) {
            const data = traceData.get(baseKey)?.get(aggId);

            if (!data) {
                if (celHeadingKeys.get(baseKey)?.has(aggId)) {
                    const aggConfig = styleOf(baseKey, aggId);
                    const baseName = aggConfig?.seriesName || getSeriesName(chartState, baseKey);
                    setSeriesLabel(rowRefs, baseName, combineOf(aggConfig) ? '' : aggConfig ? getAggLabel(aggConfig) : 'Stacked');
                    rowRefs.valueSpan.textContent = '';
                    rowRefs.detailSpan.style.display = 'none';
                    rowRefs.row.style.display = '';
                    visibleRows++;
                } else {
                    rowRefs.row.style.display = 'none';
                }
                continue;
            }

            const rowConfig = styleOf(baseKey, aggId);
            if (combineOf(rowConfig)) setSeriesLabel(rowRefs, rowConfig.seriesName, '');
            else setSeriesLabel(rowRefs, getSeriesName(chartState, data.seriesName), aggSuffix(data.onXAgg, data.acrossXAgg, rowConfig));
            const asShown = data.seriesName === TIMING ? v => 1 / v : v => v;
            rowRefs.valueSpan.textContent = data.value === 0 ? '0' : formatValue(asShown(data.value));
            const detail = spreadDetail(data, asShown);
            rowRefs.detailSpan.textContent = detail;
            rowRefs.detailSpan.style.display = detail ? '' : 'none';
            rowRefs.row.style.display = '';
            visibleRows++;
        }
    }
    refs.seriesEmpty.style.display = visibleRows ? 'none' : '';

    const pool = refs.celRowPool;
    if (!pool) return;
    let rowIdx = 0;

    const takeCelRow = (label, value, color, dashed) => {
        if (rowIdx >= pool.length) return null;
        const r = pool[rowIdx++];
        r.labelSpan.textContent = label;
        r.valueSpan.textContent = formatValue(value);
        r.swatchLine.setAttribute('stroke', color || LINE_COLOR);
        r.swatchLine.setAttribute('stroke-dasharray', dashed ? '4,2' : 'none');
        r.row.style.display = '';
        return r.row;
    };

    for (const cel of celData ?? []) {
        const aggMap = refs.seriesRows.get(cel.seriesKey);
        const anchorRow = aggMap?.get(cel.aggId)?.row ?? aggMap?.values().next().value?.row;

        const celRows = [takeCelRow(cel.fitMethod, cel.trendY, cel.color, false)];
        for (const { label, value } of cel.bandValues) celRows.push(takeCelRow(label, value, cel.color, true));

        if (anchorRow) {
            let insertBefore = anchorRow.nextSibling;
            for (const celRow of celRows) {
                if (!celRow) continue;
                refs.seriesContainer.insertBefore(celRow, insertBefore);
                insertBefore = celRow.nextSibling;
            }
        }
    }

    for (let i = rowIdx; i < pool.length; i++) {
        pool[i].row.style.display = 'none';
    }
}

function refreshCelOverlays() {
    if (!state.active) return;

    buildCelLineCache();

    // Re-evaluate cel data at current position
    if (state.lastXRounded !== null && state.currentYPixel !== null && state.cache) {
        const yLogValue = state.cache.yRange[1] - (state.currentYPixel - state.cache.plotTop) / state.cache.yScale;
        state.currentCelData = findCelLinesAtX(state.lastXRounded, yLogValue);
        updateInfoPanel(state.lastXRounded, yLogValue, state.currentTraceData, state.currentCelData);
    }

    drawCanvas();
}

function toggleLockedOn() {
    if (state.lockedOn) {
        forceDeactivateCrosshair();
        return;
    }

    state.lockedOn = true;

    const btn = document.getElementById('crosshair-toggle');
    if (btn) btn.classList.add('locked-on');

    if (!state.active) activateCrosshair();
}

function forceDeactivateCrosshair() {
    state.lockedOn = false;
    state.shiftHeld = false;

    const btn = document.getElementById('crosshair-toggle');
    if (btn) btn.classList.remove('locked-on');

    deactivateCrosshair();
}

function init() {
    // Keydown - mark Shift held (activation deferred until mouse moves)
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Shift' && !state.shiftHeld) {
            state.shiftHeld = true;
        }
    });

    document.addEventListener('mousemove', () => {
        if (isCrosshairAvailable() && (state.shiftHeld || state.lockedOn) && !state.active) {
            activateCrosshair();
        }
    });

    // Keyup - deactivate on Shift release only if not locked on
    document.addEventListener('keyup', (event) => {
        if (event.key === 'Shift') {
            state.shiftHeld = false;
            if (!state.lockedOn) deactivateCrosshair();
        }
    });

    // Window blur - clear Shift state; deactivate only if not locked on
    window.addEventListener('blur', () => {
        if (state.shiftHeld) {
            state.shiftHeld = false;
            if (!state.lockedOn) deactivateCrosshair();
        }
    });

    const toggleBtn = document.getElementById('crosshair-toggle');
    if (toggleBtn) toggleBtn.addEventListener('click', toggleLockedOn);

    document.getElementById('chart-scroll')?.addEventListener('scroll', () => {
        if (!state.active || !state.cache) return;
        state.cache.rect = state.elements.chart.getBoundingClientRect();
        if (state.lastEvent) state.rafPending ??= requestAnimationFrame(processFrame);
    }, { passive: true });

    eventBus.subscribe(EVENTS.CHART_RENDERED, () => {
        if (!state.active) return;
        rebuildCache();
        buildSeriesConfigs();
        buildCelLineCache();
        state.lastXRounded = null;
        if (state.currentXPixel !== null) readAtCursor();
    });

    eventBus.subscribe(EVENTS.SERIES_VISIBILITY_CHANGED, refreshCelOverlays, true);

    // Rebuild cel overlays when line type visibility toggles (e.g. global change line toggle)
    eventBus.subscribe(EVENTS.LINE_VISIBILITY_CHANGED, refreshCelOverlays, true);

    eventBus.subscribe(EVENTS.ZOOM_ACTIVATED, () => {
        state.zoomActive = true;
        syncToggleAvailability();
    });
    eventBus.subscribe(EVENTS.ZOOM_DEACTIVATED, () => {
        state.zoomActive = false;
        syncToggleAvailability();
    });

    const applySiloMode = () => {
        if (!isCrosshairAvailable()) forceDeactivateCrosshair();
        syncToggleAvailability();
    };
    eventBus.subscribe(EVENTS.SILO_MODE_CHANGED, applySiloMode);
    // A chart can be opened already in distribution mode.
    eventBus.subscribe(EVENTS.STORAGE_CHART_LOADED, applySiloMode);

    syncToggleAvailability();
}

export {
    init,
    forceDeactivateCrosshair
};
