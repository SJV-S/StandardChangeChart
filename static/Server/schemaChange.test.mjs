import { after, before, beforeEach, test } from 'node:test';
import { Agent, Server, Browser, agreedContent, newPrivateKey, assert } from './testBench.mjs';
import { CURRENT_SCHEMA_VERSION } from '../SCC/import/jsonBackwardsCompatibility.js';

let server;
before(() => { server = new Server(); });
after(() => server.stop());

/** An invented next version, in which `chartUrl` is called `link` and contacts' labels are in capitals. */
const migration = `(key, value) => key[0] === 'chartUrl' ? [[['link'], value]]
    : key[0] === 'contact' && value?.label ? [[key, { ...value, label: value.label.toUpperCase() }]] : [[key, value]]`;
const serverSchema = schema => server.control('config', { key: 'CURRENT_SCHEMA_VERSION', value: schema });
beforeEach(() => serverSchema(CURRENT_SCHEMA_VERSION));

const browser = (name, options = {}) => new Browser(server, name, { privateKey: newPrivateKey(), ...options }).start();
const updated = b => browser(b.displayName, { privateKey: b.privateKey, device: b, migration });
const setUrl = (b, id, url) => b.edit(id, (chart) => { chart.chartUrl = url; });

test('after an update, what was stored and not sent yet goes on at the new schema', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    await ana.contacts.addContacts([{ npub: '2'.repeat(64), name: 'Leo', label: 'Leo from 3B' }], ana.identity);
    await ana.refresh();
    await setUrl(ana, id, 'example.org');
    await serverSchema(CURRENT_SCHEMA_VERSION + 1);
    const now = await updated(ana);
    assert.deepEqual(Object.keys((await now.store.readHeld(now.store.chartHolder(id))).record.unsent), ['["link"]']);
    await now.refresh();
    const chart = await now.chart(id);
    assert.deepEqual([chart.link, chart.chartUrl, chart._schemaVersion, await now.rows(id)], ['example.org', undefined, CURRENT_SCHEMA_VERSION + 1, [[100, 5]]]);
    assert.deepEqual((await now.record(id)).unsent, {});
    const laptop = await browser('Ana', { privateKey: ana.privateKey, migration });
    await laptop.refresh();
    assert.deepEqual(await agreedContent(laptop, id), await agreedContent(now, id));
    assert.deepEqual([...(await laptop.contacts.contactsOf(laptop.identity)).values()].map(c => c.label), ['LEO FROM 3B']);
});

test('entries from before the update are read as the new schema has them', async () => {
    const [ana, leo] = await Promise.all(['Ana', 'Leo'].map(name => browser(name)));
    const id = await ana.newChart('Reading');
    await ana.shareWith(id, [leo]);
    await leo.acceptAll();
    await setUrl(ana, id, 'example.org');
    await ana.flush();
    await serverSchema(CURRENT_SCHEMA_VERSION + 1);
    const now = await updated(leo);
    await now.refresh();
    assert.equal((await now.chart(id)).link, 'example.org');
    await ana.addRow(id, 100, 5);
    await ana.flush();
    assert.equal((await ana.record(id)).stopped, 'schema');
    const anas = await updated(ana);
    await anas.sendAndRefresh();
    await now.refresh();
    assert.deepEqual(await now.rows(id), [[100, 5]]);
});

test('a tab still running the old app can\'t write into what a newer tab stored, and says so', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    await ana.openChart(id);
    const now = await updated(ana);
    await now.openChart(id);
    const errors = [];
    const { eventBus, EVENTS } = await ana.load('static/SCC/eventBus.js');
    eventBus.subscribe(EVENTS.STORAGE_ERROR, ({ operation, error }) => errors.push([operation, error.name]), true);
    const { chartState } = await ana.load('static/SCC/chartState.js');
    chartState.chartName = 'From the old tab';
    eventBus.emit(EVENTS.CHART_NAME_CHANGED);
    await ana.storage.flushPendingSave();
    assert.deepEqual(errors, [['save', 'NewerSchemaError']]);
    assert.equal((await now.chart(id)).chartName, 'Reading');
    await assert.rejects(ana.addRow(id, 100, 5));
});

test('an invite that needs a newer app waits for the update', async () => {
    const [ana, leo] = await Promise.all(['Ana', 'Leo'].map(name => browser(name)));
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    await ana.refresh();
    await ana.shareWith(id, [leo]);
    await serverSchema(CURRENT_SCHEMA_VERSION + 1);
    const anas = await updated(ana);
    await setUrl(anas, id, 'x');
    await anas.refresh();
    await anas.flush();
    await leo.refresh();
    assert.deepEqual(await leo.sync.invitesOf(leo.identity), []);
    const now = await updated(leo);
    await now.acceptAll();
    assert.deepEqual(await now.rows(id), [[100, 5]]);
});

/** Put something into a stream that only the next version of the server would take. */
async function inject(b, id, entry) {
    const { group } = await b.record(id);
    await server.control('inject', { group, entry: { sender: b.key, ...entry } });
}

/** A state as the next version of the app would write it: it names the schema that reading it takes. */
async function laterState(owner, id, change, signer = owner) {
    const { state, chain } = await owner.record(id);
    const next = { ...JSON.parse(state.text), prev: chain.at(-1), schema: CURRENT_SCHEMA_VERSION + 1, ...change(JSON.parse(state.text)) };
    next.gv += 1;
    const signed = await signer.formats.signValue(signer.formats.CONTEXTS.state, next, signer.identity);
    return { kind: 'owner', sender: owner.key, gv: next.gv, state: signed.text, state_sig: signed.sig, key_id: next.key.id };
}

test('what a later version adds to a group asks for an update, and is there after it', async () => {
    const [ana, leo] = await Promise.all(['Ana', 'Leo'].map(name => browser(name)));
    const hermes = await new Agent(server, 'Hermes', { privateKey: newPrivateKey() }).start();
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    await ana.shareWith(id, [leo, hermes]);
    await leo.acceptAll();
    await hermes.do('accept');
    await ana.refresh();
    await inject(ana, id, await laterState(ana, id, () => ({ theme: 'dark' })));
    const tablet = await browser('Ana', { privateKey: ana.privateKey });
    for (const b of [ana, leo, tablet]) await b.refresh();
    assert.deepEqual([(await ana.record(id)).stopped, (await leo.record(id)).stopped, await tablet.record(id)], ['schema', 'schema', undefined]);
    assert.deepEqual(await leo.rows(id), [[100, 5]]);
    assert.match((await hermes.run('set', 'Reading', 'chartUrl=example.org')).out, /re-download the skill|schema/);
    for (const b of [leo, ana, tablet]) {
        const now = await updated(b);
        await now.refresh();
        assert.deepEqual([(await now.record(id)).stopped, (await now.state(id)).theme], [null, 'dark']);
    }
    await hermes.stop();
});

test('an entry of a kind that comes with a later version waits for the update instead of being skipped', async () => {
    const [ana, leo] = await Promise.all(['Ana', 'Leo'].map(name => browser(name)));
    const id = await ana.newChart('Reading');
    await ana.shareWith(id, [leo]);
    await leo.acceptAll();
    const { group, keys } = await ana.record(id);
    const { key } = await ana.state(id);
    const schema = CURRENT_SCHEMA_VERSION + 1;
    const sealed = await ana.formats.seal({ type: 'drawing', group, chart: id, key: key.id, schema }, { chart: id, schema, pieces: [], deleted: [] }, keys[key.id], ana.identity);
    const before = (await leo.record(id)).position;
    await inject(ana, id, { kind: 'pieces', key_id: key.id, ...sealed });
    await leo.refresh();
    assert.deepEqual([(await leo.record(id)).stopped, (await leo.record(id)).position], ['schema', before]);
});

test('only the owner can make a state look like one from a later version', async () => {
    const [ana, leo] = await Promise.all(['Ana', 'Leo'].map(name => browser(name)));
    const id = await ana.newChart('Reading');
    await ana.shareWith(id, [leo]);
    await leo.acceptAll();
    await ana.refresh();
    await inject(ana, id, await laterState(ana, id, () => ({}), leo));
    await leo.refresh();
    assert.equal((await leo.record(id)).stopped, 'a group state is badly signed');
});

test('a server that no longer speaks this protocol is told apart from one that can\'t be reached', async () => {
    const ana = await browser('Ana');
    await ana.newChart('Reading');
    const honest = server.fetch;
    server.fetch = async () => new Response(JSON.stringify({ error: 'Client upgrade required' }), { status: 426 });
    await assert.rejects(ana.refresh());
    await assert.rejects(ana.flush());
    server.fetch = honest;
    assert.deepEqual(ana.toasts.filter(toast => typeof toast === 'string'), ['Update the app to sync. Your changes are kept on this device.']);
});

test('an owner whose app is older can still take someone off, and their next app starts everyone afresh', async () => {
    const [ana, leo, mei] = await Promise.all(['Ana', 'Leo', 'Mei'].map(name => browser(name)));
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    await ana.shareWith(id, [leo, mei]);
    for (const b of [leo, mei]) await b.acceptAll();
    await ana.refresh();
    await serverSchema(CURRENT_SCHEMA_VERSION + 1);
    const meis = await updated(mei);
    await setUrl(meis, id, 'x');
    await meis.edit(id, (chart) => { chart.link = 'by Mei'; });
    await meis.flush();
    await ana.refresh();
    assert.equal((await ana.record(id)).stopped, 'schema');
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await meis.refresh();
    const state = await meis.state(id);
    assert.deepEqual([state.gone, state.full, (await meis.chart(id)).link], [[leo.key], undefined, 'by Mei']);
    const anas = await updated(ana);
    await anas.refresh();
    assert.deepEqual([(await anas.state(id)).key, !!(await anas.state(id)).full, (await anas.chart(id)).link], [state.key, true, 'by Mei']);
    await meis.refresh();
    assert.deepEqual(await agreedContent(meis, id), await agreedContent(anas, id));
});
