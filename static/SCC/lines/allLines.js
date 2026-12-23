
import { chartState } from '../chartState.js';
import { HIDDEN_LINE_MAPS, COLORS, RANGE_DIRECTION } from '../config.js';
import { icons } from '../ui/icons.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { getLineDefaults } from '../ui/lineSettingsModal.js';

const lineTypes = { CelLines: 'change', AimLines: 'aim', PhaseLines: 'phase' };

function updateEye(button, type, hidden) {
    const name = type === 'change' ? 'trendline' : `${type} line`;
    button.title = `${hidden ? 'Show' : 'Hide'} ${name}`;
    button.setAttribute('aria-label', button.title);
    button.innerHTML = hidden ? icons.otherEyeSlash(20) : icons.otherEye(20);
    button.classList.toggle('opacity-0', !hidden);
    button.classList.toggle('text-gray-500', hidden);
    button.classList.toggle('text-gray-300', !hidden);
}

function rowButton(action, className) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = action;
    button.className = `p-1.5 rounded shrink-0 ${className}`;
    return button;
}

function visibilityButton(type, id) {
    const button = rowButton('toggle-line-visibility', 'hover:text-brand hover:bg-brand/10 transition-opacity group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 [@media(any-pointer:coarse)]:opacity-100');
    updateEye(button, type, chartState.lineVisibility[HIDDEN_LINE_MAPS[type]]?.[id] === true);
    return button;
}

function changeButtons(name) {
    const buttons = document.createElement('div');
    buttons.className = 'flex gap-1 shrink-0 w-0 -ml-1 overflow-hidden group-hover/row:w-auto group-hover/row:ml-0 group-has-[:focus-visible]/row:w-auto group-has-[:focus-visible]/row:ml-0 [@media(any-pointer:coarse)]:w-auto [@media(any-pointer:coarse)]:ml-0';
    const edit = rowButton(`${name}-edit`, 'text-gray-300 hover:text-brand hover:bg-brand/10');
    edit.title = 'Edit';
    edit.innerHTML = icons.pencil(20);
    const remove = rowButton(`${name}-remove`, 'text-gray-300 hover:text-red-600 hover:bg-red-50');
    remove.title = 'Remove';
    remove.innerHTML = icons.otherTrash(20);
    buttons.append(edit, remove);
    return buttons;
}

/** @param {string} text @param {string} className */
export function rowText(text, className) {
    const element = document.createElement('div');
    element.className = `truncate ${className}`;
    element.textContent = text;
    element.title = text;
    return element;
}

/**
 * @param {{type: 'change'|'aim'|'phase', name: string, id: number|string, heading: HTMLElement|null, details: HTMLElement[]}} line
 * @returns {HTMLElement}
 */
export function lineRow({ type, name, id, heading, details }) {
    const row = document.createElement('div');
    row.className = 'px-2 py-1.5 text-xs hover:bg-gray-50 cursor-pointer group/row';
    row.dataset[`${name}Id`] = id;
    if (heading) row.append(heading);

    const text = document.createElement('div');
    text.className = 'flex-1 min-w-0';
    text.append(...details);
    const below = document.createElement('div');
    below.className = 'flex items-center gap-1';
    below.append(text, changeButtons(name), visibilityButton(type, id));
    row.append(below);
    return row;
}

export function handleVisibilityClick(target, lineType, lineId) {
    const button = target.closest('[data-action="toggle-line-visibility"]');
    if (!button) return false;
    const hiddenIds = chartState.lineVisibility[HIDDEN_LINE_MAPS[lineType]] ??= {};
    const visible = hiddenIds[lineId] === true;
    if (visible) delete hiddenIds[lineId];
    else hiddenIds[lineId] = true;
    updateEye(button, lineType, !visible);
    eventBus.emit(EVENTS.LINE_VISIBILITY_CHANGED, { lineType, lineId, visible });
    return true;
}

/**
 * @param {string} direction
 * @param {Date} verticalLineDate
 * @param {number} verticalLineSiloId
 * @param {number} verticalLineY
 * @param {Date} horizontalEndDate
 * @param {number} horizontalEndSiloId
 * @param {string} text
 * @param {Array<number>} shapeIndices
 * @param {number} annotationIndex
 */
function phaseLineMetadata(direction, verticalLineDate, verticalLineSiloId, verticalLineY,
                           horizontalEndDate, horizontalEndSiloId, text, shapeIndices, annotationIndex) {
    const defaults = getLineDefaults('phase');
    return {
        id: Date.now(),
        direction: direction,
        verticalLineDate: verticalLineDate,
        verticalLineSiloId: verticalLineSiloId,
        verticalLineY: verticalLineY,
        horizontalEndDate: horizontalEndDate,
        horizontalEndSiloId: horizontalEndSiloId,
        text: text,
        style: {
            color: defaults.color,
            width: defaults.width,
            dash: defaults.dash,
            fontColor: defaults.fontColor,
            fontSize: defaults.fontSize
        },
        shapeIndices: shapeIndices,
        annotationIndex: annotationIndex
    };
}

/**
 * @param {string} direction
 * @param {Date} date1
 * @param {number} siloId1
 * @param {number} y1
 * @param {Date} date2
 * @param {number} siloId2
 * @param {number} y2
 * @param {string} text
 * @param {Array<number>} shapeIndices
 * @param {number} annotationIndex
 */
function aimLineMetadata(direction, date1, siloId1, y1, date2, siloId2, y2, text, shapeIndices, annotationIndex) {
    const defaults = getLineDefaults('aim');
    return {
        id: Date.now(),
        direction: direction,
        date1: date1,
        siloId1: siloId1,
        y1: y1,
        date2: date2,
        siloId2: siloId2,
        y2: y2,
        text: text,
        style: {
            color: defaults.color,
            width: defaults.width,
            dash: defaults.dash,
            fontColor: defaults.fontColor,
            fontSize: defaults.fontSize
        },
        shapeIndices: shapeIndices,
        annotationIndex: annotationIndex
    };
}

/**
 * @param {Date|string} from
 * @param {number} siloId1
 * @param {number} low
 * @param {Date|string} to
 * @param {number} siloId2
 * @param {number} high
 * @param {string} [text]
 */
export function rangeGoalMetadata(from, siloId1, low, to, siloId2, high, text = '') {
    return inRangeColor(aimLineMetadata(RANGE_DIRECTION, from, siloId1, low, to, siloId2, high, text, [], null));
}

/**
 * @param {Date|string} from
 * @param {number} siloId1
 * @param {Date|string} to
 * @param {number} siloId2
 * @param {string} [text]
 */
export function dateRangeMetadata(from, siloId1, to, siloId2, text = '') {
    const top = 10 ** chartState.yDecades[1];
    return inRangeColor(phaseLineMetadata(RANGE_DIRECTION, from, siloId1, top, to, siloId2, text, [], null));
}

/** @param {object} metadata */
function inRangeColor(metadata) {
    metadata.style.color = COLORS.RANGE;
    return metadata;
}

/**
 * @param {string} lineType
 * @param {number} lineId
 * @returns {boolean}
 */
function removeLine(lineType, lineId, { save = true } = {}) {
    if (!chartState[lineType]?.[lineId]) return false;

    if (!['PhaseLines', 'AimLines', 'CelLines', 'LineCuts', 'TextNotes'].includes(lineType)) {
        console.error(`Unknown line type: ${lineType}`);
        return false;
    }

    // Cut lines don't have shapes/annotations in the same way - they affect data aggregation
    if (lineType === 'LineCuts') {
        delete chartState[lineType][lineId];
        // Trigger chart refresh to recalculate aggregations
        eventBus.emit(EVENTS.DATA_CHART_REFRESH);
        eventBus.emit(EVENTS.LINE_REMOVED, { lineType, lineId, save });
        return true;
    }

    if (lineTypes[lineType]) delete chartState.lineVisibility[HIDDEN_LINE_MAPS[lineTypes[lineType]]]?.[lineId];
    delete chartState[lineType][lineId];
    eventBus.emit(EVENTS.LINE_REMOVED, { lineType, lineId, save });
    return true;
}

eventBus.subscribe(EVENTS.COUNT_SERIES_REMOVING, ({ id }) => {
    for (const [lineId, line] of Object.entries(chartState.CelLines)) {
        if (line.seriesKey === id) removeLine('CelLines', lineId, { save: false });
    }
}, true);

export {
    phaseLineMetadata,
    aimLineMetadata,
    removeLine
};
