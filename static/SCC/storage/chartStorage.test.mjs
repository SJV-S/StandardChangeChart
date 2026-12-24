import { after, before, test } from 'node:test';
import { Server, Browser, newPrivateKey, assert } from '../../Server/testBench.mjs';

let server;
before(() => { server = new Server(); });
after(() => server.stop());

const browser = (name, options = {}) => new Browser(server, name, { privateKey: newPrivateKey(), ...options }).start();
const people = (...names) => Promise.all(names.map(name => browser(name)));

/** A chart of `owner` that `members` have accepted. */
async function sharedChart(owner, members, role = 'edit') {
    const id = await owner.newChart('Reading');
    await owner.addRow(id, 100, 5);
    await owner.shareWith(id, members, role);
    for (const member of members) await member.acceptAll();
    await owner.refresh();
    return id;
}

/** Change the open chart as the page does, and wait until it is saved. */
async function change(b, edit, event = 'DATA_ENTRY_SUBMITTED') {
    const { eventBus, EVENTS } = await b.load('static/SCC/eventBus.js');
    const { chartState } = await b.load('static/SCC/chartState.js');
    edit(chartState);
    eventBus.emit(EVENTS[event]);
    await b.storage.flushPendingSave();
}

const openState = async b => (await b.load('static/SCC/chartState.js')).chartState;
const addRow = (b, x, corrects) => change(b, chart => b.countSeries.appendObservation(chart, { xValue: x, siloId: 0, timing: 1, counts: { corrects } }));
const corrects = chart => [...chart.series.corrects];

test('a save writes only what the page changed, next to what sync stored meanwhile', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await ana.openChart(id);
    await leo.addRow(id, 200, 6);
    await leo.flush();
    await ana.refresh();
    await addRow(ana, 300, 7);
    assert.deepEqual(await ana.rows(id), [[100, 5], [200, 6], [300, 7]]);
    await ana.flush();
    await leo.refresh();
    assert.deepEqual(await leo.rows(id), [[100, 5], [200, 6], [300, 7]]);
});

test('what sync brings shows on the open page, and undo takes back only this device\'s own change', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await ana.openChart(id);
    await addRow(ana, 200, 6);
    await leo.refresh();
    await leo.addRow(id, 300, 7);
    await leo.rename(id, 'Reading aloud');
    await leo.flush();
    await ana.sendAndRefresh();
    assert.equal(await ana.storage.takeReceived(id), true);
    const page = await openState(ana);
    assert.deepEqual([page.chartName, corrects(page)], ['Reading aloud', [5, 6, 7]]);
    await ana.undo.performUndo(page, ana.identity);
    assert.deepEqual([page.chartName, corrects(page)], ['Reading aloud', [5, 7]]);
    assert.deepEqual(await ana.rows(id), [[100, 5], [300, 7]]);
    await ana.undo.performRedo(page, ana.identity);
    assert.deepEqual((await ana.rows(id)).map(([, c]) => c).sort(), [5, 6, 7]);
    await ana.flush();
    await leo.refresh();
    assert.deepEqual((await leo.rows(id)).map(([, c]) => c).sort(), [5, 6, 7]);
});

test('undo and redo keep the names of everyone on a chart, also after someone new joined', async () => {
    const [ana, leo, zoe, mia] = await people('Ana', 'Leo', 'Zoe', 'Mia');
    const id = await sharedChart(ana, [leo, zoe]);
    await ana.flush();
    await leo.refresh();
    for (const b of [ana, leo]) {
        await b.openChart(id);
        await addRow(b, b === ana ? 200 : 300, 6);
    }
    await ana.shareWith(id, [mia], 'edit');
    await mia.acceptAll();
    await ana.sendAndRefresh();
    await leo.sendAndRefresh();
    const everyone = { [leo.key]: 'Leo', [zoe.key]: 'Zoe', [mia.key]: 'Mia' };
    for (const b of [ana, leo]) {
        const page = await openState(b);
        assert.equal(await b.storage.takeReceived(id), true);
        for (const step of ['performUndo', 'performRedo']) {
            await b.undo[step](page, b.identity);
            assert.deepEqual(page.memberNames, everyone, `${b.name} ${step}`);
            assert.deepEqual((await b.chart(id)).memberNames, everyone, `${b.name} ${step}, stored`);
        }
    }
});

test('undo keeps the names of all teams when another one arrives', async () => {
    const ana = await browser('Ana');
    await ana.openChart(await ana.newChart());
    const page = await openState(ana);
    page.teamNames = { first: 'Clinic' };
    await addRow(ana, 200, 6);
    page.teamNames.second = 'School';
    ana.undo.receive(page, new Map([['["team","second"]', '"School"']]), {});
    await ana.undo.performUndo(page, ana.identity);
    assert.deepEqual(page.teamNames, { first: 'Clinic', second: 'School' });
});

test('a cleared power law origin is gone for everyone', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await ana.openChart(id);
    const originOf = async b => (await b.chart(id)).fitDefaults;
    for (const fitDefaults of [{ 'Power law': { origin: '2009-01-03' } }, {}]) {
        await change(ana, chart => { chart.fitDefaults = fitDefaults; }, 'LINE_CEL_SETTINGS_CHANGED');
        await ana.flush();
        await leo.refresh();
        assert.deepEqual([await originOf(ana), await originOf(leo)], [fitDefaults, fitDefaults]);
    }
});

test('changes by someone who may only view are not stored', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo], 'view');
    await leo.openChart(id);
    await addRow(leo, 200, 6);
    assert.deepEqual(await leo.rows(id), [[100, 5]]);
    assert.deepEqual((await leo.record(id)).unsent, {});
});

test('a new chart has no history, belongs to the account and gets its group when its changes are sent', async () => {
    const ana = await browser('Ana');
    await ana.openChart(null);
    const id = await ana.storage.createChart('Maths', 'Daily', true);
    const stored = await ana.chart(id);
    assert.deepEqual([stored.publicKey, Object.keys(stored._v), (await ana.record(id)).group], [ana.key, ['["series","corrects"]', '["series","errors"]'], null]);
    await ana.openChart(id);
    await addRow(ana, 100, 5);
    await ana.flush();
    assert.ok((await ana.record(id)).group);
});

test('a copy is a chart of its own, without the people, history or row versions of the first', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await leo.openChart(id);
    const copy = await leo.storage.copyChart(await leo.chart(id), leo.identity, 'Mine');
    const { publicKey, shared, chartName, memberNames, _v } = await leo.chart(copy);
    assert.deepEqual([publicKey, shared, chartName, memberNames], [leo.key, false, 'Mine', undefined]);
    assert.ok(Object.keys(_v).every(key => key.startsWith('["series",')));
    assert.deepEqual(await leo.rows(copy), [[100, 5]]);
});

test('a copy that can\'t be stored is an error, so that nothing is removed for it', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    await ana.openChart(id);
    await assert.rejects(ana.storage.copyChart({ ...await ana.chart(id), _schemaVersion: 99 }, ana.identity));
    assert.deepEqual(await ana.db.getAllKeys('charts'), [id]);
});

test('the list shows who has a chart, and what became of one that is gone', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo]);
    const team = await ana.teams.createTeam('Third grade', [mei.key], ana.identity);
    await mei.acceptAll();
    await ana.refresh();
    await ana.shareWith(id, [], 'view', [team]);
    for (const b of [leo, mei, ana]) { await b.refresh(); await b.openChart(null); }
    const item = async b => (await b.storage.listCharts(b.identity)).find(chart => chart.id === id);
    const own = await item(ana);
    assert.deepEqual([own.owned, own.members.map(m => [m.name, m.role]), own.teams.map(t => [t.name, t.role])], [true, [['Leo', 'edit']], [['Third grade', 'view']]]);
    const leos = await item(leo);
    assert.deepEqual([leos.owned, leos.ownerName, leos.acceptingEdits, leos.throughTeam], [false, 'Ana', true, null]);
    const contacts = await leo.load('static/Server/contacts.js');
    await contacts.labelContact(ana.key, 'Ms Duarte', leo.identity);
    assert.equal((await item(leo)).ownerName, 'Ms Duarte');
    const meis = await item(mei);
    assert.deepEqual([meis.acceptingEdits, meis.throughTeam], [false, 'Third grade']);
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await leo.refresh();
    assert.equal((await item(leo)).ended, 'removed');
});

test('another account of the same device sees only the charts it has, and acts as the one that holds them', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const bot = await browser('Bot', { device: leo });
    const id = await sharedChart(ana, [leo]);
    const own = await leo.newChart('Mine');
    await bot.openChart(null);
    assert.deepEqual(await bot.storage.listCharts(bot.identity), []);
    await ana.shareWith(id, [bot], 'view');
    await bot.acceptAll();
    assert.deepEqual((await bot.storage.listCharts(bot.identity)).map(c => c.id), [id]);
    await leo.openChart(null);
    assert.deepEqual((await leo.storage.listCharts(leo.identity)).map(c => c.id).sort(), [id, own].sort());
    await bot.openChart(id);
    await addRow(bot, 200, 6);
    await leo.flush();
    await ana.refresh();
    assert.deepEqual(await ana.rows(id), [[100, 5], [200, 6]]);
});

test('deleting an own chart removes it everywhere, and deleting someone else\'s only leaves it', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const [first, second] = [await sharedChart(ana, [leo]), await sharedChart(ana, [leo])];
    await leo.openChart(null);
    await ana.openChart(null);
    assert.equal(await leo.storage.deleteChart(first, leo.identity), true);
    assert.equal(await ana.storage.deleteChart(second, ana.identity), true);
    await ana.refresh();
    await leo.refresh();
    assert.deepEqual([await leo.chart(first), await leo.chart(second), await ana.chart(second)], [undefined, undefined, undefined]);
    assert.deepEqual(await ana.rows(first), [[100, 5]]);
    assert.deepEqual((await ana.access(first)).members, []);
});

test('deleting many charts at once tells the server of all of them together', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const own = [];
    for (let i = 0; i < 5; i++) own.push(await sharedChart(ana, [leo]));
    const leos = await sharedChart(leo, [ana]);
    await ana.openChart(null);
    const { requests } = ana.server;
    const before = requests.length;
    await ana.storage.deleteCharts([...own, leos], ana.identity);
    assert.deepEqual(await ana.db.getAllKeys('charts'), []);
    await ana.refresh();
    const sent = requests.slice(before).filter(r => r.browser === 'Ana' && r.path === '/api/groups/push').flatMap(r => r.body.items.map(item => item.type));
    assert.deepEqual(sent, ['owner', 'owner', 'owner', 'owner', 'owner', 'leave']);
    assert.equal(requests.slice(before).filter(r => r.browser === 'Ana' && r.path === '/api/groups/push').length, 1);
    await leo.refresh();
    assert.deepEqual(await leo.db.getAllKeys('charts'), [leos]);
    assert.deepEqual((await leo.access(leos)).members, []);
});

test('many charts deleted offline are deleted for everyone once the server is back, also when one changed meanwhile', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const other = await browser('Ana 2', { privateKey: ana.privateKey });
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push(await sharedChart(ana, [leo]));
    await other.refresh();
    await ana.openChart(null);
    ana.offline = true;
    await ana.storage.deleteCharts(ids, ana.identity);
    await other.sharing.removeFromChart(ids[1], [leo.key], other.identity);
    ana.offline = false;
    await ana.refresh();
    for (const id of ids) assert.equal((await ana.record(id)).ended, 'deleted');
    await other.refresh();
    assert.deepEqual(await other.db.getAllKeys('charts'), []);
});

test('a chart still on protocol 7 is saved whole, with the time each field changed', async () => {
    const ana = await browser('Ana');
    ana.syncEnabled = false;
    const id = crypto.randomUUID();
    await ana.db.put('charts', {
        id, _schemaVersion: 32, publicKey: ana.key, chartKey: 'ab', chartName: 'Old', chartType: 'Daily', collaborators: [], shared: false, acceptingEdits: false,
        series: { xValues: [100], siloIds: 0, timing: 1, corrects: [5], errors: null }, traceStyles: {}, lineStyles: { trend: {} }, _sections: { series: 5 }, lastModified: 5,
    });
    await ana.openChart(id);
    await addRow(ana, 200, 6);
    const stored = await ana.chart(id);
    assert.deepEqual([stored._protocol7, stored.series.corrects, stored._sections.series > 5, stored.chartKey], [true, [5, 6], true, 'ab']);
    assert.equal(await ana.record(id), undefined);
});

const LINE = { id: 1, text: 'old', style: { color: '#000', width: 2, dash: 'solid', fontColor: '#000', fontSize: 12 }, verticalLineDate: '2026-01-01' };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Just enough of a page for an editor's controls, whose events bubble. */
function fakeDocument() {
    const all = [];
    const createElement = (tag) => {
        const element = {
            tag, style: {}, dataset: {}, listeners: {}, classList: { add() {}, remove() {}, toggle() {} }, scrollHeight: 10,
            appendChild(child) { this.append(child); return child; },
            append(...children) { for (const child of children) if (typeof child === 'object') child.parent = this; },
            setAttribute() {}, blur() {}, focus() {}, querySelector: () => createElement('svg'),
            addEventListener(type, listen) { (this.listeners[type] ??= []).push(listen); },
            fire(type) { for (let at = this; at; at = at.parent) for (const listen of at.listeners[type] ?? []) listen({ target: this }); },
        };
        all.push(element);
        return element;
    };
    return { all, createElement, body: createElement('body'), addEventListener() {}, getElementById: () => null, visibilityState: 'visible' };
}

/** Open the editor of the event marker 1 on the open chart. */
async function openEditor(b) {
    const page = fakeDocument();
    b.context.document = page;
    b.mocks['static/SCC/ui/modalHelpers.js'] = () => ({ setupModalClose: (overlay, hide) => { b.closeEditor = hide; }, createModalHeader: () => ({ header: page.createElement('div'), title: page.createElement('h3') }) });
    b.mocks['static/SCC/ui/swatchPicker.js'] = () => ({ initSwatchPicker: input => input });
    b.mocks['static/SCC/lines/allLines.js'] = () => ({ removeLine() {} });
    const { createLineEditor, buildLabelSection } = await b.load('static/SCC/ui/lineEditorFactory.js');
    const { EVENTS } = await b.load('static/SCC/eventBus.js');
    createLineEditor({ id: 'x', stateKey: 'PhaseLines', styleChangedEvent: EVENTS.LINE_PHASE_STYLE_CHANGED, buildSections: buildLabelSection('PhaseLines') }).show(1);
    return (text) => {
        const input = page.all.find(element => element.tag === 'textarea');
        input.value = text;
        input.fire('input');
    };
}

async function withMarker(b, id) {
    await b.edit(id, (chart) => { chart.PhaseLines = { 1: LINE }; });
    await b.flush();
}

/** What the chart page does when sync has stored something. */
async function showReceived(b, id) {
    const { eventBus, EVENTS } = await b.load('static/SCC/eventBus.js');
    assert.equal(await b.storage.takeReceived(id), true);
    eventBus.emit(EVENTS.STORAGE_CHART_LOADED, { id });
}

test('text typed in an open line editor is kept when someone else\'s change arrives', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await withMarker(ana, id);
    await ana.openChart(id);
    const type = await openEditor(ana);
    type('a long new label');
    await leo.refresh();
    await leo.addRow(id, 200, 6);
    await leo.flush();
    await ana.sendAndRefresh();
    await showReceived(ana, id);
    await ana.storage.flushPendingSave();
    assert.deepEqual([(await openState(ana)).PhaseLines[1].text, (await ana.chart(id)).PhaseLines[1].text], ['a long new label', 'a long new label']);
    await ana.flush();
    await leo.refresh();
    assert.equal((await leo.chart(id)).PhaseLines[1].text, 'a long new label');
    assert.deepEqual(await ana.rows(id), [[100, 5], [200, 6]]);
});

test('a line someone else deleted goes when it is only open here, and stays when it was changed here later', async () => {
    for (const typed of [null, 'mine']) {
        const [ana, leo] = await people('Ana', 'Leo');
        const id = await sharedChart(ana, [leo]);
        await withMarker(ana, id);
        await ana.openChart(id);
        const type = await openEditor(ana);
        await leo.refresh();
        await leo.edit(id, (chart) => { delete chart.PhaseLines[1]; });
        await leo.flush();
        await ana.sendAndRefresh();
        if (typed) type(typed);
        await showReceived(ana, id);
        await ana.storage.flushPendingSave();
        await ana.flush();
        await leo.refresh();
        for (const chart of [await openState(ana), await ana.chart(id), await leo.chart(id)]) assert.equal(chart.PhaseLines?.[1]?.text ?? null, typed);
    }
});

test('hiding the page saves what an open line editor changed, and closing makes one undo step', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart();
    await withMarker(ana, id);
    await ana.openChart(id);
    const type = await openEditor(ana);
    type('one');
    type('one more');
    ana.closeEditor();
    await ana.storage.flushPendingSave();
    const page = await openState(ana);
    assert.equal((await ana.chart(id)).PhaseLines[1].text, 'one more');
    await ana.undo.performUndo(page, ana.identity);
    assert.deepEqual([page.PhaseLines[1].text, ana.undo.canUndo(page)], ['old', false]);

    const again = await browser('Ana');
    const other = await again.newChart();
    await withMarker(again, other);
    await again.openChart(other);
    (await openEditor(again))('not closed');
    await again.storage.flushPendingSave();
    assert.equal((await again.chart(other)).PhaseLines[1].text, 'not closed');
});

test('each change in a line editor is announced and saved while it is open, and is one undo step', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart();
    await withMarker(ana, id);
    await ana.openChart(id);
    const { eventBus, EVENTS } = await ana.load('static/SCC/eventBus.js');
    let announced = 0;
    eventBus.subscribe(EVENTS.LINE_EDITED, () => { announced++; });
    const type = await openEditor(ana);
    type('a');
    type('a');
    type('ab');
    assert.equal(announced, 2);
    await pause(500);
    assert.equal((await ana.chart(id)).PhaseLines[1].text, 'ab');
    ana.closeEditor();
    const page = await openState(ana);
    await ana.undo.performUndo(page, ana.identity);
    assert.deepEqual([page.PhaseLines[1].text, ana.undo.canUndo(page), (await ana.chart(id)).PhaseLines[1].text], ['old', false, 'old']);
});

test('edits made while a received change is taken in are kept', async () => {
    for (let gap = 0; gap < 12; gap++) {
        const [ana, leo] = await people('Ana', 'Leo');
        const id = await sharedChart(ana, [leo]);
        await ana.openChart(id);
        await leo.rename(id, 'Theirs');
        await leo.flush();
        await ana.sync.refreshChart(id, ana.identity);
        const { eventBus, EVENTS } = await ana.load('static/SCC/eventBus.js');
        const page = await openState(ana);
        const type = (text) => { page.credits = { 0: text, 1: '' }; eventBus.emit(EVENTS.CREDITS_UPDATED); };
        const taking = ana.storage.takeReceived(id);
        for (const text of ['a', 'ab']) {
            for (let i = 0; i < gap; i++) await null;
            type(text);
        }
        await taking;
        await ana.storage.flushPendingSave();
        const stored = await ana.chart(id);
        assert.deepEqual([page.credits[0], stored.credits[0], page.chartName, stored.chartName], ['ab', 'ab', 'Theirs', 'Theirs'], `gap ${gap}`);
    }
});

test('a change that has no event yet still counts as unsaved after a received one', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await ana.openChart(id);
    await leo.rename(id, 'Theirs');
    await leo.flush();
    await ana.sync.refreshChart(id, ana.identity);
    const page = await openState(ana);
    page.placeZerosBelowFloor = !page.placeZerosBelowFloor;
    page.containerHeight = 686;
    await ana.storage.takeReceived(id);
    await change(ana, () => {}, 'CHART_ZEROS_CHANGED');
    const stored = await ana.chart(id);
    assert.deepEqual([stored.placeZerosBelowFloor, stored.containerHeight, stored.chartName], [page.placeZerosBelowFloor, undefined, 'Theirs']);
});

test('undo while the edit is still being saved is stored too', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart();
    await ana.addRow(id, 100, 5);
    await ana.openChart(id);
    const { eventBus, EVENTS } = await ana.load('static/SCC/eventBus.js');
    const page = await openState(ana);
    ana.countSeries.appendObservation(page, { xValue: 200, siloId: 0, timing: 1, counts: { corrects: 7 } });
    eventBus.emit(EVENTS.DATA_ENTRY_SUBMITTED);
    await null;
    await null;
    await ana.undo.performUndo(page, ana.identity);
    await ana.storage.flushPendingSave();
    assert.deepEqual([corrects(page), await ana.rows(id)], [[5], [[100, 5]]]);
});

/** @returns {Promise<object[]>} the save errors the page gets from now on */
async function saveErrors(b) {
    const { eventBus, EVENTS } = await b.load('static/SCC/eventBus.js');
    const errors = [];
    eventBus.subscribe(EVENTS.STORAGE_ERROR, error => errors.push(error), true);
    return errors;
}

test('a failed save is tried again when the page is hidden, and told once until saving has worked', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart();
    await ana.openChart(id);
    const errors = await saveErrors(ana);
    const { transaction } = ana.db;
    let failures = 3;
    ana.db.transaction = function (...args) {
        if (args[1] === 'readwrite' && failures-- > 0) throw new Error('QuotaExceededError');
        return transaction.apply(this, args);
    };
    await change(ana, (chart) => { chart.chartUrl = 'x.org'; }, 'CHART_URL_UPDATED');
    await pause(10);
    assert.equal(failures, 2);
    await ana.storage.flushPendingSave();
    await ana.storage.flushPendingSave();
    assert.deepEqual(errors.map(error => !!error.repeated), [false, true, true]);
    await ana.storage.flushPendingSave();
    assert.equal((await ana.chart(id)).chartUrl, 'x.org');
    failures = 1;
    await change(ana, (chart) => { chart.chartUrl = 'y.org'; }, 'CHART_URL_UPDATED');
    assert.equal(errors.at(-1).repeated, false);
    await ana.storage.flushPendingSave();
    assert.deepEqual([(await ana.chart(id)).chartUrl, errors.length], ['y.org', 4]);
});

test('saving a chart that another tab deleted is an error, and one this page made or deleted gives none', async () => {
    const ana = await browser('Ana');
    await ana.openChart(null);
    const errors = await saveErrors(ana);
    const id = await ana.storage.createChart('Maths', 'Daily', true);
    await ana.openChart(id);
    await addRow(ana, 100, 5);
    assert.deepEqual(errors, []);
    await ana.store.removeChart(id);
    await addRow(ana, 200, 6);
    assert.deepEqual([errors.length, errors[0].error.name, await ana.chart(id)], [1, 'MissingChartError', undefined]);

    const second = await ana.storage.createChart('Reading', 'Daily', true);
    await ana.openChart(second);
    errors.length = 0;
    await ana.storage.deleteChart(second, ana.identity);
    await addRow(ana, 100, 5);
    await ana.storage.flushPendingSave();
    assert.deepEqual(errors, []);
});

const fileChart = (series, fields = {}) => ({
    id: 'x', chartKey: null, shared: false, chartName: 'File', chartType: 'Daily', hasTimestamps: true, _schemaVersion: 34, traceStyles: {}, lineStyles: {},
    series: { xValues: [100, 200], siloIds: 0, timing: 1, corrects: [5, 6], ids: 'aaaaabbbbb', ...series }, ...fields,
});

test('a chart file whose entries can\'t be read is refused, and one with bad row IDs gets new ones', async () => {
    const ana = await browser('Ana');
    await ana.openChart(null);
    const { importChartFromJson } = await ana.load('static/SCC/import/chartImport.js');
    const bring = json => importChartFromJson(json, 'a.json', ana.identity);
    for (const series of [{ xValues: {}, ids: '' }, { xValues: 'abc' }, { xValues: [100, null] }, { xValues: [100, 'soon'] }, { corrects: [5, 6, 7] }]) {
        assert.match((await bring(fileChart(series))).error, /damaged/);
    }
    assert.match((await bring(fileChart({}, { series: null }))).error, /damaged/);
    assert.deepEqual(await ana.db.getAllKeys('charts'), []);
    for (const [series, rows] of [
        [{}, [[100, 5], [200, 6]]], [{ xValues: ['100', '200'] }, [[100, 5], [200, 6]]], [{ corrects: [5] }, [[100, 5], [200, null]]],
        [{ xValues: [100, 100], ids: 'aaaaaaaaaa' }, [[100, 5], [100, 6]]], [{ ids: 'aaa' }, [[100, 5], [200, 6]]], [{ ids: 5 }, [[100, 5], [200, 6]]], [{ ids: '-----bbbbb' }, [[100, 5], [200, 6]]],
    ]) {
        const { chartId } = await bring(fileChart(series));
        assert.deepEqual(await ana.rows(chartId), rows);
        const { ids } = (await ana.chart(chartId)).series;
        assert.match(ids, /^[0-9A-Za-z]{10}$/);
        assert.notEqual(ids.slice(0, 5), ids.slice(5));
        if (series.ids === undefined) assert.equal(ids, 'aaaaabbbbb');
    }
});

test('chart files from every older version of the app still import', async () => {
    const ana = await browser('Ana');
    await ana.openChart(null);
    const { importChartFromJson } = await ana.load('static/SCC/import/chartImport.js');
    for (let version = 0; version < 34; version++) {
        const old = { id: 'x', chartKey: 'ab', shared: false, chartName: 'Old', chartType: 'Daily', _schemaVersion: version, traceStyles: {}, lineStyles: { trend: {} } };
        old.series = { xValues: [100, 200], corrects: [5, 6], errors: null, timing: 1, ...(version < 24 ? { misc: { misc1: [7, 8] } } : { misc1: [7, 8] }), ...(version < 19 ? {} : { siloIds: 0 }), ...(version < 33 ? {} : { ids: 'aaaaabbbbb' }) };
        const { success, chartId } = await importChartFromJson(old, 'a.json', ana.identity);
        assert.equal(success, true, `version ${version}`);
        assert.deepEqual([await ana.rows(chartId), (await ana.chart(chartId)).series.misc1], [[[100, 5], [200, 6]], [7, 8]], `version ${version}`);
    }
});

test('one unreadable chart doesn\'t empty the chart list', async () => {
    const ana = await browser('Ana');
    const good = await ana.newChart('Good');
    await ana.db.put('charts', { ...fileChart({ xValues: {}, ids: '' }), id: 'bad', publicKey: ana.key });
    await ana.db.put('charts', { ...fileChart({}), id: 'worse', publicKey: ana.key, shared: true, collaborators: 5 });
    await ana.openChart(null);
    const listed = (await ana.storage.listCharts(ana.identity)).map(chart => chart.id);
    assert.ok(listed.includes(good) && listed.includes('bad'));
});

test('a copy of someone else\'s chart has the user\'s own labels, and one of an own chart keeps its labels', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await ana.edit(id, (chart) => { chart.tags = ['Difficult pupils']; });
    await ana.flush();
    await leo.refresh();
    const { changeLabels } = await leo.load('static/SCC/storage/labelStorage.js');
    await changeLabels([id], () => ['Mine'], leo.identity);
    await leo.openChart(null);
    await ana.openChart(null);
    assert.deepEqual((await leo.chart(await leo.storage.copyChart(await leo.chart(id), leo.identity))).tags, ['Mine']);
    const extra = await ana.init.getIdentityKeyMaterial((await ana.init.createSubIdentity('Bot', 'Both')).userId);
    assert.deepEqual((await ana.chart(await ana.storage.copyChart(await ana.chart(id), extra))).tags, ['Difficult pupils']);
});

test('an embedding page is told of undo and redo', async () => {
    const ana = await browser('Ana');
    const posts = [];
    let receive;
    ana.context.document = { ...fakeDocument(), getElementById: id => (id === 'embed-config' ? { dataset: { allowedOrigins: 'https://host.test' } } : null), querySelector: () => null };
    Object.assign(ana.context, { setInterval: () => 1, clearInterval() {}, requestAnimationFrame() {} });
    Object.assign(ana.context.window, {
        location: { search: '?origin=https://host.test' }, parent: { postMessage: message => posts.push(structuredClone(message)) },
        addEventListener: (type, listen) => { if (type === 'message') receive = listen; },
    });
    ana.context.document.body.classList = { add() {}, remove() {} };
    const nothing = () => {};
    ana.mocks['static/SCC/main.js'] = () => ({ initializeChart: nothing, setupEventListeners: nothing, syncMenuControlsFromState: nothing });
    ana.mocks['static/SCC/navigation.js'] = () => ({ switchTab: nothing });
    ana.mocks['static/SCC/ui/advancedVisibility.js'] = () => ({ applyAdvancedVisibility: nothing });
    await ana.load('static/SCC/embed/postMessageBridge.js');
    const undo = await ana.load('static/SCC/storage/undoStack.js');
    receive({ origin: 'https://host.test', data: { version: 1, type: 'TC2_EMBED_INIT', payload: { chartData: fileChart({}) } } });
    await pause(20);
    const { eventBus, EVENTS } = await ana.load('static/SCC/eventBus.js');
    const errors = await saveErrors(ana);
    const page = await openState(ana);
    const urls = () => posts.filter(post => post.type === 'TC2_EMBED_STATE_CHANGED').map(post => post.payload.chartData.chartUrl);
    const before = page.chartUrl;
    page.chartUrl = 'typed';
    eventBus.emit(EVENTS.CHART_URL_UPDATED);
    await pause(5);
    await undo.performUndo(page, null);
    await undo.performRedo(page, null);
    assert.deepEqual([urls(), errors], [['typed', before, 'typed'], []]);
});

test('the chart page goes to the list when its chart isn\'t on this device, or is removed by something else', async () => {
    const nothing = () => {};
    const openPage = async (b, id) => {
        const said = new Map();
        b.context.sessionStorage = { getItem: key => said.get(key) ?? null, setItem: (key, value) => said.set(key, value), removeItem: key => said.delete(key) };
        Object.assign(b.context.location, { pathname: `/chart/${id}` });
        b.context.window.location = { hash: '', href: '' };
        b.context.document.getElementById = () => ({ classList: { add: nothing, remove: nothing } });
        b.context.requestAnimationFrame = nothing;
        b.mocks['static/SCC/main.js'] = () => ({ initializeChart: nothing, setupEventListeners: nothing, syncMenuControlsFromState: nothing });
        b.mocks['static/SCC/navigation.js'] = () => ({ switchTab: nothing, isTabAvailable: () => true });
        b.mocks['static/SCC/series/dataEntry.js'] = () => ({ offerToShowHiddenEntries: nothing });
        b.mocks['static/SCC/ui/sharingInbox.js'] = () => ({ showNotices: async () => {} });
        b.mocks['static/SCC/ui/advancedVisibility.js'] = () => ({ applyAdvancedVisibility: nothing });
        b.mocks['static/SCC/ui/advancedToggles.js'] = () => ({ restoreAdvancedToggles: nothing });
        await b.load('static/SCC/chartPage.js');
        await pause(50);
        return [b.context.window.location.href, said.get('scc-share-error')];
    };
    assert.deepEqual(await openPage(await browser('Ana'), crypto.randomUUID()), ['/', 'This chart isn\'t on this device.']);
    const leo = await browser('Leo');
    await leo.db.put('charts', { ...fileChart({ xValues: {}, ids: '' }), id: 'bad', publicKey: leo.key });
    assert.deepEqual(await openPage(leo, 'bad'), ['/', undefined]);

    const mei = await browser('Mei');
    const id = await mei.newChart('Reading');
    assert.equal((await openPage(mei, id))[0], '');
    const { eventBus, EVENTS } = await mei.load('static/SCC/eventBus.js');
    const page = await openState(mei);
    page.id = null;
    eventBus.emit(EVENTS.SYNC_CHART_REMOVED, { chartId: id });
    assert.equal(mei.context.window.location.href, '');
    page.id = id;
    eventBus.emit(EVENTS.SYNC_CHART_REMOVED, { chartId: id });
    assert.equal(mei.context.window.location.href, '/');
});

const say = (b, text) => change(b, (chart) => { b.messages.addMessage(chart, text, b.key); }, 'CHART_NOTES_CHANGED');
const withMessages = async (...browsers) => { for (const b of browsers) b.messages = await b.load('static/SCC/storage/messages.js'); };
const texts = chart => chart.notes.map(note => note.text);

test('undo and redo leave messages alone, own ones and those that arrive', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    await withMessages(ana, leo);
    const id = await sharedChart(ana, [leo]);
    await ana.openChart(id);
    await leo.openChart(id);
    await addRow(ana, 200, 6);
    await say(ana, 'Added a day');
    await leo.sendAndRefresh();
    await say(leo, 'Thanks');
    await leo.flush();
    await ana.sendAndRefresh();
    assert.equal(await ana.storage.takeReceived(id), true);
    const page = await openState(ana);
    await ana.undo.performUndo(page, ana.identity);
    assert.deepEqual([corrects(page), texts(page).sort()], [[5], ['Added a day', 'Thanks']]);
    assert.deepEqual(texts(await ana.chart(id)).sort(), ['Added a day', 'Thanks']);
    assert.equal(ana.undo.canUndo(page), false);
    ana.messages.deleteMessage(page, page.notes.find(note => note.author === ana.key).id, ana.key);
    await change(ana, () => {}, 'CHART_NOTES_CHANGED');
    await ana.undo.performRedo(page, ana.identity);
    assert.deepEqual([corrects(page), texts(page)], [[5, 6], ['Thanks']]);
    await ana.sendAndRefresh();
    await leo.sendAndRefresh();
    assert.deepEqual(texts(await leo.chart(id)), ['Thanks']);
});

test('messages sent while the open chart is loaded again stay on the page and are saved', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    await withMessages(ana);
    const id = await sharedChart(ana, [leo]);
    await ana.openChart(id);
    const { eventBus, EVENTS } = await ana.load('static/SCC/eventBus.js');
    const send = async (text) => {
        ana.messages.addMessage(await openState(ana), text, ana.key);
        eventBus.emit(EVENTS.CHART_NOTES_CHANGED);
    };
    const loading = ana.storage.loadChart(id);
    await send('One');
    await send('Two');
    await loading;
    assert.deepEqual(texts(await openState(ana)).sort(), ['One', 'Two']);
    await ana.storage.flushPendingSave();
    assert.deepEqual(texts(await ana.chart(id)).sort(), ['One', 'Two']);
});

test('a message goes out alone and arrives at once, while edits on both sides keep waiting', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    await withMessages(ana, leo);
    const id = await sharedChart(ana, [leo]);
    for (const b of [ana, leo]) {
        await b.openChart(id);
        await addRow(b, 200, 6);
        await b.flush();
        await b.refresh();
    }
    for (const b of [ana, leo]) {
        const { setTimeout: run } = b.context;
        // The pauses of ordinary sync, 2 s and 5 s, never end here.
        b.context.setTimeout = (callback, ms) => (ms > 1000 ? null : run(callback, ms));
        (await b.load('static/Server/syncClient.js')).startSyncWatch(b.identity);
        server.listeners.set(`identity:${b.identity.userId}`, [(event, data) => event === 'groups_updated' && b.hear(data.groups)]);
    }
    await addRow(leo, 300, 7);
    await addRow(ana, 400, 8);
    const pushed = server.requests.length;
    await say(ana, 'Added a day');
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.deepEqual(texts(await leo.chart(id)), ['Added a day']);
    assert.equal((await leo.rows(id)).some(([x]) => x === 400), false);
    const unsentRows = async b => Object.keys((await b.record(id)).unsent).filter(key => key.startsWith('["row",')).length;
    assert.deepEqual([await unsentRows(ana), await unsentRows(leo)], [1, 1]);
    const pushes = server.requests.slice(pushed).filter(({ path }) => path === '/api/groups/push');
    assert.deepEqual(pushes.map(({ browser: name, body }) => [name, body.items.map(item => item.urgent)]), [['Ana', [true]]]);
});

/** Follow the server as an open page does, with pauses of a tenth of their length. */
async function watchSlowly(b) {
    const { setTimeout: run } = b.context;
    b.context.setTimeout = (callback, ms) => run(callback, ms * 100);
    (await b.load('static/Server/syncClient.js')).startSyncWatch(b.identity);
    server.listeners.set(`identity:${b.identity.userId}`, [(event, data) => event === 'groups_updated' && b.hear(data.groups)]);
}

test('a message right after someone left doesn\'t keep the owner from taking them off', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    await withMessages(mei);
    const id = await sharedChart(ana, [leo, mei]);
    await mei.refresh();
    await mei.openChart(id);
    await watchSlowly(ana);
    await leo.sharing.removeOrLeaveChart(id, leo.identity);
    await say(mei, 'Bye');
    await mei.flush();
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.deepEqual([texts(await ana.chart(id)), (await ana.state(id)).key.n], [['Bye'], 1]);
    await new Promise(resolve => setTimeout(resolve, 1200));
    const state = await ana.state(id);
    assert.deepEqual([Object.keys(state.members), state.key.n], [[mei.key], 2]);
});

test('a page and a background worker that hear of a message together leave the chart as one of them would', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    await withMessages(mei);
    const id = await sharedChart(ana, [leo, mei]);
    const worker = await new Browser(server, 'Ana worker', { privateKey: ana.privateKey, device: ana }).start();
    await mei.refresh();
    await mei.openChart(id);
    await watchSlowly(ana);
    await watchSlowly(worker);
    server.listeners.set(`identity:${ana.identity.userId}`, [ana, worker].map(b => (event, data) => event === 'groups_updated' && b.hear(data.groups)));
    await leo.sharing.removeOrLeaveChart(id, leo.identity);
    await say(mei, 'One');
    await say(mei, 'Two');
    await new Promise(resolve => setTimeout(resolve, 1500));
    const [record, state] = [await ana.record(id), await ana.state(id)];
    assert.deepEqual([texts(await ana.chart(id)).sort(), Object.keys(state.members), state.key.n, record.stopped, record.unsent], [['One', 'Two'], [mei.key], 2, null, {}]);
    await mei.refresh();
    assert.deepEqual([(await mei.state(id)).key.n, texts(await mei.chart(id)).sort()], [2, ['One', 'Two']]);
});

test('a message arrives at once on a chart that another account on this device holds', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const second = await browser('Leo 2', { device: leo });
    await withMessages(ana);
    const id = await sharedChart(ana, [leo, second]);
    await second.refresh();
    const { identityKey, alsoOf } = await leo.record(id);
    assert.deepEqual([identityKey, alsoOf], [leo.key, [second.key]]);
    await ana.openChart(id);
    await watchSlowly(second);
    await say(ana, 'Hello');
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.deepEqual(texts(await leo.chart(id)), ['Hello']);
});

test('a refused message is tried again by the ordinary flush only, and later messages are fast again', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    await withMessages(ana);
    const id = await sharedChart(ana, [leo]);
    await ana.openChart(id);
    await ana.addRow(id, 200, 6);
    await ana.flush();
    const { setTimeout: run } = ana.context;
    ana.context.setTimeout = (callback, ms) => (ms > 1000 ? null : run(callback, ms));
    const pushes = () => server.requests.filter(({ browser: name, path }) => name === ana.name && path === '/api/groups/push').length;
    const settle = () => new Promise(resolve => setTimeout(resolve, 60));
    const { fetch } = ana.context;
    let refusing = true;
    ana.context.fetch = async (url, options) => {
        const response = await fetch(url, options);
        if (!refusing || !url.endsWith('/push')) return response;
        return new Response(JSON.stringify({ ...await response.json(), results: [{ status: 'quota' }] }), { status: 200 });
    };
    const before = pushes();
    await say(ana, 'One');
    await settle();
    assert.equal(pushes() - before, 1);
    for (const x of [300, 400]) {
        await addRow(ana, x, 7);
        await settle();
    }
    assert.equal(pushes() - before, 1);
    refusing = false;
    ana.context.setTimeout = run;
    await ana.flush();
    assert.deepEqual(Object.keys((await ana.record(id)).unsent), []);
    await new Promise(resolve => setTimeout(resolve, 1000));
    ana.context.setTimeout = (callback, ms) => (ms > 1000 ? null : run(callback, ms));
    const after = pushes();
    await say(ana, 'Two');
    await settle();
    assert.equal(pushes() - after, 1);
});

test('a sent message makes no other tab of the sender fetch at once', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    await withMessages(ana);
    const id = await sharedChart(ana, [leo]);
    const tab = await new Browser(server, 'Ana tab', { privateKey: ana.privateKey, device: ana }).start();
    await ana.openChart(id);
    const heard = [];
    await watchSlowly(tab);
    server.listeners.set(`identity:${ana.identity.userId}`, [(event, data) => { if (event === 'groups_updated') { heard.push(...data.groups); tab.hear(data.groups); } }]);
    await say(ana, 'Hello');
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.deepEqual([heard.length > 0, heard.some(group => group.urgent)], [true, false]);
    assert.deepEqual(server.requests.filter(request => request.browser === 'Ana tab' && request.path.startsWith('/api/groups')), []);
});

test('an edit alone is not announced as urgent and is not fetched early', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    const { setTimeout: run } = leo.context;
    const waits = [];
    leo.context.setTimeout = (callback, ms) => { waits.push(ms); return ms > 1000 ? null : run(callback, ms); };
    (await leo.load('static/Server/syncClient.js')).startSyncWatch(leo.identity);
    server.listeners.set(`identity:${leo.identity.userId}`, [(event, data) => event === 'groups_updated' && leo.hear(data.groups)]);
    await ana.addRow(id, 200, 6);
    await ana.flush();
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.deepEqual([(await leo.rows(id)).length, waits], [1, [2000]]);
});

test('the chart list counts messages by others until they are shown, only for who may edit', async () => {
    const [ana, leo, zoe] = await people('Ana', 'Leo', 'Zoe');
    await withMessages(ana);
    const id = await sharedChart(ana, [leo]);
    await ana.shareWith(id, [zoe], 'view');
    await zoe.acceptAll();
    await ana.openChart(id);
    await say(ana, 'One');
    await say(ana, 'Two');
    await ana.flush();
    await leo.refresh();
    await zoe.refresh();
    const count = async (b) => {
        await b.openChart();
        return (await b.storage.listCharts(b.identity)).find(chart => chart.id === id).newMessages;
    };
    assert.deepEqual([await count(ana), await count(leo), await count(zoe)], [0, 2, 0]);
    await leo.store.changeRecord(leo.store.chartHolder(id), { messagesSeen: (await leo.chart(id)).notes.map(note => String(note.id)) });
    assert.equal(await count(leo), 0);
    await say(ana, 'Three');
    await ana.flush();
    await leo.refresh();
    assert.equal(await count(leo), 1);
});

test('a chart keeps the newest messages, and the forgotten ones are gone for everyone', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    await withMessages(ana);
    const { MAX_MESSAGES } = ana.messages;
    const id = await sharedChart(ana, [leo]);
    await ana.openChart(id);
    await change(ana, (chart) => {
        chart.notes = [{ id: 1, text: 'Moved', author: 'Import', timestamp: 1 },
            ...Array.from({ length: MAX_MESSAGES }, (_, i) => ({ id: i + 2, text: `${i}`, author: leo.key, timestamp: i + 2 }))];
    }, 'CHART_NOTES_CHANGED');
    await say(ana, 'x'.repeat(600));
    await ana.flush();
    await leo.refresh();
    const { notes } = await leo.chart(id);
    assert.deepEqual([notes.length, notes[0].text, notes[1].text, notes.at(-1).text.length], [MAX_MESSAGES + 1, 'Moved', '1', 500]);
});

test('only own messages can be edited or deleted, and copies leave all of them out', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    await withMessages(ana);
    const id = await sharedChart(ana, [leo]);
    await ana.openChart(id);
    await change(ana, (chart) => {
        chart.notes = [{ id: 1, text: 'Moved', author: 'Import', timestamp: 1, ocId: 'a' }, { id: 2, text: 'Hi', author: leo.key, timestamp: 2 }];
    }, 'CHART_NOTES_CHANGED');
    await say(ana, 'Helo');
    const page = await openState(ana);
    const own = page.notes.at(-1).id;
    assert.deepEqual([ana.messages.editMessage(page, 2, 'No', ana.key), ana.messages.deleteMessage(page, 2, ana.key), ana.messages.editMessage(page, own, ' ', ana.key)], [false, false, false]);
    assert.equal(ana.messages.editMessage(page, own, 'Hello', ana.key), true);
    assert.deepEqual([texts(page), typeof page.notes.at(-1).edited], [['Moved', 'Hi', 'Hello'], 'number']);
    const copy = await ana.storage.copyChart(await ana.chart(id), ana.identity);
    assert.deepEqual(texts(await ana.chart(copy)), ['Moved']);
});
