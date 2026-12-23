
import { eventBus, EVENTS } from '../eventBus.js';
import { getEngine } from '../engine/liveChart.js';
import { TIMING_MS } from '../config.js';
import { registerHitTest } from '../util/chartPointer.js';
import { mayEditOpenChart } from '../util/chartAccess.js';
import { noteTooltipUse } from '../ui/chartTooltip.js';
import { showCelLineEditor } from '../ui/celLineEditor.js';
import { showAimLineEditor } from '../ui/aimLineEditor.js';
import { showPhaseLineEditor } from '../ui/phaseLineEditor.js';
import { isCelToolActive } from './celLine.js';
import { isAimToolActive } from './aimLines.js';
import { isPhaseToolActive } from './phaseLines.js';
import { isRangeToolActive } from './rangeTool.js';
import { EDIT_HINT } from './lineLabels.js';

const TABS = { cel: 'trend', aim: 'goals', phase: 'events' };

const EDITORS = {
    cel: showCelLineEditor,
    aim: showAimLineEditor,
    phase: showPhaseLineEditor
};

// Lines currently mid-flash; re-clicks are ignored until the restore fires.
const flashingLines = new Set();
let hoveredKey = null;

/** @param {string} kind @param {string} id @returns {string} */
const highlightKey = (kind, id) => `${kind}:${id}`;

/** @param {string} kind @returns {string} */
const highlightKind = (kind) => kind === 'cel' ? 'flash-exact' : 'flash';

/** @param {string|null} key */
function setHoveredLine(key) {
    if (key === hoveredKey) return;
    const engine = getEngine();
    if (!engine) return;
    const previous = hoveredKey;
    hoveredKey = key;
    if (previous && !flashingLines.has(previous.replace(':', '-'))) engine.setHighlight(previous, null);
    if (key) engine.setHighlight(key, highlightKind(key.slice(0, key.indexOf(':'))));
}

/** @param {string} lineName */
function flashLine(lineName) {
    if (flashingLines.has(lineName)) return;
    const engine = getEngine();
    if (!engine?.frame) return;

    const dash = lineName.indexOf('-');
    const category = lineName.slice(0, dash);
    const idStr = lineName.slice(dash + 1);
    const key = highlightKey(category, idStr);
    flashingLines.add(lineName);
    engine.setHighlight(key, highlightKind(category));
    setTimeout(() => {
        flashingLines.delete(lineName);
        if (hoveredKey !== key) engine.setHighlight(key, null);
    }, TIMING_MS.LINE_FLASH_DURATION);

    const listAttr = category === 'phase' ? `[data-phase-id="${idStr}"]`
                   : category === 'aim'   ? `[data-aim-id="${idStr}"]`
                   : category === 'cel'   ? `[data-cel-id="${idStr}"]`
                   : null;
    if (listAttr) {
        const listRow = document.querySelector(listAttr);
        if (listRow) {
            listRow.style.backgroundColor = 'rgba(210, 40, 40, 0.12)';
            listRow.style.color = 'rgb(170, 30, 30)';
            setTimeout(() => {
                listRow.style.backgroundColor = '';
                listRow.style.color = '';
            }, TIMING_MS.LINE_FLASH_DURATION);
        }
    }
}

eventBus.subscribe(EVENTS.UI_LINE_FLASH_REQUESTED, ({ lineName }) => flashLine(lineName), true);

function anyToolActive() {
    return isCelToolActive() || isAimToolActive() || isPhaseToolActive() || isRangeToolActive();
}

function lineAt(clientX, clientY, target) {
    const engine = getEngine();
    if (!engine?.view.hoverEnabled || anyToolActive() || !engine.renderer.svg.contains(target)) return false;
    const hit = engine.hitTest(clientX, clientY);
    if (hit?.kind !== 'line') return false;
    const [kind, id] = hit.key.split(':');
    return EDITORS[kind] ? { kind, id, hit } : false;
}

function init() {
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && anyToolActive()) eventBus.emit(EVENTS.MODE_ALL_DEACTIVATE);
    });

    registerHitTest({
        name: 'line',
        cursor: 'pointer',
        test: (div, clientX, clientY, e) => lineAt(clientX, clientY, e?.target),
        tooltip: ({ kind, hit }) => (hit.label === EDIT_HINT && !mayEditOpenChart() ? null : { id: hit.label === EDIT_HINT ? kind : undefined, markup: hit.label, color: hit.color })
    });

    eventBus.subscribe(EVENTS.CHART_CLICKED, ({ target, targetDetail, fromDrag }) => {
        if (fromDrag || target !== 'line' || !mayEditOpenChart()) return;
        if (targetDetail.kind !== 'cel') noteTooltipUse(targetDetail.kind);
        eventBus.emit(EVENTS.NAV_TAB_REQUESTED, { tab: TABS[targetDetail.kind] });
        EDITORS[targetDetail.kind](targetDetail.id);
    }, true);

    eventBus.subscribe(EVENTS.CHART_POINTER_MOVED, ({ target, targetDetail, dragging }) => {
        if (dragging) return;
        setHoveredLine(target === 'line' ? highlightKey(targetDetail.kind, targetDetail.id) : null);
    }, true);
    eventBus.subscribe(EVENTS.CHART_POINTER_LEFT, () => setHoveredLine(null), true);
}

export { init, anyToolActive };
