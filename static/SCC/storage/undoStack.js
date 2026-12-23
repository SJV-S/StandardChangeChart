
import { chartState, perChartMap } from '../chartState.js';
import { eventBus, EVENTS, EVENT_CATEGORIES } from '../eventBus.js';
import { LIMITS } from '../config.js';
import { reviveDates, saveAndSync } from './chartStorage.js';
import { isNamePiece, writePieces } from './pieces.js';
import { getEngine } from '../engine/liveChart.js';

// Identity/sync fields and messages, which must never be touched by undo/redo. Everything
// else in a chart is tracked automatically (safe default for new fields).
const EXCLUDED_FIELDS = new Set([
    'id', 'chartKey', 'shared', 'lastModified',
    'publicKey', 'ownerName', 'acceptingEdits', 'memberNames', 'teamNames',
    'collaborators', 'notes', '_schemaVersion', '_sections', '_protocol7'
]);

const histories = perChartMap();

/**
 * `received` holds what sync brought in, in order. Each step knows how much of it it has, and gets the rest when it is
 * gone back to, so undo reverts only this device's own edits.
 * @typedef {{chart: object, seen: number}} Step
 * @typedef {{stack: Step[], pointer: number, suppress: boolean, busy: boolean, pending: boolean, received: {changes: Map, versions: object}[]}} History
 */

/** @returns {History} */
const newHistory = () => ({ stack: [], pointer: -1, suppress: false, busy: false, pending: false, received: [] });

/**
 * @param {object} state
 * @returns {History}
 */
function historyOf(state) {
    if (!histories.has(state)) histories.set(state, newHistory());
    return histories.get(state);
}

/** @param {object} state @param {History} history @returns {Step} */
const stepOf = (state, history) => ({ chart: snapshotOf(state), seen: history.received.length });

/**
 * Take in what another device changed, without making it a step of its own.
 * @param {object} state already showing the changes
 * @param {import('./pieces.js').Changes} changes
 * @param {Record<string, Array>} versions the stored chart's
 */
export function receive(state, changes, versions) {
    const history = historyOf(state);
    commitPending(state);
    const tracked = new Map([...changes].filter(([text]) => {
        const key = JSON.parse(text);
        return !isNamePiece(key) && key[0] !== 'note';
    }));
    if (!tracked.size) return;
    history.received.push({ changes: tracked, versions });
    if (history.pointer < 0) return;
    history.stack[history.pointer] = stepOf(state, history);
}

/**
 * @param {object} state
 * @returns {object}
 */
function snapshotOf(state) {
    const clone = structuredClone(state);
    for (const key of EXCLUDED_FIELDS) delete clone[key];
    return clone;
}

/**
 * @param {object} state
 * @param {History} history
 * @param {Step} step
 */
function applyStep(state, history, step) {
    for (const { changes, versions } of history.received.slice(step.seen)) writePieces(step.chart, changes, versions);
    step.seen = history.received.length;
    Object.assign(state, structuredClone(step.chart));
    reviveDates(state);
}

/** @param {object} state */
function emitStackChanged(state) {
    eventBus.emit(EVENTS.UNDO_STACK_CHANGED, { canUndo: canUndo(state), canRedo: canRedo(state) });
}

/** @param {object} state */
function commitPush(state) {
    const history = historyOf(state);
    if (history.suppress) return;
    history.stack = history.stack.slice(0, history.pointer + 1);
    history.stack.push(stepOf(state, history));
    if (history.stack.length > LIMITS.UNDO_STACK_MAX_DEPTH) history.stack.shift();
    history.pointer = history.stack.length - 1;
    emitStackChanged(state);
}

// Changes made in the same turn, such as the several events one action emits, become one undo step.
/** @param {object} state */
function scheduleCommit(state) {
    const history = historyOf(state);
    if (history.suppress || history.pending) return;
    history.pending = true;
    queueMicrotask(() => commitPending(state));
}

/** @param {object} state */
function commitPending(state) {
    const history = historyOf(state);
    if (!history.pending) return;
    history.pending = false;
    commitPush(state);
}

/**
 * @param {object} state
 * @returns {boolean}
 */
export function canUndo(state) {
    commitPending(state);
    return historyOf(state).pointer > 0;
}

/**
 * @param {object} state
 * @returns {boolean}
 */
export function canRedo(state) {
    commitPending(state);
    const history = historyOf(state);
    return history.pointer < history.stack.length - 1;
}

export function refreshUncoveredVisuals() {
    getEngine()?.invalidate('restore');
}

/**
 * @param {object} state
 * @param {Object} identity
 * @param {-1|1} step
 * @param {string} performed
 */
async function move(state, identity, step, performed) {
    const history = historyOf(state);
    if (history.busy || !(step < 0 ? canUndo(state) : canRedo(state))) return;
    history.busy = true;
    history.suppress = true;
    try {
        history.pointer += step;
        applyStep(state, history, history.stack[history.pointer]);
        refreshUncoveredVisuals();
        await saveAndSync(state, identity); // durability — restoration survives immediate navigation
        // Defer so the button's re-enabled state paints before the
        // synchronous chart rebuild blocks the thread.
        setTimeout(() => eventBus.emit(EVENTS.DATA_CHART_REFRESH), 0);
        eventBus.emit(performed);
    } finally {
        history.busy = false;
        history.suppress = false;
        emitStackChanged(state);
    }
}

/**
 * @param {object} state
 * @param {Object} identity
 */
export function performUndo(state, identity) {
    return move(state, identity, -1, EVENTS.UNDO_PERFORMED);
}

/**
 * @param {object} state
 * @param {Object} identity
 */
export function performRedo(state, identity) {
    return move(state, identity, 1, EVENTS.REDO_PERFORMED);
}

/** @param {object} state */
export function foldIntoLatestStep(state) {
    const history = historyOf(state);
    if (history.suppress || history.pointer < 0) return;
    history.pending = false;
    history.stack[history.pointer] = stepOf(state, history);
}

/** @param {object} state */
export function reset(state) {
    histories.set(state, { ...newHistory(), stack: [{ chart: snapshotOf(state), seen: 0 }], pointer: 0 });
    emitStackChanged(state);
}

const UNDO_EXCLUDED_EVENTS = new Set([
    EVENTS.CHART_NAME_CHANGED,
    EVENTS.CHART_NOTES_CHANGED,
    EVENTS.LINE_EDITED, // the editor emits its style event when it closes, which makes one step of all edits
]);

eventBus.subscribeToCategory(EVENT_CATEGORIES.STATE_MUTATING, ({ event, data }) => {
    if (data?.save === false) return;
    if (UNDO_EXCLUDED_EVENTS.has(event)) return;
    scheduleCommit(chartState);
}, true);
