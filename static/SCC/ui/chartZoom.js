
import { LAYOUT } from '../config.js';
import { getChartDiv } from '../util/dom.js';
import { plotBoxInHost } from '../engine/liveChart.js';
import { forceDeactivateCrosshair } from './crosshair.js';
import { icons } from './icons.js';
import { eventBus, EVENTS } from '../eventBus.js';

const SCALE = LAYOUT.PICTURE_ZOOM_SCALE;

const ZOOM_CURSOR = (() => {
    const svgString = icons.magnifyingGlass(28);
    const encoded = encodeURIComponent(svgString.replace(/\s+/g, ' ').trim());
    return `url("data:image/svg+xml,${encoded}") 12 12, zoom-in`;
})();

const state = {
    active: false,
    zoomed: false,
    chartDiv: null,
    chartArea: null,
    fullRect: null,
    areaRect: null,
    overlay: null,
    previewBox: null,
    mouseMoveHandler: null,
    clickHandler: null
};

function originFromEvent(event) {
    const rect = state.fullRect;
    const percentX = ((event.clientX - rect.left) / rect.width) * 100;
    const percentY = ((event.clientY - rect.top) / rect.height) * 100;
    return {
        x: Math.min(100, Math.max(0, percentX)),
        y: Math.min(100, Math.max(0, percentY))
    };
}

function setOrigin(origin) {
    state.chartDiv.style.transformOrigin = `${origin.x}% ${origin.y}%`;
}

function engageZoom(origin) {
    state.zoomed = true;
    setOrigin(origin);
    state.chartDiv.style.transform = `scale(${SCALE})`;
    state.previewBox.style.display = 'none';
}

function updatePreviewBox(origin) {
    const fullRect = state.fullRect;
    const areaRect = state.areaRect;

    // Origin point in page coordinates - where the CSS transform actually pivots.
    const originPageX = fullRect.left + (origin.x / 100) * fullRect.width;
    const originPageY = fullRect.top + (origin.y / 100) * fullRect.height;

    const boxWidth = areaRect.width / SCALE;
    const boxHeight = areaRect.height / SCALE;
    const localLeft = (originPageX - areaRect.left) * (1 - 1 / SCALE);
    const localTop = (originPageY - areaRect.top) * (1 - 1 / SCALE);

    state.previewBox.style.display = 'block';
    state.previewBox.style.left = `${localLeft}px`;
    state.previewBox.style.top = `${localTop}px`;
    state.previewBox.style.width = `${boxWidth}px`;
    state.previewBox.style.height = `${boxHeight}px`;
}

function handleOverlayMouseMove(event) {
    const origin = originFromEvent(event);
    if (state.zoomed) {
        setOrigin(origin);
    } else {
        updatePreviewBox(origin);
    }
}

function handleOverlayClick(event) {
    if (state.zoomed) {
        deactivateZoom();
    } else {
        engageZoom(originFromEvent(event));
    }
}

function activateZoom() {
    if (state.active) return;

    const chartDiv = getChartDiv();
    const chartArea = document.getElementById('chart-area');
    if (!chartDiv || !chartArea) return;

    forceDeactivateCrosshair();

    state.active = true;
    state.zoomed = false;
    state.chartDiv = chartDiv;
    state.chartArea = chartArea;
    chartArea.style.cursor = ZOOM_CURSOR;

    chartArea.classList.add('scroll-locked');
    const fullRect = chartDiv.getBoundingClientRect();
    const box = plotBoxInHost() || { left: 0, top: 0, width: fullRect.width, height: fullRect.height };
    const plotRect = {
        left: fullRect.left + box.left,
        top: fullRect.top + box.top,
        width: box.width,
        height: box.height
    };
    const areaRect = chartArea.getBoundingClientRect();
    state.fullRect = fullRect;
    state.areaRect = areaRect;

    const overlay = document.createElement('div');
    overlay.id = 'zoom-event-overlay';
    overlay.style.cssText = `
        position: absolute;
        left: ${plotRect.left - areaRect.left}px;
        top: ${plotRect.top - areaRect.top}px;
        width: ${plotRect.width}px;
        height: ${plotRect.height}px;
        z-index: 95;
    `;
    chartArea.appendChild(overlay);
    state.overlay = overlay;

    const previewBox = document.createElement('div');
    previewBox.id = 'zoom-preview-box';
    previewBox.style.cssText = `
        position: absolute;
        display: none;
        pointer-events: none;
        z-index: 96;
        border: 1.5px dashed #6b7280;
        box-sizing: border-box;
    `;
    chartArea.appendChild(previewBox);
    state.previewBox = previewBox;

    chartDiv.style.pointerEvents = 'none';

    state.mouseMoveHandler = handleOverlayMouseMove;
    overlay.addEventListener('mousemove', state.mouseMoveHandler);

    state.clickHandler = handleOverlayClick;
    overlay.addEventListener('click', state.clickHandler);

    const btn = document.getElementById('zoom-toggle');
    if (btn) btn.classList.add('active');

    eventBus.emit(EVENTS.ZOOM_ACTIVATED);
}

function deactivateZoom() {
    if (!state.active) return;
    state.active = false;

    const { chartDiv, chartArea, overlay, previewBox, mouseMoveHandler, clickHandler } = state;

    if (chartDiv) {
        chartDiv.style.transform = '';
        chartDiv.style.transformOrigin = '';
        chartDiv.style.pointerEvents = '';
    }

    if (chartArea) {
        chartArea.style.cursor = '';
        chartArea.classList.remove('scroll-locked');
    }

    if (overlay) {
        overlay.removeEventListener('mousemove', mouseMoveHandler);
        overlay.removeEventListener('click', clickHandler);
        overlay.remove();
    }

    if (previewBox) {
        previewBox.remove();
    }

    state.zoomed = false;
    state.chartDiv = null;
    state.chartArea = null;
    state.fullRect = null;
    state.areaRect = null;
    state.overlay = null;
    state.previewBox = null;
    state.mouseMoveHandler = null;
    state.clickHandler = null;

    const btn = document.getElementById('zoom-toggle');
    if (btn) btn.classList.remove('active');

    // crosshair.js re-tests its own availability off this — zoom ending is only
    // one of the reasons the crosshair may be withdrawn.
    eventBus.emit(EVENTS.ZOOM_DEACTIVATED);
}

function toggleZoom() {
    if (state.active) {
        deactivateZoom();
    } else {
        activateZoom();
    }
}

function init() {
    const toggleBtn = document.getElementById('zoom-toggle');
    if (toggleBtn) toggleBtn.addEventListener('click', toggleZoom);
}

export {
    init
};
