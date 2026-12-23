
import { eventBus, EVENTS } from '../eventBus.js';
import { getChartDiv } from './dom.js';
import { getEngine } from '../engine/liveChart.js';

// How far the pointer may travel between down and up and still count as a
// click. Below this, a shaky hand on a plain click would read as a drag.
const DRAG_THRESHOLD_PX = 4;

/** @type {Array<{name: string, test: Function, cursor: ?string, enabled: ?Function, tooltip: ?Function}>} */
const hitTests = [];

// The in-flight gesture: set on pointerdown, cleared on pointerup/cancel.
let down = null;

// Set on pointerup, consumed by the click that follows it.
let gestureWasDrag = false;

let attached = false;

/**
 * @param {Object} opts
 * @param {string} opts.name
 * @param {Function} opts.test
 * @param {?string} [opts.cursor]
 * @param {?Function} [opts.enabled]
 * @param {?Function} [opts.tooltip] (detail) => {id?, markup, color} | null
 */
export function registerHitTest({ name, test, cursor = null, enabled = null, tooltip = null }) {
    const entry = { name, test, cursor, enabled, tooltip };
    const existing = hitTests.findIndex(h => h.name === name);
    if (existing >= 0) hitTests[existing] = entry;
    else hitTests.push(entry);
}

function resolveTarget(chartDiv, e) {
    for (const h of hitTests) {
        if (h.enabled && !h.enabled()) continue;
        const detail = h.test(chartDiv, e.clientX, e.clientY, e);
        if (detail) {
            const targetDetail = detail === true ? null : detail;
            return { target: h.name, targetDetail, cursor: h.cursor, tooltip: h.tooltip?.(targetDetail) || null };
        }
    }
    return { target: 'plot', targetDetail: null, cursor: null, tooltip: null };
}

function dataCoordinates(clientX, clientY) {
    const { frame, scales, renderer } = getEngine();
    const rect = renderer.svg.getBoundingClientRect();
    const x = scales.x.fromPx(clientX - rect.left);
    if (!(x >= frame.xRange[0] && x <= frame.xRange[1])) return null;
    return { x, y: scales.y.fromPx(clientY - rect.top) };
}

function onPointerDown(e) {
    if (!e.isPrimary) return;
    down = { x: e.clientX, y: e.clientY };
}

function onPointerMove(e) {
    if (!e.isPrimary) return;
    const chartDiv = getChartDiv();
    if (!chartDiv || !getEngine()?.frame) return;

    const dragging = down !== null;
    const hit = resolveTarget(chartDiv, e);

    if (!dragging) chartDiv.style.cursor = hit.cursor || '';

    eventBus.emit(EVENTS.CHART_POINTER_MOVED, {
        target: hit.target,
        targetDetail: hit.targetDetail,
        tooltip: hit.tooltip,
        clientX: e.clientX,
        clientY: e.clientY,
        dragging
    });
}

function onPointerUp(e) {
    if (!e.isPrimary) return;
    gestureWasDrag = down !== null && (
        Math.abs(e.clientX - down.x) > DRAG_THRESHOLD_PX ||
        Math.abs(e.clientY - down.y) > DRAG_THRESHOLD_PX
    );
    down = null;
}

function onPointerCancel(e) {
    if (!e.isPrimary) return;
    down = null;
    gestureWasDrag = false;
}

function onClick(e) {
    const chartDiv = getChartDiv();
    if (!chartDiv || !getEngine()?.frame) return;

    // Consume it: one pointerup answers for exactly one click.
    const fromDrag = gestureWasDrag;
    gestureWasDrag = false;

    const hit = resolveTarget(chartDiv, e);
    const coords = dataCoordinates(e.clientX, e.clientY);

    eventBus.emit(EVENTS.CHART_CLICKED, {
        x: coords ? coords.x : null,
        y: coords ? coords.y : null,
        fromDrag,
        target: hit.target,
        targetDetail: hit.targetDetail,
        clientX: e.clientX,
        clientY: e.clientY
    });
}

function onMouseLeave() {
    const chartDiv = getChartDiv();
    if (chartDiv) chartDiv.style.cursor = '';
    eventBus.emit(EVENTS.CHART_POINTER_LEFT, {});
}

export function initChartPointer() {
    if (attached) return;
    const chartDiv = getChartDiv();
    if (!chartDiv) return;

    chartDiv.addEventListener('pointerdown', onPointerDown, true);
    chartDiv.addEventListener('pointermove', onPointerMove, true);
    chartDiv.addEventListener('click', onClick, true);
    chartDiv.addEventListener('mouseleave', onMouseLeave);

    document.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('pointercancel', onPointerCancel, true);

    attached = true;
}
