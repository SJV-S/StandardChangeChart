import { after, before, test } from 'node:test';
import { Server, Browser, newPrivateKey, assert } from '../../Server/testBench.mjs';

let server;
before(() => { server = new Server(); });
after(() => server.stop());

async function browser(name, options = {}) {
    const b = await new Browser(server, name, { privateKey: newPrivateKey(), ...options }).start();
    b.labels = await b.load('static/SCC/storage/labelStorage.js');
    return b;
}
const label = (b, id, text) => b.labels.changeLabels([id].flat(), labels => b.labels.withLabel(labels, text), b.identity);
const unlabel = (b, id, text) => b.labels.changeLabels([id].flat(), labels => b.labels.withoutLabel(labels, text), b.identity);

test('labels ignore case, keep their spelling and drop what is not text', async () => {
    const { labels } = await browser('Ana');
    assert.deepEqual(labels.labelsFromTags(['Reading', ' reading ', '', 5, null, 'Weekly  review']), ['Reading', 'Weekly review']);
    assert.deepEqual(labels.labelsFromTags('Reading'), []);
    assert.deepEqual(labels.distinctLabels([['math', 'Reading'], ['Math']]), ['math', 'Reading']);
});

test('labels on the most charts come first, then by name', async () => {
    const { labels } = await browser('Ana');
    assert.deepEqual(labels.distinctLabels([['Work', 'art'], ['work', 'Zoo'], ['Baking', 'zoo'], ['WORK'], []]), ['Work', 'Zoo', 'art', 'Baking']);
});

test('an owned chart is labelled in the chart and reaches the other browsers, without a new change date', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart();
    await ana.refresh();
    await label(ana, [id, 'missing'], 'Reading');
    const { tags, lastModified } = await ana.chart(id);
    assert.deepEqual([tags, lastModified], [['Reading'], 1]);
    const { unsent } = await ana.record(id);
    await label(ana, id, 'READING');
    assert.deepEqual((await ana.record(id)).unsent, unsent);
    await ana.flush();
    const laptop = await browser('Ana', { privateKey: ana.privateKey });
    await laptop.refresh();
    assert.deepEqual((await laptop.chart(id)).tags, ['Reading']);
});

test('a chart someone else owns is labelled on this device only', async () => {
    const [ana, leo] = await Promise.all(['Ana', 'Leo'].map(name => browser(name)));
    const id = await ana.newChart();
    await label(ana, id, 'Hers');
    await ana.shareWith(id, [leo]);
    await leo.acceptAll();
    await label(leo, id, 'Mine');
    assert.deepEqual([(await leo.chart(id)).tags, (await leo.record(id)).unsent], [['Hers'], {}]);
    const labels = await leo.labels.labelsOfCharts([{ id, owned: false, tags: ['Hers'] }]);
    assert.deepEqual(labels.get(id), ['Mine']);
    await unlabel(leo, id, 'mine');
    assert.deepEqual((await leo.labels.exportLabelData()).memberships, []);
});

test('a chart still on protocol 7 notes when its labels changed', async () => {
    const ana = await browser('Ana');
    await ana.db.put('charts', { id: 'old', _schemaVersion: 32, publicKey: ana.key, series: { xValues: [] }, tags: [], _sections: { chartName: 5 }, lastModified: 5 });
    await label(ana, 'old', 'Reading');
    const { tags, lastModified, _sections } = await ana.chart('old');
    assert.deepEqual([tags, lastModified, _sections.chartName, _sections.tags > 5], [['Reading'], 5, 5, true]);
});

test('old folders become labels once, under the account that owns each chart', async () => {
    const ana = await browser('Ana');
    const bot = await browser('Bot', { device: ana });
    const leo = await browser('Leo');
    const [own, bots, theirs] = [await ana.newChart(), await bot.newChart(), await leo.newChart()];
    await label(ana, own, 'weekly');
    await leo.shareWith(theirs, [ana]);
    await ana.acceptAll();
    await bot.refresh();
    await ana.labels.importLabelData({ folders: [{ id: 'f', name: 'Reading' }], memberships: [own, bots, theirs, 'deleted'].map(chartId => ({ chartId, folderId: 'f' })) });
    await ana.labels.moveFoldersIntoLabels(ana.identity);
    assert.deepEqual([(await ana.chart(own)).tags, (await ana.chart(bots)).tags, (await ana.chart(theirs)).tags ?? []], [['weekly', 'Reading'], ['Reading'], []]);
    assert.deepEqual(await ana.labels.exportLabelData(), { folders: [], memberships: [{ chartId: theirs, tags: ['Reading'] }] });
    await unlabel(ana, own, 'Reading');
    await ana.labels.moveFoldersIntoLabels(ana.identity);
    assert.deepEqual((await ana.chart(own)).tags, ['weekly']);
});
