import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const START = new Date(2026, 0, 4);
const day = n => new Date(2026, 0, 4 + n, 12);
const STYLE = { color: 'red', width: 2, dash: 'solid', fontColor: 'red', fontSize: 12 };
const TREND_STYLE = { width: 2, dash: 'solid', bounceWidth: 1, bounceDash: 'dot' };

const element = () => ({
    children: [], dataset: {}, style: {}, classList: { toggle() {}, add() {}, remove() {} }, listeners: {}, setAttribute() {}, removeEventListener() {},
    addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); },
    fire(type, event = {}) { for (const listener of this.listeners[type] ?? []) listener({ stopPropagation() {}, preventDefault() {}, ...event }); },
    getContext: () => new Proxy({}, { get: () => () => {}, set: () => true }),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1400, height: 600 }),
    get innerHTML() { return this.html ?? ''; },
    set innerHTML(html) {
        this.html = html;
        for (const child of this.children.splice(0)) child.parent = null;
        if (html) this.append(element());
    },
    get firstElementChild() { return this.children[0] ?? null; },
    get nextSibling() { return this.nextElementSibling; },
    get nextElementSibling() { return this.parent.children[this.parent.children.indexOf(this) + 1] ?? null; },
    append(...added) { added.forEach(child => this.insertBefore(child, null)); },
    appendChild(child) { this.append(child); return child; },
    insertBefore(child, next) {
        child.parent?.children.splice(child.parent.children.indexOf(child), 1);
        this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, child);
        child.parent = this;
    },
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); },
    querySelectorAll() { return []; },
    querySelector(name) { return (this.found ??= {})[name] ??= { value: '', style: {} }; },
});
const shown = (month, dayOfMonth) => new Date(2026, month, dayOfMonth).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const everyElement = node => [node, ...node.children.flatMap(everyElement)];
const textOf = node => [node.textContent, ...node.children.map(textOf)].filter(Boolean).join(' ');

/** @param {object} [elements] by ID @param {string[]} [real] files used as they are that other tests stand in for */
async function page(elements = {}, real = []) {
    const toasts = [];
    const questions = [];
    const kept = new Map();
    const drawn = { traces: [] };
    const celSettings = {};
    const dialogs = [];
    const page = element();
    const engine = {
        frame: { xRange: [0, 140], yRange: [-3, 3], plot: { width: 1400, height: 600 } }, plotBox: { left: 0, top: 0, width: 1400, height: 600 },
        scales: { x: { toPx: x => x * 10 }, y: { toPx: y => 300 - 100 * Math.log10(y) } }, setHoverEnabled() {}, setOverlay() {}, showMargin: () => 0, panShowing: () => ({ fits: true }), panToShow() {},
    };
    const mocks = {
        'ui/toaster.js': { createTextInputDialog: options => { dialogs.push(options); return { remove() {} }; }, createArrowControls: () => ({ remove() {} }), createToast: options => { toasts.push(options.message); return { remove: () => toasts.splice(toasts.indexOf(options.message), 1) }; }, createConfirmToast: options => { questions.push(options); return { remove() {} }; } },
        'ui/icons.js': { icons: new Proxy({}, { get: () => () => '' }), applySvgCursor: () => {}, restoreCursor: () => {} },
        'ui/celLineEditor.js': { showCelLineEditor: () => {} },
        'ui/celSettingsModal.js': { getCelLineSettings: () => celSettings, persistCelSetting: () => {} },
        'ui/aimLineEditor.js': { showAimLineEditor: () => {} },
        'ui/phaseLineEditor.js': { showPhaseLineEditor: () => {} },
        'series/entryVisibility.js': { offerToShowEntry: () => {}, offerToShowHidden: () => {} },
        'util/chartAccess.js': { mayEditOpenChart: () => true },
        'series/traceStyles.js': { getConfig: (seriesKey, aggId) => chartState.traceStyles[seriesKey]?.[aggId], showRenameSeriesModal: () => {}, getFirstConfig: () => null, getAggLabel: () => '', rowLabel: (seriesKey, aggId) => `<b>${seriesKey}</b> ${aggId}` },
        'storage/undoStack.js': { foldIntoLatestStep: () => {} },
        'engine/liveChart.js': {
            isDataRender: payload => !!payload?.reasons, getEngine: () => drawn.engine ?? null, plotBoxInHost: () => engine.plotBox, dataPointAt: ({ x, y }) => ({ x, y }), dataSegment: () => () => [], plotPointAt: () => null, isSeriesRevealed: () => true, currentTraces: () => drawn.traces,
        },
    };
    for (const file of real) delete mocks[file];
    const context = vm.createContext({
        localStorage: { getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) },
        console, structuredClone, crypto, navigator: { userAgent: '' }, document: { getElementById: id => elements[id] ?? null, querySelector: () => null, querySelectorAll: () => [], createElement: element, createElementNS: element, addEventListener: page.addEventListener.bind(page), removeEventListener() {} }, window: { devicePixelRatio: 1, addEventListener() {} }, performance, requestAnimationFrame: frame => { frame(); return 0; }, setTimeout: () => 0, clearTimeout: () => {},
        location: { protocol: 'https:', origin: 'https://scc.test', pathname: '/', search: '', hash: '' },
    });
    const modules = new Map();
    const moduleAt = url => {
        if (!modules.has(url)) modules.set(url, create(url));
        return modules.get(url);
    };
    async function create(url) {
        const mock = mocks[url.slice(ROOT.href.length)];
        if (!mock) return new vm.SourceTextModule(await readFile(new URL(url), 'utf8'), { context, identifier: url });
        return new vm.SyntheticModule(Object.keys(mock), function () { for (const [name, value] of Object.entries(mock)) this.setExport(name, value); }, { context, identifier: url });
    }
    const load = async path => {
        const module = await moduleAt(new URL(path, ROOT).href);
        if (module.status === 'unlinked') await module.link((specifier, from) => moduleAt(new URL(specifier, from.identifier).href));
        if (module.status === 'linked') await module.evaluate();
        return module.namespace;
    };
    const { chartState } = await load('chartState.js');
    const silos = await load('util/silos.js');
    chartState.hasTimestamps = true;
    chartState.minuteChart = false;
    const divide = length => {
        silos.setSiloWidthUnits(chartState, length);
        for (let i = 0; i < silos.getSiloCount(chartState); i++) silos.setSiloStartDate(chartState, i, START);
    };
    const enter = rows => {
        chartState.series = {
            xValues: rows.map(([n]) => Math.floor(day(n) / 1000)), siloIds: rows.map(([, silo]) => silo), timing: rows.map(() => 1),
            corrects: rows.map((_, i) => i + 1), errors: rows.map(() => null),
        };
    };
    return { load, chartState, silos, divide, enter, toasts, questions, drawn, celSettings, dialogs, engine, page };
}

const phase = (id, silo, endSilo) => ({ id, direction: 'top', verticalLineDate: day(50), verticalLineSiloId: silo, verticalLineY: 100, horizontalEndDate: day(7), horizontalEndSiloId: endSilo, text: 'event', style: STYLE });
const aim = (id, from, to) => ({ id, direction: 'diagonal', date1: day(5), siloId1: from, y1: 10, date2: day(40), siloId2: to, y2: 100, text: 'goal', style: STYLE });
const trend = (id, silo) => ({
    id, seriesKey: 'corrects', aggId: '0', date1: '2026-01-06', siloId1: silo, y1: 10, date2: '2026-01-20', siloId2: silo, y2: 100,
    fitParams: { slope: 0.05, intercept: 1 }, fitMethod: 'Theil-Sen', bounceUpperY1: 20, bounceUpperY2: 200, bounceLowerY1: 5, bounceLowerY2: 50, style: TREND_STYLE,
});
const note = (id, silo) => ({ id, date: day(3), siloId: silo, y: 5, text: 'note', style: { ...STYLE, bgcolor: 'white', bordercolor: 'red' } });

test('the lists of lines show the text first, and the buttons of a row only with that row', async () => {
    const lists = { cel: element(), aim: element(), phase: element() };
    const { load, chartState, divide, celSettings } = await page(Object.fromEntries(Object.entries(lists).map(([name, list]) => [`${name}-line-list`, list])));
    const { eventBus, EVENTS } = await load('eventBus.js');
    divide(0);
    const range = { direction: 'range' };
    Object.assign(chartState, {
        CelLines: { 5: { ...trend(5, 0), fitMethod: 'Power law', powerLawFit: 'Least-squares' }, 6: { ...trend(6, 0), date1: '2026-01-07' } },
        AimLines: { 3: aim(3, 0, 0), 4: { ...aim(4, 0, 0), ...range, date1: day(6), y1: 30, y2: 50, text: '' }, 7: { ...aim(7, 0, 0), date1: day(7), text: '' } },
        PhaseLines: { 1: { ...phase(1, 0, 0), verticalLineDate: day(5) }, 2: { ...phase(2, 0, 0), ...range, verticalLineDate: day(6), horizontalEndDate: day(8), text: '' } },
    });
    for (const file of ['celLine', 'aimLines', 'phaseLines']) (await load(`lines/${file}.js`)).init();
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    const texts = name => lists[name].children.map(textOf);
    assert.deepEqual(texts('cel'), [`b=0.05 Power law (least-squares) <b>corrects</b> 0 ${shown(0, 6)}`, `×2.24 Theil-Sen <b>corrects</b> 0 ${shown(0, 7)}`]);
    assert.deepEqual(texts('aim'), [`goal ↗ ${shown(0, 9)}`, `30 – 50 ↕ ${shown(0, 10)} – ${shown(1, 13)}`, `↗ ${shown(0, 11)}`]);
    assert.deepEqual(texts('phase'), [`event ↑ ${shown(0, 9)}`, `↔ ${shown(0, 10)} – ${shown(0, 12)}`]);
    for (const [name, list] of Object.entries(lists)) {
        for (const row of list.children) {
            const classes = everyElement(row).map(node => node.className ?? '');
            assert.match(classes[0], /(^| )group\/row( |$)/);
            assert.ok(!classes.some(text => /(^| )group( |$)|group-hover:/.test(text)));
            assert.deepEqual(everyElement(row).map(node => node.dataset.action).filter(Boolean), [`${name}-edit`, `${name}-remove`, 'toggle-line-visibility']);
        }
    }
    celSettings.labelFormat = 'doubling';
    eventBus.emit(EVENTS.LINE_CEL_SETTINGS_CHANGED, { save: false });
    assert.match(texts('cel')[1], /days to ×2 Theil-Sen/);
});

test('the start date button follows undo and redo', async () => {
    const button = element();
    const { load, chartState, silos, divide } = await page({ 'start-date-value': button });
    const { eventBus, EVENTS } = await load('eventBus.js');
    divide(0);
    (await load('ui/startDateModal.js')).initStartDateModal();
    assert.equal(button.textContent, 'Jan 4, 2026');
    silos.setSiloStartDate(chartState, 0, new Date(2025, 0, 5));
    eventBus.emit(EVENTS.UNDO_PERFORMED);
    assert.equal(button.textContent, 'Jan 5, 2025');
    silos.setSiloStartDate(chartState, 0, START);
    eventBus.emit(EVENTS.REDO_PERFORMED);
    assert.equal(button.textContent, 'Jan 4, 2026');
});

test('the count boxes stay the same elements while series are added, renamed and removed', async () => {
    const container = element();
    const { load, chartState } = await page({ 'count-inputs-container': container });
    const { eventBus, EVENTS } = await load('eventBus.js');
    const { createCountSeries, renameCountSeries } = await load('series/countSeries.js');
    (await load('series/dataEntry.js')).init();
    const cells = () => [...container.children];
    const names = () => cells().map(cell => cell.querySelector('label').textContent);
    const [corrects, errors] = cells();
    assert.equal(cells().length, 2);
    errors.querySelector('input').value = '12';
    const id = createCountSeries(chartState, { id: 'prompts', name: 'Prompts' });
    eventBus.emit(EVENTS.COUNT_SERIES_ADDED, { id });
    assert.ok(cells()[0] === corrects && cells()[1] === errors && cells().length === 3);
    renameCountSeries(chartState, 'errors', 'Slips');
    eventBus.emit(EVENTS.STORAGE_CHART_LOADED, {});
    assert.deepEqual(names().slice(1), ['Slips', 'Prompts']);
    delete chartState.series.corrects;
    delete chartState.traceStyles.corrects;
    eventBus.emit(EVENTS.UNDO_PERFORMED);
    assert.ok(cells()[0] === errors && cells().length === 2 && !cells().includes(corrects));
    assert.equal(cells()[0].querySelector('input').value, '12');
});

test('a line is on the chart while its silos are; an event while the silo of its date is', async () => {
    const { chartState, silos, divide } = await page();
    const onChart = line => silos.isLineOnChart(chartState, line);
    divide(20);
    assert.deepEqual([aim(1, 0, 1), aim(1, 0, 2), trend(1, 1), trend(1, 2), phase(1, 1, 2), phase(1, 2, 2), note(1, 2)].map(onChart), [true, false, true, false, true, false, false]);
    assert.deepEqual([undefined, null, 1, -1, 0.5, '1'].map(siloId => onChart({ siloId })), [true, true, true, false, false, false]);
});

test('lines of silos that are gone are not drawn or hovered, and come back as they were', async () => {
    const { load, chartState, divide } = await page();
    const { buildFrame } = await load('engine/frame.js');
    const { buildScene } = await load('engine/scene.js');
    const { hoverTargets } = await load('engine/lines.js');
    Object.assign(chartState, {
        PhaseLines: { 1: phase(1, 0, 1), 2: phase(2, 1, 1) }, AimLines: { 3: aim(3, 0, 1), 4: aim(4, 1, 1) },
        CelLines: { 5: trend(5, 0), 6: trend(6, 1) }, TextNotes: { 7: note(7, 0), 8: note(8, 1) },
    });
    const lines = () => JSON.stringify([chartState.PhaseLines, chartState.AimLines, chartState.CelLines, chartState.TextNotes]);
    const stored = lines();
    const draw = length => {
        divide(length);
        const frame = buildFrame(chartState, { containerWidth: 1200, containerHeight: 800, naturalHeight: 800, narrow: false }, { panStart: 0 });
        const marks = Object.values(buildScene(chartState, frame, null, {}, () => '×2').layers).flat().filter(mark => /^(phase|aim|cel|note):/.test(mark.key));
        const targets = hoverTargets(chartState, frame, { cel: () => 'trend', aim: () => 'goal', phase: () => 'event' });
        const text = JSON.stringify([marks, targets], (_, value) => (Number.isNaN(value) ? 'NaN' : value));
        assert.ok(!text.includes('NaN'));
        return { text, ids: list => [...new Set(list.map(({ key }) => key.split(':')[1]))].sort().join(' '), marks, targets };
    };
    const divided = draw(8);
    assert.equal(divided.ids(divided.marks), '1 2 3 4 5 6 7 8');
    const undivided = draw(0);
    assert.equal(undivided.ids(undivided.marks), '1 5 7');
    assert.equal(undivided.ids(undivided.targets), '1 5');
    assert.ok(draw(8).text === divided.text);
    assert.equal(lines(), stored);
});

test('a range is a band behind the data, with its ends in either order', async () => {
    const { load, chartState, divide } = await page();
    const { buildFrame } = await load('engine/frame.js');
    const { buildScene } = await load('engine/scene.js');
    const { hoverTargets } = await load('engine/lines.js');
    divide(0);
    const range = { direction: 'range' };
    Object.assign(chartState, {
        PhaseLines: { 1: { ...phase(1, 0, 0), ...range, verticalLineDate: day(10), horizontalEndDate: day(21) }, 2: { ...phase(2, 0, 0), ...range, verticalLineDate: day(30), horizontalEndDate: day(30), text: '' } },
        AimLines: { 3: { ...aim(3, 0, 0), ...range, y1: 50, y2: 30 } },
    });
    const frame = buildFrame(chartState, { containerWidth: 1200, containerHeight: 800, naturalHeight: 800, narrow: false }, { panStart: 0 });
    const scene = buildScene(chartState, frame, null, {});
    const keys = layer => scene.layers[layer].map(mark => mark.key).filter(key => /^(phase|aim):/.test(key)).join(' ');
    assert.deepEqual([keys('below'), keys('upper'), keys('labels')], ['phase:1 phase:2 aim:3', '', 'phase:1:label aim:3:label']);
    const bands = hoverTargets(chartState, frame, { aim: () => 'goal', phase: () => 'event' }).map(({ key, band }) => [key, band.x1 - band.x0, band.y0, band.y1]);
    assert.equal(JSON.stringify(bands[0]), JSON.stringify(['aim:3', 35, 30, 50]));
    assert.equal(bands.slice(1).map(([key, width]) => `${key} ${width}`).join(), 'phase:1 11,phase:2 1');
});

test('entries of silos that are gone leave the order of the others alone', async () => {
    const { load, chartState, divide, enter } = await page();
    const { buildSeries } = await load('engine/series.js');
    const byDate = Array.from({ length: 60 }, (_, i) => [Math.floor(i / 3) * 2 + (i % 3 === 1 ? 1 : 0), i % 3]).sort(([a], [b]) => a - b);
    enter(byDate);
    divide(20);
    const drawn = buildSeries(chartState).filter(({ role, seriesKey }) => role === 'main' && seriesKey === 'corrects').map(({ x }) => Array.from(x));
    assert.equal(drawn.length, 2);
    for (const x of drawn) assert.deepEqual(x, [...x].sort((a, b) => a - b));
});

test('a new silo length says how many entries it hides, and how to see them again', async () => {
    const { load, chartState, divide, enter, toasts } = await page();
    const { setAllocation } = await load('ui/siloControls.js');
    enter([[3, 0], [10, 0], [27, 0], [40, 0], [3, 1], [10, 1], [3, 2], [500, 2]]);
    divide(8);
    assert.equal(setAllocation(0), 3);
    assert.deepEqual(toasts, ['3 entries are now hidden. Set Silo Length back to 8 weeks to see them.']);
    assert.equal(setAllocation(8), 0);
    assert.deepEqual(toasts, []);
    assert.equal(setAllocation(4), 1);
    assert.deepEqual(toasts, ['1 entry is now hidden. Set Silo Length back to 8 weeks to see it.']);
    setAllocation(0);
    assert.equal(setAllocation(20), 0);
    chartState.series.siloIds.fill(0);
    chartState.chartType = 'Weekly';
    assert.equal(setAllocation(0), 0);
    enter([[3, 0], [3, 1]]);
    divide(6);
    chartState.chartType = 'Daily';
    assert.equal(setAllocation(0), 1);
    assert.deepEqual(toasts, ['1 entry is now hidden. Undo to see it.']);
});

test('a later start date says how many entries it hides, and which one shows them again', async () => {
    const { load, chartState, silos, divide, enter, toasts } = await page();
    const { eventBus, EVENTS } = await load('eventBus.js');
    const { moveStartDate } = await load('ui/startDateModal.js');
    eventBus.subscribe(EVENTS.DATA_START_DATE_CHANGED, ({ date, siloId }) => silos.setSiloStartDate(chartState, siloId, date), true);
    enter(Array.from({ length: 20 }, (_, i) => [i, 0]));
    divide(0);
    moveStartDate(new Date(2026, 0, 18), 0);
    assert.deepEqual(toasts, ['14 entries are now hidden. Set Start Date back to Jan 4, 2026 to see them.']);
    moveStartDate(START, 0);
    assert.deepEqual(toasts, []);
});

test('the list of trend lines names each line\'s series and its own date, east and west of UTC', async () => {
    const zone = process.env.TZ;
    try {
        for (const tz of ['America/Los_Angeles', 'UTC', 'Pacific/Kiritimati']) {
            process.env.TZ = tz;
            const list = element();
            const { load, chartState } = await page({ 'cel-line-list': list });
            const { eventBus, EVENTS } = await load('eventBus.js');
            (await load('lines/celLine.js')).init();
            chartState.CelLines = { 1: trend(1, 0), 2: { ...trend(2, 0), seriesKey: 'errors', date1: '2026-02-01' } };
            eventBus.emit(EVENTS.DATA_CHART_REFRESH);
            const rows = list.children.map(textOf);
            assert.equal(rows.length, 2);
            assert.ok(rows[0].endsWith(`<b>corrects</b> 0 ${shown(0, 6)}`), `${tz}: ${rows[0]}`);
            assert.ok(rows[1].endsWith(`<b>errors</b> 0 ${shown(1, 1)}`), `${tz}: ${rows[1]}`);
        }
    } finally {
        if (zone === undefined) delete process.env.TZ;
        else process.env.TZ = zone;
    }
});

test('a trend line fitted again stays with the entries of its own silo', async () => {
    const { load, chartState, divide, drawn } = await page();
    const { buildSeries } = await load('engine/series.js');
    const { refitCelLine } = await load('lines/celLine.js');
    const days = Array.from({ length: 12 }, (_, i) => 1 + 4 * i);
    chartState.series = {
        xValues: [...days, ...days].map(n => Math.floor(day(n) / 1000)), siloIds: [...days.map(() => 0), ...days.map(() => 1)], timing: [...days, ...days].map(() => 1),
        corrects: [...days.map(n => Math.round(20 * 1.03 ** n)), ...days.map(n => Math.round(200 * 0.97 ** n))], errors: [...days, ...days].map(() => null),
    };
    divide(8);
    const aggId = Object.keys(chartState.traceStyles.corrects)[0];
    const line = (id, silo) => ({ ...trend(id, silo), aggId, date1: '2026-01-05', date2: '2026-02-20' });
    chartState.CelLines = { 1: line(1, 0), 2: line(2, 1) };
    drawn.traces = buildSeries(chartState).map(({ trace }) => trace);
    const [rising, falling] = [1, 2].map(id => refitCelLine(id, {}).metadata);
    assert.deepEqual([rising.siloId1, rising.siloId2, falling.siloId1, falling.siloId2], [0, 0, 1, 1]);
    assert.ok(rising.fitParams.slope > 0.005 && falling.fitParams.slope < -0.005, `${rising.fitParams.slope} ${falling.fitParams.slope}`);
});

test('the crosshair names every band edge of a trend and gives it the height at which it is drawn', async () => {
    const { load, chartState, divide, drawn } = await page();
    const { buildSeries } = await load('engine/series.js');
    const { buildFrame, buildScales } = await load('engine/frame.js');
    const { celCurves, celMarks } = await load('engine/lines.js');
    const { labelledBandEdges } = await load('lines/lineLabels.js');
    const { refitCelLine } = await load('lines/celLine.js');
    const days = Array.from({ length: 60 }, (_, i) => 1 + i);
    chartState.series = {
        xValues: days.map(n => Math.floor(day(n) / 1000)), siloIds: days.map(() => 0), timing: days.map(() => 1),
        corrects: days.map(n => Math.round(200 * 1.01 ** n * 10 ** (Math.sin(n * 1.7) * (0.4 - n / 200)))), errors: days.map(() => null),
    };
    divide(0);
    const aggId = Object.keys(chartState.traceStyles.corrects)[0];
    chartState.CelLines = { 1: { ...trend(1, 0), aggId, date1: '2026-01-05', date2: '2026-03-04' } };
    chartState.fitDefaults['Power law'] = { origin: '2025-12-01' };
    drawn.traces = buildSeries(chartState).map(({ trace }) => trace);
    const frame = buildFrame(chartState, { containerWidth: 1200, containerHeight: 800, naturalHeight: 800, narrow: false }, { panStart: 0 });
    const scales = buildScales(frame);
    const heightOn = (marks, px) => {
        for (const { d } of marks) {
            const points = d.slice(1).split('L').map(point => point.split(',').map(Number));
            const i = points.findIndex(([x], n) => n > 0 && points[n - 1][0] <= px && px <= x);
            if (i > 0) return points[i - 1][1] + (points[i][1] - points[i - 1][1]) * (px - points[i - 1][0]) / (points[i][0] - points[i - 1][0]);
        }
        return NaN;
    };
    const labelsOf = changes => {
        const { metadata } = refitCelLine(1, { bouncePercentileLower: 25, bouncePercentileUpper: 75, forecast: 10, ...changes });
        chartState.CelLines[1] = metadata;
        const { x1, x2, trend: line, edges } = celCurves(chartState, metadata);
        const { shapes } = celMarks(chartState, frame, scales);
        assert.equal(shapes.filter(({ forecast }) => forecast).length, edges.length + 1);
        for (const [key, curve] of [['cel:1', line], ...edges.map(edge => [`cel:1:${edge.id}`, edge])]) {
            const marks = shapes.filter(mark => mark.key === key || mark.key === `${key}:forecast`);
            for (const x of [x1 + 1, Math.round((x1 + x2) / 2), x2 - 5, x2 - 1]) {
                const gap = Math.abs(heightOn(marks, scales.x.toPx(x)) - scales.y.toPxLog(curve.logAt(x)));
                assert.ok(gap < 0.1, `${JSON.stringify(changes)} ${key} at ${x}: ${gap} px`);
            }
        }
        return labelledBandEdges(metadata, edges).map(({ label }) => label).join(', ');
    };
    const several = '100th pctl, 91st pctl, 75th pctl, 25th pctl, 10th pctl, 0th pctl';
    const extraBands = [[10, 91], [0, 100]];
    for (const fitMethod of ['Theil-Sen', 'Least-squares', 'Power law', 'Median', 'Mean']) {
        const percentile = { fitMethod, bounceEnvelope: 'Percentile' };
        assert.equal(labelsOf({ fitMethod, bounceEnvelope: 'None' }), '');
        assert.equal(labelsOf(percentile), '75th pctl, 25th pctl');
        assert.equal(labelsOf({ fitMethod, bounceEnvelope: 'Interquartile range' }), '75th pctl, 25th pctl');
        assert.equal(labelsOf({ fitMethod, bounceEnvelope: 'Standard deviation' }), '+1 SD, -1 SD');
        assert.equal(labelsOf({ fitMethod, bounceEnvelope: '90% confidence interval' }), '95% CI, 5% CI');
        assert.equal(labelsOf({ ...percentile, extraBands }), several);
        assert.equal(labelsOf({ ...percentile, extraBands: [], bandShading: 'shaded' }), '75th pctl, 25th pctl');
        assert.equal(labelsOf({ ...percentile, extraBands: [[25, 90]], bandShading: 'lines' }), '90th pctl, 75th pctl, 25th pctl');
        const fitted = labelsOf({ ...percentile, extraBands, bandShape: 'fitted' });
        assert.equal(fitted, ['Median', 'Mean'].includes(fitMethod) ? several : '99th pctl, 91st pctl, 75th pctl, 25th pctl, 10th pctl, 1st pctl');
        labelsOf({ ...percentile, extraBands: [], bandShape: 'fixed' });
    }
});

test('the settings of a drawn trend can be changed one by one, and only what changes the fit fits it again', async () => {
    const { load, chartState, divide, drawn, toasts } = await page({ 'cel-line-list': element() });
    const { buildSeries } = await load('engine/series.js');
    const { eventBus, EVENTS } = await load('eventBus.js');
    const { refitCelLine, init } = await load('lines/celLine.js');
    const { fitOptionsOf } = await load('lines/lineLabels.js');
    init();
    const days = Array.from({ length: 60 }, (_, i) => 1 + i);
    chartState.series = {
        xValues: days.map(n => Math.floor(day(n) / 1000)), siloIds: days.map(() => 0), timing: days.map(() => 1),
        corrects: days.map(n => n > 57 ? 0 : Math.round(200 * 1.01 ** n * 10 ** (Math.sin(n * 1.7) * (0.4 - n / 200)))), errors: days.map(() => null),
    };
    divide(0);
    const aggId = Object.keys(chartState.traceStyles.corrects)[0];
    const draw = () => { drawn.traces = buildSeries(chartState).map(({ trace }) => trace); };
    draw();
    chartState.CelLines = { 1: { ...trend(1, 0), aggId, date1: '2026-01-05', date2: '2026-03-05' } };
    const saved = [];
    eventBus.subscribe(EVENTS.LINE_CEL_SAVED, () => saved.push(1));
    refitCelLine(1, { bounceEnvelope: 'Percentile', extraBands: [[25, 75], [10, 90]], bandShading: 'shaded', forecast: 5 });
    saved.length = 0;

    const plain = value => JSON.parse(JSON.stringify(value));
    const line = () => plain(chartState.CelLines[1]);
    const settings = () => plain(fitOptionsOf(chartState.CelLines[1]));
    let opened = line();
    const edit = changes => eventBus.emit(EVENTS.LINE_CEL_EDIT_REQUESTED, { lineId: 1, changes, opened });

    edit(settings());
    assert.deepEqual(line(), opened);

    const entries = chartState.series.corrects;
    chartState.series.corrects = entries.map(value => value * 3);
    draw();
    edit({ bandShading: 'lines' });
    assert.deepEqual(line(), { ...opened, bandShading: 'lines' });
    edit({ extraBands: [[10, 90]] });
    assert.deepEqual(line(), { ...opened, bandShading: 'lines', bands: [opened.bands[0], opened.bands[2]] });
    edit({ extraBands: [] });
    const { bands, bandShape, bandShading, ...single } = opened;
    assert.deepEqual(line(), single);
    edit({ bandShading: 'shaded' });
    for (const edge of ['lowerFit', 'upperFit']) for (const name of ['slope', 'intercept']) {
        assert.ok(Math.abs(line().bands[0][edge][name] - bands[0][edge][name]) < 1e-9, `${edge} ${name}`);
    }
    chartState.series.corrects = entries;
    draw();

    edit({ bouncePercentileLower: 20, extraBands: [[25, 75], [1, 99], [0, 100]] });
    assert.deepEqual(line().bands.map(({ lower, upper }) => [lower, upper]), [[20, 95], [25, 75], [1, 99], [0, 100]]);
    assert.deepEqual(line().style, opened.style);
    edit({ bandShape: 'fitted', forecast: 300 });
    assert.deepEqual(settings().extraBands, [[25, 75], [1, 99], [1, 99]]);
    assert.ok(line().forecast < 300);
    assert.match(toasts.join(), /^Forecast ends .*: bands cross\.$/);

    edit({ fitMethod: 'Least-squares' });
    assert.equal(line().zerosLeftOut, 3);
    edit({ fitMethod: 'Theil-Sen', forecast: 0 });
    assert.equal(line().date2, '2026-03-05');

    chartState.fitDefaults['Power law'] = { origin: '2025-12-01' };
    edit({ fitMethod: 'Power law' });
    assert.equal(settings().powerLawOrigin, '2025-12-01');
    edit({ powerLawOrigin: '2009-01-03', powerLawFit: 'Least-squares' });
    edit({ forecast: 3 });
    assert.deepEqual([settings().powerLawOrigin, settings().powerLawFit, line().forecast], ['2009-01-03', 'Least-squares', 3]);
    assert.deepEqual(plain(chartState.fitDefaults), { 'Power law': { origin: '2025-12-01' } });

    const before = line();
    toasts.length = 0;
    edit({ powerLawOrigin: '2030-01-01' });
    assert.deepEqual(line(), before);
    assert.deepEqual(toasts, ['No trend line fits these entries.']);

    edit({ bounceEnvelope: 'None' });
    assert.equal(line().bands, undefined);
    assert.equal(line().bounceUpperOffset, null);
    assert.equal(saved.length, 0);
});

test('a trend line from before bands, forecast and envelopes shows its settings and takes new ones', async () => {
    const { load, chartState, divide, drawn } = await page({ 'cel-line-list': element() });
    const { buildSeries } = await load('engine/series.js');
    const { eventBus, EVENTS } = await load('eventBus.js');
    const { fitOptionsOf } = await load('lines/lineLabels.js');
    (await load('lines/celLine.js')).init();
    const days = Array.from({ length: 20 }, (_, i) => 1 + i);
    chartState.series = {
        xValues: days.map(n => Math.floor(day(n) / 1000)), siloIds: days.map(() => 0), timing: days.map(() => 1),
        corrects: days.map(n => 10 + n + n % 3), errors: days.map(() => null),
    };
    divide(0);
    drawn.traces = buildSeries(chartState).map(({ trace }) => trace);
    const old = { ...trend(1, 0), aggId: Object.keys(chartState.traceStyles.corrects)[0] };
    for (const name of Object.keys(old)) if (name.startsWith('bounce')) delete old[name];
    chartState.CelLines = { 1: old };
    const before = JSON.stringify(old);
    const { labelFormat, ...settings } = fitOptionsOf(old);
    assert.deepEqual(JSON.parse(JSON.stringify(settings)), {
        fitMethod: 'Theil-Sen', bounceEnvelope: 'None', bouncePercentileLower: 5, bouncePercentileUpper: 95, forecast: 0,
        extraBands: [], bandShape: 'fixed', bandShading: 'lines', powerLawFit: 'Theil-Sen', powerLawOrigin: null,
    });
    assert.equal(JSON.stringify(chartState.CelLines[1]), before);
    eventBus.emit(EVENTS.LINE_CEL_EDIT_REQUESTED, { lineId: 1, changes: { bounceEnvelope: 'Percentile' }, opened: old });
    const line = chartState.CelLines[1];
    assert.deepEqual([line.bouncePercentileLower, line.bouncePercentileUpper, line.date1, line.date2], [5, 95, '2026-01-06', '2026-01-20']);
    assert.ok(line.bounceUpperY1 > line.y1 && line.bounceLowerY1 < line.y1);
});

async function trendPage(chartType, dates, start) {
    const p = await page();
    const { chartState, silos, load, drawn } = p;
    chartState.chartType = chartType;
    silos.setSiloWidthUnits(chartState, 0);
    silos.setSiloStartDate(chartState, 0, start);
    chartState.series = { xValues: dates.map(d => Math.floor(d / 1000)), siloIds: dates.map(() => 0), timing: dates.map(() => 1), corrects: dates.map((_, i) => 10 + i), errors: dates.map(() => null) };
    const { buildSeries } = await load('engine/series.js');
    const build = () => { drawn.traces = buildSeries(chartState).map(s => s.trace); };
    build();
    return { ...p, build, cel: await load('lines/celLine.js'), dates: await load('util/dates.js') };
}

test('a forecast that would end on a Weekly column without a date ends on the next one', async () => {
    const weeks = Array.from({ length: 12 }, (_, i) => new Date(2026, 0, 4 + 7 * i, 12));
    const { cel, chartState, silos, dates } = await trendPage('Weekly', weeks, new Date(2025, 11, 28));
    for (let forecast = 0; forecast <= 20; forecast++) {
        const { metadata, error } = cel.addCelLine({ seriesKey: 'corrects', fitMethod: 'Theil-Sen', forecast });
        assert.equal(error, undefined);
        assert.ok(metadata.forecast === forecast || metadata.forecast === forecast + 1);
        const silo = silos.resolveSilo(chartState, 0);
        assert.equal(dates.dateToXPosition(chartState, metadata.date2, silo) - dates.dateToXPosition(chartState, weeks.at(-1), silo), metadata.forecast);
    }
});

test('the closest column with a date is used where a Weekly chart has none', async () => {
    const { chartState, dates } = await trendPage('Weekly', [new Date(2026, 0, 4, 12)], new Date(2025, 11, 28));
    for (let x = 0; x < 200; x++) {
        const near = dates.nearestDatedX(chartState, x);
        assert.ok(dates.xPositionToDate(chartState, near));
        assert.equal(near, dates.xPositionToDate(chartState, x) ? x : x - 1);
    }
    for (const n of [1, 5, 26, 60]) {
        const from = dates.xPositionToDate(chartState, 100);
        const before = dates.dateColumnsBefore(chartState, from, 100 - dates.nearestDatedX(chartState, 100 - n));
        assert.equal(+before, +dates.xPositionToDate(chartState, dates.nearestDatedX(chartState, 100 - n)));
    }
});

test('a chart type change fits a trend line to the entries it was fitted to', async () => {
    const fitAfter = async (from, to, dates, start, forecast = 0) => {
        const p = await trendPage(from, dates, start);
        const { eventBus, EVENTS } = await p.load('eventBus.js');
        for (const rows of Object.values(p.chartState.traceStyles)) if (rows?.['0']) rows['0'].onXAgg = 'median';
        p.cel.init();
        p.build();
        const { metadata } = p.cel.addCelLine({ seriesKey: 'corrects', fitMethod: 'Theil-Sen', forecast });
        p.chartState.chartType = to;
        p.build();
        eventBus.emit(EVENTS.CHART_TYPE_CHANGED, { previousType: from });
        eventBus.emit(EVENTS.CHART_RENDERED, { reasons: [EVENTS.DATA_CHART_REFRESH] });
        const line = p.chartState.CelLines[metadata.id];
        const silo = p.silos.resolveSilo(p.chartState, 0);
        const x = date => p.dates.dateToXPosition(p.chartState, date, silo);
        return { first: x(line.date1) - x(dates[0]), last: x(line.date2) - line.forecast - x(dates.at(-1)) };
    };
    const days = Array.from({ length: 60 }, (_, i) => new Date(2026, 0, 14 + i, 12));
    assert.deepEqual(await fitAfter('Daily', 'Weekly', days, new Date(2026, 0, 4)), { first: 0, last: 0 });
    assert.deepEqual(await fitAfter('Weekly', 'Daily', days, new Date(2025, 11, 28)), { first: 0, last: 0 });
    const weeks = Array.from({ length: 30 }, (_, i) => new Date(2025, 0, 5 + 7 * i, 12));
    assert.deepEqual(await fitAfter('Weekly', 'Daily', weeks, new Date(2024, 11, 2), 26), { first: 0, last: 0 });
});

const CALENDAR_TYPES = ['Daily', 'Weekly', 'Monthly', 'Yearly'];

/** @returns {Promise<object>} a page with a chart whose silos hold these dates, and what of it is on the chart */
async function chartOf(type, length, datesBySilo, startDates = {}, real = []) {
    const opened = await page({}, real);
    const { load, chartState, silos } = opened;
    const dates = await load('util/dates.js');
    chartState.chartType = type;
    silos.setSiloWidthUnits(chartState, length);
    const rows = Object.entries(datesBySilo).flatMap(([silo, days]) => days.map(date => [date, Number(silo)]));
    chartState.series = { xValues: rows.map(([date]) => Math.floor(date / 1000)), siloIds: rows.map(([, silo]) => silo), timing: rows.map(() => 1), corrects: rows.map(() => 1), errors: rows.map(() => null) };
    for (const [silo, days] of Object.entries(datesBySilo)) silos.setSiloStartDate(chartState, Number(silo), startDates[silo] ?? dates.alignStartDate(chartState, days[0]));
    const { buildSeries } = await load('engine/series.js');
    const shown = () => dates.timestampsToXPositions(chartState, chartState.series.xValues, chartState.series.siloIds)
        .map((x, i) => silos.isXInSilo(x, silos.resolveSilo(chartState, chartState.series.siloIds[i])));
    const drawn = () => buildSeries(chartState).filter(({ seriesKey }) => seriesKey === 'corrects').flatMap(({ y }) => [...y]).filter(y => y != null).length;
    return { ...opened, drawing: opened.drawn, dates, shown, drawn };
}

test('entries stay on the chart when its type changes', async () => {
    const starts = [[2024, 0, 1], [2024, 0, 7], [2024, 0, 8], [2024, 11, 31], [2020, 2, 1], [2020, 2, 2], [2020, 0, 1], [2019, 11, 31], [2029, 5, 15], [1999, 6, 1]];
    for (const from of CALENDAR_TYPES) {
        for (const to of CALENDAR_TYPES.filter(type => type !== from)) {
            for (const [year, month, dayOfMonth] of starts) {
                for (const count of [1, 3, 25]) {
                    const days = Array.from({ length: count }, (_, i) => new Date(year, month, dayOfMonth + i, 12));
                    const { chartState, dates, shown, drawn } = await chartOf(from, 0, { 0: days });
                    assert.ok(shown().every(Boolean));
                    dates.changeChartType(chartState, to);
                    const what = `${from} to ${to}, ${count} from ${year}-${month + 1}-${dayOfMonth}`;
                    assert.ok(shown().every(Boolean), what);
                    assert.ok(drawn() > 0, what);
                }
            }
        }
    }
});

test('a type change leaves the start dates that already show every entry, and those of empty silos', async () => {
    const day = (month, dayOfMonth) => new Date(2024, month, dayOfMonth, 12);
    const start = new Date(2022, 4, 1);
    const kept = await chartOf('Daily', 0, { 0: [new Date(2022, 6, 4, 12)] }, { 0: start });
    for (const type of ['Weekly', 'Monthly', 'Daily']) {
        kept.dates.changeChartType(kept.chartState, type);
        assert.equal(kept.silos.findSiloRecord(kept.chartState, 0).startDate, start);
    }

    const hidden = await chartOf('Daily', 0, { 0: [day(2, 4), day(5, 5)] }, { 0: day(4, 5) });
    assert.deepEqual(hidden.shown(), [false, true]);
    hidden.dates.changeChartType(hidden.chartState, 'Weekly');
    assert.deepEqual(hidden.shown(), [false, true]);
    assert.equal(+hidden.silos.findSiloRecord(hidden.chartState, 0).startDate, +day(4, 5));

    const own = await chartOf('Daily', 8, { 0: [day(0, 9)], 2: [day(3, 10)] });
    own.silos.setSiloStartDate(own.chartState, 1, start);
    own.dates.changeChartType(own.chartState, 'Monthly');
    assert.deepEqual(own.shown(), [true, true]);
    assert.equal(own.silos.findSiloRecord(own.chartState, 1).startDate, start);
});

test('switching the chart type back shows the entries again that did not fit', async () => {
    const weeks = Array.from({ length: 104 }, (_, i) => new Date(2022, 0, 5 + 7 * i, 12));
    for (const type of ['Daily', 'Monthly', 'Yearly']) {
        const { chartState, dates, shown } = await chartOf('Weekly', 0, { 0: weeks });
        dates.changeChartType(chartState, type);
        assert.equal(shown().filter(Boolean).length, type === 'Daily' ? 40 : 104);
        dates.changeChartType(chartState, 'Weekly');
        assert.ok(shown().every(Boolean));
    }
});

test('entries stay on a Weekly chart when its weeks start on another day', async () => {
    for (const [month, dayOfMonth] of [[0, 8], [0, 1], [2, 4], [6, 1], [8, 2]]) {
        for (let from = 0; from <= 6; from++) {
            for (let to = 0; to <= 6; to++) {
                if (from === to) continue;
                const days = Array.from({ length: 5 }, (_, i) => new Date(2024, month, dayOfMonth + i, 12));
                const { load, chartState, dates, shown, toasts } = await chartOf('Daily', 0, { 0: days });
                chartState.binDay = from;
                dates.changeChartType(chartState, 'Weekly');
                assert.ok(shown().every(Boolean));
                (await load('ui/startDateModal.js')).setBinDay(to);
                assert.ok(shown().every(Boolean), `${from} to ${to} from 2024-${month + 1}-${dayOfMonth}`);
                assert.deepEqual(toasts, []);
            }
        }
    }
});

test('other weeks that push entries off the end say so', async () => {
    const days = [new Date(2024, 0, 3, 12), new Date(2024, 1, 29, 12), new Date(2024, 2, 3, 12)];
    const { load, chartState, shown, toasts, silos } = await chartOf('Weekly', 2, { 0: days }, { 0: new Date(2023, 11, 26) });
    assert.equal(silos.resolveSilo(chartState, 0).widthX, 10);
    const before = shown().filter(Boolean).length;
    (await load('ui/startDateModal.js')).setBinDay(0);
    const hidden = before - shown().filter(Boolean).length;
    assert.ok(hidden > 0);
    assert.deepEqual(toasts, [`${hidden === 1 ? '1 entry is' : `${hidden} entries are`} now hidden. Set Week Starts On back to Monday to see ${hidden === 1 ? 'it' : 'them'}.`]);
});

/** @returns {object[]} rows as the spreadsheet import hands them on */
const importRows = days => days.map(date => ({ timestamp: Math.floor(date / 1000), timing: 1, counts: { corrects: 1 } }));
const daysFrom = (year, month, dayOfMonth, count) => Array.from({ length: count }, (_, i) => new Date(year, month, dayOfMonth + i, 12));

test('an import that replaces a silo starts it where the new entries need it', async () => {
    for (const type of CALENDAR_TYPES) {
        const { load, chartState, shown, silos } = await chartOf(type, 0, { 0: daysFrom(2024, 5, 3, 8) });
        const { importToChartState } = await load('import/dataImport.js');
        const start = +silos.resolveSilo(chartState, 0).startDate;
        importToChartState(chartState, importRows(daysFrom(2024, 5, 4, 8)), { replace: true });
        assert.equal(+silos.resolveSilo(chartState, 0).startDate, start, 'it stays where it shows them all');
        importToChartState(chartState, importRows(daysFrom(2014, 0, 1, 8)), { replace: true });
        assert.deepEqual([shown().length, shown().every(Boolean)], [8, true], type);
    }
});

test('an import says how many of its entries are not shown, and leaves the start date', async () => {
    const open = async (days, options) => {
        const chart = await chartOf('Daily', 0, { 0: daysFrom(2024, 5, 3, 8) });
        const { importToChartState } = await chart.load('import/dataImport.js');
        const start = +chart.silos.resolveSilo(chart.chartState, 0).startDate;
        const { count } = importToChartState(chart.chartState, importRows(days), options);
        (await chart.load('ui/startDateModal.js')).tellWhatIsNotShown(count, 0);
        return { ...chart, moved: +chart.silos.resolveSilo(chart.chartState, 0).startDate !== start };
    };
    const earlier = await open(daysFrom(2024, 4, 31, 5));
    assert.equal(earlier.moved, false);
    assert.deepEqual(earlier.toasts, ['3 imported entries are outside the chart. Set Start Date to May 26, 2024 to see them.']);
    assert.deepEqual((await open(daysFrom(2024, 4, 26, 1))).toasts, ['1 imported entry is outside the chart. Set Start Date to May 19, 2024 to see it.']);
    assert.deepEqual((await open(daysFrom(2024, 5, 20, 4))).toasts, []);
    const long = await open(daysFrom(2024, 0, 1, 400), { replace: true });
    assert.deepEqual([long.shown().filter(Boolean).length, long.shown()[0]], [279, true]);
    assert.deepEqual(long.toasts, ['121 imported entries are outside the chart, because not all entries fit on it at once. Change Start Date to see another part.']);
});

test('recent entries off either end of the chart are asked about', async () => {
    const ago = days => { const date = new Date(); date.setHours(12, 0, 0, 0); date.setDate(date.getDate() - days); return date; };
    const sunday = weeks => ago(new Date().getDay() + 7 * weeks);
    const ask = async (days, start, length = 0) => {
        const chart = await chartOf('Daily', length, { 0: days }, { 0: start }, ['series/entryVisibility.js']);
        chart.chartState.id = 'chart';
        chart.drawing.engine = chart.engine;
        const { eventBus, EVENTS } = await chart.load('eventBus.js');
        eventBus.subscribe(EVENTS.DATA_START_DATE_CHANGED, ({ date, siloId }) => chart.silos.setSiloStartDate(chart.chartState, siloId, date), true);
        const { offerToShowHidden } = await chart.load('series/entryVisibility.js');
        offerToShowHidden(change => change());
        return { ...chart, offerToShowHidden };
    };
    const before = await ask([sunday(1), sunday(0), ago(0)], sunday(1));
    assert.deepEqual(before.questions.map(({ message }) => message), ['This chart has entries before its first day. Move the chart so that you can see them?']);
    assert.equal(before.shown()[0], false);
    before.questions[0].onYes();
    assert.ok(before.shown().every(Boolean));

    const declined = await ask([sunday(1)], sunday(1));
    declined.questions[0].onNo();
    declined.offerToShowHidden(change => change());
    assert.equal(declined.questions.length, 1);

    const after = await ask([ago(300), ago(0)], ago(301));
    assert.deepEqual(after.questions.map(({ message }) => message), ['This chart has entries after its last day. Move the chart so that you can see them?']);
    after.questions[0].onYes();
    assert.deepEqual([after.shown(), after.toasts.length], [[false, true], 1]);
    assert.match(after.toasts[0], /^1 entry is now hidden\. Set Start Date back to .* to see it\.$/);

    assert.deepEqual((await ask([ago(200), ago(0)], sunday(8))).questions, [], 'old entries are left alone');
    assert.deepEqual((await ask([ago(1)], sunday(4))).questions, []);
});

test('a power law leaves out the entries up to its origin', async () => {
    const days = Array.from({ length: 40 }, (_, i) => new Date(2026, 0, 6 + i, 12));
    const { cel, chartState, load } = await trendPage('Daily', days, new Date(2026, 0, 4));
    const { celCurves } = await load('engine/lines.js');
    for (const [origin, first] of [['2026-01-05', '2026-01-06'], ['2026-01-06', '2026-01-07'], ['2026-01-15', '2026-01-16']]) {
        for (const bounceEnvelope of ['None', 'Percentile', 'Standard deviation']) {
            const { metadata } = cel.addCelLine({ seriesKey: 'corrects', fitMethod: 'Power law', powerLawOrigin: origin, bounceEnvelope, bouncePercentileLower: 10, bouncePercentileUpper: 90, forecast: 0 });
            assert.equal(metadata.date1, first);
            assert.ok(metadata.y1 > 0 && Number.isFinite(metadata.y1));
            const { x1, x2, trend, edges } = celCurves(chartState, metadata);
            for (const curve of [trend, ...edges]) assert.ok([x1, x2].every(x => Number.isFinite(curve.logAt(x))));
        }
    }
});

test('dates in any year come back as they were', async () => {
    const { load, chartState, silos } = await page();
    const dates = await load('util/dates.js');
    for (const year of [-43, 0, 31, 99, 500, 2026]) {
        const date = dates.createDate(year, 0, 1);
        assert.equal(+dates.parseLocalDate(dates.formatDateISO(date)), +date);
        for (const type of ['Yearly', 'Monthly', 'Weekly', 'Daily']) {
            chartState.chartType = type;
            silos.setSiloWidthUnits(chartState, 0);
            silos.setSiloStartDate(chartState, 0, dates.alignStartDate(chartState, date));
            const bin = dates.snapToChartBoundary(chartState, date);
            const x = dates.dateToXPosition(chartState, date, silos.resolveSilo(chartState, 0));
            assert.equal(+dates.xPositionToDate(chartState, x), +bin, `${type} ${year}`);
        }
    }
    assert.equal(dates.formatDateISO(dates.createDate(2026, 0, 5)), '2026-01-05');
});

test('a data distribution draws no trend lines or fan, and leaves their switches alone', async () => {
    const { load, chartState, silos } = await page();
    const { celLineVisible } = await load('engine/lines.js');
    const { fanShown } = await load('engine/fan.js');
    const { eventBus, EVENTS } = await load('eventBus.js');
    const { init, setSiloMode } = await load('ui/siloControls.js');
    init();
    const drawnNow = () => [celLineVisible(chartState, trend(1, 0)), fanShown(chartState, { narrow: false, fanFits: true })];
    assert.deepEqual(drawnNow(), [true, true]);
    setSiloMode(true);
    assert.ok(silos.isDistributionMode(chartState));
    eventBus.emit(EVENTS.STORAGE_CHART_LOADED, {});
    assert.deepEqual(drawnNow(), [false, false]);
    assert.deepEqual([chartState.lineVisibility.change, chartState.fanVisible], [true, true]);
    setSiloMode(false);
    assert.deepEqual(drawnNow(), [true, true]);
});

test('a full chart can lose a series that a calculated one is made from', async () => {
    const { load, chartState, enter } = await page();
    const { createCountSeries, getCountSeriesIds, MAX_COUNT_SERIES } = await load('series/countSeries.js');
    const { removeCountSeries } = await load('series/countSeriesActions.js');
    enter([[1, 0], [2, 0]]);
    while (getCountSeriesIds(chartState).length < MAX_COUNT_SERIES) createCountSeries(chartState, { name: 'more' });
    const calculated = seriesName => ({ ...chartState.traceStyles.corrects['0'], seriesName, combine: { op: 'divide', series: 'errors', agg: '0' } });
    Object.assign(chartState.traceStyles.corrects, { 1: calculated('one'), 2: calculated('two') });
    assert.equal(removeCountSeries('errors'), 'no-room');
    delete chartState.traceStyles.corrects[2];
    assert.equal(removeCountSeries('errors'), true);
    assert.equal(getCountSeriesIds(chartState).length, MAX_COUNT_SERIES);
    assert.throws(() => createCountSeries(chartState, { name: 'too many' }));
});

/** @returns {Promise<object>} the page with a locked crosshair, and what its panel shows at a column */
async function crosshairPage() {
    const elements = { chart: element(), 'crosshair-info': element(), 'crosshair-toggle': element() };
    const opened = await page(elements);
    const { load, chartState, divide, drawn, engine } = opened;
    const { buildSeries } = await load('engine/series.js');
    const { eventBus, EVENTS } = await load('eventBus.js');
    drawn.engine = engine;
    divide(0);
    const draw = () => {
        drawn.traces = buildSeries(chartState).map(({ trace }) => trace);
        eventBus.emit(EVENTS.CHART_RENDERED, {});
    };
    (await load('ui/crosshair.js')).init();
    const panel = elements['crosshair-info'];
    const shownRows = () => panel.children[1].children[0].children.filter(row => row.style.display !== 'none').map(textOf);
    const at = column => {
        elements.chart.children[0].fire('mousemove', { clientX: column * 10, clientY: 300 });
        return shownRows();
    };
    const lock = () => {
        elements['crosshair-toggle'].fire('click');
        opened.page.fire('mousemove');
    };
    return { ...opened, draw, at, lock, shownRows };
}

test('the crosshair finds the first drawn value of a column, and shows 0 for a zero on its own', async () => {
    const { chartState, enter, draw, at, lock, shownRows } = await crosshairPage();
    enter([[2, 0], [2, 0], [3, 0], [3, 0], [4, 0], [5, 0], [5, 0], [5, 0]]);
    Object.assign(chartState.series, { corrects: [20, null, 0, 50, 0, 10, 20, 30], errors: [null, 7, null, null, null, null, null, null] });
    draw();
    lock();
    assert.deepEqual(at(2), ['correct 20.00', 'incorrect 7.00']);
    assert.deepEqual(at(3), ['correct 50.00']);
    assert.deepEqual(at(4), ['correct 0']);
    assert.deepEqual(at(5), ['correct 10.00']);

    Object.assign(chartState.series, { corrects: [20, null, 0, 50, 0, 80, 20, 30] });
    draw();
    assert.deepEqual(shownRows(), ['correct 80.00']);
});

test('the crosshair shows timing and its trend in minutes, with the edges of its bands swapped', async () => {
    const { load, chartState, enter, draw, at, lock, drawn } = await crosshairPage();
    chartState.minuteChart = true;
    chartState.yDecades = [-3, 3];
    enter(Array.from({ length: 10 }, (_, i) => [i + 1, 0]));
    chartState.series.timing = [10, 10, 10, 10, 20, 20, 5, 5, 10, 1440];
    draw();
    const [aggId] = Object.keys(chartState.traceStyles.timing);
    const { addCelLine } = await load('lines/celLine.js');
    const options = { seriesKey: 'timing', aggId, fitMethod: 'Median', bounceEnvelope: 'Percentile', bouncePercentileLower: 10, bouncePercentileUpper: 80, forecast: 0 };
    assert.equal(addCelLine(options).error, undefined);
    lock();
    const [timing, median, upper, lower] = at(10).slice(-4);
    assert.equal(timing, 'Timing 1,440');
    assert.equal(median, 'Median 10.00');
    assert.match(upper, /^90th pctl /);
    assert.match(lower, /^20th pctl /);
    assert.ok(Number(upper.split(' ').at(-1)) > 10 && Number(lower.split(' ').at(-1)) <= 10);
    assert.ok(drawn.traces.find(({ meta }) => meta.seriesName === 'timing').y.at(-1) === 0.75 * 0.001);
});

test('goals and events are stored by date; a diagonal goal may be clicked from right to left, and Escape cancels', async () => {
    const elements = { chart: element() };
    const { load, chartState, divide, dialogs, toasts, drawn, engine, page: whole } = await page(elements);
    const { eventBus, EVENTS } = await load('eventBus.js');
    drawn.engine = engine;
    divide(0);
    chartState.lineStyles = { phase: {}, aim: {}, trend: {} };
    for (const file of ['aimLines', 'phaseLines', 'rangeTool', 'lineClickHandler']) (await load(`lines/${file}.js`)).init();
    const click = (x, y) => elements.chart.listeners.click.at(-1)({ x, y });
    const { anyToolActive } = await load('lines/lineClickHandler.js');

    eventBus.emit(EVENTS.MODE_AIM_ACTIVATE, { direction: 'diagonal' });
    click(20, 50);
    click(6, 10);
    dialogs.at(-1).onSubmit('goal');
    const [goal] = Object.values(chartState.AimLines);
    assert.deepEqual([goal.date1, goal.y1, goal.date2, goal.y2], ['2026-01-10', 10, '2026-01-24', 50]);

    eventBus.emit(EVENTS.MODE_PHASE_ACTIVATE, { direction: 'top' });
    click(7, 100);
    click(14, 100);
    dialogs.at(-1).onSubmit('event');
    const [event] = Object.values(chartState.PhaseLines);
    assert.deepEqual([event.verticalLineDate, event.horizontalEndDate], ['2026-01-11', '2026-01-18']);

    for (const [mode, direction] of [['MODE_AIM_ACTIVATE', 'diagonal'], ['MODE_AIM_ACTIVATE', 'range'], ['MODE_PHASE_ACTIVATE', 'top']]) {
        eventBus.emit(EVENTS[mode], { direction });
        assert.ok(anyToolActive());
        whole.fire('keydown', { key: 'Escape' });
        assert.ok(!anyToolActive());
        assert.deepEqual(toasts, []);
    }
});

test('a value of a minute chart gets the record floor of the reading it came from', async () => {
    const { load, chartState, divide, enter } = await page();
    const { buildSeries } = await load('engine/series.js');
    divide(0);
    chartState.minuteChart = true;
    chartState.yDecades = [-3, 3];
    const style = Object.values(chartState.traceStyles.corrects)[0];
    const read = (onXAgg, counts, minutes) => {
        enter(counts.map(() => [2, 0]));
        Object.assign(chartState.series, { corrects: counts, timing: minutes });
        style.onXAgg = onXAgg;
        const series = buildSeries(chartState).filter(s => s.seriesKey === 'corrects');
        const [main, shadow] = ['main', 'shadow'].map(role => series.find(s => s.role === role));
        return { drawn: main.y[0], below: shadow.y[0], floor: main.trace.meta.fitPoints.floor[0] };
    };
    assert.deepEqual(read('min', [1, 5], [100, 1]), { drawn: 0.01, below: null, floor: null });
    assert.deepEqual(read('last', [1, null], [10, 1]), { drawn: 0.1, below: null, floor: null });
    for (const method of ['mean', 'median']) assert.equal(read(method, [1, null], [10, 1]).drawn, 0.1);
    assert.equal(read('mean', Array(6).fill(1), Array(6).fill(10)).below, null);
    assert.deepEqual(read('min', [0, 0, 5], [100, 10, 1]), { drawn: null, below: 0.0075, floor: 0.01 });
    assert.deepEqual(read('raw', [0, 5], [10, 1]), { drawn: null, below: 0.1 * 0.75, floor: 0.1 });
});

test('a style that cannot be drawn does not stop the chart or its legend', async () => {
    const { load, chartState, divide, enter } = await page();
    const { buildSeries } = await load('engine/series.js');
    const { legendItems, legendLabel, markerSvg } = await load('engine/overlays.js');
    divide(0);
    enter([[2, 0], [3, 0]]);
    const usable = Object.values(chartState.traceStyles.corrects)[0];
    const cyclic = { toString: 1 };
    chartState.traceStyles.corrects = {
        0: null, 1: { ...usable, acrossXAgg: { fn: 5 } }, 2: { ...usable, onXAgg: 5 }, 3: { ...usable, seriesName: cyclic, markerColor: cyclic },
        4: { ...usable, onXAgg: 'constructor' }, 5: { ...usable, acrossXAgg: 'mean' }, 6: { ...usable, acrossXAgg: { fn: 'toString', window: 2 } },
    };
    const drawnRows = buildSeries(chartState).filter(s => s.seriesKey === 'corrects' && s.role === 'main');
    assert.deepEqual([...drawnRows].map(s => s.aggId), ['1', '2', '3', '4', '5', '6']);
    for (const { y } of drawnRows) assert.deepEqual([...y], [1, 2]);
    const items = legendItems(chartState, () => true).filter(item => item.baseSeriesKey === 'corrects');
    assert.equal(items.length, 6);
    for (const item of items) assert.match(legendLabel(item, 'Daily') + markerSvg('corrects', item.config), /^correct/);
});

test('a power law on a Weekly chart is drawn through its fit at every week', async () => {
    const { load, chartState, divide } = await page();
    const { generatePowerLawPath, evaluatePowerLaw, parseOriginToUtc } = await load('util/fit_lines.js');
    const { xPositionToDate } = await load('util/dates.js');
    chartState.chartType = 'Weekly';
    divide(0);
    const [fit, origin] = [{ slope: 1, intercept: 0 }, parseOriginToUtc('2026-01-26')];
    for (const [from, to] of [[8, 60], [60, 8]]) {
        const points = generatePowerLawPath(chartState, from, to, fit, 0, origin).split(' ').map(text => text.slice(1).split(',').map(Number));
        const weeks = Array.from({ length: 53 }, (_, i) => 8 + i).filter(x => xPositionToDate(chartState, x));
        assert.ok(weeks.length < 53);
        for (const week of weeks) {
            const [, y] = points.find(([x]) => Math.abs(x - week) < 1e-9);
            assert.ok(Math.abs(Math.log10(y) - evaluatePowerLaw(chartState, week, fit, origin)) < 1e-9);
        }
        assert.deepEqual([points[0][0], points.at(-1)[0]], [from, to]);
    }
});

test('a series without a stored visibility is shown, and nothing is written for it', async () => {
    const { load, chartState, enter, divide } = await page();
    const { eventBus, EVENTS } = await load('eventBus.js');
    const legend = await load('ui/customLegend.js');
    divide(0);
    enter([[2, 0]]);
    legend.init();
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
    assert.deepEqual(Object.keys(chartState.seriesVisibility), []);
    assert.ok(legend.isSeriesShown('corrects'));
    legend.toggleSeriesVisibility('corrects', '0');
    assert.equal(chartState.seriesVisibility.corrects[0], false);
});

test('the limits of a band are put into its row as text', async () => {
    const { load } = await page();
    const { bandRow } = await load('ui/trendTab.js');
    const { innerHTML } = bandRow(['5"><b>', 95], 0);
    assert.ok(!innerHTML.includes('<b>'));
    assert.match(innerHTML, /value="95"/);
});
