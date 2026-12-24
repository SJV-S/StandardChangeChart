import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { createCountSeries, createDefaultSeriesState, getCountSeriesIds, getSeriesName, renameCountSeries, appendObservation, removeObservation, MAX_COUNT_SERIES } from './countSeries.js';
import { compactChart, expandChart } from '../storage/compactJson.js';
import { migrateChart, CURRENT_SCHEMA_VERSION, NewerSchemaError } from '../import/jsonBackwardsCompatibility.js';
import { formatDateInputValue, formatDateISO, parseLocalDate, xPositionToDate } from '../util/dates.js';
import { defaultCorrectTraceConfig, defaultErrorTraceConfig, defaultTimingTraceConfig, getDefaultTraceConfig } from '../config.js';

function legacyChart() {
    return {
        _schemaVersion: 23,
        series: { xValues: [100, 200, 300], siloIds: [0, 0, 1], timing: [1, 2, 1], corrects: [2, null, 6], errors: [0, 1, null], misc: { misc10: [8, null, '__SKIP__'], misc2: [] } },
        traceStyles: { corrects: {}, errors: { '0': { ...defaultErrorTraceConfig } }, timing: { '0': { ...defaultTimingTraceConfig } }, misc: { misc10: { '4': { ...defaultCorrectTraceConfig, seriesName: 'Prompts', notes: 'Keep me' } } } },
        lineStyles: { phase: { color: 'red' }, aim: { color: 'blue' }, trend: { misc: { misc10: { color: 'orange', width: 3 } } } },
        seriesVisibility: { misc10: { '4': false } },
        CelLines: { '1': { id: 1, seriesKey: 'misc10', aggId: '4' } }
    };
}

test('migration preserves hidden values, IDs, settings, observation arrays, references and order', async () => {
    const chart = legacyChart();
    const before = structuredClone(chart);
    assert.equal(await migrateChart(chart), true);
    assert.equal(chart._schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.deepEqual(getCountSeriesIds(chart), ['corrects', 'errors', 'misc10']);
    for (const group of [chart.series, chart.traceStyles, chart.lineStyles.trend, chart.seriesVisibility]) assert.equal(Object.hasOwn(group, 'misc2'), false);
    assert.deepEqual(chart.series.corrects, before.series.corrects);
    assert.deepEqual(chart.series.misc10, before.series.misc.misc10);
    for (const id of ['xValues', 'siloIds', 'timing']) assert.deepEqual(chart.series[id], before.series[id]);
    assert.deepEqual(chart.traceStyles.corrects, {});
    assert.equal(getSeriesName(chart, 'corrects'), defaultCorrectTraceConfig.seriesName);
    assert.equal(chart.traceStyles.misc10['4'].notes, 'Keep me');
    assert.equal(chart.traceStyles.misc10['4'].connectGaps, false);
    assert.equal(chart.traceStyles.errors['0'].connectGaps, true);
    assert.deepEqual(chart.traceStyles.timing, before.traceStyles.timing);
    assert.deepEqual(chart.CelLines, before.CelLines);
    assert.deepEqual(chart.seriesVisibility, before.seriesVisibility);
    assert.deepEqual(chart.lineStyles.trend.misc10, before.lineStyles.trend.misc.misc10);
    for (const group of [chart.series, chart.traceStyles, chart.lineStyles.trend]) assert.equal(Object.hasOwn(group, 'misc'), false);
    const migrated = structuredClone(chart);
    assert.equal(await migrateChart(chart), false);
    assert.deepEqual(chart, migrated);
});

test('migration preflights collisions in every group without partially moving data', async () => {
    for (const select of [c => c.series, c => c.traceStyles, c => c.lineStyles.trend]) {
        const chart = legacyChart();
        select(chart).misc10 = ['conflict'];
        const before = structuredClone(chart);
        await assert.rejects(migrateChart(chart), /conflicting count series/);
        assert.deepEqual(chart, before);
    }
    const chart = legacyChart();
    chart.series.misc.timing = [1];
    await assert.rejects(migrateChart(chart), /conflicting count series/);
});

test('compact legacy input and version-zero charts upgrade through the existing runner', async () => {
    const chart = legacyChart();
    delete chart._schemaVersion;
    delete chart.series.corrects;
    chart.series.misc.misc10 = 7;
    chart.series.timing = 2;
    expandChart(chart);
    await migrateChart(chart);
    assert.equal(Object.hasOwn(chart.series, 'corrects'), false);
    assert.equal(Object.hasOwn(chart.traceStyles, 'corrects'), false);
    assert.deepEqual(chart.series.misc10, [7, 7, 7]);
    assert.deepEqual(chart.series.timing, [2, 2, 2]);
    assert.equal(chart._schemaVersion, CURRENT_SCHEMA_VERSION);
});

test('new-schema JSON/storage round trips preserve empty, all-missing and deleted series', async () => {
    const chart = { ...createDefaultSeriesState(), _schemaVersion: CURRENT_SCHEMA_VERSION };
    chart.series.xValues = [1, 2, 3];
    chart.series.siloIds = [0, 0, 0];
    chart.series.timing = [1, 1, 1];
    chart.series.corrects = [null, null, null];
    delete chart.series.errors;
    delete chart.traceStyles.errors;
    delete chart.lineStyles.trend.errors;
    const id = createCountSeries(chart, { name: 'Empty' });
    chart.series[id] = [];
    const before = structuredClone(chart);
    const stored = { ...chart };
    compactChart(stored);
    assert.deepEqual(chart, before);
    const restored = JSON.parse(JSON.stringify(stored));
    expandChart(restored);
    await migrateChart(restored);
    assert.deepEqual(restored, before);
    assert.equal(Object.hasOwn(restored.series, 'errors'), false);
});

test('presets use the same creation/name paths and arbitrary IDs never depend on a prefix', () => {
    const chart = createDefaultSeriesState();
    chart.series.xValues = [1, 2];
    const id = createCountSeries(chart, { preset: 'errors', name: 'Misses' });
    assert.match(id, /^series-/);
    assert.deepEqual(chart.series[id], [null, null]);
    assert.equal(chart.traceStyles[id]['0'].markerSymbol, defaultErrorTraceConfig.markerSymbol);
    chart.traceStyles[id]['8'] = { ...chart.traceStyles[id]['0'], onXAgg: 'mean' };
    renameCountSeries(chart, id, 'Renamed');
    assert.equal(getSeriesName(chart, id), 'Renamed');
    assert.equal(chart.traceStyles[id]['8'].seriesName, 'Renamed');
    delete chart.series[id];
    assert.notEqual(createCountSeries(chart, { preset: 'errors' }), id);
    for (const reserved of ['timing', 'siloIds', 'xValues', 'misc', '__proto__', 'constructor', '123']) {
        assert.throws(() => createCountSeries(chart, { id: reserved }), /Invalid/);
    }
    while (getCountSeriesIds(chart).length < MAX_COUNT_SERIES) createCountSeries(chart);
    assert.throws(() => createCountSeries(chart), /Maximum/);
});

test('observation append/delete keeps hidden and empty series aligned without deleting timing', () => {
    const chart = createDefaultSeriesState();
    chart.series = { xValues: [1, 2], timing: [1, 1], siloIds: [0, 1], hidden: [], other: [3, '__SKIP__'] };
    appendObservation(chart, { xValue: 3, siloId: 1, timing: 2, counts: { hidden: 5 } });
    assert.deepEqual(chart.series.hidden, [null, null, 5]);
    assert.deepEqual(chart.series.other, [3, '__SKIP__', null]);
    const { ids } = chart.series;
    removeObservation(chart, 1);
    assert.deepEqual(chart.series, { xValues: [1, 3], timing: [1, 2], siloIds: [0, 1], hidden: [null, 5], other: [3, null], ids: ids.slice(0, 5) + ids.slice(10) });
});

async function runtime({ realStorage = false } = {}) {
    const chartDiv = { layout: { shapes: [], annotations: [] }, data: [] };
    const elements = new Map();
    const makeElement = () => ({
        value: '', style: {}, dataset: {}, children: [], listeners: {},
        classList: { add() {}, remove() {}, toggle() {} },
        parentElement: { style: {}, replaceChild() {} }, parentNode: { replaceChild() {} }, cloneNode() { return makeElement(); },
        addEventListener(name, handler) { this.listeners[name] = handler; },
        appendChild(child) { this.children.push(child); },
        append(...nodes) { this.children.push(...nodes); }, setAttribute() {},
        querySelector() { return null; }, querySelectorAll() { return []; }, closest() { return null; }, contains() { return false; }, remove() {}, focus() {}, blur() {}, select() {}, replaceChildren() {}
    });
    const element = id => {
        if (!elements.has(id)) elements.set(id, makeElement());
        return elements.get(id);
    };
    const windowListeners = {};
    const hostMessages = [];
    let chartInitializations = 0;
    let timers = 0;
    const context = vm.createContext({
        console, crypto: webcrypto, TextEncoder, TextDecoder, atob, btoa, structuredClone, queueMicrotask, setTimeout: () => ++timers, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, requestAnimationFrame: callback => callback(),
        location: { protocol: 'https:', origin: 'https://scc.test', pathname: '/', search: '', hash: '' },
        window: { addEventListener: (name, listener) => { windowListeners[name] = listener; } },
        document: { body: makeElement(), getElementById: id => id === 'chart' ? chartDiv : element(id), querySelector: () => null, querySelectorAll: () => [], createElement: makeElement, addEventListener() {}, removeEventListener() {} },
        MutationObserver: class { observe() {} disconnect() {} }
    });
    const root = new URL('../', import.meta.url);
    const noop = () => {};
    const records = new Map();
    const preferences = {};
    const toasts = [];
    const mocks = new Map(Object.entries({
        'ui/lineSettingsModal.js': { getLineDefaults: () => ({}) },
        'storage/chartStorage.js': { saveAndSync: async () => {}, reviveDates: noop },
        'ui/celerationFan.js': { regenerateFan: noop },
        'ui/credit.js': { renderCredits: noop },
        'ui/chartUrl.js': { renderChartUrl: noop },
        'ui/customLegend.js': { getMarkerSVG: () => '', isSeriesShown: () => true, setSeriesShown: noop, toggleSeriesVisibility: noop },
        'ui/toaster.js': { createToast: ({ message }) => { toasts.push(message); }, createConfirmToast: noop },
        'util/dates.js': {
            alignStartDate: (state, date) => date, dateToXPosition: () => 1, timestampDates: (state, values) => values.map(value => new Date(value * 1000)), serializeDate: date => date?.toISOString?.() || date, deserializeDate: date => date ? new Date(date) : null,
            ensureSiloStartDates: noop, ensureSiloOrigins: noop, formatDateInputValue, formatDateISO, parseLocalDate, xPositionToDate, createDate: (year, month, day) => new Date(year, month, day), utcDay: date => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
        },
        '../lib/idb.js': { openDB: async () => {
            const stores = { charts: records, sync: new Map(), meta: new Map() };
            const store = name => ({
                get: async id => structuredClone(stores[name].get(id)),
                put: async (value, key = value.id) => { stores[name].set(key, structuredClone(value)); }
            });
            return {
                get: (name, id) => store(name).get(id),
                put: (name, value, key) => store(name).put(value, key),
                transaction: () => ({ objectStore: store, done: Promise.resolve() })
            };
        } },
        '../Server/init.js': {
            isSyncEnabled: () => false, getActivePublicKey: () => 'owner', getDisplayName: async () => 'Owner', withCurrentKeys: async chart => chart, migrateOnServer: async () => {},
            getSubIdentities: async () => [], getIdentityKeyMaterial: async () => null,
            getPrimaryIdentity: async () => ({}), getActiveIdentity: () => ({}),
            getUserPreferences: () => preferences, setUserPreference: async (key, value) => { preferences[key] = value; }
        },
        '../Server/identitySocket.js': { hasIdentitySocket: () => false },
        '../Server/syncClient.js': {
            isInitialized: () => false, isChartOwner: () => true, mayEditChart: () => true, identityHolding: async (record, identity) => identity,
            startSyncWatch: noop, flush: async () => {}, scheduleFlush: noop, sendMessagesSoon: noop, PRIVATE_PUSH_DELAY_MS: 30000
        },
        '../Server/sharing.js': { removeOrLeaveChart: noop, removeOrLeaveHere: noop },
        '../Server/protocol7.js': { isProtocol7Record: record => !!record && !record.kind, removeProtocol7Chart: noop },
        'embed/embedState.js': { isEmbedMode: () => false, setEmbedMode: noop },
        'embed/embedBridge.js': { PROTOCOL_VERSION: 1, hostOrigin: 'https://host.example', postToHost: message => hostMessages.push(structuredClone(message)) },
        'main.js': { initializeChart: () => { chartInitializations++; }, setupEventListeners: noop, syncMenuControlsFromState: noop },
        'engine/liveChart.js': {
            getEngine: () => null, initialiseChart: noop, isDataRender: () => false, currentTraces: () => [], isSeriesRevealed: () => true,
            dataPointAt: () => null, plotPointAt: () => null, plotBoxInHost: () => null, dataSegment: () => () => []
        },
        'engine/series.js': { fitLineEwSize: requested => requested, maxCandleWidth: () => 100, buildSeries: () => [], entryPositions: () => [] },
        'navigation.js': { switchTab: noop },
        'ui/advancedVisibility.js': { applyAdvancedVisibility: noop },
        'util/silos.js': {
            resolveSilos: () => [], siloIdOf: id => id || 0, groupBySilo: (state, x, y) => new Map([[0, { x, y }]]),
            isDistributionMode: () => false, siloIdForX: () => 0, siloUsableRange: noop,
            getActiveSiloId: () => 0, setSiloStartDate: noop, resolveSilo: () => ({ startX: 0, endX: 280 }), isXInSilo: () => true
        }
    }).map(([path, values]) => [new URL(path, root).href, values]));
    if (realStorage) mocks.delete(new URL('storage/chartStorage.js', root).href);
    const modules = new Map();
    async function moduleFor(url) {
        if (modules.has(url)) return modules.get(url);
        let module;
        if (mocks.has(url)) {
            const exports = mocks.get(url);
            module = new vm.SyntheticModule(Object.keys(exports), function () {
                for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
            }, { context, identifier: url });
        } else {
            module = new vm.SourceTextModule(await readFile(new URL(url), 'utf8'), { context, identifier: url });
        }
        modules.set(url, module);
        return module;
    }
    async function load(path) {
        const module = await moduleFor(new URL(path, root).href);
        if (module.status === 'unlinked') await module.link((specifier, parent) => moduleFor(new URL(specifier, parent.identifier).href));
        if (module.status === 'linked') await module.evaluate();
        return module.namespace;
    }
    const charts = await load('chartState.js');
    const { eventBus, EVENTS, EVENT_CATEGORIES } = await load('eventBus.js');
    return { load, get state() { return charts.chartState; }, eventBus, EVENTS, EVENT_CATEGORIES, chartDiv, element, records, preferences, toasts, document: context.document, windowListeners, hostMessages, chartInitializations: () => chartInitializations };
}

test('real storage import/save/load normalizes compact legacy input and preserves deleted series', async () => {
    const r = await runtime({ realStorage: true });
    const storage = await r.load('storage/chartStorage.js');
    assert.equal(await storage.initStorage(), true);
    const old = legacyChart();
    delete old.series.corrects;
    old.series.misc.misc10 = 6;
    const identity = { publicKey: 'owner', displayName: 'Owner' };
    const id = await storage.importChart(old, identity);
    assert.ok(id);
    assert.ok(await storage.loadChart(id));
    assert.equal(Object.hasOwn(r.state.series, 'corrects'), false);
    assert.deepEqual(structuredClone(r.state.series.misc10), [6, 6, 6]);
    const actions = await r.load('series/countSeriesActions.js');
    actions.removeCountSeries('errors');
    await storage.saveAndSync(r.state, identity, false);
    assert.equal(Object.hasOwn(r.records.get(id).series, 'errors'), false);
    assert.ok(await storage.loadChart(id));
    assert.equal(Object.hasOwn(r.state.series, 'errors'), false);
    assert.equal(Object.hasOwn(r.state.series, 'corrects'), false);
    const newId = await storage.createChart('New', 'Daily', true);
    assert.ok(newId);
    assert.ok(await storage.loadChart(newId));
    assert.deepEqual(getCountSeriesIds(r.state), ['corrects', 'errors']);
    assert.equal(r.state.traceStyles.corrects['0'].seriesName, defaultCorrectTraceConfig.seriesName);
    assert.equal(r.state.traceStyles.errors['0'].markerSymbol, defaultErrorTraceConfig.markerSymbol);
    assert.deepEqual(Object.keys(r.state.CelLines), []);
});

test('debounced saves keep the chart that was active when each change was made', async () => {
    const r = await runtime({ realStorage: true });
    const storage = await r.load('storage/chartStorage.js');
    assert.equal(await storage.initStorage(), true);
    const a = await storage.createChart('A', 'Daily', true);
    const b = await storage.createChart('B', 'Daily', true);
    await storage.loadChart(a);
    const chartA = r.state;
    chartA.chartName = 'A1';
    r.eventBus.emit(r.EVENTS.CREDITS_UPDATED);
    chartA.chartName = 'A2';
    r.eventBus.emit(r.EVENTS.CREDITS_UPDATED);
    await storage.loadChart(b);
    r.state.chartName = 'B1';
    r.eventBus.emit(r.EVENTS.CREDITS_UPDATED);
    await storage.flushPendingSave();
    assert.equal(r.records.get(a).chartName, 'A2');
    assert.equal(r.records.get(b).chartName, 'B1');

    const pulled = r.state;
    pulled.chartName = 'B2';
    r.eventBus.emit(r.EVENTS.CREDITS_UPDATED);
    pulled.chartName = 'B3';
    r.eventBus.emit(r.EVENTS.CREDITS_UPDATED);
    await new Promise(resolve => setImmediate(resolve));
    r.records.set(b, { ...r.records.get(b), chartName: 'From another device' });
    await storage.loadChart(b);
    assert.notEqual(r.state, pulled);
    await storage.flushPendingSave();
    assert.equal(r.records.get(b).chartName, 'From another device');
});

test('chartFromRecord leaves the record alone and per-chart data follows a reload of the same chart', async () => {
    const r = await runtime({ realStorage: true });
    const storage = await r.load('storage/chartStorage.js');
    const charts = await r.load('chartState.js');
    const record = { ...legacyChart(), id: 'chart-1' };
    const before = JSON.stringify(record);
    const state = await storage.chartFromRecord(record);
    assert.equal(JSON.stringify(record), before);
    assert.notEqual(state.series, record.series);
    assert.equal(state.id, 'chart-1');
    assert.equal(state._schemaVersion, CURRENT_SCHEMA_VERSION);

    const kept = charts.perChartMap();
    charts.setActiveChart(state);
    kept.set(state, 'selected silo');
    const reloaded = await storage.chartFromRecord(record);
    charts.setActiveChart(reloaded);
    assert.equal(r.state, reloaded);
    assert.equal(kept.get(reloaded), 'selected silo');
    const other = await storage.chartFromRecord({ ...record, id: 'chart-2' });
    charts.setActiveChart(other);
    assert.equal(kept.has(other), false);
});

test('embed messages normalize legacy input and serialize consecutive chart loads', async () => {
    const r = await runtime({ realStorage: true });
    await r.load('embed/postMessageBridge.js');
    const send = (type, chartData) => r.windowListeners.message({ origin: 'https://host.example', data: { type, version: 1, payload: { chartData } } });
    const old = legacyChart();
    old.series.misc.misc10 = 9;
    send('TC2_EMBED_INIT', old);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(structuredClone(r.state.series.misc10), [9, 9, 9]);
    assert.equal(r.state._schemaVersion, CURRENT_SCHEMA_VERSION);
    const next = { ...createDefaultSeriesState(), _schemaVersion: CURRENT_SCHEMA_VERSION };
    delete next.series.errors;
    delete next.traceStyles.errors;
    delete next.lineStyles.trend.errors;
    send('TC2_EMBED_LOAD_CHART', old);
    send('TC2_EMBED_LOAD_CHART', next);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(getCountSeriesIds(r.state), ['corrects']);
    assert.equal(r.chartInitializations(), 3);
    r.eventBus.emit(r.EVENTS.LINE_REMOVED, { save: false });
    assert.equal(r.hostMessages.filter(message => message.type === 'TC2_EMBED_STATE_CHANGED').length, 0);
    r.eventBus.emit(r.EVENTS.COUNT_SERIES_REMOVED, { id: 'errors' });
    const published = r.hostMessages.at(-1).payload.chartData;
    assert.equal(Object.hasOwn(published.series, 'errors'), false);
    assert.equal(published._schemaVersion, CURRENT_SCHEMA_VERSION);
});

test('complete deletion removes only associated lines and is one actual undo/redo operation', async () => {
    const r = await runtime();
    const actions = await r.load('series/countSeriesActions.js');
    const undo = await r.load('storage/undoStack.js');
    r.state.series.xValues = [1];
    r.state.series.timing = [2];
    r.state.series.siloIds = [0];
    r.state.series.corrects = [8];
    r.state.series.errors = [1];
    r.state.CelLines = { '1': { id: 1, seriesKey: 'corrects' }, '2': { id: 2, seriesKey: 'corrects' }, '10': { id: 10, seriesKey: 'errors' } };
    r.chartDiv.layout.shapes = [{ name: 'cel-1' }, { name: 'cel-1-upper' }, { name: 'cel-10' }, { name: 'cel-2' }];
    r.chartDiv.layout.annotations = [{ name: 'cel-1' }, { name: 'cel-10' }];
    r.state.seriesVisibility.corrects = { '0': false };
    undo.reset(r.state);
    assert.equal(actions.removeCountSeries('timing'), false);
    assert.equal(actions.removeCountSeries('corrects'), true);
    assert.deepEqual(Object.keys(r.state.CelLines), ['10']);
    assert.equal(Object.hasOwn(r.state.series, 'corrects'), false);
    assert.equal(Object.hasOwn(r.state.traceStyles, 'corrects'), false);
    assert.equal(Object.hasOwn(r.state.lineStyles.trend, 'corrects'), false);
    assert.equal(Object.hasOwn(r.state.seriesVisibility, 'corrects'), false);
    assert.deepEqual(structuredClone(r.state.series.timing), [2]);
    assert.equal(undo.canUndo(r.state), true);
    await undo.performUndo(r.state);
    assert.deepEqual(Object.keys(r.state.CelLines), ['1', '2', '10']);
    assert.deepEqual(structuredClone(r.state.series.corrects), [8]);
    assert.equal(undo.canUndo(r.state), false);
    await undo.performRedo(r.state);
    assert.equal(Object.hasOwn(r.state.series, 'corrects'), false);
    assert.equal(undo.canRedo(r.state), false);
    await undo.performUndo(r.state);
    actions.removeCountSeries('errors');
    await undo.performUndo(r.state);
    assert.deepEqual(structuredClone(r.state.series.errors), [1]);
    assert.deepEqual(structuredClone(r.state.series.corrects), [8]);
    assert.deepEqual(Object.keys(r.state.CelLines), ['1', '2', '10']);
});

test('the changes one action makes together are one undo step', async () => {
    const r = await runtime();
    const undo = await r.load('storage/undoStack.js');
    undo.reset(r.state);
    r.state.chartWindow = 56;
    r.eventBus.emit(r.EVENTS.CHART_WINDOW_CHANGED, 56);
    r.state.yDecades = [-1, 3];
    r.eventBus.emit(r.EVENTS.Y_DECADES_CHANGED, [-1, 3]);
    r.state.containerHeight = 600;
    r.eventBus.emit(r.EVENTS.CHART_HEIGHT_CHANGED, 600);
    await Promise.resolve();
    await undo.performUndo(r.state);
    assert.equal(r.state.chartWindow, 140);
    assert.deepEqual(structuredClone(r.state.yDecades), [-3, 3]);
    assert.equal(r.state.containerHeight, null);
    assert.equal(undo.canUndo(r.state), false);
    await undo.performRedo(r.state);
    assert.equal(r.state.chartWindow, 56);
    assert.equal(r.state.containerHeight, 600);
});

async function openTrendTab() {
    const r = await runtime();
    const undo = await r.load('storage/undoStack.js');
    (await r.load('ui/trendTab.js')).initTrendTab();
    undo.reset(r.state);
    const set = async (id, value) => {
        const input = r.element(id);
        input.value = value;
        await input.listeners.change({ target: input });
    };
    return { ...r, state: r.state, undo, set };
}

test('trend settings are saved as preferences and are no undo step', async () => {
    const r = await openTrendTab();
    const emitted = [];
    r.eventBus.subscribe(r.EVENTS.LINE_CEL_SETTINGS_CHANGED, payload => emitted.push(payload), true);
    r.element('cel-bounce-percentile-upper').value = '90';
    const settings = [
        ['cel-trend-method', 'trendFitMethod', 'Least-squares'], ['cel-level-method', 'levelFitMethod', 'Mean'], ['cel-bounce-envelope', 'bounceEnvelope', 'Standard deviation'],
        ['cel-bounce-percentile-lower', 'bouncePercentileLower', 10], ['cel-forecast', 'forecast', 7], ['cel-label-format', 'labelFormat', 'doubling'],
    ];
    for (const [id, key, value] of settings) {
        await r.set(id, String(value));
        assert.equal(r.preferences.celLineSettings[key], value);
        assert.equal(r.undo.canUndo(r.state), false, key);
    }
    assert.equal(r.preferences.celLineSettings.bouncePercentileUpper, 90);
    assert.deepEqual(structuredClone(emitted), [{ save: false }]);
    r.state.CelLines = { 1: { id: 1 } };
    r.eventBus.emit(r.EVENTS.LINE_CEL_STYLE_CHANGED, { lineId: 1 });
    assert.equal(r.undo.canUndo(r.state), true);
});

test('the power law origin box follows undo and redo', async () => {
    const r = await openTrendTab();
    const shown = () => [r.state.fitDefaults['Power law']?.origin, r.element('cel-power-law-origin').value];
    await r.set('cel-power-law-origin', '3-Jan-2009');
    await Promise.resolve();
    await r.set('cel-power-law-origin', '5-Feb-2010');
    await r.undo.performUndo(r.state);
    assert.deepEqual(shown(), ['2009-01-03', '3-Jan-2009']);
    await r.undo.performUndo(r.state);
    assert.deepEqual(shown(), [undefined, '']);
    await r.undo.performRedo(r.state);
    assert.deepEqual(shown(), ['2009-01-03', '3-Jan-2009']);
});

test('the origin box and forecast unit follow the chart, except while the box is typed in', async () => {
    const r = await openTrendTab();
    const box = r.element('cel-power-law-origin');
    const receive = (origin, chartType) => {
        r.state.fitDefaults = { 'Power law': { origin } };
        r.state.chartType = chartType;
        r.eventBus.emit(r.EVENTS.STORAGE_CHART_LOADED);
        return [box.value, r.element('cel-forecast-unit').textContent];
    };
    assert.deepEqual(receive('2010-02-05', 'Weekly'), ['5-Feb-2010', 'weeks']);
    r.document.activeElement = { id: 'cel-power-law-origin' };
    box.value = '4-Ju';
    assert.deepEqual(receive('2011-03-07', 'Monthly'), ['4-Ju', 'months']);
    box.listeners.blur();
    assert.equal(box.value, '7-Mar-2011');
});

test('emptying the origin box clears the origin as one undo step, and unreadable text changes nothing', async () => {
    const r = await openTrendTab();
    const shown = () => [structuredClone(r.state.fitDefaults), r.element('cel-power-law-origin').value];
    const set = { 'Power law': { origin: '2009-01-03' } };
    await r.set('cel-power-law-origin', '');
    await Promise.resolve();
    assert.equal(r.undo.canUndo(r.state), false);
    await r.set('cel-power-law-origin', '3-Jan-2009');
    await Promise.resolve();
    await r.set('cel-power-law-origin', 'hello');
    assert.deepEqual(shown(), [set, '3-Jan-2009']);
    assert.deepEqual(r.toasts, ['Can\'t read "hello" as a date.']);
    await r.set('cel-power-law-origin', ' ');
    assert.deepEqual(shown(), [{}, '']);
    await r.undo.performUndo(r.state);
    assert.deepEqual(shown(), [set, '3-Jan-2009']);
    await r.undo.performRedo(r.state);
    assert.deepEqual(shown(), [{}, '']);
});

test('the change label setting follows a change made outside the tab', async () => {
    const r = await openTrendTab();
    r.preferences.celLineSettings = { labelFormat: 'doubling' };
    r.eventBus.emit(r.EVENTS.LINE_CEL_SETTINGS_CHANGED, { save: false });
    assert.equal(r.element('cel-label-format').value, 'doubling');
});

test('a row is named by its series, its aggregation when there are several, or its own name when calculated', async () => {
    const r = await runtime();
    const { rowLabel } = await r.load('series/traceStyles.js');
    const rows = r.state.traceStyles.corrects;
    rows['0'].seriesName = 'Words';
    assert.equal(rowLabel('corrects', '0'), 'Words');
    rows['1'] = { ...rows['0'], seriesName: 'Accuracy', combine: { op: 'divide', series: 'errors', agg: '0' } };
    assert.deepEqual([rowLabel('corrects', '0'), rowLabel('corrects', '1')], ['Words', 'Accuracy']);
    rows['2'] = { ...rows['0'], onXAgg: 'median' };
    assert.equal(rowLabel('corrects', '2'), 'Words (Median)');
    assert.equal(rowLabel('corrects', 'gone'), 'Words');
});

test('the editor removes one aggregation at a time, and the series with the last one', async () => {
    for (const id of ['corrects', 'errors', 'custom-id']) {
        const r = await runtime();
        if (id === 'custom-id') createCountSeries(r.state, { id, name: 'Custom' });
        for (const other of getCountSeriesIds(r.state).filter(key => key !== id)) {
            delete r.state.series[other]; delete r.state.traceStyles[other];
        }
        r.state.series[id] = [5];
        r.state.traceStyles[id]['7'] = { ...r.state.traceStyles[id]['0'], onXAgg: 'mean' };
        r.element('series-advanced-details').open = true;
        const styles = await r.load('series/traceStyles.js');
        styles.initializeSeriesNav();
        r.element('series-editor-delete').listeners.click();
        assert.deepEqual(structuredClone(r.state.series[id]), [5]);
        assert.deepEqual(Object.keys(r.state.traceStyles[id]), ['7']);
        r.element('series-editor-delete').listeners.click();
        assert.equal(Object.hasOwn(r.state.series, id), false);
        assert.ok(r.state.series.timing);
    }
});

test('a style edit is kept when another row is picked or a change arrives within its delay', async () => {
    const r = await runtime();
    for (const id of ['config-line-width', 'config-marker-size', 'config-error-bar-lower', 'config-error-bar-upper', 'config-error-bar-cap']) r.element(id).checkValidity = () => true;
    (await r.load('series/traceStyles.js')).initializeSeriesNav();
    const edit = (id, value) => {
        const target = r.element(id);
        target.value = value;
        target.id = id;
        target.listeners.input({ target });
    };
    edit('config-line-color', '#123456');
    r.eventBus.emit(r.EVENTS.UI_SERIES_EDIT_REQUESTED, { seriesKey: 'errors', aggId: '0' });
    assert.equal(r.state.traceStyles.corrects['0'].lineColor, '#123456');
    assert.notEqual(r.state.traceStyles.errors['0'].lineColor, '#123456');

    edit('config-line-width', '3');
    r.state.traceStyles.errors = { 0: { ...r.state.traceStyles.errors['0'], markerColor: '#abcdef' } };
    r.eventBus.emit(r.EVENTS.STORAGE_CHART_LOADED);
    assert.equal(r.state.traceStyles.errors['0'].lineWidth, 3);
    assert.equal(r.state.traceStyles.errors['0'].markerColor, '#abcdef');

    edit('config-line-width', '5');
    r.eventBus.emit(r.EVENTS.UNDO_PERFORMED);
    assert.equal(r.state.traceStyles.errors['0'].lineWidth, 3);
});

test('a received change leaves an open series name dialog alone unless its series is gone', async () => {
    const r = await runtime();
    (await r.load('series/traceStyles.js')).initializeSeriesNav();
    const modal = r.element('series-name-modal');
    let closed = 0;
    modal.remove = () => { closed++; };
    r.eventBus.emit(r.EVENTS.STORAGE_CHART_LOADED);
    modal.dataset = { series: 'corrects', agg: '0' };
    r.eventBus.emit(r.EVENTS.STORAGE_CHART_LOADED);
    assert.equal(closed, 0);
    delete r.state.series.corrects;
    delete r.state.traceStyles.corrects;
    r.eventBus.emit(r.EVENTS.STORAGE_CHART_LOADED);
    assert.equal(closed, 1);
});

test('shared pipeline handles arbitrary IDs, gaps, skip values, aggregation and timing', async () => {
    const r = await runtime();
    const pipeline = await r.load('series/tracePipeline.js');
    r.state.series = { xValues: [1, 2, 3, 4], siloIds: [0, 0, 0, 0], timing: [2, 2, 2, 2], arbitrary: [4, null, '__SKIP__', 0] };
    r.state.traceStyles = { arbitrary: { '0': { ...defaultCorrectTraceConfig, connectGaps: false } }, timing: { '0': { ...defaultTimingTraceConfig } } };
    const frequencies = pipeline.calculateFrequencies(r.state);
    assert.deepEqual(structuredClone(frequencies.counts.arbitrary), [2, null, '__SKIP__', 0]);
    const traces = pipeline.createFrequencyTraces(r.state, [1, 2, 3, 4], frequencies, values => values);
    assert.equal(traces[0].connectgaps, false);
    assert.deepEqual(structuredClone(traces[0].x), [1, 2, 4]);
    assert.deepEqual(structuredClone(traces[0].y), [2, null, null]);
    const shadows = pipeline.createFloorShadowTraces(r.state, [1, 2, 3, 4], frequencies);
    assert.equal(shadows[0].y[2], 0.375);
    r.state.placeZerosBelowFloor = false;
    assert.equal(pipeline.createFloorShadowTraces(r.state, [1, 2, 3, 4], frequencies).length, 0);
    assert.deepEqual(structuredClone(pipeline.createTimingTraces(r.state, [1, 2, 3, 4], [2, 2, 2, 2])[0].y), [0.5, 0.5, 0.5, 0.5]);
    r.state.minuteChart = false;
    assert.equal(pipeline.createTimingTraces(r.state, [], []).length, 0);
    assert.equal(pipeline.calculateFrequencies(r.state).counts.arbitrary[0], 4);
    r.state.traceStyles.arbitrary['0'].onXAgg = 'sum';
    const summed = pipeline.createFrequencyTraces(r.state, [1, 1, 2, 2], pipeline.calculateFrequencies(r.state), values => values);
    assert.equal(summed[0].y[0], 4);
});

test('a rolling window counts values below the visible floor and draws what the trend is fitted on', async () => {
    const r = await runtime();
    const pipeline = await r.load('series/tracePipeline.js');
    r.state.minuteChart = false;
    r.state.placeZerosBelowFloor = true;
    r.state.yDecades = [0, 6];
    const values = [0.5, 2, 3, 0.25, 4, 0, 5, 6];
    const x = values.map((_, i) => i + 1);
    r.state.series = { xValues: x, siloIds: x.map(() => 0), timing: x.map(() => 1), s: values };
    const rolling = (fn, window) => {
        r.state.traceStyles = { s: { '0': { ...defaultCorrectTraceConfig, onXAgg: 'sum', acrossXAgg: { fn, window } } } };
        return pipeline.createFrequencyTraces(r.state, x, pipeline.calculateFrequencies(r.state), v => v)[0];
    };
    const total = rolling('sum', 2);
    assert.deepEqual(structuredClone(total.x), [2, 3, 4, 5, 8]);
    assert.deepEqual(structuredClone(total.y), [2.5, 5, 3.25, 4.25, 11]);
    assert.deepEqual(structuredClone(total.meta.fitPoints.y), [2.5, 5, 3.25, 4.25, 11]);

    const lowest = rolling('min', 2);
    assert.deepEqual(structuredClone(lowest.y), [null, 2, null, null, 5]);
    assert.deepEqual(structuredClone(lowest.meta.fitPoints.y), [0.5, 2, 0.25, 0.25, 5]);

    const shadows = pipeline.createFloorShadowTraces(r.state, x, pipeline.calculateFrequencies(r.state));
    assert.deepEqual(structuredClone(shadows[0].y), [0.75, null, null, 0.75, null, 0.75, null, null]);
});

test('error bars and candles follow their reading rules', async () => {
    const r = await runtime();
    const pipeline = await r.load('series/tracePipeline.js');
    r.state.minuteChart = false;
    r.state.yDecades = [-1, 3];
    const tracesFor = (values, config) => {
        r.state.series = { xValues: values.map((_, i) => i), siloIds: values.map(() => 0), timing: values.map(() => 1), s: values };
        r.state.traceStyles = { s: { '0': { ...defaultCorrectTraceConfig, ...config } } };
        return pipeline.createFrequencyTraces(r.state, values.map(() => 1), pipeline.calculateFrequencies(r.state), v => v);
    };
    const spread = (values, config) => structuredClone(tracesFor(values, config)[0].meta.values[0]);
    const worked = [10, 20, 30];
    assert.deepEqual(spread(worked, { onXAgg: 'median', errorBars: 'range' }), { lower: 10, upper: 30, n: 3 });
    assert.deepEqual(spread(worked, { onXAgg: 'median', errorBars: 'percentile', errorBarPercentiles: [25, 75] }), { lower: 15, upper: 25, n: 3 });
    assert.deepEqual(spread(worked, { onXAgg: 'median', errorBars: 'percentile', errorBarPercentiles: [0, 100] }), { lower: 10, upper: 30, n: 3 });
    assert.deepEqual(spread(worked, { onXAgg: 'median', errorBars: 'sd' }), { lower: 10, upper: 30, n: 3 });
    assert.deepEqual(spread(worked, { onXAgg: 'mean', errorBars: 'sd' }), { lower: 10, upper: 30, n: 3 });
    assert.equal(tracesFor(worked, { onXAgg: 'median', errorBars: 'range' })[0].y[0], 20);

    const mixed = [0, 0.01, null, '__SKIP__', 40];
    assert.deepEqual(spread(mixed, { onXAgg: 'max', errorBars: 'range' }), { lower: 0, upper: 40, n: 3 });
    assert.deepEqual(spread([7], { onXAgg: 'median', errorBars: 'range' }).n, 1);
    assert.deepEqual(spread([5, 5], { onXAgg: 'median', errorBars: 'range' }), { lower: 5, upper: 5, n: 2 });
    for (const onXAgg of ['raw', 'sum', 'count']) assert.equal(tracesFor(worked, { onXAgg, errorBars: 'range' })[0].meta.values, undefined);
    assert.equal(tracesFor(worked, { onXAgg: 'median', errorBars: 'range', acrossXAgg: { fn: 'mean', window: 2 } })[0].meta.values, undefined);
    assert.equal(tracesFor(worked, { onXAgg: 'median', errorBars: 'bogus' })[0].meta.values, undefined);

    const candle = tracesFor([0, 5, 0.01, 30, null, 10], { onXAgg: 'ohlc' })[0];
    assert.equal(candle.meta.kind, 'candles');
    assert.deepEqual(structuredClone(candle.meta.values[0]), { open: 5, high: 30, low: 5, close: 10 });
    assert.equal(candle.y[0], 10);
    assert.deepEqual(structuredClone(tracesFor([8], { onXAgg: 'ohlc' })[0].meta.values[0]), { open: 8, high: 8, low: 8, close: 8 });
    assert.equal(tracesFor([0, 0.01], { onXAgg: 'ohlc' })[0].meta.values[0], null);
});

test('legacy series without configurations remain discoverable and can restore a named display', async () => {
    const r = await runtime();
    r.state.series.corrects = [10, null];
    r.state.traceStyles.corrects = {};
    const styles = await r.load('series/traceStyles.js');
    styles.initializeSeriesNav();
    const heading = r.element('series-flat-list').children.find(child => child.dataset.series === 'corrects');
    assert.ok(heading);
    heading.children.find(child => child.className === 'series-edit-btn').listeners.click({ stopPropagation() {} });
    assert.equal(r.element('add-agg-panel').style.display, '');
    styles.showRenameSeriesModal('corrects');
    r.element('series-name-modal-input').value = 'Restored counts';
    r.element('series-name-modal-confirm').listeners.click();
    const restored = structuredClone(r.state.traceStyles.corrects['0']);
    assert.equal(restored.seriesName, 'Restored counts');
    const standard = getDefaultTraceConfig('corrects');
    for (const key of ['markerSymbol', 'markerColor', 'markerSize', 'lineColor', 'connectGaps']) assert.deepEqual(restored[key], standard[key]);
    assert.deepEqual(restored.highlightStyle, standard.highlightStyle);
    assert.deepEqual(structuredClone(r.state.series.corrects), [10, null]);
});

test('deleting one of several rows leaves the other rows and the data', async () => {
    const r = await runtime();
    r.state.series.corrects = [10, 20];
    const row = r.state.traceStyles.corrects['0'];
    const setRows = () => { r.state.traceStyles.corrects = { '0': { ...row, onXAgg: 'ohlc' }, '1': { ...row, onXAgg: 'median' } }; };
    const styles = await r.load('series/traceStyles.js');
    styles.initializeSeriesNav();
    const remove = aggId => {
        styles.showRenameSeriesModal('corrects', aggId);
        r.element('series-name-modal-delete').listeners.click();
    };

    setRows();
    remove('0');
    assert.deepEqual(Object.keys(r.state.traceStyles.corrects), ['1']);
    assert.deepEqual(structuredClone(r.state.series.corrects), [10, 20]);
    remove('1');
    assert.equal(Object.hasOwn(r.state.series, 'corrects'), false);

    r.state.series.corrects = [10, 20];
    setRows();
    r.eventBus.emit(r.EVENTS.UNDO_PERFORMED);
    r.element('series-flat-list').children.findLast(child => child.className === 'series-heading' && child.dataset.series === 'corrects')
        .children.find(child => child.className === 'series-edit-btn').listeners.click({ stopPropagation() {} });
    assert.equal(r.element('series-editor-delete-label').textContent, 'Delete Candlestick');
    r.element('series-editor-delete').listeners.click();
    assert.deepEqual(Object.keys(r.state.traceStyles.corrects), ['1']);
    assert.deepEqual(structuredClone(r.state.series.corrects), [10, 20]);
});

test('import targets existing or explicitly-created series without restoring deleted defaults', async () => {
    const r = await runtime();
    const importer = await r.load('import/dataImport.js');
    delete r.state.series.corrects;
    delete r.state.traceStyles.corrects;
    delete r.state.lineStyles.trend.corrects;
    const rows = [{ Date: '2026-01-01', Prompts: 3 }, { Date: '2026-01-02', Prompts: 4 }];
    const { valid } = importer.cleanImportData(rows, { date: 'Date', counts: { fresh: 'Prompts' } });
    assert.equal(valid.length, 2);
    const result = importer.importToChartState(r.state, valid, { replace: false, create: { fresh: { preset: 'corrects', name: 'Prompts' } } });
    assert.equal(result.success, true);
    assert.deepEqual(structuredClone(r.state.series.fresh), [3, 4]);
    assert.equal(Object.hasOwn(r.state.series, 'corrects'), false);
    assert.deepEqual(structuredClone(r.state.series.errors), [null, null]);
    assert.ok(r.state.traceStyles.errors['0']);
    const replacement = importer.cleanImportData([rows[0]], { date: 'Date', counts: { fresh: 'Prompts' } });
    assert.equal(importer.importToChartState(r.state, replacement.valid, { replace: true }).success, true);
    assert.deepEqual(structuredClone(r.state.series.fresh), [3]);
    assert.deepEqual(structuredClone(r.state.series.errors), [null]);
});

test('migration drops empty unconfigured series unless a trend line references them', async () => {
    const chart = legacyChart();
    chart.series.errors = [null, null, null];
    chart.traceStyles.errors = {};
    chart.series.misc.misc3 = [null, null, null];
    chart.CelLines['2'] = { id: 2, seriesKey: 'misc3', aggId: '0' };
    await migrateChart(chart);
    assert.equal(Object.hasOwn(chart.series, 'errors'), false);
    assert.equal(Object.hasOwn(chart.lineStyles.trend, 'errors'), false);
    assert.deepEqual(chart.series.misc3, [null, null, null]);
    assert.deepEqual(chart.series.corrects, [2, null, 6]);
});

test('charts from a newer schema are refused unchanged', async () => {
    const chart = { ...legacyChart(), _schemaVersion: CURRENT_SCHEMA_VERSION + 1 };
    const before = structuredClone(chart);
    await assert.rejects(migrateChart(chart), NewerSchemaError);
    assert.deepEqual(chart, before);
});

test('presets always carry the standard Corrects, Errors and Timing look', () => {
    const chart = createDefaultSeriesState();
    assert.deepEqual(chart.traceStyles.corrects['0'], getDefaultTraceConfig('corrects'));
    assert.deepEqual(chart.traceStyles.errors['0'], getDefaultTraceConfig('errors'));
    assert.equal(getDefaultTraceConfig('timing').markerSymbol, defaultTimingTraceConfig.markerSymbol);
    const id = createCountSeries(chart, { preset: 'corrects', name: 'Imported' });
    assert.deepEqual({ ...chart.traceStyles[id]['0'], seriesName: undefined }, { ...getDefaultTraceConfig('corrects'), seriesName: undefined });
});

test('new series take the first palette slot no existing series uses', () => {
    const chart = createDefaultSeriesState();
    const a = createCountSeries(chart, { name: 'A' });
    const b = createCountSeries(chart, { name: 'B' });
    assert.equal(chart.traceStyles[a]['0'].markerColor, getDefaultTraceConfig(null, 0).markerColor);
    assert.equal(chart.traceStyles[b]['0'].markerColor, getDefaultTraceConfig(null, 1).markerColor);
    delete chart.series[a];
    delete chart.traceStyles[a];
    const c = createCountSeries(chart, { name: 'C' });
    assert.equal(chart.traceStyles[c]['0'].markerColor, getDefaultTraceConfig(null, 0).markerColor);
    assert.notEqual(chart.traceStyles[c]['0'].markerColor, chart.traceStyles[b]['0'].markerColor);
});

test('saving an open chart keeps labels that were changed outside it', async () => {
    const r = await runtime({ realStorage: true });
    const storage = await r.load('storage/chartStorage.js');
    assert.equal(await storage.initStorage(), true);
    const id = await storage.createChart('A', 'Daily', true, ['Reading']);
    assert.deepEqual(structuredClone(r.records.get(id).tags), ['Reading']);
    await storage.loadChart(id);
    r.records.set(id, { ...r.records.get(id), tags: ['Math'] });
    r.state.chartName = 'A1';
    r.eventBus.emit(r.EVENTS.CREDITS_UPDATED);
    await storage.flushPendingSave();
    assert.equal(r.records.get(id).chartName, 'A1');
    assert.deepEqual(structuredClone(r.records.get(id).tags), ['Math']);
});

test('a calculated row divides two rows month by month, leaves out what it cannot draw, and draws nothing in a loop', async () => {
    const r = await runtime();
    const pipeline = await r.load('series/tracePipeline.js');
    r.state.minuteChart = false;
    r.state.placeZerosBelowFloor = true;
    r.state.series = { xValues: [1, 2, 3, 4], siloIds: [0, 0, 0, 0], timing: [1, 1, 1, 1], a: [10, 20, 30, 40], b: [2, 4, 0, 8] };
    const row = (config = {}) => ({ ...defaultCorrectTraceConfig, onXAgg: 'mean', ...config });
    r.state.traceStyles = {
        a: { '0': row({ seriesName: 'A' }), '1': row({ seriesName: 'A ÷ B', combine: { op: 'divide', series: 'b', agg: '0' } }) },
        b: { '0': row({ seriesName: 'B' }) },
    };
    const traces = () => pipeline.createFrequencyTraces(r.state, [1, 2, 3, 4], pipeline.calculateFrequencies(r.state), v => v);
    const calculated = () => traces().find(t => t.meta.seriesName === 'a' && t.meta.aggId === '1');
    assert.deepEqual(structuredClone(calculated().x), [1, 2, 4]);
    assert.deepEqual(structuredClone(calculated().y), [5, 5, 5]);
    assert.equal(calculated().meta.calculated, true);
    assert.deepEqual(structuredClone(calculated().meta.fitPoints.y), [5, 5, 5]);
    assert.ok(pipeline.createFloorShadowTraces(r.state, [1, 2, 3, 4], pipeline.calculateFrequencies(r.state)).every(t => t.meta.aggId !== '1'));

    r.state.traceStyles.a['1'].combine.op = 'subtract';
    assert.deepEqual(structuredClone(calculated().y), [8, 16, 30, 32]);
    r.state.traceStyles.a['1'].combine = { op: 'divide', series: 'b', agg: '0' };
    r.state.traceStyles.a['1'].acrossXAgg = { fn: 'sum', window: 2 };
    assert.deepEqual(structuredClone(calculated().x), [2]);
    assert.deepEqual(structuredClone(calculated().y), [10]);

    r.state.traceStyles.a['1'] = row({ seriesName: 'Loop', combine: { op: 'divide', series: 'a', agg: '1' } });
    assert.deepEqual(structuredClone(calculated().y), []);
    r.state.traceStyles.a['1'] = row({ seriesName: 'Gone', combine: { op: 'divide', series: 'missing', agg: '0' } });
    assert.deepEqual(structuredClone(calculated().y), []);
    assert.deepEqual(structuredClone(traces().find(t => t.meta.seriesName === 'b').y), [2, 4, null, 8]);
});

test('a calculated row can use another calculated row, and is found by what depends on what', async () => {
    const { rowsDependingOn, rowsToCalculateFrom, usesRow, calculatedName } = await import('./calculatedSeries.js');
    const row = (config = {}) => ({ ...defaultCorrectTraceConfig, onXAgg: 'mean', ...config });
    const state = {
        series: { xValues: [], a: [], b: [], c: [] },
        traceStyles: {
            a: { '0': row({ seriesName: 'A' }), '1': row({ seriesName: 'A ÷ B', combine: { op: 'divide', series: 'b', agg: '0' } }) },
            b: { '0': row({ seriesName: 'B' }) },
            c: { '0': row({ seriesName: 'C' }), '1': row({ seriesName: 'C × (A ÷ B)', combine: { op: 'multiply', series: 'a', agg: '1' } }) },
        },
    };
    assert.deepEqual(rowsDependingOn(state, 'b').map(r => `${r.seriesKey}/${r.aggId}`), ['a/1', 'c/1']);
    assert.deepEqual(rowsDependingOn(state, 'a').map(r => `${r.seriesKey}/${r.aggId}`), ['a/1', 'c/1']);
    assert.deepEqual(rowsDependingOn(state, 'a', '0'), []);
    assert.deepEqual(rowsDependingOn(state, 'c'), [{ seriesKey: 'c', aggId: '1', combine: state.traceStyles.c['1'].combine }]);
    assert.ok(usesRow(state, { seriesKey: 'c', aggId: '1' }, { seriesKey: 'b', aggId: '0' }));
    assert.ok(!rowsToCalculateFrom(state, { seriesKey: 'a', aggId: '1' }).some(r => r.seriesKey === 'c' && r.aggId === '1'));
    assert.equal(calculatedName(state, 'b', '0', { op: 'divide', series: 'a', agg: '1' }), 'B ÷ A ÷ B');
});
