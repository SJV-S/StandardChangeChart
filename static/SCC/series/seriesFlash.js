
import { eventBus, EVENTS } from '../eventBus.js';
import { getEngine, currentTraces } from '../engine/liveChart.js';
import { TIMING_MS, SERIES_MARKER_STYLES, SERIES_MARKER_PADDING, SERIES_MARKER_OPACITY } from '../config.js';
import { getConfig } from './traceStyles.js';
import { displayedMarkerSize } from './tracePipeline.js';

// Series+aggId keys currently mid-flash; re-triggers are ignored until the overlay is removed.
const flashingSeries = new Set();

function getStyleForSeries(seriesName, aggId) {
    return getConfig(seriesName, aggId)?.highlightStyle || SERIES_MARKER_STYLES[seriesName === 'timing' ? 'timing' : 'misc'];
}

// Mirrors crosshair.js's getMarkerSize(): same formula, and the same guarantee
// that a config exists for any series+aggId that is actually on the chart.
function getFlashMarkerSize(seriesName, aggId, style) {
    const config = getConfig(seriesName, aggId);
    return (displayedMarkerSize(config, getEngine()?.frame) * style.sizeMultiplier) + SERIES_MARKER_PADDING;
}

/**
 * @param {string} seriesName
 * @param {string} aggId
 */
function flashSeries(seriesName, aggId) {
    const key = `${seriesName}:${aggId}`;
    if (flashingSeries.has(key)) return;

    const engine = getEngine();
    if (!engine?.frame) return;

    let x = [];
    let y = [];
    currentTraces().forEach(trace => {
        if (trace.meta?.seriesName !== seriesName || trace.meta?.aggId !== aggId) return;
        x = x.concat(trace.x);
        y = y.concat(trace.y);
    });

    if (x.length === 0) return;

    const style = getStyleForSeries(seriesName, aggId);
    const size = getFlashMarkerSize(seriesName, aggId, style);
    const overlayKey = `series-flash:${seriesName}:${aggId}`;

    flashingSeries.add(key);

    engine.setOverlay(overlayKey, (frame, scales) => [{
        type: 'trace', layer: 'marks', segments: [], line: { width: 0 },
        points: x.map((xv, i) => [xv, y[i]]).filter(([xv, yv]) => Number.isFinite(xv) && Number.isFinite(yv) && yv > 0)
            .map(([xv, yv]) => [scales.x.rel(xv), scales.y.rel(yv)]),
        marker: { symbol: style.shape, size, color: style.color, opacity: SERIES_MARKER_OPACITY, lineColor: style.color, lineWidth: 0 }
    }]);

    setTimeout(() => {
        engine.setOverlay(overlayKey, null);
        flashingSeries.delete(key);
    }, TIMING_MS.SERIES_FLASH_DURATION);
}

eventBus.subscribe(EVENTS.UI_SERIES_FLASH_REQUESTED, ({ seriesName, aggId }) => flashSeries(seriesName, aggId), true);

function init() {}

export { init };
