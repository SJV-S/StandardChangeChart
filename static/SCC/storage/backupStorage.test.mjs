import { after, before, test } from 'node:test';
import { Server, Browser, agreedContent, newPrivateKey, assert, oldChart } from '../../Server/testBench.mjs';

let server;
before(() => { server = new Server(); });
after(() => server.stop());

const browser = (name, options = {}) => new Browser(server, name, { privateKey: newPrivateKey(), ...options }).start();
const people = (...names) => Promise.all(names.map(name => browser(name)));
const backups = b => b.load('static/SCC/storage/backupStorage.js');
const backUp = async b => structuredClone(await (await backups(b)).createBackupData());

/** Restore a backup into a browser, which is then the backup's person. */
async function restore(b, backup, discardExisting = false) {
    await (await backups(b)).restoreFromBackup(structuredClone(backup), { discardExisting });
    b.identity = b.init.getActiveIdentity();
    b.key = b.identity.publicKey;
}

async function sharedChart(owner, members, role = 'edit') {
    const id = await owner.newChart('Reading');
    await owner.addRow(id, 100, 5);
    await owner.shareWith(id, members, role);
    for (const member of members) await member.acceptAll();
    await owner.refresh();
    return id;
}

test('a new browser gets the account, its charts, contacts and teams, and carries on syncing', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await ana.contacts.addContacts([{ npub: leo.key, name: 'Leo', label: 'Leo from 3B' }], ana.identity);
    const team = await ana.teams.createTeam('Third grade', [leo.key], ana.identity);
    const copy = await backUp(ana);
    assert.equal(copy.backupVersionFormat, 5);

    const laptop = await browser('Somebody');
    await restore(laptop, copy);
    assert.deepEqual([laptop.key, await laptop.rows(id)], [ana.key, [[100, 5]]]);
    assert.deepEqual([...(await laptop.contacts.contactsOf(laptop.identity)).values()].map(c => c.label), ['Leo from 3B']);
    await laptop.refresh();
    assert.deepEqual([(await laptop.team(team)).name, (await laptop.team(team)).isAdmin], ['Third grade', true]);
    await leo.refresh();
    await leo.addRow(id, 200, 6);
    await leo.flush();
    await laptop.refresh();
    assert.deepEqual(await laptop.rows(id), [[100, 5], [200, 6]]);
    await laptop.addRow(id, 300, 7);
    await laptop.flush();
    await leo.refresh();
    assert.deepEqual(await agreedContent(leo, id), await agreedContent(laptop, id));
});

test('restoring over newer charts loses neither what is here nor what is in the backup', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    await ana.rename(id, 'Old name');
    const copy = await backUp(ana);
    await ana.rename(id, 'New name');
    await ana.addRow(id, 200, 6);
    await ana.refresh();
    await restore(ana, copy);
    await ana.refresh();
    assert.deepEqual([(await ana.chart(id)).chartName, await ana.rows(id)], ['New name', [[100, 5], [200, 6]]]);
});

test('someone removed since the backup doesn\'t get back in with it, and a deleted chart is offered as a copy', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const [kept, gone] = [await sharedChart(ana, [leo]), await sharedChart(ana, [leo])];
    const copy = await backUp(leo);
    await ana.sharing.removeFromChart(kept, [leo.key], ana.identity);
    await ana.sharing.removeOrLeaveChart(gone, ana.identity);
    const tablet = await browser('Somebody');
    await restore(tablet, copy);
    await tablet.refresh();
    const [first, second] = [await tablet.record(kept), await tablet.record(gone)];
    assert.deepEqual([first.ended, first.notice, second.ended, second.notice], ['removed', { type: 'removed', unsent: true }, 'deleted', { type: 'deleted', unsent: true }]);
    assert.deepEqual(await tablet.rows(gone), [[100, 5]]);
});

test('a backup of the owner\'s older group state doesn\'t undo a removal', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    const copy = await backUp(ana);
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await restore(ana, copy);
    await ana.refresh();
    assert.deepEqual((await ana.access(id)).members, []);
    const tablet = await browser('Somebody');
    await restore(tablet, copy);
    await tablet.refresh();
    assert.deepEqual((await tablet.access(id)).members, []);
});

test('a backup from protocol 7 is taken in as it was, and never mixed into a group', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    await ana.refresh();
    const old = fields => ({
        _schemaVersion: 32, publicKey: ana.key, chartKey: 'ab', chartName: 'Old', chartType: 'Daily', collaborators: [], shared: false, acceptingEdits: false,
        series: { xValues: [100], siloIds: 0, timing: 1, corrects: [9], errors: null }, traceStyles: {}, lineStyles: { trend: {} }, lastModified: 5, ...fields,
    });
    const other = crypto.randomUUID();
    const { nostrPrivateKey } = await (await ana.init.openIdentityDb()).get('identities', ana.identity.userId);
    await restore(ana, { backupVersionFormat: 4, identity: { nostrPrivateKey, display_name: 'Ana' }, subIdentities: [], charts: [old({ id }), old({ id: other })] });
    assert.equal((await ana.chart(id)).chartName, 'Reading');
    assert.deepEqual((await ana.sync.copiesSetAside(ana.identity)).map(c => [c.why, c.chart.chartName]), [['protocol7', 'Old']]);
    await ana.refresh();
    assert.deepEqual([(await ana.chart(other)).chartName, !!(await ana.record(other)).group, (await ana.chart(other))._protocol7], ['Old', true, undefined]);
});

const setAside = async b => (await b.sync.copiesSetAside(b.identity)).map(({ why, chart }) => [why, chart.chartName, chart.series.corrects]);

/** Enter a count in a chart as its page does. */
async function enter(b, id, xValue, corrects) {
    await b.openChart(id);
    const { eventBus, EVENTS } = await b.load('static/SCC/eventBus.js');
    const { chartState } = await b.load('static/SCC/chartState.js');
    b.countSeries.appendObservation(chartState, { xValue, siloId: 0, timing: 1, counts: { corrects } });
    eventBus.emit(EVENTS.DATA_ENTRY_SUBMITTED);
    await b.storage.flushPendingSave();
}

test('of two copies of a chart from protocol 7 the newer one stays, and the user is asked about the other', async () => {
    const ana = await browser('Ana');
    ana.syncEnabled = false;
    const [used, untouched] = [oldChart(ana, { chartName: 'Used' }), oldChart(ana, { chartName: 'Untouched' })];
    for (const chart of [used, untouched]) await ana.db.put('charts', chart);
    const before = await backUp(ana);
    await enter(ana, used.id, 300, 7);
    const labels = await ana.load('static/SCC/storage/labelStorage.js');
    await labels.changeLabels([untouched.id], () => ['Work'], ana.identity);

    for (let i = 0; i < 2; i++) await restore(ana, before);
    assert.deepEqual([await ana.rows(used.id), await setAside(ana)], [[[200, 6], [100, 5], [300, 7]], [['backup', 'Used', [6, 5]]]]);
    assert.deepEqual([await ana.rows(untouched.id), (await ana.chart(untouched.id)).tags], [[[200, 6], [100, 5]], ['Work']]);

    const after = await backUp(ana);
    const laptop = await otherBrowser(ana);
    await laptop.db.put('charts', used);
    await restore(laptop, after);
    assert.deepEqual([await laptop.rows(used.id), await setAside(laptop)], [[[200, 6], [100, 5], [300, 7]], [['backup', 'Used', [6, 5]]]]);
});

test('a chart that is still from protocol 7 here isn\'t replaced by the backup\'s without a word', async () => {
    const ana = await browser('Ana');
    const [used, untouched] = [oldChart(ana, { chartName: 'Used' }), oldChart(ana, { chartName: 'Untouched' })];
    for (const chart of [used, untouched]) await ana.db.put('charts', chart);
    await ana.refresh();
    const copy = await backUp(ana);
    assert.ok(copy.groups.length === 2 && copy.charts.every(chart => chart.series.ids));

    const laptop = await otherBrowser(ana);
    for (const chart of [used, untouched]) await laptop.db.put('charts', chart);
    laptop.syncEnabled = false;
    await enter(laptop, used.id, 300, 7);
    for (let i = 0; i < 2; i++) await restore(laptop, copy);
    assert.deepEqual([await laptop.rows(used.id), await setAside(laptop)], [[[200, 6], [100, 5]], [['protocol7', 'Used', [6, 5, 7]]]]);
    await laptop.refresh();
    assert.deepEqual([await laptop.rows(used.id), (await setAside(laptop)).length], [[[200, 6], [100, 5]], 1]);
});

test('a copy left over from an account that is gone makes way for the backup\'s, and one that can\'t be compared doesn\'t', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    ana.syncEnabled = false;
    const [left, newerHere, newerThere] = ['Left over', 'Here', 'There'].map(chartName => oldChart(ana, { chartName }));
    for (const chart of [left, newerHere, newerThere]) await ana.db.put('charts', chart);
    const copy = await backUp(ana);
    const since = { chartName: 'Since', lastModified: 20 };
    await ana.db.put('charts', { ...left, ...since, publicKey: leo.key });
    await ana.db.put('charts', { ...newerHere, ...since, _schemaVersion: 99 });
    copy.charts = copy.charts.map(chart => (chart.id === newerThere.id ? { ...chart, ...since, _schemaVersion: 99 } : chart));
    await restore(ana, copy);
    const nameOf = async ({ id }) => (await ana.chart(id)).chartName;
    assert.deepEqual([await nameOf(left), await nameOf(newerHere), await nameOf(newerThere)], ['Left over', 'Since', 'There']);
    assert.deepEqual([(await ana.chart(left.id)).publicKey, await ana.sync.copiesSetAside(ana.identity)], [ana.key, []]);
});

/** What the chart list shows an account. */
async function listed(b, identity = b.identity) {
    await b.openChart();
    return b.storage.listCharts(identity);
}
const namesListed = async (b, identity) => (await listed(b, identity)).map(c => c.chartName).sort();
const accountsHere = async b => (await (await b.init.openIdentityDb()).getAll('identities')).map(r => [r.displayName, r.primary, r.active]).sort();
const otherBrowser = b => browser(b.displayName, { privateKey: b.privateKey });

async function chartWith(b, name, rows) {
    const id = await b.newChart(name);
    for (const [x, count] of rows) await b.addRow(id, x, count);
    return id;
}

test('charts kept when another account is restored become its own, and reach its other devices', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const hers = await chartWith(ana, 'Reading', [[100, 5]]);
    await ana.refresh();
    const copy = await backUp(ana);
    const his = await chartWith(leo, 'Maths', [[200, 6]]);
    await leo.refresh();
    await leo.addRow(his, 300, 7);
    await leo.db.put('charts', { ...await leo.chart(his), _createdAt: 50, lastModified: 60 });
    const alone = await chartWith(leo, 'Never sent', [[400, 8]]);

    await restore(leo, copy);
    assert.deepEqual([leo.key, await accountsHere(leo)], [ana.key, [['Ana', true, true]]]);
    assert.deepEqual(await namesListed(leo), ['Maths', 'Never sent', 'Reading']);
    const kept = (await listed(leo)).find(c => c.chartName === 'Maths');
    assert.deepEqual([kept.owned, kept.shared, kept.ownerName, kept.createdAt, kept.updatedAt], [true, false, 'Ana', 50, 60]);
    assert.deepEqual(await leo.rows(kept.id), [[200, 6], [300, 7]]);
    for (const id of [his, alone]) assert.deepEqual([await leo.chart(id), await leo.record(id)], [undefined, undefined]);
    assert.deepEqual(leo.events.filter(([event]) => event === 'sync:chart_removed').map(([, { chartId }]) => chartId).sort(), [his, alone].sort());

    await leo.addRow(kept.id, 500, 9);
    await leo.refresh();
    const laptop = await otherBrowser(ana);
    await laptop.refresh();
    assert.deepEqual(await namesListed(laptop), ['Maths', 'Never sent', 'Reading']);
    assert.deepEqual([await laptop.rows(kept.id), await laptop.rows(hers)], [[[200, 6], [300, 7], [500, 9]], [[100, 5]]]);
});

test('charts of an extra account that the backup doesn\'t have become the main account\'s', async () => {
    const ana = await browser('Ana');
    const hers = await chartWith(ana, 'Reading', [[100, 5]]);
    const copy = await backUp(ana);
    const bot = await browser('Bot', { device: ana });
    await chartWith(bot, 'Weather', [[200, 6]]);
    await ana.addRow(hers, 300, 7);

    await restore(ana, copy);
    assert.deepEqual(await accountsHere(ana), [['Ana', true, true]]);
    assert.deepEqual(await namesListed(ana), ['Reading', 'Weather']);
    assert.deepEqual(await ana.rows(hers), [[100, 5], [300, 7]]);
});

test('a chart that both accounts have stays one chart, and is the restored account\'s', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const [hers, his] = [await sharedChart(ana, [leo]), await sharedChart(leo, [ana])];
    const copy = await backUp(ana);
    await leo.addRow(hers, 200, 6);

    await restore(leo, copy);
    assert.deepEqual((await listed(leo)).map(c => [c.id, c.owned, c.acceptingEdits]).sort(), [[hers, true, true], [his, false, true]].sort());
    assert.deepEqual(await leo.rows(hers), [[100, 5], [200, 6]]);
    await leo.refresh();
    await leo.addRow(his, 300, 7);
    await leo.flush();
    const laptop = await otherBrowser(ana);
    await laptop.refresh();
    assert.deepEqual([await laptop.rows(hers), await laptop.rows(his)], [[[100, 5], [200, 6]], [[100, 5], [300, 7]]]);
    assert.equal((await listed(leo)).length, 2);
});

test('a chart that the restored account got after its backup was made stays one chart too', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const bot = await browser('Bot', { device: ana });
    const copy = await backUp(ana);
    const [hers, bots, theirs, invited] = [await sharedChart(ana, [leo]), await sharedChart(bot, [leo]), await sharedChart(mei, [leo]), await sharedChart(mei, [leo])];
    await mei.invite(theirs, [ana]);
    await mei.invite(invited, [bot]);
    await leo.refresh();
    for (const id of [hers, bots, theirs, invited]) await leo.addRow(id, 200, 6);

    await restore(leo, copy);
    const list = await listed(leo);
    assert.deepEqual([list.length, list.find(c => c.id === hers)?.owned, list.find(c => c.id === theirs)?.owned, list.some(c => c.id === invited)], [3, true, false, false]);
    assert.deepEqual((await listed(leo, bot.identity)).map(c => [c.id, c.owned]), [[bots, true]]);
    await leo.refresh();
    assert.deepEqual((await listed(leo)).map(c => c.id).sort(), list.map(c => c.id).sort());
    for (const b of [ana, mei]) await b.refresh();
    assert.deepEqual([await ana.rows(hers), await mei.rows(theirs), await mei.rows(invited)], [[[100, 5], [200, 6]], [[100, 5], [200, 6]], [[100, 5]]]);
    assert.equal((await mei.access(theirs)).members.find(m => m.npub === ana.key).accepted, true);
});

test('what this device knows of a chart that both have outlives the account that leaves', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo, mei]);
    const copy = await backUp(ana);
    await ana.sharing.removeFromChart(id, [mei.key], ana.identity);
    await leo.refresh();
    const [{ state }, his] = [await leo.record(id), leo.key];
    await restore(leo, copy);
    assert.equal((await leo.record(id)).state.text, state.text);
    await leo.refresh();
    assert.deepEqual((await leo.access(id)).members.map(m => m.npub), [his]);
});

test('a chart that the backup\'s account was taken off stays as a chart of its own', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo, mei]);
    const copy = await backUp(mei);
    await ana.sharing.removeFromChart(id, [mei.key], ana.identity);
    await leo.refresh();
    await leo.addRow(id, 200, 6);
    await restore(leo, copy);
    const kept = (await listed(leo)).find(c => c.id !== id);
    assert.deepEqual([kept.owned, await leo.rows(kept.id)], [true, [[100, 5], [200, 6]]]);
    await leo.refresh();
    assert.deepEqual([(await leo.record(id)).ended, (await leo.record(kept.id)).owner], ['removed', mei.key]);
});

test('a chart both have through a team stays one chart', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const team = await ana.teams.createTeam('Third grade', [leo.key, mei.key], ana.identity);
    for (const b of [leo, mei, ana, leo, mei]) await b.acceptAll();
    const id = await chartWith(ana, 'Reading', [[100, 5]]);
    await ana.shareWith(id, [], 'edit', [team]);
    for (const b of [leo, mei]) await b.refresh();
    const copy = await backUp(mei);
    await leo.addRow(id, 200, 6);
    await restore(leo, copy);
    assert.deepEqual((await listed(leo)).map(c => [c.id, c.acceptingEdits]), [[id, true]]);
    await leo.refresh();
    await ana.refresh();
    assert.deepEqual([await ana.rows(id), (await listed(leo)).length], [[[100, 5], [200, 6]], 1]);
});

test('changes the backup\'s account may not send stay in a chart of its own', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo]);
    await ana.shareWith(id, [mei], 'view');
    await mei.acceptAll();
    const copy = await backUp(mei);
    await leo.refresh();
    await leo.addRow(id, 200, 6);
    await restore(leo, copy);
    await leo.refresh();
    const list = await listed(leo);
    assert.deepEqual(list.map(c => [c.id === id, c.owned]).sort(), [[false, true], [true, false]]);
    assert.deepEqual([await leo.rows(id), await leo.rows(list.find(c => c.owned).id)], [[[100, 5]], [[100, 5], [200, 6]]]);
});

test('an extra account that the backup has keeps its charts under their IDs', async () => {
    const ana = await browser('Ana');
    const bot = await browser('Bot', { device: ana });
    const [hers, bots] = [await chartWith(ana, 'Reading', [[100, 5]]), await chartWith(bot, 'Weather', [[200, 6]])];
    for (const b of [ana, bot]) await b.refresh();
    const copy = await backUp(ana);
    await bot.addRow(bots, 300, 7);
    await restore(ana, copy);
    assert.deepEqual(await accountsHere(ana), [['Ana', true, true], ['Bot', false, false]]);
    assert.deepEqual([(await listed(ana)).map(c => c.id), (await listed(ana, bot.identity)).map(c => c.id)], [[hers], [bots]]);
    assert.deepEqual(await ana.rows(bots), [[200, 6], [300, 7]]);
});

test('a chart that an extra account in the backup has goes on under that one', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const bot = await browser('Bot', { device: ana });
    const ids = [await sharedChart(mei, [leo, bot]), await sharedChart(mei, [leo, bot])];
    const copy = await backUp(ana);
    copy.groups = copy.groups.filter(group => group.id !== ids[1]);
    for (const id of ids) await leo.addRow(id, 200, 6);
    await restore(leo, copy);
    assert.deepEqual(await listed(leo), []);
    assert.deepEqual((await listed(leo, bot.identity)).map(c => [c.id, c.owned, c.acceptingEdits]).sort(), ids.map(id => [id, false, true]).sort());
    for (const id of ids) assert.deepEqual(await leo.rows(id), [[100, 5], [200, 6]]);
});

test('a chart that an account which stays has beside the one that leaves goes on under it', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const copy = await backUp(ana);
    const second = await browser('Ana', { privateKey: ana.privateKey, device: leo });
    const ids = {};
    for (const name of ['Edited', 'Viewed', 'Held by Ana', 'Gone']) ids[name] = await chartWith(mei, name, [[100, 5]]);
    const his = leo.key;
    await mei.shareWith([ids.Edited, ids.Gone], [leo, second]);
    await mei.shareWith(ids.Viewed, [leo]);
    await leo.acceptAll();
    await mei.shareWith(ids.Viewed, [second], 'view');
    await mei.shareWith(ids['Held by Ana'], [second]);
    await second.acceptAll();
    await mei.shareWith(ids['Held by Ana'], [leo]);
    await leo.acceptAll();
    const holders = async () => Object.fromEntries(await Promise.all(Object.entries(ids).map(async ([name, id]) => [name, [(await leo.record(id))?.identityKey, (await leo.record(id))?.alsoOf]])));
    assert.deepEqual(await holders(), { Edited: [his, [ana.key]], Viewed: [his, [ana.key]], 'Held by Ana': [ana.key, [his]], Gone: [his, [ana.key]] });
    await mei.sharing.removeFromChart(ids.Gone, [his], mei.identity);
    await leo.refresh();
    await leo.addRow(ids.Edited, 200, 6);

    await restore(leo, copy);
    const list = await listed(leo);
    const own = list.filter(c => c.owned);
    assert.deepEqual([own.map(c => c.chartName), own.some(c => Object.values(ids).includes(c.id))], [['Gone'], false]);
    assert.deepEqual(list.filter(c => !c.owned).map(c => [c.id, c.acceptingEdits]).sort(), [[ids.Edited, true], [ids.Viewed, false], [ids['Held by Ana'], true]].sort());
    assert.deepEqual([(await holders()).Edited, (await holders()).Viewed], [[ana.key, []], [ana.key, []]]);
    await leo.refresh();
    await mei.refresh();
    assert.deepEqual(await mei.rows(ids.Edited), [[100, 5], [200, 6]]);
    assert.deepEqual((await listed(leo)).map(c => c.chartName).sort(), ['Edited', 'Gone', 'Gone', 'Held by Ana', 'Viewed']);
});

test('a chart that an extra account which stays has here goes on as its own', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const bot = await browser('Bot', { device: ana });
    const copy = await backUp(ana);
    const second = await browser('Bot', { privateKey: bot.privateKey, device: leo });
    const [held, beside] = [await chartWith(mei, 'Held', [[100, 5]]), await chartWith(mei, 'Beside', [[100, 5]])];
    for (const [id, people] of [[held, [second, leo]], [beside, [leo, second]]]) {
        for (const b of people) {
            await mei.shareWith(id, [b]);
            await b.acceptAll();
        }
    }
    const before = await leo.record(held);
    const holders = async id => [(await leo.record(id)).identityKey, (await leo.record(id)).alsoOf];
    assert.deepEqual([await holders(held), await holders(beside)], [[bot.key, [leo.key]], [leo.key, [bot.key]]]);
    await restore(leo, copy);
    assert.deepEqual([await leo.record(held), await holders(beside)], [before, [bot.key, []]]);
    assert.deepEqual([await listed(leo), (await listed(leo, bot.identity)).map(c => c.id).sort()], [[], [held, beside].sort()]);
});

test('of two accounts that stay, the one that may do more goes on with a chart', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const bot = await browser('Bot', { device: ana });
    const copy = await backUp(ana);
    const id = await chartWith(bot, 'Weather', [[100, 5]]);
    await bot.shareWith(id, [leo, ana]);
    await leo.acceptAll();
    for (const [who, name] of [[ana, 'Ana'], [bot, 'Bot']]) await (await browser(name, { privateKey: who.privateKey, device: leo })).acceptAll();
    await leo.db.put('sync', { ...await leo.record(id), identityKey: leo.key, owner: bot.key, alsoOf: [ana.key, bot.key] });
    await restore(leo, copy);
    assert.deepEqual([(await leo.record(id)).identityKey, (await leo.record(id)).alsoOf], [bot.key, [ana.key]]);
    for (const account of [ana, bot]) assert.deepEqual((await listed(leo, account.identity)).map(c => c.id), [id]);
});

test('labels go with the charts, also those on a chart someone else owns', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const copy = await backUp(ana);
    const labels = await leo.load('static/SCC/storage/labelStorage.js');
    const label = (id, text) => labels.changeLabels([id], list => labels.withLabel(list, text), leo.identity);
    const theirs = await chartWith(mei, 'Theirs', [[100, 5]]);
    const meis = await mei.load('static/SCC/storage/labelStorage.js');
    await meis.changeLabels([theirs], () => ['Hers'], mei.identity);
    await mei.shareWith(theirs, [leo]);
    await leo.acceptAll();
    const own = await chartWith(leo, 'Own', [[100, 5]]);
    await label(own, 'Work');
    await label(theirs, 'Mine');
    await restore(leo, copy);
    const list = await listed(leo);
    const shown = await labels.labelsOfCharts(list);
    assert.deepEqual(list.map(c => [c.chartName, shown.get(c.id)]).sort(), [['Own', ['Work']], ['Theirs', ['Mine']]]);
    assert.deepEqual((await labels.exportLabelData()).memberships, []);
});

test('charts from protocol 7 are kept too, whether someone else owns them or not', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const copy = await backUp(ana);
    const own = oldChart(leo, { chartName: 'Own', tags: ['Work'], _createdAt: 5 });
    const theirs = oldChart(mei, { chartName: 'Theirs', shared: true, acceptingEdits: true, collaborators: [{ publicKey: leo.key, displayName: 'Leo' }] });
    for (const chart of [own, theirs]) await leo.db.put('charts', chart);
    await leo.db.put('sync', { id: theirs.id, rev: 3, hv: 2, mode: 'edit', owner: mei.key, identityKey: leo.key, dirty: true, edits: 0 });
    assert.equal((await listed(leo)).length, 2);
    await restore(leo, copy);
    const list = (await listed(leo)).sort((a, b) => (a.chartName < b.chartName ? -1 : 1));
    assert.deepEqual(list.map(c => [c.chartName, c.owned, c.waitsForOwner, c.updatedAt, c.tags]), [['Own', true, false, 9, ['Work']], ['Theirs', true, false, 9, []]]);
    assert.equal(list[0].createdAt, 5);
    for (const { id } of list) {
        await leo.addRow(id, 300, 7);
        assert.deepEqual(await leo.rows(id), [[100, 5], [200, 6], [300, 7]]);
    }
    assert.deepEqual([await leo.chart(own.id), await leo.chart(theirs.id), await leo.record(theirs.id)], [undefined, undefined, undefined]);
    await leo.refresh();
    const laptop = await otherBrowser(ana);
    await laptop.refresh();
    assert.deepEqual(await namesListed(laptop), ['Own', 'Theirs']);
});

test('a chart from protocol 7 that the backup has too is kept apart only when they differ', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const shared = { shared: true, acceptingEdits: true, collaborators: [{ publicKey: leo.key, displayName: 'Leo' }] };
    const [same, other] = [oldChart(ana, { chartName: 'Same', ...shared }), oldChart(ana, { chartName: 'Other', ...shared })];
    for (const chart of [same, other]) await ana.db.put('charts', chart);
    const copy = await backUp(ana);
    await leo.db.put('charts', same);
    await leo.db.put('charts', { ...other, series: { ...other.series, corrects: [6, 9] } });
    await restore(leo, copy);
    const list = await listed(leo);
    assert.deepEqual(list.map(c => c.chartName).sort(), ['Other', 'Other', 'Same']);
    assert.deepEqual([list.some(c => c.id === same.id), await leo.rows(other.id), await leo.rows(list.find(c => c.chartName === 'Other' && c.id !== other.id).id)],
        [true, [[200, 6], [100, 5]], [[200, 6], [100, 9]]]);
});

test('a backup from before groups meets the chart as a group', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    const { nostrPrivateKey } = await (await ana.init.openIdentityDb()).get('identities', ana.identity.userId);
    const old = oldChart(ana, { id, chartName: 'Old', series: { xValues: [100], siloIds: 0, timing: 1, corrects: [9], errors: null } });
    await leo.addRow(id, 200, 6);
    await restore(leo, { backupVersionFormat: 4, identity: { nostrPrivateKey, display_name: 'Ana' }, subIdentities: [], charts: [old] });
    assert.deepEqual((await listed(leo)).map(c => [c.id, c.chartName, c.owned]), [[id, 'Reading', true]]);
    const again = () => restore(leo, { backupVersionFormat: 4, identity: { nostrPrivateKey, display_name: 'Ana' }, subIdentities: [], charts: [old] });
    await again();
    assert.deepEqual((await leo.sync.copiesSetAside(leo.identity)).map(c => c.chart.chartName), ['Old']);
    await leo.refresh();
    await ana.refresh();
    assert.deepEqual(await ana.rows(id), [[100, 5], [200, 6]]);
});

test('the owner hears that an account from before groups has the chart now', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(mei, [leo]);
    await mei.invite(id, [ana]);
    await leo.refresh();
    const { nostrPrivateKey } = await (await ana.init.openIdentityDb()).get('identities', ana.identity.userId);
    const old = oldChart(mei, { id, shared: true, acceptingEdits: true, collaborators: [ana, leo].map(b => ({ publicKey: b.key, displayName: b.name })) });
    await restore(leo, { backupVersionFormat: 4, identity: { nostrPrivateKey, display_name: 'Ana' }, subIdentities: [], charts: [old] });
    assert.deepEqual((await listed(leo)).map(c => [c.id, c.owned, c.waitsForOwner]), [[id, false, false]]);
    await leo.refresh();
    await mei.refresh();
    const { accepted, name } = (await mei.access(id)).members.find(m => m.npub === ana.key);
    assert.deepEqual([accepted, name], [true, 'Ana']);
});

test('unsent changes reach a chart whose people changed meanwhile', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo, mei]);
    const copy = await backUp(ana);
    await leo.addRow(id, 200, 6);
    await ana.sharing.removeFromChart(id, [mei.key], ana.identity);
    await restore(leo, copy);
    await leo.refresh();
    assert.deepEqual([await leo.rows(id), await leo.sync.copiesSetAside(leo.identity)], [[[100, 5], [200, 6]], []]);
    await ana.refresh();
    assert.deepEqual(await ana.rows(id), [[100, 5], [200, 6]]);
});

test('a chart someone was removed from is kept with the changes that were never sent', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const copy = await backUp(mei);
    const [gone, viewed] = [await sharedChart(ana, [leo]), await sharedChart(ana, [leo])];
    for (const id of [gone, viewed]) await leo.addRow(id, 200, 6);
    await ana.sharing.removeFromChart(gone, [leo.key], ana.identity);
    await ana.change(viewed, ana.states.setRole(leo.key, 'view'));
    await leo.sync.refreshAll(leo.identity);
    assert.deepEqual([(await leo.record(gone)).ended, (await leo.record(viewed)).notice], ['removed', { type: 'demoted', unsent: true }]);
    await restore(leo, copy);
    const list = await listed(leo);
    assert.deepEqual(list.map(c => [c.owned, c.ended, c.shared]), [[true, null, false], [true, null, false]]);
    for (const { id } of list) assert.deepEqual(await leo.rows(id), [[100, 5], [200, 6]]);
});

test('a chart that is another one in the backup, or over there, is kept apart from it', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const ids = [await sharedChart(ana, [leo]), await sharedChart(ana, [leo])];
    const copy = await backUp(ana);
    const [other, over] = ids.map(id => copy.groups.find(g => g.id === id));
    other.group = 'f'.repeat(32);
    over.ended = 'deleted';
    for (const id of ids) await leo.addRow(id, 200, 6);
    server.online = false;
    await restore(leo, copy);
    const list = await listed(leo);
    server.online = true;
    assert.deepEqual([list.length, (await leo.record(other.id)).group, (await leo.record(over.id)).ended], [4, other.group, 'deleted']);
    for (const { id } of list) assert.deepEqual(await leo.rows(id), ids.includes(id) ? [[100, 5]] : [[100, 5], [200, 6]]);
});

test('changes that were refused to one account aren\'t sent by the other', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const [gone, viewed, same] = [await sharedChart(ana, [leo]), await sharedChart(ana, [leo]), await sharedChart(ana, [leo])];
    const copy = await backUp(ana);
    for (const id of [gone, viewed]) await leo.addRow(id, 200, 6);
    for (const id of [gone, same]) await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await ana.change(viewed, ana.states.setRole(leo.key, 'view'));
    await leo.sync.refreshAll(leo.identity);
    await restore(leo, copy);
    await leo.refresh();
    const kept = (await listed(leo)).filter(c => ![gone, viewed, same].includes(c.id));
    for (const id of [gone, viewed, same]) assert.deepEqual(await leo.rows(id), [[100, 5]]);
    assert.equal(kept.length, 2);
    for (const { id } of kept) assert.deepEqual(await leo.rows(id), [[100, 5], [200, 6]]);
});

test('charts of an extra account that was deleted before stay away', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const copy = await backUp(ana);
    const bot = await browser('Bot', { device: leo });
    const [bots, old] = [await chartWith(bot, 'Weather', [[200, 6]]), oldChart(bot, { chartName: 'Old weather' })];
    await leo.db.put('charts', old);
    await bot.init.deleteSubIdentity(bot.identity.userId);
    await chartWith(leo, 'Maths', [[100, 5]]);
    await restore(leo, copy);
    assert.deepEqual(await namesListed(leo), ['Maths']);
    assert.deepEqual([(await leo.record(bots)).identityKey, (await leo.chart(old.id)).publicKey], [bot.key, bot.key]);
});

test('accounts that are to stay keep their charts, contacts and teams', async () => {
    const [site, own, mei] = await people('Site', 'Own', 'Mei');
    const copy = await backUp(site);
    const team = await own.teams.createTeam('Third grade', [mei.key], own.identity);
    const id = await chartWith(own, 'Maths', [[100, 5]]);
    await own.shareWith(id, [], 'edit', [team]);
    await own.contacts.addContacts([{ npub: mei.key, name: 'Mei' }], own.identity);
    await browser('Empty', { device: own });
    const accounts = (await (await own.init.openIdentityDb()).getAll('identities')).filter(r => r.displayName === 'Own');
    const { identity } = own;
    await (await backups(own)).restoreFromBackup(structuredClone(copy), { discardExisting: false, keep: accounts });
    assert.deepEqual(await accountsHere(own), [['Own', false, false], ['Site', true, true]]);
    assert.equal(own.init.getActiveIdentity().publicKey, site.key);
    assert.deepEqual((await listed(own, identity)).map(c => [c.id, c.teams.map(t => t.name)]), [[id, ['Third grade']]]);
    assert.deepEqual(await listed(own, own.init.getActiveIdentity()), []);
    assert.deepEqual([...(await own.contacts.contactsOf(identity)).keys()], [mei.key]);
});

test('a chart that an account which is to stay shares with the restored one stays one chart', async () => {
    const [site, own] = await people('Site', 'Own');
    const id = await sharedChart(site, [own]);
    const copy = await backUp(site);
    const { identity } = own;
    await (await backups(own)).restoreFromBackup(structuredClone(copy), { discardExisting: false, keep: [identity] });
    own.identity = own.init.getActiveIdentity();
    await own.refresh();
    await own.sync.refreshAll(identity);
    for (const account of [own.identity, identity]) assert.deepEqual((await listed(own, account)).map(c => [c.id, c.owned]), [[id, account === own.identity]]);
});

test('starting fresh leaves nothing of what was here', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const hers = await chartWith(ana, 'Reading', [[100, 5]]);
    const copy = await backUp(ana);
    await chartWith(leo, 'Maths', [[200, 6]]);
    await leo.refresh();
    await leo.sync.setAside({ chartName: 'Aside' }, 'changed', leo.identity);
    await restore(leo, copy, true);
    assert.deepEqual([await leo.db.getAllKeys('charts'), await leo.db.getAllKeys('sync'), await accountsHere(leo)], [[hers], [hers], [['Ana', true, true]]]);
    assert.deepEqual(await leo.sync.copiesSetAside(leo.identity), []);
});

test('copies the user hasn\'t been asked about yet aren\'t lost', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const copy = await backUp(ana);
    await ana.sync.setAside({ chartName: 'Hers' }, 'changed', ana.identity);
    await leo.sync.setAside({ chartName: 'His' }, 'protocol7', leo.identity);
    for (const b of [ana, leo]) await restore(b, copy);
    const asked = async b => (await b.sync.copiesSetAside(b.identity)).map(c => [c.why, c.chart.chartName]);
    assert.deepEqual([await asked(ana), await asked(leo)], [[['changed', 'Hers']], [['protocol7', 'His']]]);
});

test('a chart that can\'t be given away stays listed, with its account', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const copy = await backUp(ana);
    const [newer, maths] = [await chartWith(leo, 'From a newer app', [[100, 5]]), await chartWith(leo, 'Maths', [[100, 5]])];
    await leo.db.put('charts', { ...await leo.chart(newer), _schemaVersion: 99 });
    const { identity } = leo;
    await restore(leo, copy);
    assert.deepEqual(await accountsHere(leo), [['Ana', true, true], ['Leo', false, false]]);
    assert.deepEqual([await namesListed(leo), (await listed(leo, identity)).map(c => c.id)], [['Maths'], [newer]]);
    assert.equal(await leo.chart(maths), undefined);
});

/** Make the nth write to any of a browser's databases fail, as when its page is closed there. */
function breakOff(b, n) {
    let left = n;
    const databases = [...b.databases.values()];
    for (const db of databases) {
        db.transaction = (names, mode) => {
            if (mode === 'readwrite' && !--left) throw new Error('broken off');
            return Object.getPrototypeOf(db).transaction.call(db, names, mode);
        };
    }
    return () => {
        for (const db of databases) delete db.transaction;
        return left <= 0;
    };
}

test('a restore that breaks off anywhere loses nothing, and can be tried again', async () => {
    const mei = await browser('Mei');
    for (let n = 1, broke = true; broke; n++) {
        const [ana, leo] = await people('Ana', 'Leo');
        const both = await chartWith(ana, 'Both', [[100, 5]]);
        await ana.shareWith(both, [leo]);
        await leo.acceptAll();
        await ana.refresh();
        const copy = await backUp(ana);
        const [first, second] = [await chartWith(leo, 'First', [[200, 6]]), await chartWith(leo, 'Second', [[300, 7]])];
        const theirs = await sharedChart(mei, [leo]);
        const labels = await leo.load('static/SCC/storage/labelStorage.js');
        await labels.changeLabels([first, theirs], () => ['Work'], leo.identity);
        await leo.sync.setAside({ chartName: 'Aside' }, 'changed', leo.identity);
        const mend = breakOff(leo, n);
        await restore(leo, copy).catch((err) => { assert.equal(err.message, 'broken off'); });
        broke = mend();
        const all = await (await leo.init.openIdentityDb()).getAll('identities');
        const names = new Set();
        for (const { userId } of all) for (const name of await namesListed(leo, await leo.init.getIdentityKeyMaterial(userId))) names.add(name);
        assert.deepEqual([...names].sort(), ['Both', 'First', 'Reading', 'Second'], `after write ${n}`);
        await restore(leo, copy);
        const list = await listed(leo);
        const shown = await labels.labelsOfCharts(list);
        assert.deepEqual(list.map(c => [c.chartName, c.id === both, shown.get(c.id)]).sort(),
            [['Both', true, []], ['First', false, ['Work']], ['Reading', false, ['Work']], ['Second', false, []]], `tried again after write ${n}`);
        assert.deepEqual([await accountsHere(leo), (await leo.sync.copiesSetAside(leo.identity)).length, (await leo.db.getAllKeys('sync')).length],
            [[['Ana', true, true]], 1, 4], `left after write ${n}`);
        assert.deepEqual([await leo.chart(second), await leo.record(second)], [undefined, undefined]);
    }
});

test('a backup that can\'t be read leaves the charts that would have been discarded', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    const copy = await backUp(ana);
    const badKey = structuredClone(copy);
    badKey.identity.nostrPrivateKey = 'zz';
    const noReadableChart = { ...copy, charts: [null] };
    for (const backup of [badKey, noReadableChart]) {
        await assert.rejects(restore(ana, backup, true));
        assert.deepEqual(await ana.db.getAllKeys('charts'), [id]);
    }
});

test('an unreadable chart in a backup is skipped and counted, and the others come back', async () => {
    for (const discardExisting of [true, false]) {
        const ana = await browser('Ana');
        const ids = [];
        for (const name of ['A', 'B', 'C', 'D']) ids.push(await ana.newChart(name));
        const copy = await backUp(ana);
        copy.charts[0] = null;
        copy.charts[1].series.xValues = {};
        copy.charts[2]._schemaVersion = 99;
        const kept = copy.charts.slice(2).map(chart => chart.id);
        const laptop = await browser('Laptop');
        const own = await laptop.newChart('Own');
        const result = await (await backups(laptop)).restoreFromBackup(structuredClone(copy), { discardExisting });
        assert.deepEqual(result, { chartsRestored: 2, chartsSkipped: 2 });
        const here = await laptop.db.getAllKeys('charts');
        for (const id of kept) assert.ok(here.includes(id));
        assert.deepEqual([here.length, here.includes(own)], [discardExisting ? 2 : 3, false]);
    }
});

test('an old chart that can\'t be brought up to date comes back as it was', async () => {
    const ana = await browser('Ana');
    const chart = oldChart(ana, { _schemaVersion: 23 });
    chart.series.misc = { corrects: [1, 2] };
    const copy = { ...await backUp(ana), charts: [chart] };
    const laptop = await browser('Laptop');
    await restore(laptop, copy, true);
    assert.equal((await laptop.chart(chart.id))._schemaVersion, 23);
});

test('a chart from before silos comes back with the entries on its first column, and can be restored again', async () => {
    const ana = await browser('Ana');
    ana.syncEnabled = false;
    const noon = (...date) => Math.floor(new Date(...date, 12) / 1000);
    const chart = oldChart(ana, {
        _schemaVersion: 15, startDate: new Date(2020, 0, 5).toISOString(), hasTimestamps: true,
        series: { xValues: [noon(2020, 0, 5), noon(2020, 0, 8)], corrects: [5, 6], errors: [null, null], timing: [1, 1], misc: {} },
        traceStyles: { corrects: { 0: { seriesName: 'Corrects', onXAgg: 'raw' } }, errors: { 0: { seriesName: 'Errors', onXAgg: 'raw' } }, misc: {} },
    });
    const { nostrPrivateKey } = await (await ana.init.openIdentityDb()).get('identities', ana.identity.userId);
    const backup = { backupVersionFormat: 4, identity: { nostrPrivateKey, display_name: 'Ana' }, subIdentities: [], charts: [chart] };
    await ana.openChart();
    const { isOnChart } = await ana.load('static/SCC/util/dates.js');
    for (let i = 0; i < 2; i++) {
        await restore(ana, backup);
        const shown = await ana.storage.chartFromRecord(await ana.chart(chart.id));
        assert.deepEqual(shown.series.xValues.map(x => isOnChart(shown, x, 0)), [true, true]);
        assert.deepEqual(await ana.sync.copiesSetAside(ana.identity), []);
    }
    assert.equal((await ana.chart(chart.id))._protocol7, true);
    ana.syncEnabled = true;
    await ana.refresh();
    assert.ok((await ana.record(chart.id)).group);

    const phone = await otherBrowser(ana);
    await phone.db.put('charts', chart);
    await phone.refresh();
    await phone.refresh();
    assert.deepEqual(await phone.sync.copiesSetAside(phone.identity), []);
});

test('restoring next to what is here keeps the later date and the labels of this device', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    const { changeLabels, exportLabelData } = await leo.load('static/SCC/storage/labelStorage.js');
    const label = (...labels) => changeLabels([id], () => labels, leo.identity);
    const labels = async () => (await exportLabelData()).memberships.map(m => m.tags);
    await label('Old');
    await leo.db.put('charts', { ...await leo.chart(id), lastModified: 1000 });
    const copy = await backUp(leo);
    await label('New', 'Newer');
    await leo.db.put('charts', { ...await leo.chart(id), lastModified: 5000 });
    await restore(leo, copy);
    assert.deepEqual([(await leo.chart(id)).lastModified, await labels()], [5000, [['New', 'Newer']]]);
    await leo.db.put('charts', { ...await leo.chart(id), lastModified: 500 });
    await restore(leo, copy);
    assert.equal((await leo.chart(id)).lastModified, 1000);
    await restore(leo, copy, true);
    assert.deepEqual(await labels(), [['Old']]);
});

test('a restore keeps the extension\'s own settings that the backup lacks', async () => {
    const ana = await browser('Ana');
    const copy = await backUp(ana);
    const own = { agent: { provider: 'ppq', creditId: 'c1' }, agentInstructions: 'Be brief', agentKeptRequests: 3, ppqSetAside: ['c0'] };
    const extension = await browser('Extension');
    for (const [name, value] of Object.entries(own)) await extension.init.setUserPreference(name, value);
    const settings = async () => {
        const preferences = await (await extension.init.openIdentityDb()).get('meta', 'user_preferences');
        return Object.fromEntries(Object.keys(own).map(name => [name, preferences[name]]));
    };
    await restore(extension, copy);
    assert.deepEqual(await settings(), own);
    const theirs = { ...copy, identity: { ...copy.identity, user_preferences: { ...copy.identity.user_preferences, agentInstructions: 'Theirs' } } };
    await restore(extension, theirs);
    assert.deepEqual(await settings(), { ...own, agentInstructions: 'Theirs' });
});

test('a restore does not bring along that a daily backup failed on the other device', async () => {
    const ana = await browser('Ana');
    await ana.init.setUserPreference('lastBackupFailedTimestamp', 1700000000);
    const copy = await backUp(ana);
    const other = await browser('Other');
    const failed = async () => (await (await other.init.openIdentityDb()).get('meta', 'user_preferences')).lastBackupFailedTimestamp;
    await restore(other, copy);
    assert.equal(await failed(), 0);
    await other.init.setUserPreference('lastBackupFailedTimestamp', 1800000000);
    await restore(other, copy);
    assert.equal(await failed(), 1800000000);
});

test('a backup has the assistant\'s keys, and a restore never drops PPQ credit that is here', async () => {
    const ana = await browser('Ana');
    const account = creditId => ({ provider: 'ppq', apiKey: `sk-${creditId}`, creditId });
    const set = async (agent, aside) => {
        await ana.init.setUserPreference('agent', agent);
        await ana.init.setUserPreference('ppqSetAside', aside);
    };
    const restored = async (copy) => {
        await restore(ana, copy);
        const { agent, ppqSetAside } = await (await ana.init.openIdentityDb()).get('meta', 'user_preferences');
        return [agent?.creditId, ppqSetAside?.creditId];
    };
    await set(account('one'), account('two'));
    const copy = await backUp(ana);
    assert.deepEqual([copy.identity.user_preferences.agent, copy.identity.user_preferences.ppqSetAside], [account('one'), account('two')]);
    await set(undefined, undefined);
    assert.deepEqual(await restored(copy), ['one', 'two']);
    await set(account('three'), undefined);
    assert.deepEqual(await restored(copy), ['one', 'three']);
    await set(account('three'), account('four'));
    assert.deepEqual(await restored(copy), ['three', 'four']);
});

test('a backup has public links, published charts and copies set aside, and newer ones here stay', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    await ana.sync.setAside(await ana.chart(id), 'changed', ana.identity);
    const put = (kind, value) => ana.db.put('meta', value, `${kind}:${ana.key}`);
    const get = (b, kind) => b.db.get('meta', `${kind}:${b.key}`);
    await put('publicLinks', { [id]: { id: 'old', changed: 1 } });
    await put('galleryPicks', [['g', id]]);
    await put('invites', { x: { kind: 'chart' } });
    const copy = await backUp(ana);
    const laptop = await browser('Laptop');
    await restore(laptop, copy);
    assert.deepEqual([await get(laptop, 'publicLinks'), await get(laptop, 'galleryPicks'), await get(laptop, 'invites')], [{ [id]: { id: 'old', changed: 1 } }, [['g', id]], undefined]);
    assert.equal((await laptop.sync.copiesSetAside(laptop.identity)).length, 1);
    await put('publicLinks', { [id]: { id: 'new', changed: 2 } });
    await restore(ana, copy);
    assert.equal((await get(ana, 'publicLinks'))[id].id, 'new');
    assert.equal((await ana.sync.copiesSetAside(ana.identity)).length, 1);
});

test('what the extension adds to a backup comes back, and an app without it ignores that', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const got = [];
    (await backups(ana)).addBackupPart('agent', { save: async () => ({ chats: 1 }), restore: async (saved) => { got.push(saved); } });
    const copy = await backUp(ana);
    assert.deepEqual(copy.parts, { agent: { chats: 1 } });
    await restore(ana, copy);
    await restore(leo, copy);
    assert.deepEqual(got, [{ chats: 1 }]);
});

test('a backup has every account, also when two are marked as the main one or none is', async () => {
    const ana = await browser('Ana');
    const db = await ana.init.openIdentityDb();
    const extra = await ana.init.createSubIdentity('Extra', 'Both');
    const names = async () => (await db.getAll('identities')).map(rec => rec.userId).sort();
    const all = await names();
    for (const primary of [true, false]) {
        for (const rec of await db.getAll('identities')) await db.put('identities', { ...rec, primary });
        const copy = await backUp(ana);
        assert.equal(copy.subIdentities.length, 1);
        await restore(ana, copy);
        assert.deepEqual(await names(), all);
        assert.equal((await db.getAll('identities')).filter(rec => rec.primary).length, 1);
    }
    const made = await ana.init.createPrimaryIdentity('Second', 'Both');
    const main = (await db.getAll('identities')).filter(rec => rec.primary).map(rec => rec.userId);
    assert.deepEqual([main, (await names()).length, (await names()).includes(extra.userId)], [[made.userId], 3, true]);
});
