// Run: node --experimental-vm-modules --test static/SCC/series/storedEntries.test.mjs
import test, { after } from 'node:test';
import { agreedContent, assert, Browser, newPrivateKey, Server } from '../../Server/testBench.mjs';

const server = new Server();
after(() => server.stop());

/** A computer and a phone with the same account. */
async function devices() {
    const privateKey = newPrivateKey();
    const computer = await new Browser(server, 'Maya', { privateKey }).start();
    const phone = await new Browser(server, 'Maya', { privateKey }).start();
    phone.entries = await phone.load('static/SCC/series/storedEntries.js');
    return { computer, phone };
}

const shown = async (device, id) => device.entries.entriesOf((await device.store.readHeld(device.store.chartHolder(id))).content);

test('an entry made on the phone is on the computer, and the other way round', async () => {
    const { computer, phone } = await devices();
    const id = await computer.newChart();
    await computer.addRow(id, 1000, 3);
    await computer.refresh();
    await phone.refresh();

    const { record, key } = await phone.entries.addEntry(id, { time: 2000, siloId: 0, timing: 1, counts: { corrects: 32, errors: 4 } });
    assert.deepEqual(Object.keys(record.unsent).sort(), ['["hasTimestamps"]', key].sort());
    await phone.flush();
    await computer.addRow(id, 3000, 5);
    await computer.sendAndRefresh();
    await phone.refresh();
    assert.deepEqual(await computer.rows(id), [[1000, 3], [2000, 32], [3000, 5]]);
    assert.deepEqual((await shown(phone, id)).map(e => [e.time, e.counts]), [[3000, { corrects: 5 }], [2000, { corrects: 32, errors: 4 }], [1000, { corrects: 3 }]]);
    assert.deepEqual(await agreedContent(phone, id), await agreedContent(computer, id));
    assert.ok((await phone.chart(id)).lastModified > 1);
});

test('a deleted entry goes away everywhere, and comes back when that is undone', async () => {
    const { computer, phone } = await devices();
    const id = await computer.newChart();
    await computer.addRow(id, 1000, 3);
    await computer.addRow(id, 2000, 125);
    await computer.refresh();
    await phone.refresh();

    const [wrong] = await shown(phone, id);
    await phone.entries.removeEntry(id, wrong.key);
    await phone.flush();
    await computer.refresh();
    assert.deepEqual(await computer.rows(id), [[1000, 3]]);
    assert.equal(await phone.entries.removeEntry(id, wrong.key), null);

    await phone.entries.putEntryBack(id, wrong);
    await phone.flush();
    await computer.refresh();
    assert.deepEqual(await computer.rows(id), [[1000, 3], [2000, 125]]);
    assert.deepEqual(await agreedContent(phone, id), await agreedContent(computer, id));
});

test('entries made at the same second stay apart, and one made without a connection is sent later', async () => {
    const { computer, phone } = await devices();
    const id = await computer.newChart();
    await computer.refresh();
    await phone.refresh();

    phone.offline = true;
    const entry = { time: 5000, siloId: 0, timing: 1, counts: { corrects: 1 } };
    const first = await phone.entries.addEntry(id, entry);
    const second = await phone.entries.addEntry(id, { ...entry, counts: { corrects: 2 } });
    assert.notEqual(first.key, second.key);
    await assert.rejects(phone.flush());
    assert.equal((await shown(phone, id))[0].counts.corrects, 2);

    phone.offline = false;
    await phone.flush();
    await computer.refresh();
    assert.deepEqual(await computer.rows(id), [[5000, 1], [5000, 2]]);
});

test('an entry for a chart that is gone changes nothing', async () => {
    const { phone } = await devices();
    assert.equal(await phone.entries.addEntry(crypto.randomUUID(), { time: 1, siloId: 0, timing: 1, counts: {} }), null);
});
