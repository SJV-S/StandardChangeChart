
// Debug logger must be imported first to capture all logs

// Import state and functions from modules
import { chartState } from './chartState.js';
import { TIMING_MS, CHART_TYPE_CONFIG, CELERATION_ZOOMS, clampYDecades, defaultYDecades } from './config.js';
import './debug.js';
import { eventBus, EVENTS } from './eventBus.js';
import {
    submitEntry,
    setEntryDateInActiveSilo,
    updateTimingVisibility,
    init as dataEntryInit
} from './series/dataEntry.js';
import { initializeSeriesNav } from './series/traceStyles.js';
import { init as seriesFlashInit } from './series/seriesFlash.js';
import { getSnappedToday, updatePlotDateLabel, ensureSiloOrigins, changeChartType } from './util/dates.js';
import { initStartDateModal, initBinDayControl, syncBinDayControl } from './ui/startDateModal.js';
import { initDimensionsModal } from './ui/dimensionsModal.js';
import { init as siloControlsInit, renderSiloControls, tellHowToShowAgain } from './ui/siloControls.js';
import { entryPositions } from './engine/series.js';
import { init as siloLabelsInit } from './ui/siloLabels.js';
import { initLineSettingsModal } from './ui/lineSettingsModal.js';
import { adjustTimestamp, updateCurrentEntry, deleteCurrentEntry, init as dataUpdateInit } from './series/dataUpdate.js';
import {
    hideCounter,
    switchTab,
    switchDataSubtab,
    phaseTextTop,
    phaseTextBottom,
    aimDiagonal,
    aimHorizontal,
    aimRange,
    phaseRange,
    initKeyboardNavigation,
    initUndoRedo,
    init as navigationInit
} from './navigation.js';
import { initTrendTab } from './ui/trendTab.js';
import { initGoalsTab } from './ui/goalsTab.js';
import { initEventsTab } from './ui/eventsTab.js';
import { init as lineClickHandlerInit } from './lines/lineClickHandler.js';
import { init as seriesClickHandlerInit } from './series/seriesClickHandler.js';
import { init as chartTooltipInit } from './ui/chartTooltip.js';
import { init as phaseLinesInit } from './lines/phaseLines.js';
import { init as aimLinesInit } from './lines/aimLines.js';
import { init as rangeToolInit } from './lines/rangeTool.js';
import { init as celLineInit, TREND_BUTTONS } from './lines/celLine.js';
import { initFanDrag, peekFan, init as celerationFanInit } from './ui/celerationFan.js';
import { registerCreditPointer, peekCredits, init as creditInit } from './ui/credit.js';
import { registerChartUrlPointer, init as chartUrlInit } from './ui/chartUrl.js';
import { initChartPointer } from './util/chartPointer.js';
import { init as customLegendInit } from './ui/customLegend.js';
import { initialiseChart, getEngine } from './engine/liveChart.js';
import { showInitialMenuHint } from './ui/tooltip.js';
import { icons } from './ui/icons.js';
import { initIcons } from './ui/initIcons.js';
import { initSwatchPickers } from './ui/swatchPicker.js';
import { initializeShareTab } from './ui/share.js';
import { initChat } from './ui/chatPane.js';
import { init as crosshairInit } from './ui/crosshair.js';
import { init as chartZoomInit } from './ui/chartZoom.js';
import { init as panSliderInit, setupChartListener as panSliderSetupChart, peekSlider } from './ui/panSlider.js';
import { initImportUI, peekImport } from './import/importUI.js';
import { initResetSettings } from './ui/resetSettings.js';
import { getActiveIdentity } from '../Server/init.js';
import { saveAndSync } from './storage/chartStorage.js';
import { isEmbedMode } from './embed/embedState.js';

let pendingResizeObserver = null;
let drawnDimensions = null;
let shownChartType = null;

/** @returns {string} */
function dimensionsKey() {
    return JSON.stringify([chartState.containerHeight, chartState.chartWindow, chartState.yDecades, chartState.celerationZoom]);
}

export function initializeChart() {
    updateTimingVisibility();

    const chartScroll = document.getElementById('chart-scroll');
    if (chartScroll.clientWidth === 0 || chartScroll.clientHeight === 0) {
        if (!pendingResizeObserver) {
            pendingResizeObserver = new ResizeObserver(() => {
                if (chartScroll.clientWidth > 0 && chartScroll.clientHeight > 0) {
                    pendingResizeObserver.disconnect();
                    pendingResizeObserver = null;
                    initializeChart();
                }
            });
            pendingResizeObserver.observe(chartScroll);
        }
        return;
    }

    initialiseChart(chartState);
    drawnDimensions = dimensionsKey();

    initChartPointer();

    initFanDrag();
    registerCreditPointer();
    registerChartUrlPointer();

    // Show initial menu hint (skip if the menu panel itself is hidden, e.g.
    // embed mode with options.showMenu: false — nothing to hint at)
    setTimeout(() => {
        const menuContent = document.getElementById('chart-menu-content');
        if (menuContent?.classList.contains('hidden')) return;
        showInitialMenuHint();
    }, TIMING_MS.MENU_HINT_DELAY);

    initializeDateInputs();

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            eventBus.emit(EVENTS.DATA_CHART_REFRESH);

            // Set up pan slider last, after everything is initialized
            panSliderSetupChart();

            doDiscoveryPeek();
        });
    });
}

const PEEK_STORAGE_KEY = 'scc_peek_counts';
const PEEK_MAX = 7;

function doDiscoveryPeek() {
    let counts;
    try { counts = JSON.parse(localStorage.getItem(PEEK_STORAGE_KEY)) || {}; }
    catch { counts = {}; }

    const candidates = [
        { key: 'slider',  fn: peekSlider },
        { key: 'fan',     fn: peekFan },
        { key: 'credits', fn: peekCredits },
        { key: 'import',  fn: peekImport },
    ].filter(c => (counts[c.key] || 0) < PEEK_MAX);

    if (!candidates.length) return;

    const picked = candidates[Math.floor(Math.random() * candidates.length)];
    counts[picked.key] = (counts[picked.key] || 0) + 1;
    localStorage.setItem(PEEK_STORAGE_KEY, JSON.stringify(counts));

    picked.fn();
}

function initializeDateInputs() {
    setEntryDateInActiveSilo(getSnappedToday(chartState));

    // Update the "Plot Date" label based on chart type
    updatePlotDateLabel(chartState);

    initStartDateModal();
    initDimensionsModal();
    initBinDayControl();
    siloControlsInit();
}

document.addEventListener('DOMContentLoaded', () => {
    // Initialize event bus subscriptions for all modules
    // Order matters: subscribers must register before events are emitted
    lineClickHandlerInit();
    seriesClickHandlerInit();
    chartTooltipInit();
    dataEntryInit();
    dataUpdateInit();
    navigationInit();
    phaseLinesInit();
    aimLinesInit();
    rangeToolInit();
    celLineInit();
    customLegendInit();
    siloLabelsInit();
    crosshairInit();
    chartZoomInit();
    celerationFanInit();
    creditInit();
    chartUrlInit();
    panSliderInit();

    initIcons();
    initSwatchPickers();

    initKeyboardNavigation();

    // Initialize undo/redo toolbar buttons and Ctrl+Z/Ctrl+Y shortcuts
    initUndoRedo();

    initLineSettingsModal();

    // Initialize Trend & Level tab advanced controls
    initTrendTab();

    initGoalsTab();

    // Initialize Mark Events tab advanced controls
    initEventsTab();

    initializeShareTab();
    initChat();

    initImportUI();

    initResetSettings();

    initializeSeriesNav();
    seriesFlashInit();
});

export function syncMenuControlsFromState() {
    const chartNameInput = document.getElementById('chart-name');
    if (chartNameInput) {
        chartNameInput.value = chartState.chartName !== 'Unnamed' ? chartState.chartName : '';
    }

    shownChartType = chartState.chartType;
    const chartTypeSelect = document.getElementById('chart-type-select');
    if (chartTypeSelect) {
        chartTypeSelect.value = chartState.chartType;
    }

    // Bin day is Weekly-only, so its visibility follows the chart type
    syncBinDayControl();

    // The allocation, and which counts are legal at all, both come from the
    // chart that was just loaded
    renderSiloControls();

    const placeZerosToggle = document.getElementById('place-zeros-below-floor-toggle');
    if (placeZerosToggle) {
        placeZerosToggle.checked = chartState.placeZerosBelowFloor;
    }

    const g = chartState.lineVisibility.grid;
    const gridDateLinesToggle = document.getElementById('grid-date-lines-toggle');
    if (gridDateLinesToggle) gridDateLinesToggle.checked = g.dateLines;
    const gridCountLinesToggle = document.getElementById('grid-count-lines-toggle');
    if (gridCountLinesToggle) gridCountLinesToggle.checked = g.countLines;
    const gridMinorToggle = document.getElementById('grid-minor-toggle');
    if (gridMinorToggle) gridMinorToggle.checked = g.minorGrid;
    const gridMasterToggle = document.getElementById('grid-master-toggle');
    if (gridMasterToggle) gridMasterToggle.checked = g.dateLines || g.countLines || g.minorGrid;
}

/**
 * @param {string} newType
 * @param {Object} identity
 * @returns {Promise<number>} how many entries are hidden now that weren't
 */
export async function switchChartType(newType, identity) {
    const chart = chartState;
    const previousType = chart.chartType;
    const previousPositions = entryPositions(chart);
    changeChartType(chart, newType);

    eventBus.emit(EVENTS.CHART_TYPE_CHANGED, { previousType });
    syncMenuControlsFromState();
    const nowHidden = tellHowToShowAgain(previousPositions, `Set Chart Type back to ${previousType}`);
    if (!isEmbedMode()) {
        await saveAndSync(chart, identity, true, true);
    }
    return nowHidden;
}

export function setupEventListeners() {
    // Reflect the currently loaded chart's values onto the menu controls
    // below before wiring their change listeners.
    syncMenuControlsFromState();

    // Tab navigation
    document.querySelectorAll('[data-tab]').forEach(button => {
        button.addEventListener('click', (e) => {
            const tabName = e.currentTarget.dataset.tab;
            switchTab(tabName);
        });
    });

    // Data sub-tabs (New / Previous)
    document.querySelectorAll('[data-subtab]').forEach(button => {
        button.addEventListener('click', (e) => {
            const subtab = e.currentTarget.dataset.subtab;
            switchDataSubtab(subtab);
        });
    });

    const lineActions = {
        'phase-text-top': phaseTextTop,
        'phase-text-bottom': phaseTextBottom,
        'aim-diagonal': aimDiagonal,
        'aim-horizontal': aimHorizontal,
        'aim-range': aimRange,
        'phase-range': phaseRange,
    };

    Object.entries(lineActions).forEach(([action, handler]) => {
        document.querySelectorAll(`[data-action="${action}"]`).forEach(element => {
            element.addEventListener('click', () => {
                handler();
            });
        });
    });

    document.querySelectorAll(TREND_BUTTONS).forEach(element => {
        const mode = element.dataset.action.slice(4); // 'trend', 'trend-bounce', 'level', 'level-bounce'
        element.addEventListener('click', () => {
            if (element.getAttribute('aria-disabled') === 'true') return;
            hideCounter();
            eventBus.emit(EVENTS.MODE_CEL_ACTIVATE, { mode });
        });
    });

    const submitEntryBtn = document.querySelector('[data-action="submit-entry"]');
    if (submitEntryBtn) {
        submitEntryBtn.addEventListener('click', submitEntry);
    }

    document.querySelectorAll('[data-action="adjust-timestamp"]').forEach(button => {
        button.addEventListener('click', (e) => {
            const offset = parseInt(e.currentTarget.dataset.offset);
            adjustTimestamp(offset);
        });
    });

    // Data tab update button
    const updateDataBtn = document.querySelector('[data-action="update-data"]');
    if (updateDataBtn) {
        updateDataBtn.addEventListener('click', updateCurrentEntry);
    }

    // Data tab delete button
    const deleteDataBtn = document.querySelector('[data-action="delete-data"]');
    if (deleteDataBtn) {
        deleteDataBtn.addEventListener('click', deleteCurrentEntry);
    }

    const placeZerosToggle = document.getElementById('place-zeros-below-floor-toggle');
    if (placeZerosToggle) {
        placeZerosToggle.addEventListener('change', (e) => {
            const enabled = e.target.checked;
            chartState.placeZerosBelowFloor = enabled;
            e.target.blur();
            // Defer heavy chart work so the toggle animates immediately
            setTimeout(() => {
                eventBus.emit(EVENTS.CHART_ZEROS_CHANGED, { enabled });
                eventBus.emit(EVENTS.DATA_CHART_REFRESH);
            }, 0);
        });
    }
    eventBus.subscribe(EVENTS.CHART_ZEROS_CHANGED, ({ enabled }) => {
        if (placeZerosToggle) placeZerosToggle.checked = enabled;
    }, true);

    // Grid toggles — initialize from chartState and update on change
    const isAnyGridOn = () => {
        const g = chartState.lineVisibility.grid;
        return g.dateLines || g.countLines || g.minorGrid;
    };

    const gridMasterToggle = document.getElementById('grid-master-toggle');
    if (gridMasterToggle) {
        gridMasterToggle.addEventListener('change', (e) => {
            const on = e.target.checked;
            chartState.lineVisibility.grid.dateLines = on;
            chartState.lineVisibility.grid.countLines = on;
            chartState.lineVisibility.grid.minorGrid = on;
            e.target.blur();
            setTimeout(() => eventBus.emit(EVENTS.CHART_GRID_VISIBILITY_CHANGED, { visible: on }), 0);
        });
    }

    const gridDateLinesToggle = document.getElementById('grid-date-lines-toggle');
    if (gridDateLinesToggle) {
        gridDateLinesToggle.addEventListener('change', (e) => {
            chartState.lineVisibility.grid.dateLines = e.target.checked;
            e.target.blur();
            setTimeout(() => eventBus.emit(EVENTS.CHART_GRID_VISIBILITY_CHANGED, { visible: isAnyGridOn() }), 0);
        });
    }

    const gridCountLinesToggle = document.getElementById('grid-count-lines-toggle');
    if (gridCountLinesToggle) {
        gridCountLinesToggle.addEventListener('change', (e) => {
            chartState.lineVisibility.grid.countLines = e.target.checked;
            e.target.blur();
            setTimeout(() => eventBus.emit(EVENTS.CHART_GRID_VISIBILITY_CHANGED, { visible: isAnyGridOn() }), 0);
        });
    }

    const gridMinorToggle = document.getElementById('grid-minor-toggle');
    if (gridMinorToggle) {
        gridMinorToggle.addEventListener('change', (e) => {
            chartState.lineVisibility.grid.minorGrid = e.target.checked;
            e.target.blur();
            setTimeout(() => eventBus.emit(EVENTS.CHART_GRID_VISIBILITY_CHANGED, { visible: isAnyGridOn() }), 0);
        });
    }

    // Sync grid toggles from chartState (handles both legend all-at-once and individual changes)
    eventBus.subscribe(EVENTS.CHART_GRID_VISIBILITY_CHANGED, () => {
        const g = chartState.lineVisibility.grid;
        if (gridDateLinesToggle) gridDateLinesToggle.checked = g.dateLines;
        if (gridCountLinesToggle) gridCountLinesToggle.checked = g.countLines;
        if (gridMinorToggle) gridMinorToggle.checked = g.minorGrid;
        if (gridMasterToggle) gridMasterToggle.checked = isAnyGridOn();
    }, true);

    const chartNameInput = document.getElementById('chart-name');
    if (chartNameInput) {
        chartNameInput.addEventListener('input', (e) => {
            chartState.chartName = e.target.value.trim() || 'Unnamed';
            eventBus.emit(EVENTS.CHART_NAME_CHANGED, { name: chartState.chartName });
        });
    }
    eventBus.subscribe(EVENTS.CHART_NAME_CHANGED, () => {
        if (chartNameInput && document.activeElement !== chartNameInput) {
            chartNameInput.value = chartState.chartName !== 'Unnamed' ? chartState.chartName : '';
        }
    });

    const chartTypeSelect = document.getElementById('chart-type-select');
    if (chartTypeSelect) {
        chartTypeSelect.addEventListener('change', (e) => {
            const newType = e.target.value;
            if (newType !== chartState.chartType) switchChartType(newType, getActiveIdentity());
        });
    }

    const fullscreenBtn = document.getElementById('fullscreen-toggle');
    const chartArea = document.getElementById('chart-area');
    const FULLSCREEN_SLIDE_MS = 220;
    let fullscreenTimer = null;

    function toggleFullscreen() {
        if (!fullscreenBtn) return;
        const isFullscreen = document.body.classList.toggle('fullscreen-mode');
        fullscreenBtn.innerHTML = isFullscreen
            ? icons.fullscreenCompress()
            : icons.fullscreenExpand();
        chartArea?.classList.add('chart-resizing');
        clearTimeout(fullscreenTimer);
        fullscreenTimer = setTimeout(() => {
            fullscreenTimer = null;
            initializeChart();
            requestAnimationFrame(() => chartArea?.classList.remove('chart-resizing'));
        }, FULLSCREEN_SLIDE_MS);
    }

    if (fullscreenBtn) {
        fullscreenBtn.addEventListener('click', toggleFullscreen);
    }

    eventBus.subscribe(EVENTS.FULLSCREEN_TOGGLE, toggleFullscreen);

    const applyChartWindow = (newValue) => {
        const config = CHART_TYPE_CONFIG[chartState.chartType];
        const minWindow = config?.minXmax || config?.snapTo || 14;
        chartState.chartWindow = Math.min(chartState.chartCapacity, Math.max(minWindow, newValue));
        drawnDimensions = dimensionsKey();
        getEngine()?.panToLatest();
        eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    };

    eventBus.subscribe(EVENTS.CHART_WINDOW_CHANGED, (newValue) => {
        applyChartWindow(newValue);
    }, true);

    const applyYDecades = (decades) => {
        const clamped = clampYDecades(decades);
        if (!clamped) return;
        chartState.yDecades = clamped;
        drawnDimensions = dimensionsKey();
        eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    };

    eventBus.subscribe(EVENTS.Y_DECADES_CHANGED, applyYDecades, true);

    eventBus.subscribe(EVENTS.CELERATION_ZOOM_CHANGED, (zoom) => {
        if (!CELERATION_ZOOMS.includes(zoom)) return;
        chartState.celerationZoom = zoom;
        chartState.yDecades = defaultYDecades(chartState.minuteChart, zoom);
        drawnDimensions = dimensionsKey();
        eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    }, true);

    eventBus.subscribe(EVENTS.CHART_TYPE_CHANGED, () => {
        ensureSiloOrigins(chartState);
        drawnDimensions = dimensionsKey();
        getEngine()?.panToLatest();
        setEntryDateInActiveSilo(getSnappedToday(chartState));
        updatePlotDateLabel(chartState);
        syncBinDayControl();
        eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    });

    // Chart height change — full re-init since height drives all dimensions
    eventBus.subscribe(EVENTS.CHART_HEIGHT_CHANGED, (newHeight) => {
        chartState.containerHeight = newHeight;
        initializeChart();
    }, true);

    // Undo/redo restore dimensions into chartState without redrawing the chart's geometry
    const rebuildIfDimensionsChanged = () => {
        if (dimensionsKey() !== drawnDimensions) initializeChart();
    };
    const followRestoredChartType = () => {
        if (chartState.chartType === shownChartType) return;
        eventBus.emit(EVENTS.CHART_TYPE_CHANGED, { previousType: shownChartType, save: false });
    };
    eventBus.subscribe(EVENTS.UNDO_PERFORMED, rebuildIfDimensionsChanged);
    eventBus.subscribe(EVENTS.REDO_PERFORMED, rebuildIfDimensionsChanged);
    eventBus.subscribe(EVENTS.UNDO_PERFORMED, followRestoredChartType);
    eventBus.subscribe(EVENTS.REDO_PERFORMED, followRestoredChartType);
    eventBus.subscribe(EVENTS.UNDO_PERFORMED, syncMenuControlsFromState);
    eventBus.subscribe(EVENTS.REDO_PERFORMED, syncMenuControlsFromState);
    eventBus.subscribe(EVENTS.CHART_FIELDS_REPLACED, rebuildIfDimensionsChanged);
}
