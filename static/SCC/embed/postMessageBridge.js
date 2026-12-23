
import { initializeChart, setupEventListeners, syncMenuControlsFromState } from '../main.js';
import { eventBus, EVENTS, EVENT_CATEGORIES } from '../eventBus.js';
import { chartState, setActiveChart } from '../chartState.js';
import { dropApart } from '../series/countSeries.js';
import { chartFromRecord } from '../storage/chartStorage.js';
import { PROTOCOL_7_MARK } from '../storage/pieces.js';
import { applyAdvancedVisibility } from '../ui/advancedVisibility.js';
import { switchTab } from '../navigation.js';
import { setEmbedMode } from './embedState.js';
import { icons } from '../ui/icons.js';
import { reset as resetUndoStack } from '../storage/undoStack.js';
import { PROTOCOL_VERSION, hostOrigin, postToHost } from './embedBridge.js';

setEmbedMode(true);

let editable = false;
let initialized = false;
let stateSubscribed = false;
let messageQueue = Promise.resolve();

function postState() {
    const chartData = { ...chartState, series: { ...chartState.series } };
    dropApart(chartData);
    postToHost({
        type: 'TC2_EMBED_STATE_CHANGED',
        version: PROTOCOL_VERSION,
        payload: { chartData }
    });
}

async function applyChartData(payload) {
    if (!payload?.chartData) return;
    if (!payload.chartData.series) throw new Error('Embedded chart data must include series');
    const state = await chartFromRecord(payload.chartData);
    delete state[PROTOCOL_7_MARK];
    setActiveChart(state);
    resetUndoStack(state);

    eventBus.emit(EVENTS.STORAGE_CHART_LOADED, { id: state.id, name: state.chartName });
}

function applyOptions(options) {
    const menuContent = document.getElementById('chart-menu-content');
    if (options?.showMenu === false) {
        menuContent?.classList.add('hidden');
    } else {
        menuContent?.classList.remove('hidden');
    }

    applyAdvancedVisibility(options?.advancedSettings ?? false);

    const dataTabBtn = document.querySelector('[data-tab="data"]');
    const dataContent = document.getElementById('data-content');
    if (options?.allowDataEntry === false) {
        switchTab('chart');
        if (dataTabBtn) dataTabBtn.style.display = 'none';
        if (dataContent) dataContent.style.display = 'none';
    } else {
        if (dataTabBtn) dataTabBtn.style.display = '';
        if (dataContent) dataContent.style.display = '';
    }

    const fullscreenBtn = document.getElementById('fullscreen-toggle');
    if (options?.fullscreen === true) {
        document.body.classList.add('fullscreen-mode');
        if (fullscreenBtn) fullscreenBtn.innerHTML = icons.fullscreenCompress();
    } else {
        document.body.classList.remove('fullscreen-mode');
        if (fullscreenBtn) fullscreenBtn.innerHTML = icons.fullscreenExpand();
    }
}

function ensureStateSubscription() {
    if (stateSubscribed || !editable) return;
    stateSubscribed = true;
    const publish = ({ data }) => { if (data?.save !== false) postState(); };
    eventBus.subscribeToCategory(EVENT_CATEGORIES.STATE_MUTATING, publish, true);
    eventBus.subscribeToCategory(EVENT_CATEGORIES.PRESENTATION, publish, true);
    eventBus.subscribe(EVENTS.UNDO_PERFORMED, postState);
    eventBus.subscribe(EVENTS.REDO_PERFORMED, postState);
}

window.addEventListener('message', (event) => {
    if (!hostOrigin || event.origin !== hostOrigin) return;

    const msg = event.data;
    if (!msg || msg.version !== PROTOCOL_VERSION) return;

    messageQueue = messageQueue.then(() => handleMessage(msg))
        .catch(error => console.error('[Embed] Failed to load chart:', error));
});

async function handleMessage(msg) {
    if (msg.type === 'TC2_EMBED_INIT' && !initialized) {
        editable = msg.payload?.options?.editable ?? true;

        await applyChartData(msg.payload);
        initialized = true;
        stopReadyRetries();
        applyOptions(msg.payload?.options);

        const shareLinkBtn = document.getElementById('share-btn');
        if (shareLinkBtn) shareLinkBtn.style.display = 'none';

        setupEventListeners();
        initializeChart();
        if (msg.payload?.options?.allowDataEntry !== false) switchTab('data');

        const menu = document.getElementById('counter-overlay');
        if (menu) {
            menu.classList.remove('menu-loading');
            requestAnimationFrame(() => menu.classList.add('visible'));
        }

        ensureStateSubscription();
    } else if (msg.type === 'TC2_EMBED_LOAD_CHART' && initialized) {
        editable = msg.payload?.options?.editable ?? true;

        await applyChartData(msg.payload);
        applyOptions(msg.payload?.options);

        // Re-sync the menu controls (chart name, chart type, grid toggles,
        // etc.) that setupEventListeners() only ever initializes once.
        syncMenuControlsFromState();
        initializeChart();

        ensureStateSubscription();
    }
}

const READY_RETRY_INTERVAL_MS = 250;
const READY_MAX_ATTEMPTS = 20; // ~5s of retrying total

let readyRetryTimer = null;
let readyAttempts = 0;

function stopReadyRetries() {
    if (readyRetryTimer) {
        clearInterval(readyRetryTimer);
        readyRetryTimer = null;
    }
}

function sendReady() {
    readyAttempts++;
    postToHost({ type: 'TC2_EMBED_READY', version: PROTOCOL_VERSION });
    if (readyAttempts >= READY_MAX_ATTEMPTS) {
        stopReadyRetries();
        console.error(`[Embed] No TC2_EMBED_INIT received after ${READY_MAX_ATTEMPTS} TC2_EMBED_READY attempts — giving up.`);
    }
}

if (hostOrigin) {
    sendReady();
    readyRetryTimer = setInterval(sendReady, READY_RETRY_INTERVAL_MS);
}
