import { getEngine, dataSegment } from '../engine/liveChart.js';
import { chartState } from '../chartState.js';

const DRAFT_KEY = 'area-draft';
const GUIDE_WIDTH = 3;

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/**
 * @param {MouseEvent} event
 * @returns {{x: number, y: number, inside: boolean}|null}
 */
function pointUnder(event) {
    const engine = getEngine();
    if (!engine?.frame) return null;
    const svg = engine.renderer.svg.getBoundingClientRect();
    const box = engine.plotBox;
    const px = event.clientX - svg.left;
    const py = event.clientY - svg.top;
    const [nearX, nearY] = [clamp(px, box.left, box.left + box.width), clamp(py, box.top, box.top + box.height)];
    return {
        x: clamp(Math.round(engine.scales.x.fromPx(nearX)), 0, chartState.chartCapacity),
        y: engine.scales.y.fromPx(nearY),
        inside: px === nearX && py === nearY,
    };
}

/**
 * @param {HTMLElement} chartDiv
 * @param {{fill: string, guide: string, withValues?: boolean, onArea: (area: {x0: number, x1: number, y0: number, y1: number}) => void}} options
 * @returns {() => void} ends the dragging
 */
export function startAreaDrag(chartDiv, { fill, guide, withValues = false, onArea }) {
    let start = null;

    const areaTo = point => ({
        x0: Math.min(start.x, point.x), x1: Math.max(start.x, point.x),
        y0: Math.min(start.y, point.y), y1: Math.max(start.y, point.y),
    });

    function draw(point) {
        const style = { color: guide, width: GUIDE_WIDTH };
        const edge = dataSegment(point.x, 'bottom', point.x, 'top', style);
        const area = start && areaTo(point);
        getEngine()?.setOverlay(DRAFT_KEY, (frame, scales) => {
            if (!area) return edge(frame, scales);
            const [low, high] = withValues ? [area.y0, area.y1] : frame.yRange.map(log => 10 ** log);
            const [left, right] = [scales.x.toPx(area.x0), scales.x.toPx(area.x1)];
            const shade = { type: 'path', clip: 'xy', fill, d: `M${left},${scales.y.toPx(high)}H${right}V${scales.y.toPx(low)}H${left}Z` };
            return withValues ? [shade] : [shade, ...edge(frame, scales)];
        });
    }

    const clear = () => getEngine()?.setOverlay(DRAFT_KEY, null);

    function onMove(event) {
        const point = pointUnder(event);
        if (point && (start || point.inside)) draw(point);
    }

    function onDown(event) {
        const point = pointUnder(event);
        if (event.button !== 0 || !point?.inside) return;
        event.preventDefault();
        start = point;
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
        chartDiv.removeEventListener('mousemove', onMove);
    }

    function release() {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        start = null;
        clear();
    }

    function onUp(event) {
        const point = pointUnder(event);
        const area = point && areaTo(point);
        release();
        chartDiv.addEventListener('mousemove', onMove);
        if (area && area.x1 > area.x0 && (!withValues || area.y1 > area.y0)) onArea(area);
    }

    chartDiv.addEventListener('mousemove', onMove);
    chartDiv.addEventListener('mousedown', onDown);

    return () => {
        chartDiv.removeEventListener('mousemove', onMove);
        chartDiv.removeEventListener('mousedown', onDown);
        release();
    };
}
