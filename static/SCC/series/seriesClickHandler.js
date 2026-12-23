import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { getEngine } from '../engine/liveChart.js';
import { registerHitTest } from '../util/chartPointer.js';
import { mayEditOpenChart } from '../util/chartAccess.js';
import { isDistributionMode } from '../util/silos.js';
import { anyToolActive } from '../lines/lineClickHandler.js';
import { showChartTooltip, noteTooltipUse } from '../ui/chartTooltip.js';

const MENU_OFFSET_PX = 8;

let hoveredKey = null;
let menu = null;

/** @param {string|null} key */
function setHoveredSeries(key) {
    if (key === hoveredKey) return;
    const engine = getEngine();
    if (!engine) return;
    if (hoveredKey) engine.setHighlight(hoveredKey, null);
    hoveredKey = key;
    if (key) engine.setHighlight(key, 'flash');
}

function seriesAt(clientX, clientY, target) {
    const engine = getEngine();
    if (!engine?.view.hoverEnabled || anyToolActive() || !engine.renderer.svg.contains(target)) return false;
    const hit = engine.hitTest(clientX, clientY);
    return hit?.kind === 'series' ? { hit } : false;
}

function onOutsidePointer(e) {
    if (!menu?.contains(e.target)) closeMenu();
}

function onKey(e) {
    if (e.key === 'Escape') closeMenu();
}

function closeMenu() {
    if (!menu) return;
    menu.remove();
    menu = null;
    document.removeEventListener('pointerdown', onOutsidePointer, true);
    document.removeEventListener('keydown', onKey, true);
}

/**
 * @param {Array<[string, Function]>} items
 * @param {number} clientX
 * @param {number} clientY
 */
function openMenu(items, clientX, clientY) {
    closeMenu();
    menu = document.createElement('div');
    menu.className = 'fixed bg-white rounded-md shadow-lg border border-gray-200 py-1 text-sm';
    menu.style.zIndex = '1000';
    for (const [label, action] of items) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'block w-full text-left px-3 py-1.5 hover:bg-gray-100 whitespace-nowrap';
        button.textContent = label;
        button.addEventListener('click', () => {
            closeMenu();
            action();
        });
        menu.appendChild(button);
    }
    document.body.appendChild(menu);
    const { width, height } = menu.getBoundingClientRect();
    const left = clientX + MENU_OFFSET_PX + width <= window.innerWidth ? clientX + MENU_OFFSET_PX : clientX - MENU_OFFSET_PX - width;
    const top = Math.min(clientY + MENU_OFFSET_PX, window.innerHeight - height);
    menu.style.left = `${Math.max(0, left)}px`;
    menu.style.top = `${Math.max(0, top)}px`;
    document.addEventListener('pointerdown', onOutsidePointer, true);
    document.addEventListener('keydown', onKey, true);
}

/**
 * @param {object} hit engine.hitTest result of kind 'series'
 * @param {number} clientX
 * @param {number} clientY
 */
function onSeriesClicked(hit, clientX, clientY) {
    const editSeries = () => {
        noteTooltipUse('series');
        eventBus.emit(EVENTS.UI_SERIES_EDIT_REQUESTED, { seriesKey: hit.seriesKey, aggId: hit.aggId });
    };
    if (isDistributionMode(chartState)) {
        editSeries();
        return;
    }
    showChartTooltip(null);
    openMenu([
        ['Edit entries for this date', () => {
            noteTooltipUse('series');
            eventBus.emit(EVENTS.UI_ENTRY_EDIT_REQUESTED, { x: hit.dataX });
        }],
        ['Edit series', editSeries]
    ], clientX, clientY);
}

function init() {
    registerHitTest({
        name: 'series',
        cursor: 'pointer',
        test: (div, clientX, clientY, e) => seriesAt(clientX, clientY, e?.target),
        tooltip: ({ hit }) => ({ id: 'series', markup: hit.label, color: hit.color })
    });

    eventBus.subscribe(EVENTS.CHART_CLICKED, ({ target, targetDetail, fromDrag, clientX, clientY }) => {
        if (fromDrag || target !== 'series' || !mayEditOpenChart()) return;
        onSeriesClicked(targetDetail.hit, clientX, clientY);
    }, true);

    eventBus.subscribe(EVENTS.CHART_POINTER_MOVED, ({ target, targetDetail, dragging }) => {
        if (dragging) return;
        const hit = target === 'series' ? targetDetail.hit : null;
        setHoveredSeries(hit?.key || null);
        getEngine()?.showPointRing(hit?.point || null);
    }, true);
    eventBus.subscribe(EVENTS.CHART_POINTER_LEFT, () => {
        setHoveredSeries(null);
        getEngine()?.showPointRing(null);
    }, true);
}

export { init };
