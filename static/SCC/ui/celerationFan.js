import { chartState } from '../chartState.js';
import { COLORS } from '../config.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { getChartDiv, peek } from '../util/dom.js';
import { registerHitTest } from '../util/chartPointer.js';
import { getEngine } from '../engine/liveChart.js';
import { isDistributionMode } from '../util/silos.js';
import { showChartTooltip, noteTooltipUse } from './chartTooltip.js';

// Paper-coordinate distance from default position within which the fan snaps back to default
const FAN_SNAP_THRESHOLD = 0.1;
const HIT_AREA = 'fan:hitarea';
const FAN_TOOLTIP = { id: 'fan', markup: 'Drag to move', color: COLORS.BRAND };

/** @returns {boolean} */
export function isFanShown() {
    return chartState.fanVisible && !!getEngine()?.frame?.fanFits && !isDistributionMode(chartState);
}

export function init() {
    eventBus.subscribe(EVENTS.FAN_VISIBILITY_CHANGED, (data) => {
        chartState.fanVisible = data.visible;
    }, true);
    eventBus.subscribe(EVENTS.CHART_POINTER_MOVED, handleFanHover, true);
    eventBus.subscribe(EVENTS.CHART_POINTER_LEFT, () => {
        if (!fanHoverState.isHovered) return;
        fanHoverState.isHovered = false;
        updateFanHighlight(false);
    }, true);
}

let dragState = {
    isDragging: false,
    startX: 0,
    startY: 0,
    fanElements: null  // Cached SVG elements for the fan (lines, rect, annotations)
};

let fanHoverState = {
    isHovered: false
};

/** @param {boolean} isHovered */
function updateFanHighlight(isHovered) {
    getEngine()?.setHover({ fanHover: isHovered });
}

/** @returns {{x: number, y: number}} */
function pixelToPaper(pixelX, pixelY) {
    const engine = getEngine();
    const svg = engine.renderer.svg.getBoundingClientRect();
    const box = engine.plotBox;
    return {
        x: (pixelX - svg.left - box.left) / box.width,
        y: 1 - (pixelY - svg.top - box.top) / box.height
    };
}

/** @returns {boolean} */
function isPointOnFan(clientX, clientY) {
    return !!getEngine()?.hitBox(HIT_AREA, clientX, clientY);
}

function updateFanPosition(dx, dy) {
    const engine = getEngine();
    const { width: plotWidth, height: plotHeight } = engine.plotBox;
    const scale = engine.frame.hs;
    const newOffsetX = chartState.fanOffset.x + dx * plotWidth / scale;
    const newOffsetY = chartState.fanOffset.y + dy * plotHeight / scale;

    if (Math.abs(newOffsetX * scale / plotWidth) < FAN_SNAP_THRESHOLD && Math.abs(newOffsetY * scale / plotHeight) < FAN_SNAP_THRESHOLD) {
        chartState.fanOffset = { x: 0, y: 0 };
    } else {
        chartState.fanOffset = { x: newOffsetX, y: newOffsetY };
    }
    eventBus.emit(EVENTS.FAN_POSITION_CHANGED);
}

function handleMouseDown(e) {
    const chartDiv = getChartDiv();
    if (!chartDiv || !getEngine()?.frame || !isFanShown()) return;

    if (isPointOnFan(e.clientX, e.clientY)) {
        dragState.isDragging = true;
        dragState.startX = e.clientX;
        dragState.startY = e.clientY;

        dragState.fanElements = getEngine().elementsOfGroup('fan');

        chartDiv.style.cursor = 'grabbing';
        showChartTooltip(null);
        updateFanHighlight(false);

        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
    }
}

function handleMouseMove(e) {
    if (dragState.isDragging && dragState.fanElements) {
        const dx = e.clientX - dragState.startX;
        const dy = e.clientY - dragState.startY;
        const transform = `translate(${dx}px, ${dy}px)`;

        dragState.fanElements.forEach(el => {
            el.style.transform = transform;
        });
    }
}

function handleFanHover({ target, dragging }) {
    if (dragging) return;

    if (!getEngine()?.frame || !isFanShown()) return;

    const isOnFan = target === 'fan';

    if (isOnFan !== fanHoverState.isHovered) {
        fanHoverState.isHovered = isOnFan;
        updateFanHighlight(isOnFan);
    }
}

function handleMouseUp(e) {
    if (dragState.isDragging) {
        dragState.isDragging = false;

        const chartDiv = getChartDiv();

        // Clear CSS transforms
        if (dragState.fanElements) {
            dragState.fanElements.forEach(el => {
                el.style.transform = '';
            });
            dragState.fanElements = null;
        }

        if (chartDiv) {
            chartDiv.style.cursor = '';

            const paperStart = pixelToPaper(dragState.startX, dragState.startY);
            const paperEnd = pixelToPaper(e.clientX, e.clientY);
            const dx = paperEnd.x - paperStart.x;
            const dy = paperEnd.y - paperStart.y;

            if (dx !== 0 || dy !== 0) {
                noteTooltipUse('fan');
                updateFanPosition(dx, dy);
            }

            fanHoverState.isHovered = false;
            updateFanHighlight(false);
        }
    }
}

export function peekFan() {
    const engine = getEngine();
    if (!engine?.frame || !isFanShown()) return;

    const rect = engine.boxOf(HIT_AREA);
    let tx = window.innerWidth / 2, ty = window.innerHeight / 2;
    if (rect) {
        tx = rect.left + rect.width / 2;
        ty = rect.top + rect.height / 2;
    }

    const show = () => { updateFanHighlight(true); showChartTooltip({ ...FAN_TOOLTIP, x: tx, y: ty }); };
    const hide = () => { updateFanHighlight(false); showChartTooltip(null); };

    peek(show, hide);
}

export function initFanDrag() {
    const chartDiv = getChartDiv();
    if (!chartDiv) return;

    registerHitTest({
        name: 'fan',
        cursor: 'grab',
        enabled: isFanShown,
        test: (div, clientX, clientY) => isPointOnFan(clientX, clientY),
        tooltip: () => FAN_TOOLTIP
    });

    // Remove existing listeners (in case of re-init)
    chartDiv.removeEventListener('mousedown', handleMouseDown, true);
    document.removeEventListener('mousemove', handleMouseMove);
    document.removeEventListener('mouseup', handleMouseUp);

    chartDiv.addEventListener('mousedown', handleMouseDown, true);
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
}
