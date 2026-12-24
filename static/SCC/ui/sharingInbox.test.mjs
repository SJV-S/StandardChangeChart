import { after, before, test } from 'node:test';
import { Server, Browser, newPrivateKey, assert, oldChart } from '../../Server/testBench.mjs';

let server;
before(() => { server = new Server(); });
after(() => server.stop());

const browser = (name, options = {}) => new Browser(server, name, { privateKey: newPrivateKey(), ...options }).start();

/** The questions of the chart list, each answered with what `answer` gives for it. */
async function asking(b, answer) {
    const asked = [];
    const parts = ['button', 'charts', 'delegate', 'field', 'fieldValue', 'icon', 'plural', 'quiet', 'tickBox', 'ROLE_NAMES', 'whileBusy'];
    b.mocks['static/Server/onlineStatus.js'] = () => ({ isOnline: () => true, checkServer: async () => {} });
    b.mocks['static/SCC/ui/dialog.js'] = () => ({
        ...Object.fromEntries(parts.map(name => [name, (...args) => args.join(' ')])),
        showDialog(view) {
            asked.push(view.draw());
            setTimeout(async () => view.on[await answer(asked.length)]());
            return { close() {} };
        },
    });
    const { showNotices } = await b.load('static/SCC/ui/sharingInbox.js');
    await b.openChart();
    const keepCopy = chart => b.storage.copyChart(chart, b.identity, `${chart.chartName} \u2013 copy`);
    return { asked, tell: () => showNotices(b.identity, { keepCopy, onChange: async () => {} }) };
}

const chartsOf = async b => (await b.storage.listCharts(b.identity)).map(c => c.chartName).sort();
const copiesOf = async b => (await b.sync.copiesSetAside(b.identity)).map(c => c.chart.chartName);
const FROM_A_NEWER_APP = { _schemaVersion: 99 };

test('with sync off, a restore asks which copy of a chart to keep, and both can stay', async () => {
    const ana = await browser('Ana');
    ana.syncEnabled = false;
    const chart = oldChart(ana, { chartName: 'Used' });
    await ana.db.put('charts', chart);
    const { createBackupData, restoreFromBackup } = await ana.load('static/SCC/storage/backupStorage.js');
    const backup = structuredClone(await createBackupData());
    await ana.db.put('charts', { ...chart, series: { ...chart.series, xValues: [300, 200, 100], corrects: [7, 6, 5] }, lastModified: 20 });
    const restore = () => restoreFromBackup(structuredClone(backup), { discardExisting: false });
    const { asked, tell } = await asking(ana, n => (n === 1 ? 'discard' : 'keep'));
    await restore();
    await tell();
    assert.deepEqual([asked.length, await chartsOf(ana), await copiesOf(ana)], [1, ['Used'], []]);
    assert.match(asked[0].title, /Used is different in the backup/);
    await restore();
    for (let i = 0; i < 2; i++) await tell();
    assert.deepEqual([asked.length, await chartsOf(ana), await copiesOf(ana)], [2, ['Used', 'Used \u2013 copy'], []]);
    const copy = (await ana.storage.listCharts(ana.identity)).find(c => c.id !== chart.id);
    assert.deepEqual([await ana.rows(copy.id), (await ana.rows(chart.id)).length], [[[200, 6], [100, 5]], 3]);
});

test('a copy that couldn\'t be made stays set aside, and so does one nobody was asked about', async () => {
    const ana = await browser('Ana');
    const [first, newer, late] = ['First', 'Newer', 'Late'].map(chartName => oldChart(ana, { chartName }));
    for (const chart of [first, { ...newer, ...FROM_A_NEWER_APP }]) await ana.sync.setAside(chart, 'backup', ana.identity);
    const { asked, tell } = await asking(ana, async () => {
        await ana.sync.setAside(late, 'changed', ana.identity);
        return 'keep';
    });
    await assert.rejects(tell());
    assert.deepEqual([asked.length, await copiesOf(ana), await chartsOf(ana)], [1, ['Newer', 'Late'], ['First \u2013 copy']]);
    assert.equal(ana.toasts.filter(toast => /asked again/.test(toast)).length, 1);
});

test('a chart someone was taken off goes only once the copy they want is made', async () => {
    const [ana, leo] = await Promise.all(['Ana', 'Leo'].map(name => browser(name)));
    const id = await ana.newChart('Reading');
    await ana.shareWith(id, [leo]);
    await leo.acceptAll();
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await leo.addRow(id, 100, 5);
    await leo.refresh();
    const { asked, tell } = await asking(leo, () => 'keep');
    const chart = await leo.chart(id);
    await leo.db.put('charts', { ...chart, ...FROM_A_NEWER_APP });
    await assert.rejects(tell());
    assert.deepEqual([asked.length, await chartsOf(leo), (await leo.record(id)).notice.unsent], [1, ['Reading'], true]);
    await leo.db.put('charts', chart);
    await tell();
    assert.deepEqual([asked.length, await chartsOf(leo), await leo.chart(id)], [2, ['Reading \u2013 copy'], undefined]);
});

test('a kept copy is asked about as shared again only while the chart is', async () => {
    const [ana, leo] = await Promise.all(['Ana', 'Leo'].map(name => browser(name)));
    const id = await ana.newChart('Reading');
    const { asked, tell } = await asking(leo, () => 'keep');
    const kept = await ana.chart(id);
    await ana.shareWith(id, [leo]);
    await leo.acceptAll();
    await leo.sync.setAside(kept, 'again', leo.identity);
    await tell();
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await leo.refresh();
    await leo.sync.setAside(kept, 'again', leo.identity);
    await tell();
    assert.deepEqual(asked.map(({ title }) => title), ['Reading is shared with you again', 'You kept an older copy of Reading']);
    assert.deepEqual([await chartsOf(leo), await copiesOf(leo)], [['Reading', 'Reading \u2013 copy', 'Reading \u2013 copy'], []]);
});

test('being taken off a chart is told at once', async () => {
    const [ana, leo] = await Promise.all(['Ana', 'Leo'].map(name => browser(name)));
    const id = await ana.newChart('Reading');
    await ana.shareWith(id, [leo]);
    await leo.acceptAll();
    const { eventBus, EVENTS } = await leo.load('static/SCC/eventBus.js');
    const told = [];
    eventBus.subscribe(EVENTS.SYNC_GROUPS_CHANGED, async (change) => { if (change?.chartId === id) told.push((await leo.record(id)).notice?.type); }, true);
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await leo.refresh();
    assert.ok(told.includes('removed'), String(told));
});
