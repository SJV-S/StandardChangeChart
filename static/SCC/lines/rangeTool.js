import { chartState } from '../chartState.js';
import { RANGE_DIRECTION } from '../config.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { getEngine } from '../engine/liveChart.js';
import { showAimLineEditor } from '../ui/aimLineEditor.js';
import { applySvgCursor, icons, restoreCursor } from '../ui/icons.js';
import { showPhaseLineEditor } from '../ui/phaseLineEditor.js';
import { createToast } from '../ui/toaster.js';
import { lineDate, xPositionToDate } from '../util/dates.js';
import { getChartDiv } from '../util/dom.js';
import { siloIdForX } from '../util/silos.js';
import { addAimLine } from './aimLines.js';
import { dateRangeMetadata, rangeGoalMetadata } from './allLines.js';
import { startAreaDrag } from './areaDrag.js';
import { addPhaseLine } from './phaseLines.js';

const DRAFT_STYLE = { fill: 'rgba(245, 158, 11, 0.25)', guide: 'rgba(245, 158, 11, 0.6)' };
const VALUE_DIGITS = 2;

/** @type {{stopDrag: Function, toast: HTMLElement}|null} */
let active = null;

export function isRangeToolActive() {
    return active !== null;
}

/** A Weekly chart has a fifth column in months that have only four weeks. @param {number} x @returns {string|Date} */
const dateAt = x => lineDate(chartState, xPositionToDate(chartState, x) ?? xPositionToDate(chartState, x - 1));

/** @param {number} value */
const rounded = value => Number(value.toPrecision(VALUE_DIGITS));

const TOOLS = {
    goal: {
        prompt: 'Drag a box over the dates and values',
        withValues: true,
        save({ x0, x1, y0, y1 }) {
            const metadata = rangeGoalMetadata(dateAt(x0), siloIdForX(chartState, x0), rounded(y0), dateAt(x1), siloIdForX(chartState, x1), rounded(y1));
            addAimLine(metadata);
            showAimLineEditor(metadata.id, { focusLabel: true });
        },
    },
    event: {
        prompt: 'Drag across the dates',
        withValues: false,
        save({ x0, x1 }) {
            const metadata = dateRangeMetadata(dateAt(x0), siloIdForX(chartState, x0), dateAt(x1), siloIdForX(chartState, x1));
            addPhaseLine(metadata);
            showPhaseLineEditor(metadata.id, { focusLabel: true });
        },
    },
};

/** @param {{prompt: string, withValues: boolean, save: Function}} tool */
function activate({ prompt, withValues, save }) {
    const chartDiv = getChartDiv();
    if (!chartDiv || !getEngine()?.frame) return;
    eventBus.emit(EVENTS.MODE_ALL_DEACTIVATE);
    applySvgCursor(chartDiv, icons.scatterLine, { size: 32, hotspotX: 16, hotspotY: 16 });
    active = {
        stopDrag: startAreaDrag(chartDiv, {
            ...DRAFT_STYLE, withValues,
            onArea: area => {
                deactivate();
                save(area);
            },
        }),
        toast: createToast({ message: prompt, buttons: [{ label: 'Cancel', onClick: deactivate, type: 'secondary' }], layout: 'horizontal' }),
    };
}

function deactivate() {
    if (!active) return;
    active.stopDrag();
    active.toast?.remove();
    active = null;
    restoreCursor(getChartDiv());
}

export function init() {
    eventBus.subscribe(EVENTS.MODE_AIM_ACTIVATE, ({ direction }) => { if (direction === RANGE_DIRECTION) activate(TOOLS.goal); }, true);
    eventBus.subscribe(EVENTS.MODE_PHASE_ACTIVATE, ({ direction }) => { if (direction === RANGE_DIRECTION) activate(TOOLS.event); }, true);
    eventBus.subscribe(EVENTS.MODE_ALL_DEACTIVATE, deactivate);
}
