
import { chartState } from './chartState.js';
import { initializeChart } from './main.js';
import { createToast, createInfoToast, createConfirmToast } from './ui/toaster.js';
import { eventBus, EVENTS } from './eventBus.js';
import { downloadFile } from './util/download.js';
import { currentTraces } from './engine/liveChart.js';
import { flush } from '../Server/syncClient.js';
import { openChartsDb, SYNC } from '../Server/chartsDb.js';
import { chartHolder, readHeld } from '../Server/groupStore.js';
import { stateOf } from '../Server/groupStream.js';
import { getActiveIdentity } from '../Server/init.js';
import {
    getSiloCount, getSilosInView, getSiloWidthUnits, siloWindowUnits,
    getLegalSiloWidths, getActiveSiloId, setActiveSiloId,
    resolveSilo, setSiloWidthUnits, chartGeometry
} from './util/silos.js';
import { ensureSiloOrigins } from './util/dates.js';
import './debugGlobal.js';
import { resetTooltipUses } from './ui/chartTooltip.js';

Object.defineProperty(window, 'chartState', { get: () => chartState, configurable: true });
window.resetTooltipUses = resetTooltipUses;

window.syncState = async function() {
    const db = await openChartsDb();
    const records = await db.getAll(SYNC);
    console.table(records.map(record => ({
        id: record.id, group: record.group, gv: stateOf(record)?.gv, position: record.position,
        unsent: Object.keys(record.unsent ?? {}).length, stopped: record.stopped, pending: record.pending, ended: record.ended,
    })));
    return records;
};

window.forcePush = async function() {
    const identity = getActiveIdentity();
    console.log('[Sync] Flushing as', identity?.displayName || identity?.userId || '(no identity)');
    await flush(identity);
    return window.syncState();
};

const debugLog = [];
const DEBUG_PREFIXES = ['[CEL DEBUG]', '[STORAGE]', '[LINE SAVE]', '[SW]', '[IMPORT DEBUG]'];

// Store original console methods
const originalLog = console.log.bind(console);
const originalError = console.error.bind(console);

console.log = function(...args) {
    const message = args.map(a => {
        if (typeof a === 'object') {
            try {
                return JSON.stringify(a, null, 2);
            } catch {
                return String(a);
            }
        }
        return String(a);
    }).join(' ');

    // Check if this is a debug message we want to capture
    if (DEBUG_PREFIXES.some(prefix => message.includes(prefix))) {
        const timestamp = new Date().toISOString();
        debugLog.push(`[${timestamp}] ${message}`);
    }

    // Call original
    originalLog.apply(console, args);
};

console.error = function(...args) {
    const message = args.map(a => {
        if (typeof a === 'object') {
            try {
                return JSON.stringify(a, null, 2);
            } catch {
                return String(a);
            }
        }
        return String(a);
    }).join(' ');

    // Capture all errors
    const timestamp = new Date().toISOString();
    debugLog.push(`[${timestamp}] ERROR: ${message}`);

    // Call original
    originalError.apply(console, args);
};

window.downloadDebugLog = function() {
    if (debugLog.length === 0) {
        alert('No debug logs collected yet. Try performing some actions first.');
        return;
    }

    const content = debugLog.join('\n\n');
    const filename = `debug-log-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
    downloadFile(content, filename, 'text/plain');

    console.log(`Downloaded ${debugLog.length} log entries`);
};

window.clearDebugLog = function() {
    debugLog.length = 0;
    console.log('Debug log cleared');
};

// Function to get log as string (for copying)
window.getDebugLog = function() {
    return debugLog.join('\n\n');
};

// Expose log array for direct console access
window.debugLog = debugLog;

window.testToaster = function() {
    console.log('Starting toaster test...');

    createToast({
        message: 'Toast 1: Auto-dismiss in 5s',
        duration: 5000,
    });

    setTimeout(() => {
        createToast({
            message: 'Toast 2: With button',
            buttons: [{ label: 'OK', type: 'primary' }],
            layout: 'horizontal',
        });
    }, 500);

    setTimeout(() => {
        createToast({
            message: 'Toast 3: Auto-dismiss in 4s',
            duration: 4000,
        });
    }, 1000);

    setTimeout(() => {
        createInfoToast({
            message: 'Toast 4: Info at secondary',
            onCancel: () => console.log('Info cancelled'),
        });
    }, 1500);

    setTimeout(() => {
        createToast({
            message: 'Toast 5: Also at secondary',
            duration: 6000,
        });
    }, 2000);

    setTimeout(() => {
        createConfirmToast({
            message: 'Toast 6: Confirm dialog',
            onYes: () => console.log('Yes clicked'),
            onNo: () => console.log('No clicked'),
        });
    }, 2500);

    console.log('All toasts queued');
};

window.clearCelLines = function() {
    Object.keys(chartState.CelLines).forEach(key => {
        delete chartState.CelLines[key];
    });

    // Trigger save to persist the cleared state
    eventBus.emit(EVENTS.LINE_CEL_SAVED, { cleared: true });

    console.log('Cleared all cel lines and triggered save');
};

window.resizeContainer = function(height) {
    chartState.containerHeight = height ?? null;
    initializeChart();
    console.log(`Container height: ${chartState.containerHeight}px`);
};

/** @param {number} min @param {number} max */
window.setYDecades = function(min, max) {
    eventBus.emit(EVENTS.Y_DECADES_CHANGED, [min, max]);
};

/** @param {1|2|3|6} zoom */
window.setCelerationZoom = function(zoom) {
    eventBus.emit(EVENTS.CELERATION_ZOOM_CHANGED, zoom);
};

window.debugLegend = function() {
    const container = document.getElementById('custom-legend');

    console.log('=== LEGEND DEBUG ===');

    console.log('chartState.legend:', JSON.parse(JSON.stringify(chartState.legend)));

    // Container DOM state
    if (container) {
        console.log('Container found:', true);
        console.log('Container display:', container.style.display);
        console.log('Container parent:', container.parentElement?.id || container.parentElement?.tagName);
        console.log('Container children:', container.children.length);
        console.log('Container offsetWidth x offsetHeight:', container.offsetWidth, 'x', container.offsetHeight);
        console.log('Container computed visibility:', getComputedStyle(container).visibility);
        console.log('Container computed opacity:', getComputedStyle(container).opacity);
    } else {
        console.log('Container found:', false);
    }

    // Series data availability
    const seriesInfo = {};
    Object.keys(chartState.series).filter(key => !['xValues', 'siloIds'].includes(key)).forEach(key => {
        const arr = chartState.series[key];
        seriesInfo[key] = {
            exists: !!arr,
            length: arr?.length || 0,
            hasFiniteData: arr ? arr.some(v => Number.isFinite(v)) : false
        };
    });
    console.log('Series data:', JSON.parse(JSON.stringify(seriesInfo)));

    const styleKeys = {};
    Object.keys(chartState.traceStyles).forEach(key => {
        styleKeys[key] = chartState.traceStyles[key] ? Object.keys(chartState.traceStyles[key]) : null;
    });
    console.log('traceStyles keys:', JSON.parse(JSON.stringify(styleKeys)));

    // minuteChart flag (timing only shows on minute charts)
    console.log('minuteChart:', chartState.minuteChart);

    console.log('lineVisibility:', JSON.parse(JSON.stringify(chartState.lineVisibility)));

    const traces = currentTraces();
    if (traces.length) {
        const traceMeta = traces.map((t, i) => ({
            index: i,
            name: t.name,
            visible: t.visible,
            seriesName: t.meta?.seriesName,
            aggId: t.meta?.aggId,
            onXAgg: t.meta?.onXAgg,
            acrossXAgg: t.meta?.acrossXAgg
        }));
        console.log('Chart traces:', JSON.parse(JSON.stringify(traceMeta)));
    } else {
        console.log('Chart traces: no chart data');
    }

    // Legend DOM items
    if (container) {
        const items = container.querySelectorAll('.legend-item');
        const domItems = Array.from(items).map(el => ({
            baseKey: el.dataset.baseKey || el.dataset.lineType || '?',
            aggId: el.dataset.aggId || '',
            hidden: el.classList.contains('legend-item-hidden'),
            text: el.textContent.trim()
        }));
        console.log('Legend DOM items:', JSON.parse(JSON.stringify(domItems)));
    }

    console.log('=== END LEGEND DEBUG ===');
};

window.chartUuid = function() {
    console.log(chartState.id);
    return chartState.id;
};

window.chartGroup = async function() {
    const { record } = await readHeld(chartHolder(chartState.id));
    console.log('State:', stateOf(record));
    console.log('Record:', record);
    return record;
};

window.silos = function() {
    const count = getSiloCount(chartState);
    const geom = chartGeometry(chartState.chartType);
    const ids = chartState.series.siloIds || [];

    console.log(`Chart type: ${chartState.chartType} — ${geom.totalUnits} units of ${geom.unit}, capacity ${geom.capacity}`);
    console.log(`Window: ${chartState.chartWindow} (${siloWindowUnits(chartState)} units) — viewport only, it partitions nothing`);
    console.log(`Mode: ${chartState.siloMode} | Length: ${getSiloWidthUnits(chartState)} units of [${getLegalSiloWidths(chartState.chartType).join(', ')}] | On chart: ${count} silos, ${getSilosInView(chartState)} in view`);
    console.log(`Active silo (data entry lands here): ${getActiveSiloId(chartState) + 1}`);

    const rows = (chartState.Silos || []).map((record, index) => {
        const silo = resolveSilo(chartState, index);
        const points = ids.filter(id => (Number.isInteger(id) ? id : 0) === index).length;
        return {
            id: record?.id ?? '(unstamped)',
            label: record?.label ?? null,
            startDate: record?.startDate ? new Date(record.startDate).toDateString() : null,
            startX: silo ? silo.startX : '—',
            endX: silo ? silo.endX : '—',
            widthUnits: silo ? silo.widthUnits : '—',
            points,
            state: silo ? 'active' : 'dormant'
        };
    });
    console.table(rows);
    return rows;
};

/** @param {number} units */
window.setSiloLength = function(units) {
    if (!setSiloWidthUnits(chartState, units)) {
        console.warn(`Not a legal length. Legal: ${getLegalSiloWidths(chartState.chartType).join(', ')}`);
        return false;
    }
    ensureSiloOrigins(chartState);
    eventBus.emit(EVENTS.SILO_ALLOCATION_CHANGED, { siloWidthUnits: units, siloId: getActiveSiloId(chartState) });
    eventBus.emit(EVENTS.SILO_ACTIVE_CHANGED, { siloId: getActiveSiloId(chartState) });
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    return true;
};

/** @param {number} siloId */
window.setActiveSilo = function(siloId) {
    if (!setActiveSiloId(chartState, siloId)) {
        console.warn(`Silo ${siloId} is not in the current allocation (0 … ${getSiloCount(chartState) - 1})`);
        return false;
    }
    eventBus.emit(EVENTS.SILO_ACTIVE_CHANGED, { siloId });
    return true;
};
