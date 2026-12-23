import { CURRENT_SCHEMA_VERSION } from '../SCC/import/jsonBackwardsCompatibility.js';
import { after, before, test } from 'node:test';
import { Server, Browser, agreedContent, newPrivateKey, assert, oldChart, oldKeyOf, seedProtocol7 } from './testBench.mjs';

let server;
before(() => { server = new Server(); });
after(() => server.stop());

const browser = (name, options = {}) => new Browser(server, name, { privateKey: newPrivateKey(), ...options }).start();
const otherBrowser = b => browser(b.displayName, { privateKey: b.privateKey });
const people = (...names) => Promise.all(names.map(name => browser(name)));
const settle = async (...browsers) => { for (let round = 0; round < 2; round++) for (const b of browsers) await b.refresh(); };
const listed = async b => (await (await b.load('static/Server/client-api.js')).api('/api/charts', { identity: b.identity })).json().then(a => a.charts.map(c => c.uuid));
const sameChart = async (id, ...browsers) => {
    const contents = await Promise.all(browsers.map(b => agreedContent(b, id)));
    for (const content of contents.slice(1)) assert.deepEqual(content, contents[0]);
};

/** What a browser had of the chart when it last ran protocol 7. */
async function holds(b, chart, { mode = 'private', rev = 3, dirty = false, owner } = {}) {
    await b.db.put('charts', { ...chart, shared: mode !== 'private', acceptingEdits: mode === 'edit' });
    await b.db.put('sync', { id: chart.id, rev, hv: 2, mode, owner: owner ?? chart.publicKey, identityKey: b.key, dirty, edits: 0 });
}

test('an owner\'s chart becomes a group, and their other browser takes the group\'s copy', async () => {
    const ana = await browser('Ana');
    const laptop = await otherBrowser(ana);
    const chart = oldChart(ana);
    await seedProtocol7(server, chart, ana);
    await holds(ana, chart);
    await holds(laptop, chart);
    await ana.refresh();
    const now = await ana.chart(chart.id);
    assert.deepEqual([now._protocol7, now._sections, now.collaborators, now.chartKey, now._schemaVersion], [undefined, undefined, undefined, null, CURRENT_SCHEMA_VERSION]);
    assert.equal((await ana.record(chart.id)).kind, 'chart');
    assert.deepEqual(await listed(ana), []);
    await laptop.refresh();
    await sameChart(chart.id, ana, laptop);
    assert.deepEqual(await laptop.sync.copiesSetAside(laptop.identity), []);
    assert.deepEqual(await laptop.rows(chart.id), [[200, 6], [100, 5]].sort((a, b) => a[0] - b[0]));
    await laptop.addRow(chart.id, 300, 7);
    await laptop.flush();
    await ana.refresh();
    await sameChart(chart.id, ana, laptop);
});

test('the owner\'s unsent changes and a newer copy on the server are merged field by field', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const chart = oldChart(ana);
    const newer = { ...chart, series: { ...chart.series, xValues: [200, 100, 300], corrects: [6, 5, 9] }, chartName: 'From Leo', _sections: { series: 40, chartName: 20, notes: 10 }, collaborators: [{ publicKey: leo.key, displayName: 'Leo' }] };
    await seedProtocol7(server, newer, ana, { mode: 'edit', rev: 5, author: leo, members: [leo] });
    await holds(ana, { ...chart, chartName: 'Mine', _sections: { series: 10, chartName: 30, notes: 10 } }, { mode: 'edit', dirty: true });
    await ana.refresh();
    assert.equal((await ana.chart(chart.id)).chartName, 'Mine');
    assert.deepEqual(await ana.rows(chart.id), [[200, 6], [100, 5], [300, 9]]);
});

test('an old chart stays as it was while its group can\'t be read', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const chart = oldChart(ana);
    await seedProtocol7(server, chart, ana, { mode: 'edit', members: [leo] });
    await holds(ana, chart, { mode: 'edit' });
    await ana.refresh();
    await ana.shareWith(chart.id, [leo]);
    const { group } = await ana.record(chart.id);
    await leo.db.put('charts', chart);
    await server.control('sql', { query: `UPDATE group_entries SET sender = '${leo.key}' WHERE group_id = '${group}' RETURNING entry_id` });
    await leo.refresh();
    assert.deepEqual([await leo.record(chart.id), await leo.db.get('charts', chart.id)], [undefined, chart]);
});

test('people on a shared chart keep the access they had, without anyone being asked', async () => {
    const [ana, leo, mei, gone] = await people('Ana', 'Leo', 'Mei', 'Gone');
    const collaborators = [leo, mei, gone].map(b => ({ publicKey: b.key, displayName: b.name }));
    const [chart, viewed, unshared] = [1, 2, 3].map(() => oldChart(ana, { collaborators }));
    await seedProtocol7(server, chart, ana, { mode: 'edit', members: [leo, mei], left: [gone] });
    await seedProtocol7(server, viewed, ana, { mode: 'view', members: [leo, mei], left: [gone] });
    await seedProtocol7(server, unshared, ana);
    for (const b of [ana, leo, mei]) {
        await holds(b, chart, { mode: 'edit' });
        await holds(b, viewed, { mode: 'view' });
    }
    await holds(ana, unshared);
    await leo.refresh();
    assert.equal(leo.pieces.isFromProtocol7(await leo.chart(chart.id)), true);
    await ana.refresh();
    await ana.flush();
    const roles = async id => Object.fromEntries((await ana.access(id)).members.map(m => [m.npub, m.role]));
    assert.deepEqual(await roles(chart.id), { [leo.key]: 'edit', [mei.key]: 'edit' });
    assert.deepEqual(await roles(viewed.id), { [leo.key]: 'view', [mei.key]: 'view' });
    assert.deepEqual(await roles(unshared.id), {});
    assert.equal((await ana.record(chart.id)).confirm, null);
    await leo.refresh();
    await mei.refresh();
    await sameChart(chart.id, ana, leo, mei);
    assert.deepEqual([(await leo.chart(chart.id)).acceptingEdits, (await leo.chart(viewed.id)).acceptingEdits, await leo.sync.invitesOf(leo.identity)], [true, false, []]);
});

test('people still waiting from an earlier build are invited, except where sharing had ended or they were taken off', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const [edited, unclear, removed] = [oldChart(ana), oldChart(ana), oldChart(ana)];
    for (const chart of [edited, unclear, removed]) {
        await seedProtocol7(server, chart, ana);
        await holds(ana, chart);
    }
    await ana.refresh();
    await ana.shareWith(removed.id, [mei]);
    const { changeGroup } = await ana.load('static/Server/groupSync.js');
    const { removeFromGroup } = await ana.load('static/Server/groupState.js');
    const { chartHolder } = await ana.load('static/Server/groupStore.js');
    await changeGroup(chartHolder(removed.id), removeFromGroup([mei.key]), ana.identity);
    const waits = async (chart, people) => ana.db.put('sync', { ...await ana.record(chart.id), confirm: people });
    await waits(edited, [{ npub: leo.key, name: 'Leo', role: 'edit' }]);
    await waits(unclear, [{ npub: leo.key, name: 'Leo', role: 'view' }]);
    await waits(removed, [{ npub: mei.key, name: 'Mei', role: 'edit' }]);
    await ana.refresh();
    const on = async chart => (await ana.access(chart.id)).members.map(m => m.npub);
    assert.deepEqual([await on(edited), await on(unclear), await on(removed)], [[leo.key], [], []]);
    for (const chart of [edited, unclear, removed]) assert.equal((await ana.record(chart.id)).confirm, null);
});

test('a member\'s unsent changes reach a chart that hasn\'t switched, and are set aside from one that has', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const collaborators = [{ publicKey: leo.key, displayName: 'Leo' }];
    const [early, late] = [oldChart(ana, { collaborators }), oldChart(ana, { collaborators })];
    const edited = chart => ({ ...chart, chartName: 'Leo was here', _sections: { ...chart._sections, chartName: 99 } });
    for (const chart of [early, late]) {
        await seedProtocol7(server, chart, ana, { mode: 'edit', members: [leo] });
        await holds(ana, chart, { mode: 'edit' });
    }
    await holds(leo, edited(early), { mode: 'edit', dirty: true });
    await leo.refresh();
    await ana.refresh();
    assert.equal((await ana.chart(early.id)).chartName, 'Leo was here');
    await holds(leo, edited(late), { mode: 'edit', dirty: true });
    await leo.refresh();
    assert.equal((await leo.chart(late.id)).chartName, 'Reading');
    assert.deepEqual((await leo.sync.copiesSetAside(leo.identity)).map(c => [c.why, c.chart.chartName]), [['protocol7', 'Leo was here']]);
});

test('two browsers of the owner switching at once end up in one group', async () => {
    const ana = await browser('Ana');
    const laptop = await otherBrowser(ana);
    const chart = oldChart(ana);
    await seedProtocol7(server, chart, ana);
    await holds(ana, chart);
    await holds(laptop, chart);
    await Promise.all([ana.refresh(), laptop.refresh()]);
    await settle(ana, laptop);
    await sameChart(chart.id, ana, laptop);
    assert.equal((await ana.state(chart.id)).gv, 1);
});

test('a chart deleted on protocol 7 is removed, and its unsent changes are set aside', async () => {
    const ana = await browser('Ana');
    const [kept, plain] = [oldChart(ana), oldChart(ana)];
    for (const chart of [kept, plain]) await seedProtocol7(server, chart, ana, { mode: 'deleted' });
    await holds(ana, kept, { dirty: true });
    await holds(ana, plain);
    await ana.refresh();
    assert.deepEqual([await ana.chart(kept.id), await ana.chart(plain.id)], [undefined, undefined]);
    assert.deepEqual((await ana.sync.copiesSetAside(ana.identity)).map(c => c.chart.id), [kept.id]);
});

test('with the server off charts stay as they are, and move over once it is on', async () => {
    const ana = await browser('Ana');
    ana.syncEnabled = false;
    const [chart, other] = [oldChart(ana), oldChart(ana)];
    await holds(ana, chart, { rev: 0 });
    await holds(ana, other, { rev: 0 });
    await ana.refresh();
    assert.equal((await ana.record(chart.id)).kind, undefined);
    ana.syncEnabled = true;
    await ana.refresh();
    for (const { id } of [chart, other]) assert.equal((await ana.record(id)).kind, 'chart');
});

test('sharing a chart that hasn\'t switched switches it first, with the server\'s newer copy', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const chart = oldChart(ana);
    await seedProtocol7(server, { ...chart, chartName: 'Reading aloud', _sections: { ...chart._sections, chartName: 20 } }, ana, { rev: 4 });
    await holds(ana, chart);
    await ana.shareWith(chart.id, [leo]);
    assert.equal((await ana.chart(chart.id)).chartName, 'Reading aloud');
    await leo.acceptAll();
    assert.equal((await leo.chart(chart.id)).chartName, 'Reading aloud');
    assert.deepEqual(await listed(ana), []);
});

test('an old backup never mixes with the group: what differs is set aside', async () => {
    const ana = await browser('Ana');
    const chart = oldChart(ana);
    await seedProtocol7(server, chart, ana);
    await holds(ana, chart);
    await ana.refresh();
    const laptop = await otherBrowser(ana);
    await laptop.db.put('charts', { ...chart, chartName: 'From the backup' });
    await laptop.refresh();
    assert.equal((await laptop.chart(chart.id)).chartName, 'Reading');
    assert.deepEqual((await laptop.sync.copiesSetAside(laptop.identity)).map(c => c.chart.chartName), ['From the backup']);
});

test('old folders stay as labels, whichever of the owner\'s devices they were on', async () => {
    const ana = await browser('Ana');
    const laptop = await otherBrowser(ana);
    const [chart, changed] = [oldChart(ana), oldChart(ana)];
    await seedProtocol7(server, chart, ana);
    await seedProtocol7(server, { ...changed, chartName: 'Changed since', _sections: { ...changed._sections, chartName: 40 } }, ana, { rev: 5 });
    for (const [b, folder] of [[ana, 'School'], [laptop, 'Evening group']]) {
        for (const { id } of [chart, changed]) await holds(b, { ...chart, ...(id === chart.id ? {} : changed) });
        const labels = await b.load('static/SCC/storage/labelStorage.js');
        await labels.importLabelData({ folders: [{ id: folder, name: folder }], memberships: [chart, changed].map(({ id }) => ({ chartId: id, folderId: folder })) });
        await labels.moveFoldersIntoLabels(b.identity);
        await b.refresh();
    }
    await ana.refresh();
    for (const b of [ana, laptop]) {
        for (const { id } of [chart, changed]) assert.deepEqual((await b.chart(id)).tags, ['School', 'Evening group']);
        assert.equal((await b.chart(changed.id)).chartName, 'Changed since');
        assert.deepEqual(await b.sync.copiesSetAside(b.identity), []);
    }
});

test('what a private chart hid only on this device stays hidden', async () => {
    const ana = await browser('Ana');
    const chart = oldChart(ana);
    await seedProtocol7(server, chart, ana);
    await holds(ana, { ...chart, seriesVisibility: { corrects: { 0: false } }, _sections: { ...chart._sections, seriesVisibility: 20 } });
    await ana.refresh();
    assert.deepEqual((await ana.chart(chart.id)).seriesVisibility, { corrects: { 0: false } });
});

test('entries typed on two devices before the update are both kept: the user is asked about those that were never sent', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const collaborators = [leo, mei].map(b => ({ publicKey: b.key, displayName: b.name }));
    const typed = (chart, x, count, time) => ({ ...chart, series: { ...chart.series, xValues: [200, 100, x], corrects: [6, 5, count] }, _sections: { ...chart._sections, series: time } });
    for (const [local, server7] of [[50, 40], [40, 50]]) {
        const [mine, theirs] = [oldChart(ana, { collaborators }), oldChart(ana, { collaborators })];
        for (const chart of [mine, theirs]) await seedProtocol7(server, typed(chart, 300, 9, server7), ana, { mode: 'edit', rev: 5, author: mei, members: [leo, mei] });
        await holds(ana, typed(mine, 400, 7, local), { mode: 'edit', dirty: true });
        await holds(leo, typed(theirs, 400, 8, local), { mode: 'edit', dirty: true });
        await leo.refresh();
        assert.deepEqual(await leo.rows(theirs.id), [[200, 6], [100, 5], [300, 9]]);
        await ana.refresh();
        for (const chart of [mine, theirs]) assert.deepEqual(await ana.rows(chart.id), [[200, 6], [100, 5], [300, 9]]);
    }
    for (const [b, count] of [[ana, 7], [leo, 8]]) {
        assert.deepEqual((await b.sync.copiesSetAside(b.identity)).map(c => [c.why, c.chart.series.corrects.at(-1)]), [['protocol7', count], ['protocol7', count]]);
    }
});

test('a chart from before the app kept track of sending goes by its date, and nothing typed in it is lost', async () => {
    const ana = await browser('Ana');
    const early = fields => ({ ...oldChart(ana, { chartName: 'Sent', ...fields }), _sections: undefined });
    const [same, newer, both] = [early(), early(), early()];
    const typed = (chart, x, lastModified) => ({ ...chart, lastModified, chartName: `Typed ${x}`, series: { ...chart.series, xValues: [200, 100, x], corrects: [6, 5, x] } });
    for (const chart of [same, newer]) await seedProtocol7(server, chart, ana);
    await seedProtocol7(server, typed(both, 300, 20), ana);
    for (const chart of [same, typed(newer, 400, 20), typed(both, 400, 10)]) await ana.db.put('charts', chart);
    await ana.refresh();
    assert.deepEqual([(await ana.rows(same.id)).length, await ana.rows(newer.id), (await ana.chart(newer.id)).chartName], [2, [[200, 6], [100, 5], [400, 400]], 'Typed 400']);
    assert.deepEqual(await ana.rows(both.id), [[200, 6], [100, 5], [300, 300]]);
    assert.deepEqual((await ana.sync.copiesSetAside(ana.identity)).map(c => c.chart.chartName), ['Typed 400']);
});

test('a chart keeps the date of its last change on the owner\'s other devices, also on a new one', async () => {
    const ana = await browser('Ana');
    const laptop = await otherBrowser(ana);
    const chart = oldChart(ana);
    await seedProtocol7(server, chart, ana);
    for (const b of [ana, laptop]) await holds(b, chart);
    await ana.refresh();
    await laptop.refresh();
    assert.deepEqual([(await ana.chart(chart.id)).lastModified, (await laptop.chart(chart.id)).lastModified], [9, 9]);
    const { group } = await ana.record(chart.id);
    await server.control('sql', { query: `UPDATE group_entries SET created_at = created_at - 86400000 WHERE group_id = '${group}' RETURNING entry_id` });
    const tablet = await otherBrowser(ana);
    await tablet.refresh();
    const age = Date.now() / 1000 - (await tablet.chart(chart.id)).lastModified;
    assert.ok(age > 86000 && age < 87000, `${age}`);
});

test('someone who knows the owner only by the key from before Nostr stays on the chart', async () => {
    const [ana, leo, eve] = await people('Ana', 'Leo', 'Eve');
    const { oldKey, record } = await oldKeyOf(ana);
    const [chart, other] = [oldChart(ana, { collaborators: [{ publicKey: leo.key, displayName: 'Leo' }] }), oldChart(ana)];
    await seedProtocol7(server, chart, ana, { mode: 'edit', members: [leo], migrated: [record] });
    await holds(ana, chart, { mode: 'edit' });
    await holds(leo, { ...chart, publicKey: oldKey }, { mode: 'edit', dirty: true });
    await ana.refresh();
    await leo.refresh();
    await ana.flush();
    await leo.refresh();
    assert.deepEqual([(await leo.record(chart.id)).kind, (await leo.chart(chart.id)).publicKey, await leo.sync.invitesOf(leo.identity)], ['chart', ana.key, []]);
    await leo.addRow(chart.id, 300, 7);
    await leo.flush();
    await ana.refresh();
    await sameChart(chart.id, ana, leo);

    // A record that the old key didn't sign moves nobody.
    const { oldKey: evesOld, record: eves } = await oldKeyOf(eve);
    await seedProtocol7(server, other, ana, { mode: 'edit', members: [leo], migrated: [{ ...eves, nostr_key: ana.key }] });
    await holds(ana, other, { mode: 'edit' });
    await holds(leo, { ...other, publicKey: evesOld }, { mode: 'edit' });
    await ana.protocol7.switchCharts(ana.identity);
    await ana.shareWith(other.id, [leo]);
    await leo.refresh();
    assert.deepEqual((await leo.sync.invitesOf(leo.identity)).map(i => [i.chart, i.conflict]), [[other.id, true]]);
});

test('someone who gets a Nostr key only after the chart moved is invited then', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const { oldKey, record } = await oldKeyOf(leo);
    const [userId, oldUserId] = await Promise.all([leo.key, oldKey].map(key => leo.load('static/Server/crypto.js').then(c => c.sha256(key))));
    const chart = oldChart(ana, { collaborators: [{ publicKey: oldKey, displayName: 'Leo' }] });
    await seedProtocol7(server, chart, ana, { mode: 'edit', members: [leo] });
    for (const query of [`UPDATE identities SET user_id = '${oldUserId}', public_key = '${oldKey}' WHERE user_id = '${userId}' RETURNING 1`,
        `UPDATE chart_access SET user_id = '${oldUserId}' WHERE user_id = '${userId}' RETURNING 1`]) assert.equal((await server.control('sql', { query })).length, 1);
    await holds(ana, chart, { mode: 'edit' });
    await ana.refresh();
    await ana.refresh();
    const waiting = async () => { const { confirm, late } = await ana.record(chart.id); return [confirm, late]; };
    assert.deepEqual(await waiting(), [[], [{ key: oldKey, name: 'Leo', role: 'edit', shared: true }]]);
    const { api } = await leo.load('static/Server/client-api.js');
    assert.equal((await api('/api/identity/migrate', { method: 'POST', body: record })).status, 200);
    await ana.refresh();
    assert.deepEqual(await waiting(), [null, []]);
    await ana.flush();
    await holds(leo, chart, { mode: 'edit' });
    await leo.refresh();
    await sameChart(chart.id, ana, leo);
});

test('keys from before Nostr are followed through their signed migration records', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const { oldKey, record } = await oldKeyOf(leo);
    const chart = oldChart(ana, { collaborators: [{ publicKey: oldKey, displayName: 'Leo' }, { publicKey: 'unknown-old-key', displayName: 'Nobody' }] });
    await seedProtocol7(server, chart, ana, { mode: 'edit', members: [leo], migrated: [record] });
    await holds(ana, chart, { mode: 'edit' });
    await ana.refresh();
    assert.deepEqual((await ana.access(chart.id)).members.map(m => [m.npub, m.role]), [[leo.key, 'edit']]);
});

/** Leo was on the chart under protocol 7 and was taken off after the switch; the server then shows only what it had before. */
async function downgraded(name) {
    const [ana, leo] = await people(`Ana ${name}`, `Leo ${name}`);
    const chart = oldChart(ana, { collaborators: [{ publicKey: leo.key, displayName: 'Leo' }] });
    await seedProtocol7(server, chart, ana, { mode: 'edit', members: [leo] });
    await leo.refresh();
    await server.control('snapshot', { name });
    await ana.refresh();
    await leo.acceptAll();
    await settle(ana, leo);
    await ana.sharing.removeFromChart(chart.id, [leo.key], ana.identity);
    await settle(leo, ana);
    const states = await ana.store.statesToKnow(ana.identity);
    await server.control('restore', { name, epoch: name });
    const phone = await otherBrowser(ana);
    await phone.store.keepKnownStates(ana.key, states);
    return { ana, leo, phone, id: chart.id };
}

test('a new device makes no group from a protocol-7 copy when it was told that there is one', async () => {
    const { ana, leo, phone, id } = await downgraded('downgrade');
    await phone.refresh();
    await phone.refresh();
    const { kind, group, stopped } = await phone.record(id);
    assert.deepEqual([kind, group, stopped], [undefined, undefined, 'behind']);
    await assert.rejects(phone.shareWith(id, [leo]), err => err.stopped === 'behind');
    await phone.sync.createGroups([], phone.identity);
    assert.deepEqual(await server.control('sql', { query: `SELECT 1 FROM groups WHERE chart_uuid = '${id}'` }), []);

    await ana.refresh();
    await phone.refresh();
    assert.deepEqual([(await phone.record(id)).stopped, Object.keys((await phone.state(id)).members)], [null, []]);
    await sameChart(id, ana, phone);
});

test('a protocol-7 copy of a chart that was deleted meanwhile is offered as a copy', async () => {
    const ana = await browser('Ana');
    const laptop = await otherBrowser(ana);
    const chart = oldChart(ana);
    await seedProtocol7(server, chart, ana);
    await holds(laptop, chart);
    await ana.refresh();
    await ana.sharing.removeOrLeaveChart(chart.id, ana.identity);
    await laptop.store.keepKnownStates(ana.key, await ana.store.statesToKnow(ana.identity));
    await laptop.refresh();
    const { ended, notice } = await laptop.record(chart.id);
    assert.deepEqual([ended, notice], ['deleted', { type: 'deleted', unsent: true }]);
    assert.ok(await laptop.chart(chart.id));
});
