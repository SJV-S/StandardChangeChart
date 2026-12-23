
import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { icons } from './icons.js';
import { getChartDiv, escapeHtml } from '../util/dom.js';
import { getEngine } from '../engine/liveChart.js';
import { SILO_LABEL_LAYER_ID as LAYER_ID } from '../engine/overlays.js';
import { registerHitTest } from '../util/chartPointer.js';
import { mayEditOpenChart } from '../util/chartAccess.js';
import { showChartTooltip, noteTooltipUse } from './chartTooltip.js';
import { initSwatchPicker } from './swatchPicker.js';
import { modalCloseButtonMarkup } from './modalHelpers.js';
import { renameSilo } from './siloControls.js';
import {
    COLORS, CREDIT_TEXT_SWATCHES,
    SILO_LABEL_HORIZONTAL, SILO_LABEL_VERTICAL,
    SILO_LABEL_INSET, SILO_LABEL_SNAP_PX,
    SILO_LABEL_MIN_FONT_SIZE, SILO_LABEL_MAX_FONT_SIZE,
    SILO_LABEL_POSITIONS, SILO_LABEL_POSITION_LABELS, SILO_LABEL_POSITION_CUSTOM
} from '../config.js';
import {
    resolveSilos, findSiloRecord, siloFallbackName,
    siloLabelLayout, setSiloLabelLayout
} from '../util/silos.js';

// Modal chrome, matching the credit-line and chart-URL editors this follows.
const MODAL_COLOR = COLORS.BRAND;
const SILO_LABEL_TOOLTIP = { id: 'siloLabel', markup: 'Click to modify silo name', color: MODAL_COLOR };
const DIALOG_ID = 'silo-label-edit-dialog';

const MAX_LABEL_LINE_LENGTH = 100;

/** @returns {{left: number, top: number, width: number, height: number, xMin: number, xScale: number}|null} */
function plotGeometry() {
    const engine = getEngine();
    if (!engine?.frame) return null;
    const { left, top, width, height } = engine.plotBox;
    const [xMin, xMax] = engine.frame.xRange;
    return { left, top, width, height, xMin, xScale: width / (xMax - xMin) };
}

/**
 * @param {Object} silo
 * @param {Object} geo
 * @returns {{left: number, width: number, height: number}}
 */
function siloBox(silo, geo) {
    const left = (silo.startX - geo.xMin) * geo.xScale;
    const right = (silo.endX - geo.xMin) * geo.xScale;
    return { left, width: right - left, height: geo.height };
}

/**
 * @param {HTMLElement} el
 * @param {string} orientation
 * @returns {{w: number, h: number}}
 */
function screenExtent(el, orientation) {
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    return orientation === SILO_LABEL_VERTICAL ? { w: h, h: w } : { w, h };
}

/**
 * @param {{left: number, width: number, height: number}} box
 * @param {{w: number, h: number}} extent
 * @returns {Object<string, {x: number, y: number}>}
 */
function anchorPoints(box, extent) {
    const x = {
        left: box.left + SILO_LABEL_INSET + extent.w / 2,
        right: box.left + box.width - SILO_LABEL_INSET - extent.w / 2
    };
    const y = {
        top: SILO_LABEL_INSET + extent.h / 2,
        center: box.height / 2,
        bottom: box.height - SILO_LABEL_INSET - extent.h / 2
    };
    return {
        'top-left':      { x: x.left,  y: y.top },
        'top-right':     { x: x.right, y: y.top },
        'center-left':   { x: x.left,  y: y.center },
        'center-right':  { x: x.right, y: y.center },
        'bottom-left':   { x: x.left,  y: y.bottom },
        'bottom-right':  { x: x.right, y: y.bottom }
    };
}

/**
 * @param {HTMLElement} el
 * @param {number} centerX
 * @param {number} centerY
 */
function placeAtCenter(el, centerX, centerY) {
    el.style.left = (centerX - el.offsetWidth / 2) + 'px';
    el.style.top  = (centerY - el.offsetHeight / 2) + 'px';
}

/**
 * @param {{left: number, width: number, height: number}} box
 * @param {{w: number, h: number}} extent
 * @param {number} centerX
 * @param {number} centerY
 * @returns {{x: number, y: number}}
 */
function clampCenterToSilo(box, extent, centerX, centerY) {
    const minX = box.left + extent.w / 2;
    const maxX = box.left + box.width - extent.w / 2;
    const minY = extent.h / 2;
    const maxY = box.height - extent.h / 2;
    return {
        x: minX > maxX ? box.left + box.width / 2 : Math.min(Math.max(centerX, minX), maxX),
        y: minY > maxY ? box.height / 2 : Math.min(Math.max(centerY, minY), maxY)
    };
}

/**
 * @param {Object<string, {x: number, y: number}>} points
 * @param {number} centerX
 * @param {number} centerY
 * @returns {string|null}
 */
function nearestAnchor(points, centerX, centerY) {
    let snapped = null;
    let bestDistance = SILO_LABEL_SNAP_PX;
    for (const [name, point] of Object.entries(points)) {
        const distance = Math.hypot(centerX - point.x, centerY - point.y);
        if (distance <= bestDistance) {
            bestDistance = distance;
            snapped = name;
        }
    }
    return snapped;
}

/**
 * @param {number} siloId
 * @param {HTMLElement} el
 * @returns {{box: Object, extent: Object, anchors: Object}|null}
 */
function dragBounds(siloId, el) {
    const geo = plotGeometry();
    const silo = resolveSilos(chartState).find(s => s && s.id === siloId);
    if (!geo || !silo) return null;

    const box = siloBox(silo, geo);
    const extent = screenExtent(el, siloLabelLayout(chartState, siloId).orientation);
    return { geo, box, extent, anchors: anchorPoints(box, extent) };
}

function renderSiloLabels() {
    getEngine()?.redrawOverlays();
}

/** @param {number} siloId */
function openSiloLabelDialog(siloId) {
    document.getElementById(DIALOG_ID)?.remove();

    const record = findSiloRecord(chartState, siloId);
    if (!record) return;

    const layout = siloLabelLayout(chartState, siloId);
    // Held locally so Cancel really cancels; only Save reaches the record.
    let orientation = layout.orientation;

    const name = typeof record.label === 'string' ? record.label : '';
    // What the caption would say with the field left empty — asked for by name
    const fallback = siloFallbackName(siloId);

    const positionOptions = [
        ...SILO_LABEL_POSITIONS.map(id =>
            `<option value="${id}"${!layout.custom && layout.position === id ? ' selected' : ''}>` +
            `${escapeHtml(SILO_LABEL_POSITION_LABELS[id])}</option>`),
        layout.custom
            ? `<option value="${SILO_LABEL_POSITION_CUSTOM}" selected>Custom (dragged)</option>`
            : ''
    ].join('');

    const overlay = document.createElement('div');
    overlay.id = DIALOG_ID;
    overlay.className = 'fixed inset-0 bg-black/50 flex justify-center items-center z-[10000]';

    overlay.innerHTML = `
        <div class="modal-shell w-[98%] max-w-[600px]">
            <div class="modal-header">
                <h3 class="modal-title">Edit Silo Name</h3>
                ${modalCloseButtonMarkup('silo-label-close')}
            </div>
            <textarea id="silo-label-input" rows="3"
                      class="field w-full font-mono resize-y"
                      placeholder="${escapeHtml(fallback)}">${escapeHtml(name)}</textarea>
            <div class="flex items-center gap-4 mt-4 flex-wrap">
                <div class="flex items-center gap-2">
                    <label for="silo-label-color" class="text-xs text-gray-700">Text colour</label>
                    <input type="color" id="silo-label-color"
                           class="w-10 h-10 border border-gray-400 rounded-md cursor-pointer"
                           value="${escapeHtml(layout.color)}">
                </div>
                <div class="flex items-center gap-2">
                    <label for="silo-label-size" class="text-xs text-gray-700">Size</label>
                    <input type="number" id="silo-label-size"
                           class="field w-16"
                           min="${SILO_LABEL_MIN_FONT_SIZE}" max="${SILO_LABEL_MAX_FONT_SIZE}" step="1"
                           value="${escapeHtml(layout.fontSize)}">
                </div>
                <div class="flex items-center gap-2">
                    <label for="silo-label-position" class="text-xs text-gray-700">Position</label>
                    <select id="silo-label-position"
                            class="select">
                        ${positionOptions}
                    </select>
                </div>
                <div class="flex items-center gap-2">
                    <button id="silo-label-orientation" type="button"
                            class="btn btn-secondary">
                    </button>
                    <span id="silo-label-orientation-status" class="text-xs font-semibold text-gray-600"></span>
                </div>
            </div>
            <div class="modal-footer">
                <button id="silo-label-cancel" class="btn btn-secondary">Cancel</button>
                <button id="silo-label-save" class="btn btn-primary">Save</button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);

    const colorInput = initSwatchPicker(document.getElementById('silo-label-color'), {
        swatches: CREDIT_TEXT_SWATCHES,
        allowNone: false,
        container: overlay
    });

    const orientationBtn = document.getElementById('silo-label-orientation');
    const orientationStatus = document.getElementById('silo-label-orientation-status');
    orientationBtn.innerHTML = `${icons.rotateLabel(14)}<span>Rotate label</span>`;
    const paintOrientation = () => {
        orientationStatus.textContent =
            orientation === SILO_LABEL_VERTICAL ? 'Vertical ▲' : 'Horizontal ▶';
    };
    paintOrientation();
    orientationBtn.addEventListener('click', () => {
        orientation = orientation === SILO_LABEL_VERTICAL ? SILO_LABEL_HORIZONTAL : SILO_LABEL_VERTICAL;
        paintOrientation();
    });

    const input = document.getElementById('silo-label-input');
    input.focus();
    input.select();

    const handleSave = () => {
        // Capped a line at a time, so however many lines the caption has, each
        // gets the full allowance and no line break is ever refused.
        const newName = input.value
            .split('\n')
            .map(line => line.slice(0, MAX_LABEL_LINE_LENGTH))
            .join('\n');
        // A cleared number field reads as 0, which would clamp to the smallest
        const typedSize = document.getElementById('silo-label-size').value.trim();
        const fontSize = typedSize === '' ? layout.fontSize : typedSize;
        const color = colorInput.value;
        const position = document.getElementById('silo-label-position').value;
        const renamed = newName.trim() !== name.trim();
        overlay.remove();

        setTimeout(() => {
            // change while the dialog was open can have retired this silo.
            if (!findSiloRecord(chartState, siloId)) return;

            setSiloLabelLayout(chartState, siloId, { orientation, position, fontSize, color });

            if (renamed) {
                renameSilo(siloId, newName);
            } else {
                eventBus.emit(EVENTS.SILO_LABEL_LAYOUT_CHANGED, { siloId });
            }
            renderSiloLabels();
        }, 0);
    };

    const handleCancel = () => overlay.remove();

    document.getElementById('silo-label-save').addEventListener('click', handleSave);
    document.getElementById('silo-label-cancel').addEventListener('click', handleCancel);
    document.getElementById('silo-label-close').addEventListener('click', handleCancel);
    overlay.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') handleCancel();
    });
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) handleCancel();
    });
}

/**
 * @param {HTMLElement} el
 * @param {number} siloId
 * @param {{box: Object, extent: Object, anchors: Object}} bounds
 */
function saveLabelPosition(el, siloId, bounds) {
    const centerX = el.offsetLeft + el.offsetWidth / 2;
    const centerY = el.offsetTop + el.offsetHeight / 2;

    const snapped = nearestAnchor(bounds.anchors, centerX, centerY);

    if (snapped) {
        setSiloLabelLayout(chartState, siloId, { position: snapped });
    } else {
        const { box } = bounds;
        setSiloLabelLayout(chartState, siloId, {
            custom: {
                xFrac: Math.min(Math.max((centerX - box.left) / box.width, 0), 1),
                yFrac: Math.min(Math.max(centerY / box.height, 0), 1)
            }
        });
    }

    eventBus.emit(EVENTS.SILO_LABEL_LAYOUT_CHANGED, { siloId });
    renderSiloLabels();
}

/**
 * @param {{left: number, width: number, height: number}} box
 * @param {{width: number, height: number}} geo
 * @returns {HTMLElement|null}
 */
function showAnchorTargets(box, geo) {
    const layer = document.getElementById(LAYER_ID);
    if (!layer) return null;

    const marks = document.createElement('div');
    marks.className = 'anchor-marks';
    layer.appendChild(marks);

    for (const name of SILO_LABEL_POSITIONS) {
        const dot = document.createElement('div');
        dot.className = 'anchor-mark';
        dot.dataset.anchor = name;
        dot.textContent = SILO_LABEL_POSITION_LABELS[name];
        marks.appendChild(dot);

        const w = dot.offsetWidth;
        const h = dot.offsetHeight;
        const [vertical, horizontal] = name.split('-');

        const wanted = {
            left: horizontal === 'left'
                ? box.left + SILO_LABEL_INSET
                : box.left + box.width - SILO_LABEL_INSET - w,
            top: vertical === 'top' ? SILO_LABEL_INSET
               : vertical === 'bottom' ? box.height - SILO_LABEL_INSET - h
               : box.height / 2 - h / 2
        };

        const siloMin = Math.max(box.left, 0);
        const siloMax = Math.min(box.left + box.width, geo.width) - w;
        dot.style.left = (siloMax >= siloMin
            ? Math.min(Math.max(wanted.left, siloMin), siloMax)
            : Math.min(Math.max(wanted.left, 0), Math.max(geo.width - w, 0))) + 'px';
        dot.style.top =
            Math.min(Math.max(wanted.top, 0), Math.max(geo.height - h, 0)) + 'px';
    }

    return marks;
}

/**
 * @param {HTMLElement|null} marks
 * @param {string|null} name
 */
function highlightAnchorTarget(marks, name) {
    if (!marks) return;
    for (const dot of marks.children) {
        dot.classList.toggle('active', dot.dataset.anchor === name);
    }
}

/**
 * @param {HTMLElement} layer
 * @returns {HTMLElement}
 */
function ensureGrip(layer) {
    let grip = layer.querySelector('.silo-label-grip');
    if (!grip) {
        grip = document.createElement('div');
        grip.className = 'silo-label-grip';
        grip.innerHTML =
            `Click here to drag.<span class="silo-label-drag-icon">${icons.handRegular()}</span>`;
        layer.appendChild(grip);
    }
    return grip;
}

/** @param {HTMLElement} el */
function showGripFor(el) {
    const layer = document.getElementById(LAYER_ID);
    const geo = plotGeometry();
    if (!layer || !geo) return;

    const grip = ensureGrip(layer);
    grip.dataset.siloId = el.dataset.siloId;
    grip.style.display = 'flex';

    // The label's on-screen box, which is not its element box once it is turned.
    const extent = screenExtent(el, siloLabelLayout(chartState, Number(el.dataset.siloId)).orientation);
    const centerX = el.offsetLeft + el.offsetWidth / 2;
    const centerY = el.offsetTop + el.offsetHeight / 2;

    // Flush against the label, not offset from it: a gap the pointer has to
    // cross would read as leaving the label and take the grip away mid-reach.
    let top = centerY + extent.h / 2;
    const flipped = top + grip.offsetHeight > geo.height;
    if (flipped) top = centerY - extent.h / 2 - grip.offsetHeight;
    top = Math.min(Math.max(top, 0), Math.max(geo.height - grip.offsetHeight, 0));

    const left = Math.min(
        Math.max(centerX - grip.offsetWidth / 2, 0),
        Math.max(geo.width - grip.offsetWidth, 0)
    );

    grip.style.left = left + 'px';
    grip.style.top = top + 'px';

    // Keeps the label's own highlight lit while the pointer is on the grip,
    for (const other of layer.querySelectorAll('.silo-label.hovered')) {
        if (other !== el) other.classList.remove('hovered');
    }
    el.classList.add('hovered');
}

function hideGrip() {
    const layer = document.getElementById(LAYER_ID);
    if (!layer) return;
    const grip = layer.querySelector('.silo-label-grip');
    if (grip) grip.style.display = 'none';
    for (const el of layer.querySelectorAll('.silo-label.hovered')) {
        el.classList.remove('hovered');
    }
}

function initInteraction() {
    const chartDiv = getChartDiv();
    if (!chartDiv) return;

    registerHitTest({
        name: 'siloLabel',
        enabled: mayEditOpenChart,
        test: (div, clientX, clientY, e) =>
            e.target?.closest?.('.silo-label') ? { grip: false }
                : e.target?.closest?.('.silo-label-grip') ? { grip: true } : false,
        tooltip: ({ grip }) => grip ? null : SILO_LABEL_TOOLTIP
    });

    chartDiv.addEventListener('click', (e) => {
        const el = e.target.closest?.('.silo-label');
        if (!el && !e.target.closest?.('.silo-label-grip')) return;
        e.stopImmediatePropagation();
        if (!el || !mayEditOpenChart()) return;
        noteTooltipUse('siloLabel');
        openSiloLabelDialog(Number(el.dataset.siloId));
    });

    let drag = null;

    const clearDragChrome = () => {
        drag?.marks?.remove();
        drag?.el.classList.remove('dragging');
        hideGrip();
    };

    chartDiv.addEventListener('pointerdown', (e) => {
        const grip = e.target.closest?.('.silo-label-grip');
        if (!grip) return;

        const siloId = Number(grip.dataset.siloId);
        const el = document.getElementById(LAYER_ID)
            ?.querySelector(`.silo-label[data-silo-id="${siloId}"]`);
        if (!el) return;

        const bounds = dragBounds(siloId, el);
        if (!bounds) return;

        e.stopPropagation();
        e.preventDefault();
        // Capture on the GRIP, which is what the pointer is on — capturing on
        // the label would leave the grip's own hover state stuck.
        grip.setPointerCapture(e.pointerId);
        showChartTooltip(null);
        el.classList.add('dragging');
        drag = {
            el,
            siloId,
            bounds,
            startX: e.clientX,
            startY: e.clientY,
            startLeft: el.offsetLeft,
            startTop: el.offsetTop,
            marks: showAnchorTargets(bounds.box, bounds.geo)
        };
    });

    chartDiv.addEventListener('pointermove', (e) => {
        if (!drag) {
            const over = e.target.closest?.('.silo-label');
            if (over) showGripFor(over);
            else if (!e.target.closest?.('.silo-label-grip')) hideGrip();
            return;
        }

        e.stopPropagation();

        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;

        const centre = clampCenterToSilo(
            drag.bounds.box,
            drag.bounds.extent,
            drag.startLeft + dx + drag.el.offsetWidth / 2,
            drag.startTop + dy + drag.el.offsetHeight / 2
        );
        placeAtCenter(drag.el, centre.x, centre.y);
        highlightAnchorTarget(drag.marks, nearestAnchor(drag.bounds.anchors, centre.x, centre.y));
        showGripFor(drag.el);
    });

    chartDiv.addEventListener('pointerup', () => {
        if (!drag) return;
        const { el, siloId, bounds } = drag;
        clearDragChrome();
        drag = null;
        saveLabelPosition(el, siloId, bounds);
    });

    chartDiv.addEventListener('pointercancel', () => {
        if (!drag) return;
        clearDragChrome();
        drag = null;
        renderSiloLabels();
    });

    chartDiv.addEventListener('mouseleave', () => {
        if (!drag) hideGrip();
    });
}

let highlightedSilo = null;

/** @param {number|null} siloId */
function highlightSiloLabel(siloId) {
    highlightedSilo = siloId;
    const layer = document.getElementById(LAYER_ID);
    if (!layer) return;
    for (const el of layer.querySelectorAll('.silo-label.targeted')) {
        el.classList.remove('targeted');
    }
    if (siloId === null || siloId === undefined) return;
    layer.querySelector(`.silo-label[data-silo-id="${siloId}"]`)?.classList.add('targeted');
}

function init() {
    initInteraction();

    eventBus.subscribe(EVENTS.CHART_TYPE_CHANGED, renderSiloLabels);
    eventBus.subscribe(EVENTS.CHART_RENDERED, (payload) => {
        if (payload?.siloLabels) highlightSiloLabel(highlightedSilo);
    }, true);
    eventBus.subscribe(EVENTS.SILO_LABEL_HIGHLIGHT, (data) => highlightSiloLabel(data?.siloId ?? null), true);
}

export {
    init
};
