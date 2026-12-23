
import { chartState } from '../chartState.js';
import { defaultYDecades, LEGEND_POSITION_LABELS, LEGEND_SNAP_PX } from '../config.js';
import { icons } from './icons.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { getEngine, isSeriesRevealed } from '../engine/liveChart.js';
import { fanMinYDecades } from '../engine/frame.js';
import { combineOf } from '../series/calculatedSeries.js';
import { markerSvg as getMarkerSVG, legendItems, legendSlots, legendWidthLimits, legendScale } from '../engine/overlays.js';
import { registerHitTest } from '../util/chartPointer.js';
import { attachTooltip } from './initIcons.js';
import { isDistributionMode, linesOnChart } from '../util/silos.js';

/** @param {HTMLElement} container */
function attachItemTooltips(container) {
    const items = legendItems(chartState, isSeriesRevealed);
    container.querySelectorAll('.legend-item').forEach(div => {
        const item = items.find(i => i.baseSeriesKey === div.dataset.baseKey && i.aggId === div.dataset.aggId);
        const label = div.querySelector('.legend-label');
        const noteIcon = div.querySelector('.legend-note-icon');
        if (label) attachTooltip(label, () => label.scrollWidth > label.clientWidth ? label.textContent : '');
        if (noteIcon) attachTooltip(noteIcon, () => item?.config.notes || 'Edit series');
    });
}

/**
 * @param {Object<string, {left: number, top: number}>} slots
 * @param {HTMLElement} container
 * @returns {string|null}
 */
function nearestSlot(slots, container) {
    let nearest = null;
    let bestDistance = LEGEND_SNAP_PX;
    for (const [name, slot] of Object.entries(slots)) {
        const distance = Math.hypot(container.offsetLeft - slot.left, container.offsetTop - slot.top);
        if (distance <= bestDistance) {
            bestDistance = distance;
            nearest = name;
        }
    }
    return nearest;
}

/**
 * @param {{slots: Object<string, {left: number, top: number}>, marks: HTMLElement}} drag
 * @param {HTMLElement} container
 * @param {PointerEvent} e
 * @returns {string|null}
 */
function dropSlot(drag, container, e) {
    const pill = [...drag.marks.children].find(p => {
        const r = p.getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    });
    return pill?.dataset.anchor ?? nearestSlot(drag.slots, container);
}

/**
 * @param {HTMLElement} host
 * @param {Object<string, {left: number, top: number, width: number, height: number}>} slots
 * @returns {HTMLElement}
 */
function showSlotMarks(host, slots) {
    const marks = document.createElement('div');
    marks.className = 'anchor-marks legend-anchor-marks';
    host.appendChild(marks);
    for (const [name, slot] of Object.entries(slots)) {
        const pill = document.createElement('div');
        pill.className = 'anchor-mark';
        pill.dataset.anchor = name;
        pill.textContent = LEGEND_POSITION_LABELS[name];
        marks.appendChild(pill);
        pill.style.left = (slot.left + (slot.width - pill.offsetWidth) / 2) + 'px';
        pill.style.top = (slot.top + (slot.height - pill.offsetHeight) / 2) + 'px';
    }
    return marks;
}

/**
 * @param {HTMLElement} marks
 * @param {string|null} name
 */
function highlightSlot(marks, name) {
    for (const pill of marks.children) pill.classList.toggle('active', pill.dataset.anchor === name);
}

/**
 * @param {HTMLElement} container
 * @param {string|null} slot
 */
function saveDragPosition(container, slot) {
    const engine = getEngine();
    if (!engine?.frame) return;

    if (slot) {
        chartState.legend.position = slot;
        chartState.legend.customPosition = null;
    } else {
        const { left, top, width, height } = engine.plotBox;
        chartState.legend.customPosition = {
            xFrac: (container.offsetLeft - left) / width,
            yFrac: (container.offsetTop - top) / height
        };
    }

    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
}

/** @param {number|null} width unscaled pixels; null fits the legend to its labels */
function setLegendWidth(width) {
    chartState.legend.width = width === null ? null : Math.round(width);
    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
}

/** @param {string} lineType */
function toggleLineVisibility(lineType) {
    // Grid is an object with three states — legend flips all at once
    if (lineType === 'grid') {
        const g = chartState.lineVisibility.grid;
        const anyOn = g.dateLines || g.countLines || g.minorGrid;
        const newState = !anyOn;
        g.dateLines = newState;
        g.countLines = newState;
        g.minorGrid = newState;

        const legendItem = document.querySelector(`.legend-line-item[data-line-type="grid"]`);
        if (legendItem) {
            legendItem.classList.toggle('legend-item-hidden', !newState);
        }

        setTimeout(() => eventBus.emit(EVENTS.CHART_GRID_VISIBILITY_CHANGED, { visible: newState }), 0);
        return;
    }

    chartState.lineVisibility[lineType] = !chartState.lineVisibility[lineType];

    // Update UI
    const legendItem = document.querySelector(`.legend-line-item[data-line-type="${lineType}"]`);
    if (legendItem) {
        legendItem.classList.toggle('legend-item-hidden', !chartState.lineVisibility[lineType]);
    }

    eventBus.emit(EVENTS.LINE_VISIBILITY_CHANGED, { lineType, visible: chartState.lineVisibility[lineType] });
}

function renderCustomLegend() {
    getEngine()?.invalidate('legend');
}

/** @param {{legend: boolean}} payload */
function afterRender(payload) {
    const container = document.getElementById('custom-legend');
    if (!container || !payload?.legend) return;
    const legendToggleBtn = document.getElementById('toggle-legend');
    if (legendToggleBtn) legendToggleBtn.style.display = container.querySelector('.legend-item') ? '' : 'none';
    attachItemTooltips(container);
}

/**
 * @param {string} baseKey
 * @param {string} aggId
 * @param {boolean} visible
 */
function setSeriesVisibility(baseKey, aggId, visible) {
    (chartState.seriesVisibility[baseKey] ??= {})[aggId] = visible;
    const legendItem = document.querySelector(`.legend-item[data-base-key="${baseKey}"][data-agg-id="${aggId}"]`);
    if (legendItem) legendItem.classList.toggle('legend-item-hidden', !visible);
    eventBus.emit(EVENTS.SERIES_VISIBILITY_CHANGED, { baseKey, aggId, visible });
}

/**
 * @param {string} baseKey
 * @param {string} aggId
 */
function toggleSeriesVisibility(baseKey, aggId) {
    setSeriesVisibility(baseKey, aggId, chartState.seriesVisibility[baseKey]?.[aggId] === false);
}

/** @param {string} seriesKey @returns {string[]} */
function ownRowsOf(seriesKey) {
    const rows = chartState.traceStyles?.[seriesKey] || {};
    return Object.keys(rows).filter(aggId => !combineOf(rows[aggId]));
}

/** @param {string} seriesKey @returns {boolean} */
function isSeriesShown(seriesKey) {
    return ownRowsOf(seriesKey)
        .some(aggId => chartState.seriesVisibility?.[seriesKey]?.[aggId] !== false);
}

/**
 * @param {string} seriesKey
 * @param {boolean} visible
 */
function setSeriesShown(seriesKey, visible) {
    ownRowsOf(seriesKey).forEach(aggId => {
        if ((chartState.seriesVisibility[seriesKey]?.[aggId] !== false) !== visible) setSeriesVisibility(seriesKey, aggId, visible);
    });
}

/** @param {boolean} visible */
function toggleLegend(visible) {
    const container = document.getElementById('custom-legend');
    if (!container) return;

    chartState.legend.show = visible;
    renderCustomLegend();

    // Notify bus (triggers auto-save for this preference change)
    eventBus.emit(EVENTS.UI_LEGEND_VISIBILITY_CHANGED, { visible });
}

function init() {
    const container = document.getElementById('custom-legend');
    if (container) {
        registerHitTest({
            name: 'legend',
            test: (div, clientX, clientY, e) => !!e?.target?.closest?.('#custom-legend')
        });

        // Still needed for the drawing tools' own bubble-phase click listeners
        // on the chart div; the pointer owner listens in capture phase.
        container.addEventListener('click', (e) => {
            e.stopPropagation();
            const item = e.target.closest('.legend-item');
            if (!item || item.classList.contains('legend-line-item')) return;
            if (e.target.closest('.legend-note-icon')) {
                eventBus.emit(EVENTS.UI_SERIES_EDIT_REQUESTED, { seriesKey: item.dataset.baseKey, aggId: item.dataset.aggId });
            } else {
                toggleSeriesVisibility(item.dataset.baseKey, item.dataset.aggId);
            }
        });

        let drag = null;
        let resize = null;

        container.addEventListener('dblclick', (e) => {
            if (!e.target.closest('.legend-resize-grip')) return;
            e.stopPropagation();
            setLegendWidth(null);
        });

        container.addEventListener('pointerdown', (e) => {
            const grip = e.target.closest('.legend-resize-grip');
            if (!grip && !e.target.closest('.legend-drag-handle')) return;
            const engine = getEngine();
            if (!engine?.frame) return;
            e.stopPropagation();
            e.preventDefault();
            container.setPointerCapture(e.pointerId);
            if (grip) {
                container.classList.add('resizing');
                resize = {
                    startX: e.clientX,
                    startWidth: container.offsetWidth,
                    startLeft: container.offsetLeft,
                    side: grip.dataset.side,
                    limits: legendWidthLimits(engine.frame),
                    scale: legendScale(engine.frame).scale
                };
                return;
            }
            container.classList.add('dragging');
            const slots = legendSlots(container, engine.frame, engine.legendOutsideAnchor());
            drag = {
                startX: e.clientX,
                startY: e.clientY,
                startLeft: container.offsetLeft,
                startTop: container.offsetTop,
                slots,
                marks: showSlotMarks(engine.host, slots)
            };
            highlightSlot(drag.marks, nearestSlot(slots, container));
        });

        container.addEventListener('pointermove', (e) => {
            if (resize) {
                e.stopPropagation();
                const { startX, startWidth, startLeft, side, limits } = resize;
                const dx = side === 'left' ? startX - e.clientX : e.clientX - startX;
                const width = Math.max(limits.min, Math.min(limits.max, startWidth + dx));
                container.style.width = width + 'px';
                container.style.maxWidth = 'none';
                if (side === 'left') container.style.left = (startLeft + startWidth - width) + 'px';
                resize.width = width;
                return;
            }
            if (!drag) return;
            e.stopPropagation();
            container.style.left   = (drag.startLeft + e.clientX - drag.startX) + 'px';
            container.style.top    = (drag.startTop  + e.clientY - drag.startY) + 'px';
            container.style.right  = 'auto';
            container.style.bottom = 'auto';
            highlightSlot(drag.marks, dropSlot(drag, container, e));
        });

        const endDrag = (e) => {
            if (resize) {
                const { width, scale } = resize;
                resize = null;
                container.classList.remove('resizing');
                if (width !== undefined) setLegendWidth(width / scale);
                return;
            }
            if (!drag) return;
            const slot = dropSlot(drag, container, e);
            drag.marks.remove();
            drag = null;
            container.classList.remove('dragging');
            saveDragPosition(container, slot);
        };

        container.addEventListener('pointerup',     endDrag);
        container.addEventListener('pointercancel', endDrag);
    }

    // Line visibility toolbar buttons
    const lineButtonConfig = [
        { id: 'toggle-aim',        key: 'aim',    label: 'Count markers', icon: icons.aimDiagonal(20, false)  },
        { id: 'toggle-phase',      key: 'phase',  label: 'Event markers', icon: icons.phaseTextTop(20, false) },
        { id: 'toggle-trendlines', key: 'change', label: 'Trendlines',    icon: icons.scatterLine(20)         },
        { id: 'toggle-trend-labels', key: 'trendLabels', label: 'Trend rate labels', icon: icons.trendRateLabel(20) },
        { id: 'toggle-grid',       key: 'grid',   label: 'Grid',          icon: icons.grid(20)                },
    ];

    const lineButtonMap = {};

    // Maps toolbar keys to their chartState collections (only keys that have objects to count)
    const linePresenceMap = { aim: 'AimLines', phase: 'PhaseLines', change: 'CelLines', trendLabels: 'CelLines' };

    function updateLineButtonState(key) {
        const entry = lineButtonConfig.find(c => c.key === key);
        const btn = lineButtonMap[key];
        if (!entry || !btn) return;
        const visible = key === 'grid'
            ? (chartState.lineVisibility.grid.dateLines || chartState.lineVisibility.grid.countLines || chartState.lineVisibility.grid.minorGrid)
            : chartState.lineVisibility[key] && !(linePresenceMap[key] === 'CelLines' && isDistributionMode(chartState));
        btn.classList.toggle('line-hidden', !visible);
        btn.title = (visible ? 'Hide ' : 'Show ') + entry.label;
    }

    function updateLineButtonPresence(key) {
        const btn = lineButtonMap[key];
        if (!btn) return;
        const stateKey = linePresenceMap[key];
        if (!stateKey) return;
        btn.style.display = linesOnChart(chartState, stateKey).length > 0 ? '' : 'none';
    }

    function updateTrendButtonsPresence() {
        updateLineButtonPresence('change');
        updateLineButtonPresence('trendLabels');
    }

    lineButtonConfig.forEach(({ id, key, icon }) => {
        const btn = document.getElementById(id);
        if (!btn) return;
        btn.innerHTML = icon;
        lineButtonMap[key] = btn;
        updateLineButtonState(key);
        updateLineButtonPresence(key);
        btn.addEventListener('click', () => {
            toggleLineVisibility(key);
            if (key === 'grid') updateLineButtonState('grid');
        });
    });

    function syncTrendButtonAvailability() {
        for (const key of ['change', 'trendLabels']) {
            if (lineButtonMap[key]) lineButtonMap[key].disabled = isDistributionMode(chartState);
            updateLineButtonState(key);
        }
    }
    eventBus.subscribe(EVENTS.SILO_MODE_CHANGED, syncTrendButtonAvailability);
    syncTrendButtonAvailability();

    // Keep button states in sync when visibility changes come from any source
    eventBus.subscribe(EVENTS.LINE_VISIBILITY_CHANGED, ({ lineType }) => {
        updateLineButtonState(lineType);
    }, true);
    eventBus.subscribe(EVENTS.CHART_GRID_VISIBILITY_CHANGED, () => {
        updateLineButtonState('grid');
    });

    // Show buttons when lines of that type are added for the first time
    eventBus.subscribe(EVENTS.LINE_AIM_SAVED,   () => updateLineButtonPresence('aim'));
    eventBus.subscribe(EVENTS.LINE_PHASE_SAVED, () => updateLineButtonPresence('phase'));
    eventBus.subscribe(EVENTS.LINE_CEL_SAVED,   updateTrendButtonsPresence);

    // Hide buttons when the last line of a type is removed
    const removedLineTypeToKey = { AimLines: 'aim', PhaseLines: 'phase' };
    eventBus.subscribe(EVENTS.LINE_REMOVED, ({ lineType }) => {
        if (lineType === 'CelLines') updateTrendButtonsPresence();
        const key = removedLineTypeToKey[lineType];
        if (key) updateLineButtonPresence(key);
    }, true);

    // After import, lines of any type may have been added
    eventBus.subscribe(EVENTS.DATA_IMPORT_COMPLETED, () => {
        updateLineButtonPresence('aim');
        updateLineButtonPresence('phase');
        updateTrendButtonsPresence();
    });

    // Legend visibility toolbar button
    const legendBtn = document.getElementById('toggle-legend');
    if (legendBtn) {
        legendBtn.innerHTML = icons.legend(20);
        const syncLegendBtn = (visible) => {
            legendBtn.classList.toggle('line-hidden', !visible);
            legendBtn.title = (visible ? 'Hide' : 'Show') + ' legend';
        };
        syncLegendBtn(chartState.legend.show);
        legendBtn.addEventListener('click', () => toggleLegend(!chartState.legend.show));
        eventBus.subscribe(EVENTS.UI_LEGEND_VISIBILITY_CHANGED, ({ visible }) => syncLegendBtn(visible), true);
    }

    // Celeration fan visibility toolbar button
    const fanBtn = document.getElementById('toggle-fan');
    let syncFanBtn = null;
    if (fanBtn) {
        fanBtn.innerHTML = icons.otherCeleration(20);
        syncFanBtn = (visible = chartState.fanVisible, frameOverrides = { yDecades: chartState.yDecades }) => {
            const frame = getEngine()?.frame ? getEngine().predictFrame(frameOverrides) : null;
            const fits = frame ? frame.fanFits : true;
            const shown = visible && fits && !isDistributionMode(chartState);
            fanBtn.classList.toggle('line-hidden', !shown);
            fanBtn.disabled = isDistributionMode(chartState) || !fits;
            fanBtn.title = fits
                ? (shown ? 'Hide' : 'Show') + ' celeration fan'
                : `Celeration fan needs a Y range of at least ${fanMinYDecades(frame.zoom)} decades`;
        };
        syncFanBtn();
        fanBtn.addEventListener('click', () => {
            eventBus.emit(EVENTS.FAN_VISIBILITY_CHANGED, { visible: !chartState.fanVisible });
        });
        eventBus.subscribe(EVENTS.FAN_VISIBILITY_CHANGED, ({ visible }) => syncFanBtn(visible), true);
        eventBus.subscribe(EVENTS.Y_DECADES_CHANGED, (yDecades) => syncFanBtn(undefined, { yDecades }), true);
        eventBus.subscribe(EVENTS.CELERATION_ZOOM_CHANGED, (celerationZoom) => syncFanBtn(undefined, {
            celerationZoom, yDecades: defaultYDecades(chartState.minuteChart, celerationZoom)
        }), true);
        eventBus.subscribe(EVENTS.SILO_MODE_CHANGED, () => syncFanBtn());
    }

    // Re-sync all toolbar buttons after chart loads — init runs at DOMContentLoaded
    // using default chartState values, but loadChart() overwrites them asynchronously.
    const syncToolbar = () => {
        for (const { key } of lineButtonConfig) updateLineButtonState(key);
        updateLineButtonPresence('aim');
        updateLineButtonPresence('phase');
        updateTrendButtonsPresence();
        syncTrendButtonAvailability();
        if (legendBtn) legendBtn.classList.toggle('line-hidden', !chartState.legend.show);
        syncFanBtn?.();
    };
    for (const event of [EVENTS.STORAGE_CHART_LOADED, EVENTS.UNDO_PERFORMED, EVENTS.REDO_PERFORMED, EVENTS.SILO_ALLOCATION_CHANGED]) {
        eventBus.subscribe(event, syncToolbar);
    }

    eventBus.subscribe(EVENTS.UI_LEGEND_RENDER, () => {
        renderCustomLegend();
    });

    eventBus.subscribe(EVENTS.CHART_RENDERED, afterRender, true);

    const modeToLineType = {
        [EVENTS.MODE_PHASE_ACTIVATE]: 'phase',
        [EVENTS.MODE_AIM_ACTIVATE]: 'aim',
        [EVENTS.MODE_CEL_ACTIVATE]: 'change'
    };

    for (const [event, key] of Object.entries(modeToLineType)) {
        eventBus.subscribe(event, () => {
            if (chartState.lineVisibility[key]) return;

            chartState.lineVisibility[key] = true;
            updateLineButtonState(key);
            eventBus.emit(EVENTS.LINE_VISIBILITY_CHANGED, { lineType: key, visible: true });
        });
    }
}

export {
    toggleLegend,
    setSeriesVisibility,
    toggleSeriesVisibility,
    isSeriesShown,
    setSeriesShown,
    setLegendWidth,
    init,
    getMarkerSVG
};
