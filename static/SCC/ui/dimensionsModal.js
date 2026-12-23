import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { CHART_TYPE_CONFIG, LAYOUT, WINDOW_UNITS, Y_DECADES, defaultYDecades } from '../config.js';
import { measureDefaultContainerHeight } from '../util/dom.js';
import { setupModalClose, createModalCloseButton } from './modalHelpers.js';
import { getEngine } from '../engine/liveChart.js';
import { icons } from './icons.js';
import { attachTooltip } from './initIcons.js';

export const Y_LIMIT = [Y_DECADES.MINUTE[0], Y_DECADES.COUNT[1]];
const MIN_CONTAINER_HEIGHT = 600;
const MAX_CHART_SPACE = { width: LAYOUT.MAX_CHART_SIZE_PX, height: LAYOUT.MAX_CHART_SIZE_PX };
const HEIGHT_STEP = 30;
const STAGE_MAX_VIEWPORT_SHARE = { width: 0.8, height: 0.65 };
const LABEL_CLASSES = 'absolute flex items-center gap-1.5 px-2 py-0.5 text-sm font-semibold text-gray-700 whitespace-nowrap bg-white rounded border border-brand shadow-sm hover:bg-gray-100';
const Y_LABEL_CLASSES = `${LABEL_CLASSES} cursor-ns-resize -translate-x-full -translate-y-1/2`;
const LABEL_GAP = 6;
const READOUT_GAP = 16;
const READOUT_EDGE_MARGIN = 8;
const READOUT_HANDLES = {
    top: { label: 'top', name: 'Y max' },
    bottom: { label: 'bottom', name: 'Y min' },
    right: { label: 'right', name: 'X max' },
    size: { label: 'corner', name: 'Resize' },
};
const ARROW_DEGREES = { up: 0, upRight: 45, right: 90, down: 180, downLeft: 225, left: 270 };
const ARROW_SIZE = '1.25rem';
const ARROW_HALF_SIZE = '0.625rem';
const ARROW_ENABLED_CLASS = 'text-brand';
const ARROW_DISABLED_CLASS = 'text-gray-300';
const CSS_PX_PER_INCH = 96;
const SIZE_UNITS = {
    px: { perPx: 1, decimals: 0 },
    cm: { perPx: 2.54 / CSS_PX_PER_INCH, decimals: 2 },
    in: { perPx: 1 / CSS_PX_PER_INCH, decimals: 2 },
};
const UNIT_BTN_CLASSES = 'px-2 py-0.5 rounded-md transition-colors';
const UNIT_BTN_ACTIVE_CLASSES = ['bg-white', 'text-gray-700', 'font-semibold', 'shadow-sm'];
const UNIT_BTN_IDLE_CLASSES = ['text-gray-600', 'hover:text-gray-700'];
const HEIGHT_INPUT_CLASSES = 'field w-24 text-center';
const HEIGHT_SEARCH_TOLERANCE_PX = 1e-6;
const HELP_TEXT = 'Y max and Y min move the top and bottom of the scale, one ×10 cycle at a time.\n\n'
    + 'X max sets how many dates the chart shows.\n\n'
    + 'Resize (corner) changes the chart\'s height. The width is calculated from the height and the number of dates shown, so the chart keeps its proportions.\n\n'
    + 'For precise control of the chart\'s size, click in the middle of the chart and type the height.\n\n'
    + 'The chart can be larger than the screen. You then scroll to see the rest. Fit to screen sets the largest height at which everything shows at once.\n\n'
    + 'Nothing changes until you press Apply.';

let overlay = null;
let stage = null;
let frameEl = null;
let marginEl = null;
let plotEl = null;
let plotCaption = null;
let edgeZones = null;
let labels = null;
let readouts = null;
let unitButtons = null;
let sizeCenter = null;
let scrollNote = null;
let sizeUnit = /-(US|LR|MM)$/i.test(navigator.language) ? 'in' : 'cm';

let draft = null;
let frameSize = null;
let stageBox = null;
let ratio = 1;
let drag = null;

function createModal() {
    overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 bg-black/50 z-[9999] flex items-center justify-center';
    overlay.style.display = 'none';

    const content = document.createElement('div');
    content.className = 'modal-shell w-auto max-w-[95vw] max-h-none overflow-visible';

    const header = document.createElement('div');
    header.className = 'modal-header';

    const title = document.createElement('h3');
    title.className = 'modal-title flex items-center gap-1.5';
    title.textContent = 'Drag the buttons to change dimensions';

    const help = document.createElement('span');
    help.className = 'inline-flex cursor-help text-gray-400 hover:text-gray-500';
    help.innerHTML = icons.helpCircle();
    attachTooltip(help, () => HELP_TEXT);
    title.appendChild(help);

    const fitBtn = document.createElement('button');
    fitBtn.type = 'button';
    fitBtn.className = 'btn btn-quiet';
    fitBtn.textContent = 'Fit to screen';
    fitBtn.addEventListener('click', fitDraft);

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn btn-quiet modal-footer-start';
    resetBtn.textContent = 'Reset to defaults';
    resetBtn.addEventListener('click', resetDraft);

    const unitToggle = document.createElement('div');
    unitToggle.className = 'flex gap-1 p-1 rounded-lg bg-gray-100 text-sm';
    unitButtons = {};
    for (const unit of Object.keys(SIZE_UNITS)) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = UNIT_BTN_CLASSES;
        btn.textContent = unit;
        btn.addEventListener('click', () => {
            sizeUnit = unit;
            renderUnitToggle();
            render();
        });
        unitButtons[unit] = btn;
        unitToggle.appendChild(btn);
    }

    const unitCaption = document.createElement('span');
    unitCaption.className = 'text-xs font-semibold text-gray-500';
    unitCaption.textContent = 'Show size in';

    const unitGroup = document.createElement('div');
    unitGroup.className = 'flex flex-col items-center gap-0.5';
    unitGroup.append(unitCaption, unitToggle);

    const controls = document.createElement('div');
    controls.className = 'flex items-start gap-4';
    controls.append(unitGroup, createModalCloseButton(hideModal));

    header.append(title, controls);

    stage = document.createElement('div');
    stage.className = 'relative select-none';

    frameEl = document.createElement('div');
    frameEl.className = 'absolute border-2 border-gray-400 rounded-sm pointer-events-none';

    const frameCaption = document.createElement('span');
    frameCaption.className = 'absolute left-1/2 top-0 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap px-1 text-xs font-semibold text-gray-500 bg-white';
    frameCaption.textContent = 'Screen dimensions';
    frameEl.appendChild(frameCaption);

    marginEl = document.createElement('div');
    marginEl.className = 'absolute bg-gray-200 pointer-events-none';

    const marginCaption = document.createElement('span');
    marginCaption.className = 'absolute top-0.5 left-1 text-xs font-semibold text-gray-500 whitespace-nowrap';
    marginCaption.textContent = 'Margins';
    marginEl.appendChild(marginCaption);

    plotEl = document.createElement('div');
    plotEl.className = 'absolute bg-white border border-gray-600 pointer-events-none';

    plotCaption = document.createElement('span');
    plotCaption.className = 'absolute left-1/2 top-0 -translate-x-1/2 -translate-y-1/2 px-1 text-xs font-semibold text-gray-600 bg-white whitespace-nowrap';
    plotCaption.textContent = 'Chart dimensions';
    readouts = {
        top: createReadout('top-2 left-2'),
        bottom: createReadout('bottom-2 left-2'),
        right: createReadout('bottom-2 right-2'),
        size: document.createElement('span'),
    };
    readouts.size.className = 'text-sm font-semibold text-gray-700 whitespace-nowrap';
    sizeCenter = createSizeCenter(readouts.size);
    plotEl.append(plotCaption, readouts.top, readouts.bottom, readouts.right, sizeCenter);

    edgeZones = {
        top: createHandle('top', 'absolute h-3 -translate-y-1/2 cursor-ns-resize'),
        bottom: createHandle('bottom', 'absolute h-3 -translate-y-1/2 cursor-ns-resize'),
        right: createHandle('right', 'absolute w-3 -translate-x-1/2 cursor-ew-resize'),
    };

    labels = {
        top: createHandle('top', Y_LABEL_CLASSES),
        bottom: createHandle('bottom', Y_LABEL_CLASSES),
        right: createHandle('right', `${LABEL_CLASSES} cursor-ew-resize -translate-x-1/2`),
        corner: createHandle('corner', `${LABEL_CLASSES} cursor-nesw-resize -translate-y-full`),
    };

    stage.append(marginEl, plotEl, frameEl, ...Object.values(edgeZones), ...Object.values(labels));

    scrollNote = document.createElement('p');
    scrollNote.className = 'mt-6 text-center text-sm font-semibold text-gray-700';
    scrollNote.textContent = 'Larger than your screen: you will scroll to see the rest.';

    const buttons = document.createElement('div');
    buttons.className = 'modal-footer';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-secondary';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', hideModal);

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'btn btn-primary';
    applyBtn.textContent = 'Apply';
    applyBtn.addEventListener('click', applyDraft);

    buttons.append(fitBtn, resetBtn, cancelBtn, applyBtn);
    content.append(header, stage, scrollNote, buttons);
    overlay.appendChild(content);

    stage.addEventListener('pointerdown', startDrag);
    stage.addEventListener('pointermove', moveDrag);
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    setupModalClose(overlay, hideModal);
    document.body.appendChild(overlay);
}

/**
 * @param {string} edge
 * @param {string} classes
 * @returns {HTMLElement}
 */
function createHandle(edge, classes) {
    const handle = document.createElement('div');
    handle.dataset.edge = edge;
    handle.className = classes;
    return handle;
}

/**
 * @param {HTMLElement} sizeText
 * @returns {HTMLElement}
 */
function createSizeCenter(sizeText) {
    const center = document.createElement('div');
    center.className = 'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-1 pointer-events-auto';

    const typeBtn = document.createElement('button');
    typeBtn.type = 'button';
    typeBtn.className = 'text-xs font-semibold text-brand underline hover:text-gray-700';
    typeBtn.textContent = 'Click to type exact height';

    const editor = document.createElement('label');
    editor.className = 'items-center gap-1.5 text-sm font-semibold text-gray-700 hidden';
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.className = HEIGHT_INPUT_CLASSES;
    const unit = document.createElement('span');
    unit.className = 'text-gray-500';
    editor.append('Height', input, unit);

    const showEditor = (open) => {
        editor.classList.toggle('hidden', !open);
        editor.classList.toggle('flex', open);
        typeBtn.classList.toggle('hidden', open);
        sizeText.classList.toggle('hidden', open);
    };

    typeBtn.addEventListener('click', () => {
        const { perPx, decimals } = SIZE_UNITS[sizeUnit];
        input.value = (predictDimensions(draft).height * perPx).toFixed(decimals);
        unit.textContent = sizeUnit;
        showEditor(true);
        input.focus();
        input.select();
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') input.blur();
    });
    input.addEventListener('blur', () => {
        const value = parseFloat(input.value.replace(',', '.'));
        if (Number.isFinite(value) && value > 0) setHeight(value);
        showEditor(false);
        render();
    });

    center.append(sizeText, editor, typeBtn);
    return center;
}

/** @param {number} value height in the current size unit */
function setHeight(value) {
    const targetPx = value / SIZE_UNITS[sizeUnit].perPx;
    draft.containerHeight = largestHeight(dragLimits(draft).containerHeight, dims => dims.height <= targetPx);
    draft.defaultHeight = false;
}

/**
 * @param {number[]} range container heights to search
 * @param {(dims: {width: number, height: number}) => boolean} fits
 * @returns {number}
 */
function largestHeight([lo, hi], fits) {
    while (hi - lo > HEIGHT_SEARCH_TOLERANCE_PX) {
        const mid = (lo + hi) / 2;
        if (fits(predictDimensions({ ...draft, containerHeight: mid }))) lo = mid;
        else hi = mid;
    }
    return lo;
}

function fitDraft() {
    draft.containerHeight = largestHeight([1, dragLimits(draft).containerHeight[1]], fitsScreen);
    draft.defaultHeight = false;
    render();
}

/** @param {{width: number, height: number}} dims */
function fitsScreen({ width, height }) {
    return width <= frameSize.width && height <= frameSize.height;
}

/**
 * @param {string} positionClasses
 * @returns {HTMLElement}
 */
function createReadout(positionClasses) {
    const readout = document.createElement('span');
    readout.className = `absolute z-10 bg-white ${positionClasses} text-sm font-semibold text-gray-700 whitespace-nowrap`;
    return readout;
}

/**
 * @param {{containerHeight: number, chartWindow: number, yDecades: number[]}} dims
 */
function predictDimensions({ containerHeight, chartWindow, yDecades }) {
    const frame = getEngine().predictFrame({ containerHeight, chartWindow, yDecades });
    return {
        margin: frame.margin,
        pxPerDecade: frame.pxPerDecade,
        paddingLog: frame.paddingLog,
        pxPerUnit: frame.pxPerUnit,
        width: frame.width,
        height: frame.height,
    };
}

/**
 * @param {number} gridHeight
 * @param {number} pxPerDecade
 * @param {number} paddingLog
 * @returns {number}
 */
function decadesThatFit(gridHeight, pxPerDecade, paddingLog) {
    return Math.floor(gridHeight / pxPerDecade + paddingLog);
}

/** @returns {number} */
export function maxYDecadeSpan() {
    const { containerHeight, chartWindow, yDecades } = chartState;
    const { margin, pxPerDecade, paddingLog } = predictDimensions({ containerHeight, chartWindow, yDecades });
    return decadesThatFit(measureFrame().height - margin.t - margin.b, pxPerDecade, paddingLog);
}

/**
 * @param {{containerHeight: number, chartWindow: number, yDecades: number[]}} dims
 * @returns {{yMax: number[], yMin: number[], chartWindow: number[], containerHeight: number[]}}
 */
function dragLimits(dims) {
    const { margin, pxPerDecade, paddingLog, pxPerUnit, width, height } = predictDimensions(dims);
    const config = CHART_TYPE_CONFIG[chartState.chartType] || CHART_TYPE_CONFIG.Daily;
    const maxGridWidth = MAX_CHART_SPACE.width - margin.l - margin.r;
    const maxGridHeight = MAX_CHART_SPACE.height - margin.t - margin.b;
    const maxDecadeSpan = decadesThatFit(maxGridHeight, pxPerDecade, paddingLog);
    const snap = config.snapTo || 14;
    const fitWindow = Math.floor(maxGridWidth / pxPerUnit / snap) * snap;
    const maxFactor = Math.min(
        maxGridWidth / (width - margin.l - margin.r),
        maxGridHeight / (height - margin.t - margin.b),
    );
    const [min, max] = dims.yDecades;
    return {
        yMax: [min + 1, Math.min(Y_LIMIT[1], min + maxDecadeSpan)],
        yMin: [Math.max(Y_LIMIT[0], max - maxDecadeSpan), max - 1],
        chartWindow: [config.minXmax || snap, Math.min(chartState.chartCapacity, fitWindow)],
        containerHeight: [Math.min(MIN_CONTAINER_HEIGHT, frameSize.height, dims.containerHeight), Math.floor(dims.containerHeight * maxFactor)],
    };
}

/**
 * @param {number} value
 * @param {number[]} range
 */
function clamp(value, [lo, hi]) {
    return Math.max(lo, Math.min(hi, value));
}

/** @returns {Record<string, Record<string, boolean>>} */
function allowedDirections() {
    const limits = dragLimits(draft);
    const [min, max] = draft.yDecades;
    return {
        top: { up: max < limits.yMax[1], down: max > limits.yMax[0] },
        bottom: { up: min < limits.yMin[1], down: min > limits.yMin[0] },
        right: { left: draft.chartWindow > limits.chartWindow[0], right: draft.chartWindow < limits.chartWindow[1] },
        corner: {
            downLeft: draft.containerHeight > limits.containerHeight[0],
            upRight: draft.containerHeight < limits.containerHeight[1] - 1,
        },
    };
}

function measureFrame() {
    const rect = document.getElementById('chart-area').getBoundingClientRect();
    return {
        width: Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0),
        height: Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0),
    };
}

function sizeStage() {
    const share = Math.min(
        (window.innerWidth * STAGE_MAX_VIEWPORT_SHARE.width) / frameSize.width,
        (window.innerHeight * STAGE_MAX_VIEWPORT_SHARE.height) / frameSize.height,
    );
    stageBox = { width: frameSize.width * share, height: frameSize.height * share };
    stage.style.width = `${stageBox.width}px`;
    stage.style.height = `${stageBox.height}px`;
}

/** @param {{width: number, height: number}} dims */
function fitStage(dims) {
    const content = {
        width: Math.max(frameSize.width, dims.width),
        height: Math.max(frameSize.height, dims.height),
    };
    ratio = Math.min(stageBox.width / content.width, stageBox.height / content.height);
    place(frameEl, {
        left: (stageBox.width - frameSize.width * ratio) / 2,
        top: (stageBox.height - frameSize.height * ratio) / 2,
        width: frameSize.width * ratio,
        height: frameSize.height * ratio,
    });
}

/** @param {number} exponent */
function formatDecade(exponent) {
    return (10 ** exponent).toLocaleString('en-US', { maximumFractionDigits: 3 });
}

/** @param {number} width @param {number} height */
function formatSize(width, height) {
    const { perPx, decimals } = SIZE_UNITS[sizeUnit];
    const format = (px) => (px * perPx).toFixed(decimals);
    return `Width ${format(width)} × Height ${format(height)} ${sizeUnit}`;
}

function renderUnitToggle() {
    for (const [unit, btn] of Object.entries(unitButtons)) {
        const active = unit === sizeUnit;
        for (const cls of UNIT_BTN_ACTIVE_CLASSES) btn.classList.toggle(cls, active);
        for (const cls of UNIT_BTN_IDLE_CLASSES) btn.classList.toggle(cls, !active);
    }
}

function formatWindow() {
    const name = (WINDOW_UNITS[chartState.chartType]?.name || 'Day').toLowerCase();
    return `${draft.chartWindow} ${name}${draft.chartWindow === 1 ? '' : 's'}`;
}

/**
 * @param {HTMLElement} el
 * @param {{left: number, top: number, width?: number, height?: number}} rect
 */
function place(el, { left, top, width, height }) {
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    if (width !== undefined) el.style.width = `${width}px`;
    if (height !== undefined) el.style.height = `${height}px`;
}

/**
 * @param {HTMLElement} el
 * @param {Record<string, boolean>} directions
 * @param {string} text
 */
function setLabel(el, directions, text) {
    const vertical = 'up' in directions;
    const arrows = document.createElement('span');
    arrows.className = vertical ? 'flex flex-col' : 'flex items-center';
    for (const [direction, allowed] of Object.entries(directions)) {
        const arrow = document.createElement('span');
        arrow.className = `block ${allowed ? ARROW_ENABLED_CLASS : ARROW_DISABLED_CLASS}`;
        arrow.innerHTML = vertical
            ? icons.halfArrow(ARROW_SIZE, ARROW_HALF_SIZE, ARROW_DEGREES[direction])
            : icons.directionArrow(ARROW_SIZE, ARROW_DEGREES[direction]);
        arrows.appendChild(arrow);
    }
    el.replaceChildren(arrows, text);
}

/**
 * @param {DOMRect} outer
 * @param {DOMRect} inner
 */
function contains(outer, inner) {
    return inner.left >= outer.left + READOUT_EDGE_MARGIN && inner.right <= outer.right - READOUT_EDGE_MARGIN
        && inner.top >= outer.top + READOUT_EDGE_MARGIN && inner.bottom <= outer.bottom - READOUT_EDGE_MARGIN;
}

/**
 * @param {DOMRect} a
 * @param {DOMRect} b
 */
function overlaps(a, b) {
    return a.left < b.right + READOUT_GAP && b.left < a.right + READOUT_GAP
        && a.top < b.bottom + READOUT_GAP && b.top < a.bottom + READOUT_GAP;
}

/** @returns {boolean} */
function readoutsFitInBox() {
    const box = plotEl.getBoundingClientRect();
    const placed = [plotCaption.getBoundingClientRect()];
    if (placed[0].width > box.width - 2 * READOUT_EDGE_MARGIN) return false;
    for (const key of Object.keys(READOUT_HANDLES)) {
        const rect = (key === 'size' ? sizeCenter : readouts[key]).getBoundingClientRect();
        if (!contains(box, rect) || placed.some((other) => overlaps(other, rect))) return false;
        placed.push(rect);
    }
    return true;
}

function render() {
    const dims = predictDimensions(draft);
    fitStage(dims);
    scrollNote.style.visibility = fitsScreen(dims) ? 'hidden' : '';
    const width = dims.width * ratio;
    const height = dims.height * ratio;
    const boxLeft = (stageBox.width - width) / 2;
    const boxTop = (stageBox.height - height) / 2;
    const plot = {
        left: boxLeft + dims.margin.l * ratio,
        top: boxTop + dims.margin.t * ratio,
        right: boxLeft + width - dims.margin.r * ratio,
        bottom: boxTop + height - dims.margin.b * ratio,
    };
    const plotWidth = plot.right - plot.left;
    const plotHeight = plot.bottom - plot.top;

    place(marginEl, { left: boxLeft, top: boxTop, width, height });
    place(plotEl, { left: plot.left, top: plot.top, width: plotWidth, height: plotHeight });
    place(edgeZones.top, { left: plot.left, top: plot.top, width: plotWidth });
    place(edgeZones.bottom, { left: plot.left, top: plot.bottom, width: plotWidth });
    place(edgeZones.right, { left: plot.right, top: plot.top, height: plotHeight });

    const values = {
        top: formatDecade(draft.yDecades[1]),
        bottom: formatDecade(draft.yDecades[0]),
        right: formatWindow(),
        size: formatSize(dims.width, dims.height),
    };
    for (const [key, value] of Object.entries(values)) readouts[key].textContent = value;

    const inButtons = !readoutsFitInBox();
    plotCaption.style.visibility = inButtons ? 'hidden' : '';
    const directions = allowedDirections();
    for (const [key, { label, name }] of Object.entries(READOUT_HANDLES)) {
        readouts[key].style.visibility = inButtons ? 'hidden' : '';
        setLabel(labels[label], directions[label], inButtons ? `${name}: ${values[key]}` : name);
    }

    place(labels.top, { left: plot.left - LABEL_GAP, top: plot.top });
    place(labels.bottom, { left: plot.left - LABEL_GAP, top: plot.bottom });
    place(labels.right, { left: plot.right, top: plot.bottom + LABEL_GAP });
    place(labels.corner, { left: plot.right + LABEL_GAP, top: plot.top - LABEL_GAP });
}

function startDrag(e) {
    const edge = e.target.closest('[data-edge]')?.dataset.edge;
    if (!edge) return;
    e.preventDefault();
    stage.setPointerCapture(e.pointerId);
    drag = {
        edge,
        lastX: e.clientX,
        lastY: e.clientY,
        dx: 0,
        dy: 0,
        start: { ...draft, yDecades: [...draft.yDecades] },
        startDims: predictDimensions(draft),
        limits: dragLimits(draft),
    };
}

function moveDrag(e) {
    if (!drag) return;
    // The box stays centred, so an edge moves half as far as the size changes.
    drag.dx += 2 * (e.clientX - drag.lastX) / ratio;
    drag.dy += 2 * (e.clientY - drag.lastY) / ratio;
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    const { start, startDims, limits, dx, dy } = drag;
    const { margin, pxPerDecade, pxPerUnit } = startDims;

    switch (drag.edge) {
        case 'top': {
            const max = Math.round(start.yDecades[1] - dy / pxPerDecade);
            draft.yDecades = [start.yDecades[0], clamp(max, limits.yMax)];
            break;
        }
        case 'bottom': {
            const min = Math.round(start.yDecades[0] - dy / pxPerDecade);
            draft.yDecades = [clamp(min, limits.yMin), start.yDecades[1]];
            break;
        }
        case 'right': {
            const config = CHART_TYPE_CONFIG[chartState.chartType] || CHART_TYPE_CONFIG.Daily;
            const snap = config.snapTo || 14;
            const snapped = Math.round((start.chartWindow + dx / pxPerUnit) / snap) * snap;
            draft.chartWindow = clamp(snapped, limits.chartWindow);
            break;
        }
        case 'corner': {
            const w0 = startDims.width - margin.l - margin.r;
            const h0 = startDims.height - margin.t - margin.b;
            const factor = ((w0 + dx) * w0 + (h0 - dy) * h0) / (w0 * w0 + h0 * h0);
            const steps = Math.round(start.containerHeight * (factor - 1) / HEIGHT_STEP);
            const stepped = start.containerHeight + steps * HEIGHT_STEP;
            draft.containerHeight = clamp(stepped, limits.containerHeight);
            draft.defaultHeight = false;
            break;
        }
    }

    render();
}

function endDrag() {
    drag = null;
}

function openModal() {
    if (!overlay) createModal();
    draft = {
        containerHeight: chartState.containerHeight,
        chartWindow: chartState.chartWindow,
        yDecades: [...chartState.yDecades],
        defaultHeight: false,
    };
    frameSize = measureFrame();
    overlay.style.display = 'flex';
    sizeStage();
    renderUnitToggle();
    render();
}

function resetDraft() {
    const config = CHART_TYPE_CONFIG[chartState.chartType] || CHART_TYPE_CONFIG.Daily;
    draft = {
        containerHeight: measureDefaultContainerHeight(),
        chartWindow: config.capacity / 2,
        yDecades: defaultYDecades(chartState.minuteChart, chartState.celerationZoom),
        defaultHeight: true,
    };
    render();
}

function hideModal() {
    if (overlay) overlay.style.display = 'none';
    drag = null;
}

function applyDraft() {
    hideModal();
    const [min, max] = draft.yDecades;
    if (draft.chartWindow !== chartState.chartWindow) {
        eventBus.emit(EVENTS.CHART_WINDOW_CHANGED, draft.chartWindow);
    }
    if (min !== chartState.yDecades[0] || max !== chartState.yDecades[1]) {
        eventBus.emit(EVENTS.Y_DECADES_CHANGED, [min, max]);
    }
    if (draft.defaultHeight) {
        eventBus.emit(EVENTS.CHART_HEIGHT_CHANGED, null);
    } else if (draft.containerHeight !== chartState.containerHeight) {
        eventBus.emit(EVENTS.CHART_HEIGHT_CHANGED, draft.containerHeight);
    }
}

export function initDimensionsModal() {
    const btn = document.getElementById('change-dimensions-btn');
    if (!btn) return;
    btn.removeEventListener('click', openModal);
    btn.addEventListener('click', openModal);
}
