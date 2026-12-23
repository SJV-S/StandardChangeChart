
import { chartState } from '../chartState.js';
import { COLORS, CHART_TYPE_CONFIG, RANGE_DIRECTION } from '../config.js';
import { createToast, createTextInputDialog, createArrowControls } from '../ui/toaster.js';
import { xPositionToDate, nearestDatedX, lineDate } from '../util/dates.js';
import { icons, applySvgCursor, restoreCursor } from '../ui/icons.js';
import { phaseLineMetadata, removeLine, lineRow, rowText, handleVisibilityClick } from './allLines.js';
import { siloIdForX, linesOnChart } from '../util/silos.js';
import { showPhaseLineEditor } from '../ui/phaseLineEditor.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { getEngine, dataPointAt, dataSegment } from '../engine/liveChart.js';
import { isRange } from '../engine/lines.js';
import { listedDates } from './lineLabels.js';
import { getChartDiv } from '../util/dom.js';

var phaseLineState = {
    active: false,
    direction: null,
    currentPhase: 0,
    clickHandler: null,
    verticalLineX: null,
    verticalLineY: null,
    horizontalEndX: null,
    horizontalEndY: null,
    textInputOverlay: null,
    arrowControls: null,
    modeToast: null
};

const DRAFT_KEY = 'phase-draft';
const DRAFT_STYLE = { color: 'purple', width: 2 };

function showDraft() {
    const { verticalLineX: x, verticalLineY: y, horizontalEndX: endX, direction } = phaseLineState;
    const vertical = dataSegment(x, direction === 'top' ? 'bottom' : 'top', x, y, DRAFT_STYLE);
    const horizontal = endX !== null ? dataSegment(x, y, endX, y, DRAFT_STYLE) : null;
    getEngine()?.setOverlay(DRAFT_KEY, (frame, scales) => [...vertical(frame, scales), ...(horizontal ? horizontal(frame, scales) : [])]);
}

function clearDraft() {
    getEngine()?.setOverlay(DRAFT_KEY, null);
}

/** @param {string} direction */
function activatePhaseLineMode(direction) {
    const chartDiv = getChartDiv();

    if (!chartDiv) {
        console.error('[PHASE LINE] Chart div not found!');
        return;
    }

    if (!getEngine()?.frame) {
        console.error('[PHASE LINE] Chart not fully initialized!');
        return;
    }

    // Deactivate any other active drawing modes
    eventBus.emit(EVENTS.MODE_ALL_DEACTIVATE);

    phaseLineState.active = true;
    phaseLineState.direction = direction;
    phaseLineState.currentPhase = 1;
    phaseLineState.verticalLineX = null;
    phaseLineState.verticalLineY = null;
    phaseLineState.horizontalEndX = null;
    phaseLineState.horizontalEndY = null;

    phaseLineState.clickHandler = function(event) {
        handlePhaseLineDrawClick(event, chartDiv);
    };

    chartDiv.addEventListener('click', phaseLineState.clickHandler);

    applySvgCursor(chartDiv, icons.otherFlag, {size: 32, hotspotX: 6, hotspotY: 29});

    showPhaseModeToaster(1);
}

/** @param {HTMLElement} chartDiv */
function showArrowControls(chartDiv) {
    phaseLineState.arrowControls = createArrowControls({
        color: COLORS.BRAND,
        onLeft: () => adjustVerticalLineX(chartDiv, -1),
        onRight: () => adjustVerticalLineX(chartDiv, 1)
    });
}

function hideArrowControls() {
    if (phaseLineState.arrowControls) {
        phaseLineState.arrowControls.remove();
        phaseLineState.arrowControls = null;
    }
}

/**
 * @param {HTMLElement} chartDiv
 * @param {number} direction
 */
function adjustVerticalLineX(chartDiv, direction) {
    if (phaseLineState.currentPhase !== 2 && phaseLineState.currentPhase !== 3) {
        return;
    }

    // Phase 2: Adjust vertical line x position
    if (phaseLineState.currentPhase === 2) {
        // Update x position by exactly +1 or -1
        const next = phaseLineState.verticalLineX + direction;
        phaseLineState.verticalLineX = xPositionToDate(chartState, next) ? next : next + direction;

        showDraft();
    }
    // Phase 3: Adjust horizontal line length
    else if (phaseLineState.currentPhase === 3) {
        // Update horizontal endpoint by +unit or -unit (to maintain rounding to multiples of unit)
        const unit = CHART_TYPE_CONFIG[chartState.chartType].unit;
        const newEndX = nearestDatedX(chartState, phaseLineState.horizontalEndX + (direction * unit));

        // Ensure it doesn't go past the vertical line
        if (newEndX <= phaseLineState.verticalLineX) {
            return;
        }

        phaseLineState.horizontalEndX = newEndX;

        showDraft();
    }
}

function deactivatePhaseLineMode() {
    const chartDiv = getChartDiv();

    // Remove click listener
    if (phaseLineState.clickHandler) {
        chartDiv.removeEventListener('click', phaseLineState.clickHandler);
    }

    if (phaseLineState.textInputOverlay) {
        phaseLineState.textInputOverlay.remove();
        phaseLineState.textInputOverlay = null;
    }

    // Remove arrow controls if they exist
    hideArrowControls();

    // Remove mode toast if it exists
    if (phaseLineState.modeToast) {
        phaseLineState.modeToast.remove();
        phaseLineState.modeToast = null;
    }

    // Remove any non-finalized lines and annotations ONLY if we're still in drawing phase
    // Don't remove if phase is 0 (already deactivated/finalized)
    clearDraft();

    restoreCursor(chartDiv);

    // Reset state
    phaseLineState.active = false;
    phaseLineState.direction = null;
    phaseLineState.currentPhase = 0;
    phaseLineState.clickHandler = null;
    phaseLineState.verticalLineX = null;
    phaseLineState.verticalLineY = null;
    phaseLineState.horizontalEndX = null;
    phaseLineState.horizontalEndY = null;
}

/**
 * @param {MouseEvent} event
 * @param {HTMLElement} chartDiv
 */
function handlePhaseLineDrawClick(event, chartDiv) {
    // Get click coordinates relative to the plot area
    const coords = dataPointAt(event, { roundY: roundYValue });

    if (!coords) {
        console.warn('Could not get plot coordinates');
        return;
    }
    coords.x = nearestDatedX(chartState, coords.x);

    if (phaseLineState.currentPhase === 1) {
        drawVerticalLine(chartDiv, coords);
    } else if (phaseLineState.currentPhase === 2) {
        drawHorizontalLine(chartDiv, coords);
    }
}

/**
 * @param {number} yValue
 * @returns {number}
 */
function roundYValue(yValue) {
    const allowedValues = [
        0.001, 0.002, 0.003, 0.004, 0.005, 0.006, 0.007, 0.008, 0.009,
        0.01, 0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.09,
        0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9,
        1, 2, 3, 4, 5, 6, 7, 8, 9,
        10, 20, 30, 40, 50, 60, 70, 80, 90,
        100, 200, 300, 400, 500, 600, 700, 800, 900,
        1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000,
        10000, 20000, 30000, 40000, 50000, 60000, 70000, 80000, 90000,
        100000, 200000, 300000, 400000, 500000, 600000, 700000, 800000, 900000,
        1000000,
    ];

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
 * @param {number} x2Raw
 * @param {number} x1
 * @returns {number}
 */
function roundHorizontalX(x2Raw, x1) {
    const unit = CHART_TYPE_CONFIG[chartState.chartType].unit;

    const x2Int = Math.round(x2Raw);

    // Find nearest multiple of unit
    let x2Rounded = Math.round(x2Int / unit) * unit;

    // If x2 equals x1, force x2 = x1 + unit
    if (x2Rounded === x1) {
        x2Rounded = x1 + unit;
    }

    return nearestDatedX(chartState, x2Rounded);
}

/**
 * @param {HTMLElement} chartDiv
 * @param {Object} coords
 */
function drawVerticalLine(chartDiv, coords) {
    // Store the coordinates - the vertical line goes through this point
    phaseLineState.verticalLineX = coords.x;
    phaseLineState.verticalLineY = coords.y;

    showDraft();

    // Move to phase 2 and show arrow controls
    phaseLineState.currentPhase = 2;

    updatePhaseModeToaster(2);

    showArrowControls(chartDiv);
}

/**
 * @param {HTMLElement} chartDiv
 * @param {Object} coords
 */
function drawHorizontalLine(chartDiv, coords) {
    // Validate that click is to the right of vertical line BEFORE rounding
    if (coords.x <= phaseLineState.verticalLineX) {
        console.warn('Please click to the right of the vertical line');
        return;
    }

    // Round x2 to nearest multiple of 7, ensuring it's not equal to x1
    const x2Rounded = roundHorizontalX(coords.x, phaseLineState.verticalLineX);

    // Store horizontal endpoint - use the ROUNDED x2 coordinate and KEEP the first click y coordinate for a truly horizontal line
    phaseLineState.horizontalEndX = x2Rounded;
    phaseLineState.horizontalEndY = phaseLineState.verticalLineY;  // Use first click Y value, not second!

    showDraft();

    // Move to phase 3 - show text input
    // Note: Keep arrow controls visible so user can adjust horizontal line length
    phaseLineState.currentPhase = 3;

    // Remove instruction toaster - the text input dialog includes the step info
    if (phaseLineState.modeToast) {
        phaseLineState.modeToast.remove();
        phaseLineState.modeToast = null;
    }

    showTextInput(chartDiv);
}

/** @param {HTMLElement} chartDiv */
function showTextInput(chartDiv) {
    phaseLineState.textInputOverlay = createTextInputDialog({
        title: 'Enter Event Marker Text',
        placeholder: 'Enter phase label...',
        onSubmit: (text) => {
            addPhaseTextLabel(chartDiv, text);
        },
        onCancel: () => {
            deactivatePhaseLineMode();
        }
    });
}

/**
 * @param {HTMLElement} chartDiv
 * @param {string} text
 */
function addPhaseTextLabel(chartDiv, text) {
    if (phaseLineState.textInputOverlay) {
        phaseLineState.textInputOverlay.remove();
        phaseLineState.textInputOverlay = null;
    }

    if (phaseLineState.modeToast) {
        phaseLineState.modeToast.remove();
        phaseLineState.modeToast = null;
    }

    finalizePhaseLine(text);
    deactivatePhaseLineMode();
}

/** @param {string} text */
function finalizePhaseLine(text) {
    const lineId = Date.now();
    const metadata = phaseLineMetadata(
        phaseLineState.direction,
        lineDate(chartState, xPositionToDate(chartState, phaseLineState.verticalLineX)),
        siloIdForX(chartState, phaseLineState.verticalLineX),
        phaseLineState.verticalLineY,
        lineDate(chartState, xPositionToDate(chartState, phaseLineState.horizontalEndX)),
        siloIdForX(chartState, phaseLineState.horizontalEndX),
        text,
        [],
        null
    );
    metadata.id = lineId;

    clearDraft();
    phaseLineState.currentPhase = 0;
    addPhaseLine(metadata);
}

/** @param {object} metadata */
export function addPhaseLine(metadata) {
    chartState.PhaseLines[metadata.id] = metadata;
    eventBus.emit(EVENTS.LINE_PHASE_SAVED, { lineId: metadata.id, metadata });
    renderPhaseLineList();
}

function renderPhaseLineList() {
    const listEl = document.getElementById('phase-line-list');
    if (!listEl) return;

    const lines = linesOnChart(chartState, 'PhaseLines');
    listEl.innerHTML = '';

    if (lines.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'text-xs text-gray-500 py-1';
        empty.textContent = 'No markers yet';
        listEl.appendChild(empty);
        return;
    }

    lines.sort((a, b) => new Date(a.verticalLineDate) - new Date(b.verticalLineDate));

    lines.forEach(metadata => {
        const range = isRange(metadata);
        const dates = listedDates(metadata.verticalLineDate, range ? metadata.horizontalEndDate : null);
        const dirIcon = range ? '↔' : metadata.direction === 'top' ? '↑' : '↓';
        const { text } = metadata;
        const row = lineRow({
            type: 'phase', name: 'phase', id: metadata.id,
            heading: text ? rowText(text, 'text-gray-700') : null,
            details: [rowText(`${dirIcon} ${dates}`, 'text-gray-500')],
        });
        listEl.appendChild(row);
    });
}

/** @param {number} phase */
function showPhaseModeToaster(phase) {
    const stepText = getPhaseStepText(phase);
    phaseLineState.modeToast = createToast({
        message: stepText,
        buttons: [
            {
                label: 'Cancel',
                onClick: () => {
                    deactivatePhaseLineMode();
                },
                type: 'secondary'
            }
        ],
        layout: 'horizontal',
    });
}

/** @param {number} phase */
function updatePhaseModeToaster(phase) {
    // Remove existing toaster
    if (phaseLineState.modeToast) {
        phaseLineState.modeToast.remove();
        phaseLineState.modeToast = null;
    }

    showPhaseModeToaster(phase);
}

/**
 * @param {number} phase
 * @returns {string}
 */
function getPhaseStepText(phase) {
    if (phase === 1) {
        return 'Click on chart to place the vertical line';
    } else if (phase === 2) {
        return 'Click to place the horizontal line';
    } else if (phase === 3) {
        return 'Write your note (optional)';
    } else if (phase === 4) {
        return 'Save';
    }
    return '';
}

function init() {
    eventBus.subscribe(EVENTS.MODE_PHASE_ACTIVATE, (data) => {
        if (data.direction !== RANGE_DIRECTION) activatePhaseLineMode(data.direction);
    }, true);

    // Subscribe to mode deactivation events from other drawing modes
    eventBus.subscribe(EVENTS.MODE_ALL_DEACTIVATE, () => {
        if (phaseLineState.active) {
            deactivatePhaseLineMode();
        }
    });

    eventBus.subscribe(EVENTS.DATA_CHART_REFRESH, renderPhaseLineList);
    eventBus.subscribe(EVENTS.LINE_PHASE_STYLE_CHANGED, renderPhaseLineList);

    // Update the list when a line is removed
    eventBus.subscribe(EVENTS.LINE_REMOVED, (data) => {
        if (data.lineType === 'PhaseLines') renderPhaseLineList();
    }, true);

    // Sidebar list: click delegation
    const listEl = document.getElementById('phase-line-list');
    if (listEl) {
        listEl.addEventListener('click', (e) => {
            const row = e.target.closest('[data-phase-id]');
            if (!row) return;
            const id = row.dataset.phaseId;
            const lineName = `phase-${id}`;

            if (handleVisibilityClick(e.target, 'phase', id)) return;
            if (e.target.closest('[data-action="phase-edit"]')) {
                eventBus.emit(EVENTS.UI_LINE_FLASH_REQUESTED, { lineName });
                showPhaseLineEditor(id);
            } else if (e.target.closest('[data-action="phase-remove"]')) {
                removeLine('PhaseLines', id);
            } else {
                eventBus.emit(EVENTS.UI_LINE_FLASH_REQUESTED, { lineName });
            }
        });
    }

    // Mutual exclusion: opening either <details> closes the other
    const listDetails = document.getElementById('phase-list-details');
    const advDetails = document.getElementById('phase-advanced-details');
    if (listDetails && advDetails) {
        listDetails.addEventListener('toggle', () => {
            if (listDetails.open) {
                advDetails.open = false;
                if (!chartState.lineVisibility.phase) {
                    chartState.lineVisibility.phase = true;
                    const legendItem = document.querySelector('.legend-line-item[data-line-type="phase"]');
                    if (legendItem) legendItem.classList.remove('legend-item-hidden');
                    eventBus.emit(EVENTS.LINE_VISIBILITY_CHANGED, { lineType: 'phase', visible: true });
                }
            }
        });
        advDetails.addEventListener('toggle', () => {
            if (advDetails.open) listDetails.open = false;
        });
    }
}

// Export functions for ES modules
export function isPhaseToolActive() {
    return phaseLineState.active;
}

export {
    init
};
