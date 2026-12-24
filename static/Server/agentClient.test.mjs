import { CURRENT_SCHEMA_VERSION } from '../SCC/import/jsonBackwardsCompatibility.js';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { Agent, Browser, CLIENT, Server, agreedContent, assert, newPrivateKey, oldChart, oldKeyOf, seedProtocol7 } from './testBench.mjs';

let server;
const agents = [];
before(() => { server = new Server(); });
after(async () => { for (const a of agents) await a.stop(); server.stop(); });

const browser = (name, options = {}) => new Browser(server, name, { privateKey: newPrivateKey(), ...options }).start();
async function agent(name, privateKey = newPrivateKey()) {
    const started = await new Agent(server, name, { privateKey }).start();
    agents.push(started);
    return started;
}
const CSV = 'date,Price\n2026-01-05,100\n2026-01-06,110\n2026-01-07,\n2026-01-08,90\n';
const create = async (a, name = 'Gold', csv = CSV) => a.do('create', '--name', name, '--type', 'Daily', '--csv', await a.write('rows.csv', csv), '--source', 'example.org', '--unit', 'USD', '--native', 'Price=1');
/** The app of whoever the agent works for, which has the agent's account too. */
const appOf = a => browser(a.name, { privateKey: a.privateKey });
const only = async b => (await b.db.getAll('charts'))[0];
/** A chart as the app makes it, with a first entry. */
async function appChart(b, name) {
    await b.openChart(null);
    const id = await b.storage.createChart(name, 'Daily', false);
    await b.addRow(id, 1767614400, 5);
    return id;
}
const prices = chart => chart.series.misc1;
/** A chart as protocol 7 had it, with the styles the agents' client wants to see. */
const named = (owner, chartName, fields) => oldChart(owner, { chartName, yDecades: [0, 6], traceStyles: { corrects: { 0: { seriesName: 'a' } }, errors: { 0: { seriesName: 'b' } } }, ...fields });
async function pulled(a, name) {
    await a.do('pull', name, '--out', a.file('pulled.json'));
    return a.file('pulled.json');
}

test('a chart an agent makes opens in the app, and both change it without losing anything', async () => {
    const hermes = await agent('Hermes');
    assert.match(await hermes.do('whoami'), /"accountCode": "npub1[a-z0-9]{58}"/);
    await create(hermes);
    const app = await appOf(hermes);
    await app.refresh();
    const { id, chartName, ownerName, series } = await only(app);
    assert.deepEqual([chartName, ownerName, prices({ series })], ['Gold', 'Hermes', [100, 110, 90]]);
    await app.openChart(id);

    await hermes.do('pull', 'Gold', '--out', hermes.file('gold.json'));
    await app.rename(id, 'Gold, daily');
    await app.edit(id, (chart) => { prices(chart)[0] = 105; });
    await app.flush();
    const file = JSON.parse(await readFile(hermes.file('gold.json'), 'utf8'));
    assert.equal(file.series.ids, undefined);
    file.credits[0] = 'SOURCE: example.org/gold';
    prices(file)[2] = 95;
    await writeFile(hermes.file('gold.json'), JSON.stringify(file));
    assert.match(await hermes.do('push', hermes.file('gold.json'), '--native', 'misc1=1'), /Changes: credits, 1 rows/);
    await hermes.do('append', 'Gold, daily', '--csv', await hermes.write('more.csv', 'date,misc1\n2026-01-09,120\n2026-01-05,1\n'), '--native', 'misc1=1');
    await app.refresh();
    const now = await app.chart(id);
    assert.deepEqual([now.chartName, now.credits[0], prices(now)], ['Gold, daily', 'SOURCE: example.org/gold', [105, 110, 95, 120]]);
    assert.match(await hermes.do('list'), /^Gold, daily \| Daily \| 4 pts/);
});

test('what the app and the agent have of a chart is the same piece by piece', async () => {
    const hermes = await agent('Hermes');
    await create(hermes, 'Läsning 📚');
    const app = await appOf(hermes);
    await app.refresh();
    const { id } = await only(app);
    for (const args of [['add-phase', 'Läsning 📚', '--date', '2026-01-06', '--text', 'New "teacher"'], ['add-aim', 'Läsning 📚', '--start', '2026-01-05', '--end', '2026-01-08', '--y', '0.000001'],
        ['set', 'Läsning 📚', 'misc1.markerColor=#123456', 'containerHeight=512.5'], ['label', 'Läsning 📚', '--add', 'Weekly']]) await hermes.do(...args);
    await app.refresh();
    await app.edit(id, (chart) => { chart.notes = [{ id: 7, text: 'hi', timestamp: 7 }]; delete chart.PhaseLines[Object.keys(chart.PhaseLines)[0]]; });
    await app.sendAndRefresh();
    await hermes.do('set', 'Läsning 📚', 'chartUrl=example.org');
    await app.refresh();
    const laptop = await appOf(hermes);
    await laptop.refresh();
    assert.deepEqual(await agreedContent(laptop, id), await agreedContent(app, id));
    const chart = await app.chart(id);
    assert.deepEqual([chart.PhaseLines, chart.tags, chart.containerHeight, chart.chartUrl, chart.notes.length], [{}, ['Weekly'], 512.5, 'example.org', 1]);
    const before = (await app.record(id)).position;
    assert.match(await hermes.do('set', 'Läsning 📚', 'chartUrl=example.org'), /Nothing to push/);
    await app.refresh();
    assert.equal((await app.record(id)).position, before);
});

test('an agent takes a chart shared with it, edits it, and loses it when it is taken away', async () => {
    const [ana, hermes] = [await browser('Ana'), await agent('Hermes')];
    const id = await appChart(ana, 'Reading');
    await ana.shareWith(id, [hermes], 'edit');
    assert.equal(await hermes.do('list'), 'no charts');
    assert.match(await hermes.do('invites'), /^'Ana' \(not a contact, npub1\w{58}\) invites you to the chart 'Reading' \(edit\)$/);
    await hermes.do('accept', 'Reading');
    assert.match(await hermes.do('list'), /^Reading \| Daily \| 1 pts \| .*, editor from Ana$/);
    await hermes.do('append', 'Reading', '--csv', await hermes.write('rows.csv', 'date,corrects\n2026-01-06,8\n'), '--native', 'corrects=1');
    await ana.refresh();
    assert.deepEqual((await ana.rows(id)).map(([, c]) => c), [5, 8]);
    assert.deepEqual((await ana.access(id)).members.map(m => [m.name, m.accepted]), [['Hermes', true]]);

    await ana.sharing.changeRole(id, hermes.key, 'view', ana.identity);
    const refused = await hermes.run('set', 'Reading', 'chartUrl=x');
    assert.deepEqual([refused.code, /shared view-only/.test(refused.out)], [1, true]);
    assert.match((await hermes.run('delete', 'Reading', '--confirm', 'Reading')).out, /only its owner can delete it/);
    await ana.sharing.removeFromChart(id, [hermes.key], ana.identity);
    assert.equal(await hermes.do('list'), 'no charts');
});

test('a message an agent writes is announced as urgent, its other notes and edits are not', async () => {
    const [ana, hermes] = [await browser('Ana'), await agent('Hermes')];
    const id = await appChart(ana, 'Reading');
    await ana.shareWith(id, [hermes], 'edit');
    await hermes.do('accept', 'Reading');
    const urgentAfter = async (change) => {
        await hermes.do('pull', 'Reading', '--out', hermes.file('reading.json'));
        const file = JSON.parse(await readFile(hermes.file('reading.json'), 'utf8'));
        change(file);
        await writeFile(hermes.file('reading.json'), JSON.stringify(file));
        const heard = [];
        server.listeners.set(`identity:${ana.identity.userId}`, [(event, data) => event === 'groups_updated' && heard.push(...data.groups)]);
        await hermes.do('push', hermes.file('reading.json'));
        return heard.map(group => !!group.urgent);
    };
    const note = author => ({ id: Date.now() * 1000, text: 'Checked', author, timestamp: Math.floor(Date.now() / 1000) });
    assert.deepEqual(await urgentAfter((chart) => { chart.credits[0] = 'SOURCE: example.org'; }), [false]);
    assert.deepEqual(await urgentAfter((chart) => { chart.notes.push(note('agent:hermes')); }), [false]);
    assert.deepEqual(await urgentAfter((chart) => { chart.notes.push(note(hermes.key)); }), [true]);
    await ana.refresh();
    assert.equal((await ana.chart(id)).notes.length, 2);
});

test('a link brings the chart once its owner approves', async () => {
    const [ana, hermes] = [await browser('Ana'), await agent('Hermes')];
    const id = await appChart(ana, 'Reading');
    const { url } = await ana.sharing.chartLink(id, 'view', ana.identity);
    const here = new URL(url);
    const link = `http://127.0.0.1:${hermes.http.address().port}${here.pathname}${here.hash}`;
    assert.match(await hermes.do('join', link), /must approve the request/);
    assert.equal(await hermes.do('list'), 'no charts');
    await ana.refresh();
    const { requests } = await ana.access(id);
    assert.deepEqual(requests.map(r => [r.name, r.role]), [['Hermes', 'view']]);
    await ana.sharing.approveRequests(ana.store.chartHolder(id), [hermes.key], ana.identity);
    assert.match(await hermes.do('list'), /^Reading .*view-only from Ana$/);
    await ana.refresh();
    assert.equal((await ana.access(id)).members[0].accepted, true);
    await hermes.do('leave', 'Reading', '--confirm', 'Reading');
    await ana.refresh();
    assert.deepEqual((await ana.access(id)).members, []);
});

test('charts of a team the agent joins can be changed through the team', async () => {
    const [ana, leo, hermes] = [await browser('Ana'), await browser('Leo'), await agent('Hermes')];
    const team = await ana.teams.createTeam('Third grade', [hermes.key], ana.identity);
    const id = await appChart(ana, 'Reading');
    await ana.shareWith(id, [leo], 'view', []);
    await ana.shareWith(id, [], 'edit', [team]);
    await leo.acceptAll();
    assert.match(await hermes.do('invites'), /^'Ana' \(not a contact, npub1\w{58}\) invites you to the team 'Third grade'$/);
    await hermes.do('accept');
    assert.match(await hermes.do('list'), /^Reading .*editor from Ana$/);
    await hermes.do('set', 'Reading', 'chartUrl=example.org');
    for (const b of [ana, leo]) { await b.refresh(); assert.equal((await b.chart(id)).chartUrl, 'example.org'); }
    assert.equal((await ana.team(team)).members.find(m => m.npub === hermes.key).name, 'Hermes');
    const other = await appChart(ana, 'Maths');
    await ana.shareWith(other, [], 'view', [team]);
    assert.match(await hermes.do('list', '--name', 'Maths'), /view-only from Ana/);
});

test('an agent shares its own chart with people and teams, and takes it back', async () => {
    const [ana, hermes] = [await browser('Ana'), await agent('Hermes')];
    await create(hermes);
    const { npubOf } = await ana.load('static/Server/crypto.js');
    await hermes.do('share', 'Gold', '--with', npubOf(ana.key), '--role', 'edit');
    await ana.acceptAll();
    const { id, chartName } = await only(ana);
    assert.equal(chartName, 'Gold');
    await ana.rename(id, 'Gold price');
    await ana.flush();
    assert.match(await hermes.do('people', 'Gold price'), /owner: you\n {2}Ana: edit$/);
    await hermes.do('unshare', 'Gold price', '--from', 'Ana');
    await ana.refresh();
    assert.equal((await ana.record(id)).ended, 'removed');
    assert.match((await hermes.run('share', 'Gold price', '--with', 'Nobody')).out, /not an account code/);
});

test('an agent does what an owner\'s browser does: a new key after someone left, names and full states', async () => {
    const [ana, leo, hermes] = [await browser('Ana'), await browser('Leo'), await agent('Hermes')];
    await create(hermes);
    const { npubOf } = await ana.load('static/Server/crypto.js');
    await hermes.do('share', 'Gold', '--with', npubOf(ana.key), npubOf(leo.key), '--role', 'edit');
    await ana.acceptAll();
    await leo.acceptAll();
    const { id } = await only(ana);
    await hermes.do('list');
    await ana.refresh();
    assert.equal((await ana.chart(id)).memberNames[leo.key], 'Leo');
    const key = (await ana.state(id)).key.n;
    await leo.sharing.removeOrLeaveChart(id, leo.identity);
    await hermes.do('list');
    await ana.refresh();
    const state = await ana.state(id);
    assert.deepEqual([state.key.n, state.gone], [key + 1, [leo.key]]);
    for (let i = 0; i < 205; i++) { await ana.rename(id, `Gold ${i}`); await ana.flush(); }
    await hermes.do('list');
    await ana.refresh();
    assert.ok((await ana.record(id)).full.covers > 200);
    assert.equal((await ana.chart(id)).chartName, 'Gold 204');
});

test('deleting a chart removes it for everyone', async () => {
    const [ana, hermes] = [await browser('Ana'), await agent('Hermes')];
    await create(hermes);
    await hermes.do('share', 'Gold', '--with', ana.key);
    await ana.acceptAll();
    const { id } = await only(ana);
    assert.match((await hermes.run('delete', 'Gold', '--confirm', 'gold')).out, /must repeat/);
    assert.match(await hermes.do('delete', 'Gold', '--confirm', 'Gold'), /for everyone/);
    await ana.refresh();
    assert.equal(await ana.chart(id), undefined);
    assert.equal(await hermes.do('list'), 'no charts');
});

test('an agent moves its own charts over from protocol 7, and leaves those with other people to the user', async () => {
    const [ana, hermes] = [await browser('Ana'), await agent('Hermes')];
    const app = await appOf(hermes);
    const [own, withAna, anas] = [named(app, 'Own'), named(app, 'With Ana', { collaborators: [{ publicKey: ana.key, displayName: 'Ana' }] }), named(ana, 'Anas')];
    await seedProtocol7(server, own, app);
    await seedProtocol7(server, withAna, app, { mode: 'edit', members: [ana] });
    await seedProtocol7(server, anas, ana, { mode: 'edit', members: [app] });
    assert.deepEqual((await hermes.do('list')).split('\n').map(line => line.split(' | ')[0]).sort(), ['Anas', 'Own', 'With Ana']);
    await hermes.do('set', 'Own', 'chartUrl=example.org');
    for (const [name, why] of [['With Ana', /open the updated app once/], ['Anas', /its owner has not opened the updated app/]]) {
        assert.match((await hermes.run('set', name, 'chartUrl=example.org')).out, why);
    }
    await app.refresh();
    const chart = await app.chart(own.id);
    assert.deepEqual([chart.chartUrl, chart.series.corrects, chart.notes[0].text], ['example.org', [5, 6], 'hello']);
    await ana.refresh();
    await ana.shareWith(anas.id, [hermes], 'edit');
    assert.match(await hermes.do('set', 'Anas', 'chartUrl=example.org'), /Pushed/);
});

test('an agent moves many old charts in a few requests', async () => {
    const hermes = await agent('Hermes');
    const app = await appOf(hermes);
    const charts = Array.from({ length: 12 }, (_, i) => oldChart(app, { chartName: `Chart ${i}` }));
    for (const chart of charts) await seedProtocol7(server, chart, app);
    server.requests.length = 0;
    assert.match(await hermes.do('whoami'), /"charts": 12/);
    const sent = path => server.requests.filter(r => r.browser === 'Hermes' && r.path === path).length;
    assert.deepEqual([sent('/api/groups/push'), sent('/api/groups/fetch')], [1, 1]);
    await app.refresh();
    for (const { id, chartName } of charts) assert.equal((await app.chart(id)).chartName, chartName);
});

test('an agent follows people from the keys they had before Nostr', async () => {
    const [ana, mei, hermes] = [await browser('Ana'), await browser('Mei'), await agent('Hermes')];
    const app = await appOf(hermes);
    const [{ oldKey, record }, meis] = [await oldKeyOf(ana), await oldKeyOf(mei)];
    const [anas, withMei] = [named(ana, 'Anas'), named(app, 'With Mei', { collaborators: [{ publicKey: meis.oldKey, displayName: 'Mei' }] })];
    await seedProtocol7(server, anas, ana, { mode: 'edit', members: [app], migrated: [record] });
    await seedProtocol7(server, withMei, app, { mode: 'edit' });
    await mkdir(hermes.file('cache'));
    await hermes.write(`cache/${anas.id}.json`, JSON.stringify({ uuid: anas.id, state: { owner: oldKey } }));
    await ana.refresh();
    await ana.shareWith(anas.id, [hermes]);
    assert.match(await hermes.do('set', 'Anas', 'chartUrl=example.org'), /Pushed/);
    assert.match((await hermes.run('set', 'With Mei', 'chartUrl=example.org')).out, /open the updated app once/);
    await app.refresh();
    assert.deepEqual((await app.record(withMei.id)).late, [{ key: meis.oldKey, name: 'Mei', role: 'edit', shared: true }]);
});

test('what a restored server lost, an agent\'s account gives back', async () => {
    const hermes = await agent('Hermes');
    await create(hermes, 'Gold');
    await server.control('snapshot', { name: 'agent' });
    await hermes.do('set', 'Gold', 'chartUrl=example.org');
    await create(hermes, 'Silver');
    await server.control('restore', { name: 'agent', epoch: 'restored' });
    await hermes.do('list');
    const app = await appOf(hermes);
    await app.refresh();
    const charts = await app.db.getAll('charts');
    assert.deepEqual(charts.map(c => [c.chartName, c.chartUrl]).sort(), [['Gold', 'example.org'], ['Silver', 'measurementcounts.com']]);
    assert.deepEqual(charts.map(prices), [[100, 110, 90], [100, 110, 90]]);
});

test('two runs at the same time both get their rows in', async () => {
    const hermes = await agent('Hermes');
    await create(hermes);
    const files = await Promise.all([1, 2, 3, 4].map(n => hermes.write(`day${n}.csv`, `date,misc1\n${1767873600 + n * 3600},${n}\n`)));
    await Promise.all(files.map(file => hermes.do('append', 'Gold', '--csv', file, '--native', 'misc1=1')));
    const app = await appOf(hermes);
    await app.refresh();
    assert.deepEqual(prices(await only(app)), [100, 110, 90, 1, 2, 3, 4]);
});

test('without Node the charts that don\'t need it still work, and the old ones move once it is there', async () => {
    const hermes = await agent('Hermes');
    const app = await appOf(hermes);
    const old = oldChart(app, { chartName: 'From before' });
    await seedProtocol7(server, old, app);
    hermes.path = '';
    await create(hermes);
    const out = await hermes.do('list');
    assert.match(out, /Gold/);
    assert.match(out, /warning: skipped chart .*Node 20\+ required/);
    hermes.path = process.env.PATH;
    assert.match(await hermes.do('list'), /From before/);
});

test('rows added to an empty chart from the app are dated', async () => {
    const hermes = await agent('Hermes');
    const app = await appOf(hermes);
    await app.openChart(null);
    const id = await app.storage.createChart('Empty', 'Daily', false);
    await app.sendAndRefresh();
    assert.equal((await app.chart(id)).hasTimestamps, false);
    await hermes.do('append', 'Empty', '--csv', await hermes.write('rows.csv', 'date,corrects\n2026-01-05,3\n'), '--native', 'corrects=1', 'errors=1');
    await app.refresh();
    assert.deepEqual([(await app.chart(id)).hasTimestamps, await app.rows(id)], [true, [[1767614400, 3]]]);
    const file = JSON.parse(await readFile(await pulled(hermes, 'Empty'), 'utf8'));
    await writeFile(hermes.file('pulled.json'), JSON.stringify({ ...file, hasTimestamps: false }));
    await hermes.do('push', hermes.file('pulled.json'));
});

test('a name that looks like a number stays a name', async () => {
    const hermes = await agent('Hermes');
    await create(hermes);
    await hermes.do('set', 'Gold', 'chartName=2024', 'misc1.seriesName=2025', 'misc1.markerSize=9', 'start=2026-01-04');
    const { chartName, traceStyles } = JSON.parse(await readFile(await pulled(hermes, '2024'), 'utf8'));
    assert.deepEqual([chartName, traceStyles.misc1[0].seriesName, traceStyles.misc1[0].markerSize], ['2024', '2025', 9]);
    const app = await appOf(hermes);
    await app.refresh();
    const { id } = await only(app);
    await app.edit(id, (chart) => { chart.chartName = 7; });
    await app.flush();
    assert.match(await hermes.do('list'), /^7 /m);
    await hermes.do('set', '7', 'chartName=Gold');
});

test('sharing says when it changed nothing', async () => {
    const [hermes, ana] = await Promise.all([agent('Hermes'), browser('Ana')]);
    await create(hermes);
    const { npubOf } = await ana.load('static/Server/crypto.js');
    const code = npubOf(ana.key);
    assert.match(await hermes.do('unshare', 'Gold', '--from', code), /^Nothing changed/);
    assert.match(await hermes.do('share', 'Gold', '--with', code, '--role', 'edit'), /^Shared 'Gold'/);
    assert.match(await hermes.do('share', 'Gold', '--with', code, '--role', 'view'), /^Nothing changed/);
    assert.match(await hermes.do('unshare', 'Gold', '--from', code), /^Took 'Gold' away/);
});

test('of two accounts that claim one chart, the second can only be declined', async () => {
    const [hermes, ana, eve] = await Promise.all([agent('Hermes'), browser('Ana'), browser('Eve')]);
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    await ana.shareWith(id, [hermes]);
    await eve.db.put('charts', { ...await ana.chart(id), publicKey: eve.key, ownerName: 'Eve', chartName: 'Hers' });
    await eve.db.put('sync', eve.store.newRecord({ id, identityKey: eve.key }));
    await eve.shareWith(id, [hermes]);
    const { npubOf } = await ana.load('static/Server/crypto.js');
    const { code, out } = await hermes.run('accept');
    assert.equal(code, 1, out);
    assert.match(out, /these are from different people/);
    assert.match(await hermes.do('accept', npubOf(ana.key)), /Accepted the chart 'Reading'/);
    assert.match(await hermes.do('invites'), /already have this chart/);
    assert.match((await hermes.run('accept', npubOf(eve.key))).out, /no invite matches/);
    assert.match(await hermes.do('decline'), /Declined the chart/);
    assert.equal(await hermes.do('invites'), 'no invites');
});

test('a name someone gives themselves lets nobody in, and stays on one line', async () => {
    const [hermes, ana, eve, zed] = await Promise.all([agent('Hermes'), browser('Ana'), browser('Eve', { displayName: 'Ana' }), browser('Zed')]);
    const { npubOf } = await ana.load('static/Server/crypto.js');
    const shared = async (b, name) => { const id = await b.newChart(name); await b.shareWith(id, [hermes]); return id; };
    await shared(ana, 'Reading');
    await hermes.do('accept');
    await shared(eve, 'Trap\u001b[2J\nno invites');
    assert.equal((await hermes.do('invites')).split('\n').length, 1);
    assert.match((await hermes.run('accept', 'Ana')).out, /no invite matches/);
    await shared(eve, 'Reading aloud');
    await shared(ana, 'Reading aloud');
    assert.match((await hermes.run('accept', 'Reading aloud')).out, /from different people/);
    assert.match(await hermes.do('accept', 'Ana'), /^Accepted the chart 'Reading aloud'\.$/);
    assert.doesNotMatch(await hermes.do('list'), /Trap/);

    await create(hermes);
    await hermes.do('share', 'Gold', '--with', npubOf(zed.key));
    await zed.contacts.addContacts([], zed.identity);
    await zed.init.setDisplayName(zed.identity.userId, 'Leo');
    await zed.acceptAll();
    await hermes.do('list');
    await create(hermes, 'Silver');
    assert.match((await hermes.run('share', 'Silver', '--with', 'Leo')).out, /not an account code, a contact or a team/);
    assert.match(await hermes.do('unshare', 'Gold', '--from', 'Leo'), /Took 'Gold' away/);
});

test('the name an account was given in the app is not one of its contacts', async () => {
    const privateKey = newPrivateKey();
    const hermes = await agent('Hermes', privateKey);
    const sameAccount = await browser('Hermes', { privateKey });
    await create(hermes);
    await sameAccount.contacts.addContacts([{ npub: 'a'.repeat(64), name: 'Sam' }], sameAccount.identity);
    await sameAccount.sync.renameIdentity(sameAccount.identity, 'Hermes the Second');
    await sameAccount.sendAndRefresh();
    assert.match((await hermes.run('share', 'Gold', '--with', 'Hermes the Second')).out, /not an account code, a contact or a team/);
    assert.match(await hermes.do('share', 'Gold', '--with', 'Sam'), /Gold/);
});

test('half a character in a name breaks no command', async () => {
    const [hermes, ana] = await Promise.all([agent('Hermes'), browser('Ana')]);
    const id = await appChart(ana, 'Read \ud800 ing');
    await ana.edit(id, (chart) => { chart.chartName = 'Read \ud800 ing'; chart.notes = [{ id: 1, timestamp: 1, text: 'a \udc00 b' }]; });
    await ana.shareWith(id, [hermes]);
    await hermes.do('invites');
    await hermes.do('accept');
    for (const command of [['list'], ['invites'], ['summary', id], ['pull', id, '--out', hermes.file('x.json')], ['push', hermes.file('x.json')]]) await hermes.do(...command);
});

test('an agent\'s account never goes back to an older state than it knows', async () => {
    const [hermes, ana, leo] = await Promise.all([agent('Hermes'), browser('Ana'), browser('Leo')]);
    const { npubOf } = await ana.load('static/Server/crypto.js');
    await create(hermes);
    await hermes.do('share', 'Gold', '--with', npubOf(leo.key), '--role', 'edit');
    await leo.acceptAll();
    const id = await appChart(ana, 'Reading');
    await ana.shareWith(id, [hermes, leo]);
    await hermes.do('accept');
    await leo.acceptAll();
    const team = await ana.teams.createTeam('Third grade', [hermes.key, leo.key], ana.identity);
    await hermes.do('accept');
    await leo.acceptAll();
    await server.control('snapshot', { name: 'agent' });
    await hermes.do('unshare', 'Gold', '--from', npubOf(leo.key));
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await ana.teams.removeFromTeam(team, [leo.key], ana.identity);
    await hermes.do('list');
    await server.control('restore', { name: 'agent', epoch: 'agent' });
    assert.doesNotMatch(await hermes.do('people', 'Gold'), /Leo|edit/);
    await leo.refresh();
    const gold = (await leo.db.getAll('sync')).find(record => record.owner === hermes.key);
    assert.equal(gold.ended, 'removed');
    assert.match((await hermes.run('set', 'Reading', 'chartName=Mine')).out, /can't be synced now \(behind\)/);

    const honest = server.ask;
    server.ask = async (message) => {
        const answer = await honest.call(server, message);
        return message.path === '/api/groups' ? { ...answer, body: JSON.stringify({ ...JSON.parse(answer.body), groups: [] }) } : answer;
    };
    assert.equal(await hermes.do('list'), 'no charts');
    server.ask = honest;
    assert.doesNotMatch(await hermes.do('list'), /Reading/);
    await ana.refresh();
    assert.match(await hermes.do('people', 'Reading'), /you: edit\s*$/);
});

test('of odd entries an editor sends, the app and the agent take the same', async () => {
    const [ana, eve, hermes] = [await browser('Ana'), await browser('Eve'), await agent('Hermes')];
    const id = await appChart(ana, 'Reading');
    await ana.shareWith(id, [eve, hermes]);
    await eve.acceptAll();
    await hermes.do('accept');
    const record = await eve.record(id);
    const { key } = await eve.state(id);
    const send = async (content, spoil = entry => entry) => {
        const entry = await eve.formats.seal({ type: 'pieces', group: record.group, chart: id, key: key.id, schema: CURRENT_SCHEMA_VERSION }, content, record.keys[key.id], eve.identity);
        return (await eve.network.pushItems([{ type: 'pieces', entry: spoil(entry) }], eve.identity)).results[0].status;
    };
    let ms = Date.now();
    const named = (name, more = '') => `{"chart":"${id}","schema":${CURRENT_SCHEMA_VERSION},"pieces":[[["chartName"],[${++ms},"aaaaaaaa"],"${name}"]${more}],"deleted":[]}`;
    const shown = async () => { await ana.refresh(); return [(await ana.chart(id)).chartName, /^([^|\n]*) \| Daily/m.exec(await hermes.do('list'))[1]]; };
    const digits = '1'.repeat(5000);
    for (const [name, more] of [['version of text', ',[["someday"],["9999999999999999","aaaaaaaa"],1]'], ['no key', ',[null,[5,"aaaaaaaa"],1]'], ['empty piece', ',[]']]) {
        assert.equal(await send(named(name, more)), 'ok');
        assert.deepEqual(await shown(), [name, name]);
    }
    assert.equal(await send(`${named('a field nobody reads').slice(0, -1)},"later":${digits}}`), 'ok');
    assert.deepEqual(await shown(), ['a field nobody reads', 'a field nobody reads']);
    assert.equal(await send(named('stray'), entry => ({ ...entry, sig: `!${entry.sig}` })), 'invalid');
    assert.equal(await send(named('no number', `,[["someday"],[5,"aaaaaaaa"],${digits}]`)), 'ok');
    assert.deepEqual(await shown(), ['a field nobody reads', 'a field nobody reads']);
});

test('an accept from before a removal doesn\'t bring an agent back to the team from then', async () => {
    const [ana, mal, hermes] = [await browser('Ana'), await browser('Mal'), await agent('Hermes')];
    const team = await ana.teams.createTeam('Third grade', [hermes.key, mal.key], ana.identity);
    await mal.acceptAll();
    await hermes.do('accept');
    const app = await appOf(hermes);
    await app.refresh();
    const { accept: second } = await app.write.acceptItem((await app.store.readHeld(app.store.teamHolder(app.key, team))).record, app.identity);
    await server.control('snapshot', { name: 'before removal' });
    await ana.teams.removeFromTeam(team, [mal.key], ana.identity);
    await hermes.do('list');
    await server.control('restore', { name: 'before removal', epoch: 'again' });
    const honest = server.ask;
    server.ask = async (message) => {
        if (message.path === '/api/groups/push' && message.body.includes('team_state')) return { status: 500, body: '{}' };
        const answer = await honest.call(server, message);
        if (message.path !== '/api/groups/fetch' || message.headers['x-tc2-key'] !== hermes.key) return answer;
        const body = JSON.parse(answer.body);
        for (const part of body.groups) if (part.group === team && part.entries) part.accept = second;
        return { ...answer, body: JSON.stringify(body) };
    };
    await hermes.run('list');
    server.ask = honest;
    const { signed } = JSON.parse(await readFile(hermes.file(`cache/groups/${team}.json`), 'utf8'));
    assert.equal(JSON.parse(signed.text).members[mal.key], undefined);
});

test('setup doesn\'t use up a link it then refuses, and another account starts without the old one\'s cache', async () => {
    const hermes = await agent('Hermes');
    await create(hermes);
    const before = server.requests.length;
    const { code, out } = await hermes.run('setup', '--invite', `${hermes.url}/?share_invite=abc#${'0'.repeat(64)}`);
    assert.deepEqual([code, server.requests.length], [1, before], out);
    assert.match(out, /already exists/);
    const csv = key => hermes.write('identity.csv', `serverUrl,displayName,nostrPrivateKey,serverMigrated\n${hermes.url},Other,${key},true\n`);
    const known = async () => (await readdir(hermes.file('cache')).catch(() => [])).length > 0;
    await hermes.do('setup', '--csv', await csv(hermes.privateKey), '--force');
    assert.equal(await known(), true);
    await hermes.do('setup', '--csv', await csv(newPrivateKey()), '--force');
    assert.equal(await known(), false);
    assert.equal(await hermes.do('list'), 'no charts');
});

test('lines and dates that can\'t be right are refused in words', async () => {
    const hermes = await agent('Hermes');
    await create(hermes);
    const refused = async (message, ...args) => {
        const { code, out } = await hermes.run(...args);
        assert.notEqual(code, 0);
        assert.match(out, message);
        assert.doesNotMatch(out, /Traceback/);
    };
    await refused(/above 0/, 'add-aim', 'Gold', '--start', '2026-01-05', '--end', '2026-02-05', '--y', '0');
    await refused(/end after it starts/, 'add-aim', 'Gold', '--start', '2026-02-05', '--end', '2026-01-05', '--y', '50');
    await refused(/not a date/, 'add-phase', 'Gold', '--date', '5 January', '--text', 'x');
    await hermes.do('add-aim', 'Gold', '--start', '2026-01-05', '--end', '2026-02-05', '--y', '50');
    await refused(/together/, 'add-aim', 'Gold', '--start', '2026-01-05', '--end', '2026-02-05', '--low', '30');
    await refused(/below --high/, 'add-aim', 'Gold', '--start', '2026-01-05', '--end', '2026-02-05', '--low', '50', '--high', '30');
    await refused(/after --date/, 'add-phase', 'Gold', '--date', '2026-01-05', '--until', '2026-01-05', '--text', 'x');
    await hermes.do('add-aim', 'Gold', '--start', '2026-01-05', '--end', '2026-02-05', '--low', '30', '--high', '50', '--text', 'Goal');
    await hermes.do('add-phase', 'Gold', '--date', '2026-01-05', '--until', '2026-01-12', '--text', 'Holiday');
    assert.match(await hermes.do('summary', 'Gold'), /'Holiday' 2026-01-05\.\.2026-01-12 \(date range\)[^]*'Goal' 2026-01-05\.\.2026-02-05 range 30(\.0)?\.\.50/);
});

test('a feed adds its rows silently and passes on only alerts', async () => {
    const hermes = await agent('Hermes');
    await create(hermes);
    const template = await readFile(`${CLIENT}/feed_template.py`, 'utf8');
    const feed = async (rows, alerts) => hermes.python(await hermes.write('feed.py', template
        .replace(/^SCC = .*$/m, `SCC = ${JSON.stringify(`${CLIENT}/scc.py`)}`)
        .replace(/^CHART_ID = .*$/m, `CHART_ID = ${JSON.stringify(await hermes.do('id', 'Gold'))}`)
        .replace(/^ALERTS = .*$/m, `ALERTS = ${JSON.stringify(alerts)}`)
        .replace('raise NotImplementedError', `return ${rows}`)));
    const twice = '[("2026-01-09", {"misc1": 120}), ("2026-01-09", {"misc1": 121}), ("2026-01-08", {"misc1": 90})]';
    assert.deepEqual(await feed(twice, []), { code: 0, out: '' });
    assert.deepEqual(await feed(twice, []), { code: 0, out: '' });
    assert.deepEqual(prices(JSON.parse(await readFile(await pulled(hermes, 'Gold'), 'utf8'))), [100, 110, 90, 120, 121]);
    const { code, out } = await feed('[("2026-01-10", {"misc1": 200})]', ['misc1 above 150']);
    assert.equal(code, 0);
    assert.match(out, /^ALERT Gold: misc1 above 150 [^\n]*$/);
});

const MERGED_BY_AGENT = `
import json, sys
sys.path.insert(0, sys.argv[1])
import sccgroups as groups, sccpieces as pieces
from scccrypto import read_json
results = []
for entries in json.load(sys.stdin):
    content = pieces.empty_content()
    for text in entries:
        entry = read_json(text)
        if all(pieces.is_plain(piece[2]) for piece in entry["pieces"]):
            pieces.merge(content, entry["pieces"], entry["deleted"])
    results.append([[json.loads(text), pieces.canonical(value)] for text, value in content["pieces"].items()])
print(json.dumps(results))`;

test('the browser and the agents\' client make the same of any piece', async () => {
    const [ana, hermes] = await Promise.all([browser('Ana'), agent('Hermes')]);
    const { isPlain } = ana.pieces;
    const values = ['"x"', '5', '1e12', '1.5', '-0', '1e400', 'true', 'null', '[]', '["a"]', '{}', '{"0":"x"}', '"\\ud83d\\ude00"', '"\\ud800"', '"\\ufffd"', '{"id":7}', '{"id":7.0}', '{"id":"7"}',
        '{"id":["7"]}', '{"styles":{}}', '{"trend":[]}', '{"Silos":5}', '{"Silos":[null]}', '{"yDecades":[0,6]}', '[5,0,1,{}]', '[5,0.0,1,{"corrects":1}]', '[5,true,1,{}]', '[5,0,"__SKIP__",{"a":"x"}]',
        '[true,0,1,{}]', '[5,-1,1,{}]', '[5,0,1,{"\\u00b2":1}]', '[5,0,1,{"2":1}]', '{"__proto__":1}', `${'['.repeat(40)}${']'.repeat(40)}`, '{"10":1,"9":2}', '{"9":2,"10":1}', '{"\\ud83d\\ude00":1,"\\ufffd":1}',
        '9007199254740993', '123456789012345678901', '[1234,0,1,{}]'];
    const keys = ['["chartName"]', '["credits"]', '["tags"]', '["binDay"]', '["someday"]', '["lineStyles"]', '["frame","silos"]', '["frame","zoom"]', '["style","corrects"]', '["style","\\u00b2"]', '["series","\\u00b2"]',
        '["series","12"]', '["note","7"]', '["line","AimLines","1"]', '["row","5:abcde"]', '["row","5.0:abcde"]', '["row","1e21:abcde"]', '["member","x"]', '["id"]', '["toString"]', '[]', '[5]', '"x"', 'null',
        '["row","12345"]', '["row","1234:"]', '["_pulled"]'];
    const versions = ['0', '0.0', '[5,""]', '[5.0,"aaaaaaaa"]', '[1e12,"aaaaaaaa"]', '[5,"aaa"]', '[5,"\\ud83d\\ude00\\ud83d\\ude00\\ud83d\\ude00\\ud83d\\ude00"]', '[true,"aaaaaaaa"]', '[9007199254740992,"aaaaaaaa"]', 'false', '[5]', '["9999999999999999","aaaaaaaa"]', '[[[5]],"aaaaaaaa"]'];
    const series = ['corrects', 'a', '\\u00b2'].map(id => `[["series","${id}"],[1,""],true]`);
    const one = piece => `{"pieces":[${[...series, piece]}],"deleted":[]}`;
    const entries = [
        ...keys.flatMap(key => values.map(value => [one(`[${key},[5,"aaaaaaaa"],${value}]`)])),
        ...versions.map(version => [one(`[["chartName"],${version},"x"]`)]),
        ...values.flatMap(a => values.map(b => [one(`[["someday"],[5,"aaaaaaaa"],${a}]`), one(`[["someday"],[5,"aaaaaaaa"],${b}]`)])),
        ...[11900, 12000].map(count => [one(`[["someday"],[5,"aaaaaaaa"],[${Array(count).fill('1e20')}]]`)]),
    ];
    const here = entries.map((texts) => {
        const chart = ana.pieces.emptyChart();
        for (const text of texts) {
            const entry = JSON.parse(text);
            if (entry.pieces.every(([, , value]) => isPlain(value))) ana.pieces.mergePieces(chart, entry);
        }
        return [...ana.pieces.piecesOf(chart)].map(([key, value]) => [JSON.parse(key), value]);
    });
    const there = JSON.parse(await hermes.feed(MERGED_BY_AGENT, JSON.stringify(entries), CLIENT));
    const sorted = value => (Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.keys(value).sort().map(key => [key, sorted(value[key])]) : value);
    // Both make a chart of the pieces, but only the browser's has line styles as soon as there is any style.
    const shown = pieces => pieces.filter(([key, value]) => !(key[0] === 'lineStyles' && value === '{}')).map(([key, value]) => JSON.stringify([key, sorted(JSON.parse(value))])).sort().join();
    const differ = entries.flatMap((texts, i) => (shown(here[i]) === shown(there[i]) ? [] : [`${texts.join(' then ')}: ${shown(here[i])} in the browser, ${shown(there[i])} in scc.py`]));
    assert.deepEqual(differ, []);
    assert.ok(here.filter(pieces => pieces.length > series.length).length > 500);
});

test('an agent publishes its chart, the gallery follows its edits, and the app sees the same gallery', async () => {
    const hermes = await agent('Hermes');
    await create(hermes);
    const published = await hermes.do('publish', 'Gold', '--to', 'Prices');
    const gallery = published.match(/\/g\/([\w-]+)/)[1];
    const shown = async () => JSON.parse((await server.ask({ method: 'GET', path: `/api/galleries/${gallery}/charts`, headers: {} })).body).charts;
    const copy = async id => JSON.parse((await server.ask({ method: 'GET', path: `/api/galleries/${gallery}/charts/${id}`, headers: {} })).body);
    const [chart] = await shown();
    assert.equal(chart.name, 'Gold');
    assert.deepEqual(prices(await copy(chart.chart)).slice(0, 2), [100, 110]);
    await hermes.do('append', 'Gold', '--csv', await hermes.write('more.csv', 'date,Price\n2026-01-09,120\n'), '--native', 'misc1=1');
    assert.equal(prices(await copy(chart.chart)).at(-1), 120);
    assert.match(await hermes.do('galleries'), /Prices: http.*\/g\/[\w-]+\n {2}Gold/);
    const app = await appOf(hermes);
    app.galleries = await app.load('static/Server/galleries.js');
    assert.deepEqual((await app.galleries.listGalleries(app.identity)).galleries.map(g => g.name), ['Prices']);
    assert.notEqual((await hermes.run('unpublish', 'Prices', '--confirm', 'prices')).code, 0);
    await hermes.do('unpublish', 'Prices', '--confirm', 'Prices');
    assert.equal((await server.ask({ method: 'GET', path: `/api/galleries/${gallery}/charts`, headers: {} })).status, 404);
    await hermes.do('publish', 'Gold', '--to', 'Again');
    await hermes.do('delete', 'Gold', '--confirm', 'Gold');
    assert.equal(await hermes.do('galleries'), 'Nothing is published.');
});

test('with --json every command answers in one object, and a refusal has a code', async () => {
    const [ana, hermes] = [await browser('Ana'), await agent('Hermes')];
    const json = async (...args) => JSON.parse((await hermes.run(...args, '--json')).out);
    assert.deepEqual((await json('list')).charts, []);
    const made = await json('create', '--name', 'Gold', '--type', 'Daily', '--csv', await hermes.write('rows.csv', CSV), '--source', 'example.org', '--unit', 'USD', '--native', 'Price=1');
    assert.deepEqual([made.ok, made.pushed, made.name], [true, true, 'Gold']);
    const more = await hermes.write('more.csv', 'date,misc1\n2026-01-08,90\n2026-01-09,200\n');
    const added = await json('append', 'Gold', '--csv', more, '--native', 'misc1=1', '--alert', 'misc1 above 150');
    assert.deepEqual([added.id, added.added, added.skipped, added.pushed, added.changes, added.alerts.length], [made.id, 1, 1, true, { rows: 1 }, 1]);
    assert.deepEqual([(await json('append', 'Gold', '--csv', more)).added], [0]);
    const line = await json('add-phase', 'Gold', '--date', '2026-01-06', '--text', 'News');
    const { charts: [gold] } = await json('summary', 'Gold', '--from', '2026-01-05', '--to', '2026-01-06');
    assert.deepEqual([gold.rows, gold.series[0].key, gold.series[0].last, gold.lines.PhaseLines[0].id], [4, 'misc1', 200, line.lineId]);
    assert.deepEqual(gold.values, [{ date: '2026-01-05', series: { misc1: [100] } }, { date: '2026-01-06', series: { misc1: [110] } }]);
    assert.equal((await json('whoami')).charts, 1);
    assert.equal((await json('people', 'Gold')).owner, 'you');
    assert.deepEqual((await json('galleries')).galleries, []);
    assert.equal((await json('set', 'Silver', 'chartUrl=x')).error.code, 'chart_not_found');
    assert.equal((await json('delete', 'Gold', '--confirm', 'gold')).error.code, 'confirm');

    const id = await appChart(ana, 'Reading');
    await ana.shareWith(id, [hermes], 'view');
    const { invites: [invite] } = await json('invites');
    assert.deepEqual([invite.kind, invite.name, invite.role, invite.from, invite.known, invite.acceptable], ['chart', 'Reading', 'view', 'Ana', false, true]);
    assert.equal((await json('accept', 'Reading')).ok, true);
    assert.equal((await json('set', 'Reading', 'chartUrl=x')).error.code, 'view_only');
});
