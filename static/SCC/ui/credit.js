import { chartState } from '../chartState.js';
import { COLORS, CREDIT_TEXT_SWATCHES, LIMITS } from '../config.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { escapeHtml, peek } from '../util/dom.js';
import { registerHitTest } from '../util/chartPointer.js';
import { mayEditOpenChart } from '../util/chartAccess.js';
import { clampCredit } from '../util/format.js';
import { getEngine } from '../engine/liveChart.js';
import { showChartTooltip, noteTooltipUse } from './chartTooltip.js';
import { initSwatchPicker } from './swatchPicker.js';
import { modalCloseButtonMarkup } from './modalHelpers.js';

const CREDIT_COLOR = COLORS.BRAND;
const CREDIT_TOOLTIP = { id: 'credit', markup: 'Click to modify description', color: CREDIT_COLOR };

function creditTextColor() {
    return chartState.creditColor || COLORS.CREDIT_TEXT;
}

/** @returns {number} 0 or 1 for the credit line under the point, -1 for none */
function getCreditAtPoint(pixelX, pixelY) {
    const engine = getEngine();
    if (!engine) return -1;
    for (const index of [0, 1]) {
        if (engine.hitBox(`credit:${index}`, pixelX, pixelY, 5)) return index;
    }
    return -1;
}

function openCreditEditDialog() {
    const existing = document.getElementById('credit-edit-dialog');
    if (existing) existing.remove();

    const line0 = clampCredit(chartState.credits?.[0]);
    const line1 = clampCredit(chartState.credits?.[1]);

    const overlay = document.createElement('div');
    overlay.id = 'credit-edit-dialog';
    overlay.className = 'fixed inset-0 bg-black/50 flex justify-center items-center z-[10000]';

    overlay.innerHTML = `
        <div class="modal-shell w-[98%] max-w-[1200px]">
            <div class="modal-header">
                <h3 class="modal-title">Edit Description</h3>
                ${modalCloseButtonMarkup('credit-edit-close')}
            </div>
            <div class="flex flex-col gap-2">
                <input type="text" id="credit-input-1"
                       class="field w-full font-mono"
                       maxlength="${LIMITS.MAX_CREDIT_LENGTH}"
                       value="${escapeHtml(line1)}">
                <input type="text" id="credit-input-0"
                       class="field w-full font-mono"
                       maxlength="${LIMITS.MAX_CREDIT_LENGTH}"
                       value="${escapeHtml(line0)}">
            </div>
            <p class="mt-2 text-xs text-gray-500">* The underscores are just text. You can type over them.</p>
            <div class="flex items-center gap-2 mt-4">
                <label for="credit-color-input" class="text-xs text-gray-700">Text colour</label>
                <input type="color" id="credit-color-input"
                       class="w-10 h-10 border border-gray-400 rounded-md cursor-pointer"
                       value="${escapeHtml(creditTextColor())}">
            </div>
            <div class="modal-footer">
                <button id="credit-edit-cancel" class="btn btn-secondary">Cancel</button>
                <button id="credit-edit-save" class="btn btn-primary">Save</button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);

    // Popup lives inside the overlay so it stacks above the modal and is torn
    // down with it. Narrow palette: the original credit colour plus blacks.
    const colorInput = initSwatchPicker(document.getElementById('credit-color-input'), {
        swatches: CREDIT_TEXT_SWATCHES,
        allowNone: false,
        container: overlay
    });

    document.getElementById('credit-input-1').focus();

    const handleSave = () => {
        const c0 = clampCredit(document.getElementById('credit-input-0').value);
        const c1 = clampCredit(document.getElementById('credit-input-1').value);
        const color = colorInput.value;
        overlay.remove();
        setTimeout(() => {
            chartState.credits ??= { 0: '', 1: '' };
            chartState.credits[0] = c0;
            chartState.credits[1] = c1;
            chartState.creditColor = color;
            eventBus.emit(EVENTS.CREDITS_UPDATED);
        }, 0);
    };

    const handleCancel = () => overlay.remove();

    document.getElementById('credit-edit-save').addEventListener('click', handleSave);
    document.getElementById('credit-edit-cancel').addEventListener('click', handleCancel);
    document.getElementById('credit-edit-close').addEventListener('click', handleCancel);
    overlay.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') handleCancel();
    });
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) handleCancel();
    });
}

function handleChartClick({ target, fromDrag }) {
    if (fromDrag) return;
    if (target !== 'credit') return;
    noteTooltipUse('credit');
    openCreditEditDialog();
}

let currentHoveredCredit = -1;

function handleChartMouseMove({ target, targetDetail, dragging }) {
    if (dragging) return;

    if (!getEngine()?.frame) return;

    const creditIndex = target === 'credit' ? targetDetail.index : -1;

    // Update highlight if hover state changed
    if (creditIndex !== currentHoveredCredit) {
        currentHoveredCredit = creditIndex;
        updateCreditHighlight(creditIndex);
    }
}

/** @param {number} hoveredIndex */
function updateCreditHighlight(hoveredIndex) {
    getEngine()?.setHover({ creditHover: hoveredIndex >= 0 });
}

export function peekCredits() {
    const engine = getEngine();
    if (!engine?.frame) return;

    const rect = engine.boxOf('credit:0');
    let tx = window.innerWidth / 2, ty = window.innerHeight * 0.9;
    if (rect) {
        tx = rect.left + rect.width / 2;
        ty = rect.top - 40;
    }

    const show = () => { updateCreditHighlight(0); showChartTooltip({ ...CREDIT_TOOLTIP, x: tx, y: ty }); };
    const hide = () => { updateCreditHighlight(-1); showChartTooltip(null); };

    peek(show, hide);
}

export function registerCreditPointer() {
    registerHitTest({
        name: 'credit',
        cursor: 'pointer',
        enabled: mayEditOpenChart,
        test: (div, clientX, clientY) => {
            const index = getCreditAtPoint(clientX, clientY);
            // Wrapped, never returned bare: credit line 0 is a valid hit and a
            // falsy number would read as a miss.
            return index >= 0 ? { index } : false;
        },
        tooltip: () => CREDIT_TOOLTIP
    });
}

export function init() {
    eventBus.subscribe(EVENTS.CHART_CLICKED, handleChartClick, true);
    eventBus.subscribe(EVENTS.CHART_POINTER_MOVED, handleChartMouseMove, true);
    eventBus.subscribe(EVENTS.CHART_POINTER_LEFT, () => {
        if (currentHoveredCredit >= 0) {
            currentHoveredCredit = -1;
            updateCreditHighlight(-1);
        }
    }, true);
}
