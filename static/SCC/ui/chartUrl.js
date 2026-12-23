
import { chartState } from '../chartState.js';
import { COLORS } from '../config.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { escapeHtml } from '../util/dom.js';
import { registerHitTest } from '../util/chartPointer.js';
import { mayEditOpenChart } from '../util/chartAccess.js';
import { getEngine } from '../engine/liveChart.js';
import { noteTooltipUse } from './chartTooltip.js';
import { modalCloseButtonMarkup } from './modalHelpers.js';

const URL_COLOR = COLORS.BRAND;
const MAX_URL_LENGTH = 120;
const URL_KEY = 'url';
const URL_TOOLTIP = { id: 'url', markup: 'Click to modify URL', color: URL_COLOR };

function openUrlEditDialog() {
    const existing = document.getElementById('chart-url-edit-dialog');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'chart-url-edit-dialog';
    overlay.className = 'fixed inset-0 bg-black/50 flex justify-center items-center z-[10000]';

    overlay.innerHTML = `
        <div class="modal-shell w-[98%] max-w-[600px]">
            <div class="modal-header">
                <h3 class="modal-title">Edit Chart URL</h3>
                ${modalCloseButtonMarkup('chart-url-close')}
            </div>
            <input type="text" id="chart-url-input"
                   class="field w-full font-mono"
                   maxlength="${MAX_URL_LENGTH}"
                   value="${escapeHtml(chartState.chartUrl || '')}"
                   placeholder="e.g. measurementcounts.com">
            <div class="modal-footer">
                <button id="chart-url-cancel" class="btn btn-secondary">Cancel</button>
                <button id="chart-url-save" class="btn btn-primary">Save</button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);
    const input = document.getElementById('chart-url-input');
    input.focus();
    input.select();

    const handleSave = () => {
        const newUrl = input.value.trim();
        overlay.remove();
        setTimeout(() => {
            chartState.chartUrl = newUrl;
            eventBus.emit(EVENTS.CHART_URL_UPDATED);
        }, 0);
    };

    const handleCancel = () => overlay.remove();

    document.getElementById('chart-url-save').addEventListener('click', handleSave);
    document.getElementById('chart-url-cancel').addEventListener('click', handleCancel);
    document.getElementById('chart-url-close').addEventListener('click', handleCancel);
    overlay.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') handleSave();
        if (e.key === 'Escape') handleCancel();
    });
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) handleCancel();
    });
}

function handleChartClick({ target, fromDrag }) {
    if (fromDrag) return;
    if (target !== 'url') return;
    noteTooltipUse('url');
    openUrlEditDialog();
}

let currentHovered = false;

/** @param {boolean} hovered */
function updateUrlHighlight(hovered) {
    getEngine()?.setHover({ urlHover: hovered });
}

function handleChartMouseMove({ target, dragging }) {
    if (dragging) return;

    if (!getEngine()?.frame) return;

    const hit = target === 'url';

    if (hit !== currentHovered) {
        currentHovered = hit;
        updateUrlHighlight(hit);
    }
}

function handleChartMouseLeave() {
    if (currentHovered) {
        updateUrlHighlight(false);
        currentHovered = false;
    }
}

export function registerChartUrlPointer() {
    registerHitTest({
        name: 'url',
        cursor: 'pointer',
        enabled: mayEditOpenChart,
        test: (div, clientX, clientY) => !!getEngine()?.hitBox(URL_KEY, clientX, clientY, 5),
        tooltip: () => URL_TOOLTIP
    });
}

export function init() {

    eventBus.subscribe(EVENTS.CHART_CLICKED, handleChartClick, true);
    eventBus.subscribe(EVENTS.CHART_POINTER_MOVED, handleChartMouseMove, true);
    eventBus.subscribe(EVENTS.CHART_POINTER_LEFT, handleChartMouseLeave, true);
}
