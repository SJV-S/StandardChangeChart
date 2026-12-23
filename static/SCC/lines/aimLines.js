
import { chartState } from '../chartState.js';
import { createToast, createTextInputDialog } from '../ui/toaster.js';
import { xPositionToDate, nearestDatedX, lineDate } from '../util/dates.js';
import { aimLineMetadata, removeLine, lineRow, rowText, handleVisibilityClick } from './allLines.js';
import { siloIdForX, linesOnChart } from '../util/silos.js';
import { showAimLineEditor } from '../ui/aimLineEditor.js';
import { icons, applySvgCursor, restoreCursor } from '../ui/icons.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { getEngine, dataPointAt, dataSegment } from '../engine/liveChart.js';
import { isRange } from '../engine/lines.js';
import { RANGE_DIRECTION } from '../config.js';
import { formatTypedNumber } from '../util/format.js';
import { listedDates } from './lineLabels.js';
import { getChartDiv } from '../util/dom.js';

var aimLineState = {
    active: false,
    direction: null,
    currentPhase: 0,
    clickHandler: null,
    x1: null,
    y1: null,
    x2: null,
    y2: null,
    textInputOverlay: null,
    modeToast: null
};

const DRAFT_KEY = 'aim-draft';
const DOT_RADIUS = 8;

function showDot(x, y) {
    getEngine()?.setOverlay(DRAFT_KEY, (frame, scales) => {
        const cx = scales.x.toPx(x);
        const cy = scales.y.toPx(y);
        return [{
            type: 'path', layer: 'below', clip: null, stroke: 'rgba(0, 0, 255, 0.8)', width: 2, fill: 'rgba(0, 0, 255, 0.8)',
            d: `M${cx - DOT_RADIUS},${cy}A${DOT_RADIUS},${DOT_RADIUS} 0 1,1 ${cx + DOT_RADIUS},${cy}A${DOT_RADIUS},${DOT_RADIUS} 0 1,1 ${cx - DOT_RADIUS},${cy}Z`
        }];
    });
}

function showDraftLine(x1, y1, x2, y2) {
    getEngine()?.setOverlay(DRAFT_KEY, dataSegment(x1, y1, x2, y2, { color: 'blue', width: 2 }));
}

function clearDraft() {
    getEngine()?.setOverlay(DRAFT_KEY, null);
}

/** @param {string} direction */
function activateAimLineMode(direction) {
    const chartDiv = getChartDiv();

    if (!chartDiv) {
        console.error('[AIM LINE] Chart div not found!');
        return;
    }

    if (!getEngine()?.frame) {
        console.error('[AIM LINE] Chart not fully initialized!');
        return;
    }

    // Deactivate any other active drawing modes
    eventBus.emit(EVENTS.MODE_ALL_DEACTIVATE);

    aimLineState.active = true;
    aimLineState.direction = direction;
    aimLineState.currentPhase = 1;
    aimLineState.x1 = null;
    aimLineState.y1 = null;
    aimLineState.x2 = null;
    aimLineState.y2 = null;

    aimLineState.clickHandler = function(event) {
        handleAimLineDrawClick(event, chartDiv);
    };

    chartDiv.addEventListener('click', aimLineState.clickHandler);

    applySvgCursor(chartDiv, icons.otherPen, {size: 32, hotspotX: 3, hotspotY: 27});

    showAimModeToaster(1);
}

function deactivateAimLineMode() {
    const chartDiv = getChartDiv();

    // Remove click listener
    if (aimLineState.clickHandler) {
        chartDiv.removeEventListener('click', aimLineState.clickHandler);
    }

    if (aimLineState.textInputOverlay) {
        aimLineState.textInputOverlay.remove();
        aimLineState.textInputOverlay = null;
    }

    // Remove mode toast if it exists
    if (aimLineState.modeToast) {
        aimLineState.modeToast.remove();
        aimLineState.modeToast = null;
    }

    clearDraft();

    restoreCursor(chartDiv);

    // Reset state
    aimLineState.active = false;
    aimLineState.direction = null;
    aimLineState.currentPhase = 0;
    aimLineState.clickHandler = null;
    aimLineState.x1 = null;
    aimLineState.y1 = null;
    aimLineState.x2 = null;
    aimLineState.y2 = null;
}

/**
 * @param {MouseEvent} event
 * @param {HTMLElement} chartDiv
 */
function handleAimLineDrawClick(event, chartDiv) {
    // Get click coordinates relative to the plot area
    const coords = dataPointAt(event);

    if (!coords) {
        console.warn('Could not get plot coordinates');
        return;
    }
    coords.x = nearestDatedX(chartState, coords.x);

    if (aimLineState.currentPhase === 1) {
        handleFirstClick(chartDiv, coords);
    } else if (aimLineState.currentPhase === 2) {
        handleSecondClick(chartDiv, coords);
    }
}

/**
 * @param {number} yValue
 * @returns {number}
 */
function roundYValue(yValue) {
    const allowedValues = [0.01, 0.1, 1, 10, 100, 500];

    let closest = allowedValues[0];
    let minDiff = Math.abs(yValue - closest);

    for (let i = 1; i < allowedValues.length; i++) {
        const diff = Math.abs(yValue - allowedValues[i]);
        if (diff < minDiff) {
            minDiff = diff;
            closest = allowedValues[i];
        }
    }

    return closest;
}

/**
 * @param {HTMLElement} chartDiv
 * @param {Object} coords
 */
function handleFirstClick(chartDiv, coords) {
    // Store the first point
    aimLineState.x1 = coords.x;
    aimLineState.y1 = coords.y;

    // Add temporary dot marker at first click location
    showDot(coords.x, coords.y);

    // Move to phase 2
    aimLineState.currentPhase = 2;

    // Update toaster to show phase 2
    updateAimModeToaster(2);
}

/**
 * @param {HTMLElement} chartDiv
 * @param {Object} coords
 */
function handleSecondClick(chartDiv, coords) {
    if (aimLineState.direction === 'diagonal' && coords.x === aimLineState.x1) {
        clearDraft();

        // Reset to phase 1 and clear coordinates
        aimLineState.currentPhase = 1;
        aimLineState.x1 = null;
        aimLineState.y1 = null;
        aimLineState.x2 = null;
        aimLineState.y2 = null;

        // Update toaster back to phase 1
        updateAimModeToaster(1);

        return;
    }

    if (aimLineState.direction === 'horizontal') {
        drawHorizontalAimLine(chartDiv, coords);
    } else if (aimLineState.direction === 'diagonal') {
        drawDiagonalAimLine(chartDiv, coords);
    }
}

/**
 * @param {HTMLElement} chartDiv
 * @param {Object} coords
 */
function drawHorizontalAimLine(chartDiv, coords) {
    // For horizontal line: use y from first click, x from both clicks
    const yValue = aimLineState.y1;
    const x1 = Math.min(aimLineState.x1, coords.x);
    const x2 = Math.max(aimLineState.x1, coords.x);

    // Update x1 too so finalizeAimLine sees the correct left endpoint
    aimLineState.x1 = x1;
    aimLineState.x2 = x2;
    aimLineState.y2 = yValue;

    showDraftLine(x1, yValue, x2, yValue);

    // Move to phase 3 - show text input
    aimLineState.currentPhase = 3;

    // Remove instruction toaster - the text input dialog includes the step info
    if (aimLineState.modeToast) {
        aimLineState.modeToast.remove();
        aimLineState.modeToast = null;
    }

    showAimTextInput(chartDiv);
}

/**
 * @param {HTMLElement} chartDiv
 * @param {Object} coords
 */
function drawDiagonalAimLine(chartDiv, coords) {
    const [start, end] = [{ x: aimLineState.x1, y: aimLineState.y1 }, coords].sort((a, b) => a.x - b.x);
    Object.assign(aimLineState, { x1: start.x, y1: start.y, x2: end.x, y2: end.y });

    showDraftLine(aimLineState.x1, aimLineState.y1, aimLineState.x2, aimLineState.y2);

    // Move to phase 3 - show text input
    aimLineState.currentPhase = 3;

    // Remove instruction toaster - the text input dialog includes the step info
    if (aimLineState.modeToast) {
        aimLineState.modeToast.remove();
        aimLineState.modeToast = null;
    }

    showAimTextInput(chartDiv);
}

/** @param {HTMLElement} chartDiv */
function showAimTextInput(chartDiv) {
    aimLineState.textInputOverlay = createTextInputDialog({
        title: 'Enter aim text',
        placeholder: 'Enter label...',
        onSubmit: (text) => {
            addAimTextLabel(chartDiv, text);
        },
        onCancel: () => {
            deactivateAimLineMode();
        }
    });
}

/**
 * @param {HTMLElement} chartDiv
 * @param {string} text
 */
function addAimTextLabel(chartDiv, text) {
    if (aimLineState.textInputOverlay) {
        aimLineState.textInputOverlay.remove();
        aimLineState.textInputOverlay = null;
    }

    if (aimLineState.modeToast) {
        aimLineState.modeToast.remove();
        aimLineState.modeToast = null;
    }

    finalizeAimLine(text && text.trim() !== '' ? text : '');
    deactivateAimLineMode();
}

/** @param {string} text */
function finalizeAimLine(text) {
    const lineId = Date.now();

    // An endpoint belongs to the silo containing the position it was drawn at.
    const metadata = aimLineMetadata(
        aimLineState.direction,
        lineDate(chartState, xPositionToDate(chartState, aimLineState.x1)),
        siloIdForX(chartState, aimLineState.x1),
        aimLineState.y1,
        lineDate(chartState, xPositionToDate(chartState, aimLineState.x2)),
        siloIdForX(chartState, aimLineState.x2),
        aimLineState.y2,
        text,
        [],
        null
    );
    metadata.id = lineId;

    clearDraft();
    aimLineState.currentPhase = 0;
    addAimLine(metadata);
}

/** @param {object} metadata */
export function addAimLine(metadata) {
    chartState.AimLines[metadata.id] = metadata;
    eventBus.emit(EVENTS.LINE_AIM_SAVED, { lineId: metadata.id, metadata });
    renderAimLineList();
}

/** @param {number} phase */
function showAimModeToaster(phase) {
    const stepText = getPhaseStepText(phase);
    aimLineState.modeToast = createToast({
        message: stepText,
        buttons: [
            {
                label: 'Cancel',
                onClick: () => {
                    deactivateAimLineMode();
                },
                type: 'secondary'
            }
        ],
        layout: 'horizontal',
    });
}

/** @param {number} phase */
function updateAimModeToaster(phase) {
    // Remove existing toaster
    if (aimLineState.modeToast) {
        aimLineState.modeToast.remove();
        aimLineState.modeToast = null;
    }

    showAimModeToaster(phase);
}

/**
 * @param {number} phase
 * @returns {string}
 */
function getPhaseStepText(phase) {
    if (phase === 1) {
        return 'Click on chart to place the start of the aim line';
    } else if (phase === 2) {
        return 'Click to place the end of the aim line';
    }
    return '';
}

function renderAimLineList() {
    const listEl = document.getElementById('aim-line-list');
    if (!listEl) return;

    const lines = linesOnChart(chartState, 'AimLines');
    listEl.innerHTML = '';

    if (lines.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'text-xs text-gray-500 py-1';
        empty.textContent = 'No goals yet';
        listEl.appendChild(empty);
        return;
    }

    lines.sort((a, b) => new Date(a.date1) - new Date(b.date1));

    lines.forEach(metadata => {
        const range = isRange(metadata);
        const dates = listedDates(metadata.date1, range ? metadata.date2 : null);
        const dirIcon = range ? '↕' : metadata.direction === 'diagonal' ? '↗' : '→';
        const text = metadata.text || (range ? `${formatTypedNumber(metadata.y1)} – ${formatTypedNumber(metadata.y2)}` : '');
        const row = lineRow({
            type: 'aim', name: 'aim', id: metadata.id,
            heading: text ? rowText(text, 'text-gray-700') : null,
            details: [rowText(`${dirIcon} ${dates}`, 'text-gray-500')],
        });
        listEl.appendChild(row);
    });
}

function init() {
    eventBus.subscribe(EVENTS.MODE_AIM_ACTIVATE, (data) => {
        if (data.direction !== RANGE_DIRECTION) activateAimLineMode(data.direction);
    }, true);

    // Subscribe to mode deactivation events from other drawing modes
    eventBus.subscribe(EVENTS.MODE_ALL_DEACTIVATE, () => {
        if (aimLineState.active) {
            deactivateAimLineMode();
        }
    });

    eventBus.subscribe(EVENTS.DATA_CHART_REFRESH, renderAimLineList);
    eventBus.subscribe(EVENTS.LINE_AIM_STYLE_CHANGED, renderAimLineList);

    // Update the list when a line is removed
    eventBus.subscribe(EVENTS.LINE_REMOVED, (data) => {
        if (data.lineType === 'AimLines') renderAimLineList();
    }, true);

    // Sidebar list: click delegation
    const listEl = document.getElementById('aim-line-list');
    if (listEl) {
        listEl.addEventListener('click', (e) => {
            const row = e.target.closest('[data-aim-id]');
            if (!row) return;
            const id = row.dataset.aimId;
            const lineName = `aim-${id}`;

            if (handleVisibilityClick(e.target, 'aim', id)) return;
            if (e.target.closest('[data-action="aim-edit"]')) {
                eventBus.emit(EVENTS.UI_LINE_FLASH_REQUESTED, { lineName });
                showAimLineEditor(id);
            } else if (e.target.closest('[data-action="aim-remove"]')) {
                removeLine('AimLines', id);
            } else {
                eventBus.emit(EVENTS.UI_LINE_FLASH_REQUESTED, { lineName });
            }
        });
    }

    // Mutual exclusion: opening either <details> closes the other
    const listDetails = document.getElementById('aim-list-details');
    const advDetails = document.getElementById('aim-advanced-details');
    if (listDetails && advDetails) {
        listDetails.addEventListener('toggle', () => {
            if (listDetails.open) {
                advDetails.open = false;
                if (!chartState.lineVisibility.aim) {
                    chartState.lineVisibility.aim = true;
                    const legendItem = document.querySelector('.legend-line-item[data-line-type="aim"]');
                    if (legendItem) legendItem.classList.remove('legend-item-hidden');
                    eventBus.emit(EVENTS.LINE_VISIBILITY_CHANGED, { lineType: 'aim', visible: true });
                }
            }
        });
        advDetails.addEventListener('toggle', () => {
            if (advDetails.open) listDetails.open = false;
        });
    }
}

// Export functions for ES modules
export function isAimToolActive() {
    return aimLineState.active;
}

export {
    init
};
