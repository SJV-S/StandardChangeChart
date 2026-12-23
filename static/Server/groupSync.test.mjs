import { CURRENT_SCHEMA_VERSION } from '../SCC/import/jsonBackwardsCompatibility.js';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Server, Browser, agreedContent, newPrivateKey, assert } from './testBench.mjs';

let server;
before(() => { server = new Server(); });
after(() => server.stop());

const browser = (name, options = {}) => new Browser(server, name, { privateKey: newPrivateKey(), ...options }).start();
const otherBrowser = b => browser(b.displayName, { privateKey: b.privateKey });
const otherTab = b => browser(b.displayName, { privateKey: b.privateKey, device: b });
const invitesTo = async b => (await b.sync.invitesOf(b.identity)).map(invite => invite.name).sort();
const people = (...names) => Promise.all(names.map(name => browser(name)));
const sameChart = async (id, ...browsers) => {
    const contents = await Promise.all(browsers.map(b => agreedContent(b, id)));
    for (const content of contents.slice(1)) assert.deepEqual(content, contents[0]);
};

/** A chart of `owner` that `members` have accepted. */
async function sharedChart(owner, members, role = 'edit') {
    const id = await owner.newChart('Reading');
    await owner.addRow(id, 100, 5);
    await owner.shareWith(id, members, role);
    for (const member of members) await member.acceptAll();
    await owner.refresh();
    return id;
}

test('a private chart reaches the owner\'s other browser, and edits on both meet', async () => {
    const ana = await browser('Ana');
    const laptop = await otherBrowser(ana);
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    await ana.refresh();
    await laptop.refresh();
    assert.deepEqual(await laptop.rows(id), [[100, 5]]);
    await ana.addRow(id, 200, 6);
    await laptop.addRow(id, 200, 7);
    await laptop.rename(id, 'Reading aloud');
    await ana.flush();
    await laptop.sendAndRefresh();
    await ana.refresh();
    await sameChart(id, ana, laptop);
    assert.equal((await ana.rows(id)).length, 3);
    assert.equal((await ana.chart(id)).chartName, 'Reading aloud');
    assert.deepEqual((await ana.record(id)).unsent, {});
});

test('an edit saved while someone else\'s change is being opened is still sent', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    const { group } = await ana.record(id);
    await leo.rename(id, 'Named by Leo');
    await leo.flush();
    const { subtle } = crypto;
    let edits = 0;
    const decrypt = async (...args) => {
        const opened = await subtle.decrypt(...args);
        if (!edits && new TextDecoder().decode(args[0].additionalData ?? new Uint8Array()).includes(group)) {
            edits++;
            await ana.addRow(id, 200, 6);
        }
        return opened;
    };
    ana.context.crypto = {
        getRandomValues: array => crypto.getRandomValues(array), randomUUID: () => crypto.randomUUID(),
        subtle: new Proxy(subtle, { get: (target, name) => (name === 'decrypt' ? decrypt : target[name].bind(target)) }),
    };
    await ana.refresh();
    await ana.flush();
    await leo.refresh();
    assert.equal(edits, 1);
    assert.equal((await ana.chart(id)).chartName, 'Named by Leo');
    assert.deepEqual(await leo.rows(id), [[100, 5], [200, 6]]);
    await sameChart(id, ana, leo);
});

/** Make the newest entry of a chart's group `hours` older at the server. */
async function ageNewestEntry(b, id, hours) {
    const { group } = await b.record(id);
    await server.control('sql', { query: `UPDATE group_entries SET created_at = created_at - ${hours * 3600_000} WHERE group_id = '${group}'
        AND entry_id = (SELECT MAX(entry_id) FROM group_entries WHERE group_id = '${group}') RETURNING entry_id` });
}

const hoursAgo = async (b, id) => Math.round((Date.now() / 1000 - (await b.chart(id)).lastModified) / 3600);
const setDate = async (b, id, hours) => b.db.put('charts', { ...await b.chart(id), lastModified: Math.floor(Date.now() / 1000) - hours * 3600 });

test('a change that arrives dates the chart by when it was made, so a chart made later stays above it', async () => {
    const ana = await browser('Ana');
    const laptop = await otherBrowser(ana);
    const old = await ana.newChart('Old');
    await ana.refresh();
    await laptop.refresh();
    await setDate(laptop, old, 48);
    await ana.rename(old, 'Old, changed');
    await ana.flush();
    await ageNewestEntry(ana, old, 5);
    const made = await ana.newChart('Made later');
    await ana.refresh();
    await ageNewestEntry(ana, made, 3);
    await laptop.refresh();
    assert.deepEqual([(await laptop.chart(old)).chartName, await hoursAgo(laptop, old), await hoursAgo(laptop, made)], ['Old, changed', 5, 3]);
});

test('a change that arrives never makes a chart older than its own last change here, nor newer than now', async () => {
    const ana = await browser('Ana');
    const laptop = await otherBrowser(ana);
    const id = await ana.newChart('Reading');
    await ana.refresh();
    await laptop.refresh();
    await setDate(laptop, id, 2);
    await ana.addRow(id, 100, 5);
    await ana.flush();
    await ageNewestEntry(ana, id, 5);
    await laptop.refresh();
    assert.deepEqual([await laptop.rows(id), await hoursAgo(laptop, id)], [[[100, 5]], 2]);
    await ana.addRow(id, 200, 6);
    await ana.flush();
    await ageNewestEntry(ana, id, -9);
    await laptop.refresh();
    assert.deepEqual([(await laptop.rows(id)).length, await hoursAgo(laptop, id)], [2, 0]);
});

test('label changes that arrive leave the date of a chart alone, also in a full state', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const laptop = await otherBrowser(ana);
    const id = await sharedChart(ana, [leo], 'edit');
    await laptop.refresh();
    await setDate(laptop, id, 48);
    const label = tags => ana.store.writeOwn(ana.store.chartHolder(id), () => new Map([['["tags"]', JSON.stringify(tags)]]));
    await label(['media']);
    await ana.flush();
    await laptop.refresh();
    assert.deepEqual([(await laptop.chart(id)).tags, await hoursAgo(laptop, id)], [['media'], 48]);
    await label(['media', 'sport']);
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await ana.flush();
    await laptop.refresh();
    assert.deepEqual([(await laptop.chart(id)).tags, await hoursAgo(laptop, id)], [['media', 'sport'], 48]);
});

test('someone else losing access leaves the date of a chart whose content stays the same', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo, mei], 'view');
    await leo.refresh();
    await setDate(leo, id, 7);
    await ana.sharing.removeFromChart(id, [mei.key], ana.identity);
    await leo.refresh();
    assert.equal(await hoursAgo(leo, id), 7);
});

test('with sync off nothing is sent, and turning it on carries on in the same group', async () => {
    const ana = await browser('Ana');
    ana.syncEnabled = false;
    const id = await ana.newChart();
    await ana.refresh();
    assert.equal((await ana.record(id)).group, null);
    ana.syncEnabled = true;
    await ana.refresh();
    const { group } = await ana.record(id);
    ana.syncEnabled = false;
    await ana.addRow(id, 1, 1);
    await ana.sendAndRefresh();
    const laptop = await otherBrowser(ana);
    await laptop.refresh();
    assert.deepEqual(await laptop.rows(id), []);
    ana.syncEnabled = true;
    await ana.sendAndRefresh();
    await laptop.refresh();
    assert.deepEqual(await laptop.rows(id), [[1, 1]]);
    assert.equal((await laptop.record(id)).group, group);
});

test('with the server off nothing at all is requested, also not for shared charts, contacts and galleries', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await ana.newChart();
    await ana.shareWith(id, [leo], 'edit');
    await leo.acceptAll();
    const client = await ana.load('static/Server/syncClient.js');
    const galleries = await ana.load('static/Server/galleries.js');
    const { api, ServerOff } = await ana.load('static/Server/client-api.js');
    ana.syncEnabled = false;
    await ana.addRow(id, 1, 1);
    const { requests } = ana.server;
    const before = requests.length;
    await ana.sync.flush(ana.identity);
    await client.refreshAll(ana.identity);
    await galleries.sendChangedCopies(ana.identity);
    await galleries.knownGalleries(ana.identity);
    await ana.sync.renameIdentity(ana.identity, 'Anna');
    await assert.rejects(api('/api/health'), ServerOff);
    await assert.rejects(ana.sharing.removeFromChart(id, [leo.key], ana.identity));
    assert.equal(requests.length, before);
    ana.syncEnabled = true;
    await ana.sendAndRefresh();
    await leo.refresh();
    assert.deepEqual(await leo.rows(id), [[1, 1]]);
});

test('an invited contact sees who invites them to what, and joins by accepting', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    await ana.shareWith(id, [leo]);
    await leo.refresh();
    assert.equal(await leo.chart(id), undefined);
    const [invite] = await leo.sync.invitesOf(leo.identity);
    assert.deepEqual([invite.name, invite.byName, invite.by, invite.role], ['Reading', 'Ana', ana.key, 'edit']);
    assert.equal((await ana.access(id)).members[0].accepted, false);
    await leo.acceptAll();
    assert.deepEqual(await leo.sync.invitesOf(leo.identity), []);
    assert.deepEqual([...(await leo.contacts.contactsOf(leo.identity)).values()].map(c => c.name), ['Ana']);
    await ana.refresh();
    const [member] = (await ana.access(id)).members;
    assert.deepEqual([member.name, member.role, member.accepted], ['Leo', 'edit', true]);
    const { shared, acceptingEdits, publicKey, chartKey } = await leo.chart(id);
    assert.deepEqual([shared, acceptingEdits, publicKey, chartKey], [true, true, ana.key, null]);
    await leo.addRow(id, 200, 8);
    await ana.addRow(id, 300, 9);
    await leo.flush();
    await ana.sendAndRefresh();
    await leo.refresh();
    await sameChart(id, ana, leo);
    assert.deepEqual(await ana.rows(id), [[100, 5], [200, 8], [300, 9]]);
    assert.equal((await leo.chart(id)).memberNames[leo.key], 'Leo');
});

test('invites read in two tabs at once are kept, and gone once accepted in either', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const tab = await otherTab(leo);
    const share = async (names) => {
        const ids = await Promise.all(names.map(name => ana.newChart(name)));
        for (const id of ids) await ana.shareWith(id, [leo]);
        return ids;
    };
    const first = await share(['One', 'Two', 'Three']);
    await Promise.all([leo.refresh(), tab.refresh()]);
    assert.deepEqual(await invitesTo(leo), ['One', 'Three', 'Two']);
    await leo.refresh();
    assert.deepEqual(await invitesTo(leo), ['One', 'Three', 'Two']);
    const second = await share(['Four', 'Five']);
    await Promise.all([leo.acceptAll(), tab.refresh()]);
    await leo.acceptAll();
    await tab.refresh();
    assert.deepEqual(await invitesTo(leo), []);
    for (const id of [...first, ...second]) assert.ok(await leo.chart(id));
});

test('an invite answered on one device is answered on the others', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const tablet = await otherBrowser(leo);
    const [kept, declined] = [await ana.newChart('Kept'), await ana.newChart('Declined')];
    for (const id of [kept, declined]) await ana.shareWith(id, [leo]);
    for (const b of [leo, tablet]) {
        await b.refresh();
        assert.deepEqual(await invitesTo(b), ['Declined', 'Kept']);
    }
    const invites = new Map((await leo.sync.invitesOf(leo.identity)).map(invite => [invite.name, invite]));
    await leo.sync.acceptInvites([invites.get('Kept').group], leo.identity);
    const { group, gv } = invites.get('Declined');
    const leave = await leo.formats.signValue(leo.formats.CONTEXTS.leave, { group, npub: leo.key, gv }, leo.identity);
    await leo.network.pushItems([{ type: 'leave', leave }], leo.identity);
    await tablet.refresh();
    assert.deepEqual([await invitesTo(tablet), !!await tablet.chart(kept), !!await tablet.chart(declined)], [[], true, false]);
});

test('another browser of someone who accepted opens the chart without asking', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    const tablet = await otherBrowser(leo);
    await tablet.refresh();
    assert.deepEqual(await tablet.rows(id), [[100, 5]]);
    assert.deepEqual(await tablet.sync.invitesOf(tablet.identity), []);
});

test('a viewer gets changes but cannot send any', async () => {
    const [ana, mei] = await people('Ana', 'Mei');
    const id = await sharedChart(ana, [mei], 'view');
    assert.equal((await mei.chart(id)).acceptingEdits, false);
    await mei.addRow(id, 900, 9);
    await mei.flush();
    await ana.addRow(id, 200, 2);
    await ana.sendAndRefresh();
    assert.deepEqual(await ana.rows(id), [[100, 5], [200, 2]]);
});

test('someone removed keeps a copy that no longer changes, and nothing of theirs is undone', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo, mei]);
    await leo.addRow(id, 200, 6);
    await leo.flush();
    await ana.refresh();
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await ana.addRow(id, 300, 7);
    await ana.flush();
    await leo.refresh();
    await mei.refresh();
    await sameChart(id, ana, mei);
    assert.deepEqual(await ana.rows(id), [[100, 5], [200, 6], [300, 7]]);
    assert.deepEqual(await leo.rows(id), [[100, 5], [200, 6]]);
    const { ended, notice } = await leo.record(id);
    assert.deepEqual([ended, notice], ['removed', { type: 'removed', unsent: false }]);
    assert.equal((await leo.chart(id)).acceptingEdits, false);
    await leo.refresh();
    assert.deepEqual(await leo.rows(id), [[100, 5], [200, 6]]);
});

test('an edit still unsent at a removal is refused and stays with the one who made it', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await leo.addRow(id, 200, 6);
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await leo.flush();
    assert.deepEqual((await leo.record(id)).notice, { type: 'removed', unsent: true });
    assert.deepEqual(await leo.rows(id), [[100, 5], [200, 6]]);
    await ana.refresh();
    assert.deepEqual(await ana.rows(id), [[100, 5]]);
});

test('being invited again brings the group\'s copy and offers the kept one', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await leo.addRow(id, 200, 6);
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await leo.refresh();
    await ana.addRow(id, 300, 7);
    await ana.flush();
    await ana.shareWith(id, [leo], 'view');
    await leo.refresh();
    assert.deepEqual(await leo.rows(id), [[100, 5], [200, 6]]);
    await leo.acceptAll();
    assert.deepEqual(await leo.rows(id), [[100, 5], [300, 7]]);
    const [copy] = await leo.sync.copiesSetAside(leo.identity);
    assert.deepEqual([copy.why, copy.chart.series.xValues], ['again', [100, 200]]);
    const record = await leo.record(id);
    assert.deepEqual([record.ended ?? null, record.notice, record.unsent], [null, null, {}]);
    assert.equal((await ana.state(id)).gone.length, 0);
});

test('someone invited back to edit gets the group\'s copy too, and the one they kept stays out of it', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await leo.addRow(id, 200, 6);
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await leo.refresh();
    await ana.addRow(id, 300, 7);
    await ana.shareWith(id, [leo], 'edit');
    await leo.acceptAll();
    assert.deepEqual([await leo.rows(id), (await leo.record(id)).unsent], [[[100, 5], [300, 7]], {}]);
    assert.deepEqual((await leo.sync.copiesSetAside(leo.identity)).map(copy => [copy.why, copy.chart.series.xValues]), [['again', [100, 200]]]);
});

test('a chart the server sends in several parts is judged by all of them', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await ana.newChart();
    await ana.refresh();
    const rows = [1, 2, 3, 4, 5].map(i => [i * 100, i]);
    for (const [x, y] of rows) {
        await ana.addRow(id, x, y);
        await ana.flush();
    }
    await ana.shareWith(id, [leo]);
    await server.control('config', { key: 'MAX_ANSWER_BYTES', value: 1 });
    try {
        await leo.refresh();
        assert.deepEqual((await leo.sync.invitesOf(leo.identity)).map(invite => invite.name), ['Reading']);
        await leo.acceptAll();
        assert.deepEqual(await leo.rows(id), rows);
        const tablet = await otherBrowser(leo);
        await tablet.refresh();
        assert.deepEqual(await tablet.rows(id), rows);
        await leo.addRow(id, 900, 9);
        await server.control('sql', { query: 'UPDATE server_meta SET value = \'restored\' WHERE key = \'epoch\' RETURNING key' });
        await leo.refresh();
        await leo.flush();
        await ana.refresh();
        assert.deepEqual(await ana.rows(id), [...rows, [900, 9]]);
    } finally {
        await server.control('config', { key: 'MAX_ANSWER_BYTES', value: 8 * 1024 * 1024 });
    }
});

test('someone made a viewer is told about edits that were not kept', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await ana.sharing.changeRole(id, leo.key, 'view', ana.identity);
    await leo.addRow(id, 200, 6);
    await leo.flush();
    const record = await leo.record(id);
    assert.deepEqual(record.notice, { type: 'demoted', unsent: true });
    assert.equal(Object.keys(record.unsent).length, 1);
    assert.equal((await leo.chart(id)).acceptingEdits, false);
    await ana.sharing.changeRole(id, leo.key, 'edit', ana.identity);
    await leo.refresh();
    await leo.flush();
    await ana.refresh();
    assert.deepEqual(await ana.rows(id), [[100, 5], [200, 6]]);
});

test('leaving drops the chart on every browser of the one who left, and changes the key', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    const tablet = await otherBrowser(leo);
    await tablet.refresh();
    const keyBefore = (await ana.state(id)).key.id;
    await leo.sharing.removeOrLeaveChart(id, leo.identity);
    assert.equal(await leo.chart(id), undefined);
    await tablet.refresh();
    assert.equal(await tablet.chart(id), undefined);
    await leo.refresh();
    assert.equal(await leo.chart(id), undefined);
    assert.deepEqual(await leo.sync.invitesOf(leo.identity), []);
    await ana.refresh();
    const state = await ana.state(id);
    assert.deepEqual([state.members, state.gone], [{}, [leo.key]]);
    assert.notEqual(state.key.id, keyBefore);
});

test('deleting removes the chart for everyone, also when the owner was offline', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo, mei]);
    await mei.addRow(id, 500, 1);
    ana.offline = true;
    await ana.sharing.removeOrLeaveChart(id, ana.identity);
    assert.equal(await ana.chart(id), undefined);
    await leo.refresh();
    assert.ok(await leo.chart(id));
    ana.offline = false;
    await ana.refresh();
    assert.equal(await ana.chart(id), undefined);
    assert.equal((await ana.record(id)).ended, 'deleted');
    await leo.refresh();
    assert.equal(await leo.chart(id), undefined);
    await mei.refresh();
    assert.ok(await mei.chart(id));
    assert.deepEqual((await mei.record(id)).notice, { type: 'deleted', unsent: true });
});

test('a link asks the owner, who lets people in with the role of the link', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await ana.newChart('Reading');
    const link = await ana.sharing.chartLink(id, 'view', ana.identity);
    assert.equal((await ana.sharing.chartLink(id, 'view', ana.identity)).url, link.url);
    assert.equal(await leo.follow(link, 'Leo B.'), 'ok');
    assert.equal(await mei.follow(link), 'ok');
    await leo.refresh();
    assert.equal(Object.keys(await leo.sync.waitingOf(leo.identity)).length, 1);
    await ana.refresh();
    const { requests } = await ana.access(id);
    assert.deepEqual(requests.map(r => [r.name, r.role, r.contact, r.wasHere]).sort(), [['Leo B.', 'view', null, false], ['Mei', 'view', null, false]]);
    const holder = ana.store.chartHolder(id);
    await ana.sharing.refuseRequest(holder, mei.key, ana.identity);
    await ana.sharing.approveRequests(holder, [leo.key], ana.identity);
    await leo.refresh();
    await mei.refresh();
    assert.equal((await leo.chart(id)).chartName, 'Reading');
    assert.deepEqual(await leo.sync.waitingOf(leo.identity), {});
    assert.deepEqual(Object.values(await mei.sync.waitingOf(mei.identity)).map(w => w.refused), [true]);
    assert.equal(await mei.chart(id), undefined);
    await ana.refresh();
    const access = await ana.access(id);
    // The accept carries the account's own name, which is newer than the one typed when asking.
    assert.deepEqual(access.members.map(m => [m.name, m.role, m.accepted]), [['Leo', 'view', true]]);
    assert.equal(access.members[0].via, access.links[0].id);
    assert.equal(await leo.follow(link), 'member');
    await ana.sharing.deleteChartLink(id, access.links[0].id, ana.identity);
    assert.equal(await mei.follow(link), 'link');
});

test('stopping sharing gives everyone a copy and keeps the chart for the owner', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    await ana.sharing.chartLink(id, 'edit', ana.identity);
    await ana.sharing.stopSharingChart(id, ana.identity);
    await ana.addRow(id, 200, 2);
    await ana.flush();
    await leo.refresh();
    assert.equal((await leo.record(id)).ended, 'removed');
    assert.deepEqual(await leo.rows(id), [[100, 5]]);
    const state = await ana.state(id);
    assert.deepEqual([state.members, state.links, (await ana.chart(id)).shared], [{}, {}, false]);
});

test('moving a chart to another account leaves members a copy of the old one', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const work = await browser('Ana at work');
    const id = await sharedChart(ana, [leo]);
    const made = [];
    const newId = await ana.sharing.moveChart(id, work.identity, ana.identity, async (chart, target) => { made.push([chart, target]); return 'new-id'; });
    assert.equal(newId, 'new-id');
    assert.deepEqual([made[0][0].chartName, made[0][1].publicKey], ['Reading', work.key]);
    assert.equal(await ana.chart(id), undefined);
    await leo.refresh();
    assert.deepEqual(await leo.rows(id), [[100, 5]]);
    assert.equal((await leo.record(id)).ended, 'removed');
});

test('a chart that couldn\'t be copied to the other account stays where it is', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const work = await browser('Ana at work');
    const [shared, alone] = [await sharedChart(ana, [leo]), await ana.newChart('Alone')];
    for (const id of [shared, alone]) {
        await assert.rejects(ana.sharing.moveChart(id, work.identity, ana.identity, async () => null));
        assert.ok(await ana.chart(id));
    }
    await leo.refresh();
    assert.deepEqual([(await leo.record(shared)).ended, Object.keys((await ana.state(shared)).members)], [undefined, [leo.key]]);
});

test('sharing again never lowers a role', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const first = await sharedChart(ana, [leo], 'edit');
    const second = await ana.newChart('Maths');
    await ana.shareWith(second, [leo], 'view');
    const already = await ana.shareWith([first, second], [leo, mei], 'view');
    assert.deepEqual([...already], [[leo.key, 2]]);
    assert.equal((await ana.state(first)).members[leo.key].role, 'edit');
    await ana.shareWith([first, second], [leo], 'edit');
    assert.equal((await ana.state(second)).members[leo.key].role, 'edit');
    assert.equal((await ana.state(second)).members[mei.key].role, 'view');
});

test('two browsers of the owner changing the group at once both get their change in', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const laptop = await otherBrowser(ana);
    const id = await ana.newChart();
    await ana.refresh();
    await laptop.refresh();
    await Promise.all([ana.shareWith(id, [leo]), laptop.shareWith(id, [mei])]);
    await Promise.all([ana.refresh(), laptop.refresh()]);
    assert.deepEqual(Object.keys((await ana.state(id)).members).sort(), [leo.key, mei.key].sort());
    assert.equal((await ana.record(id)).state.text, (await laptop.record(id)).state.text);
    await leo.acceptAll();
    await mei.acceptAll();
    await sameChart(id, leo, mei);
});

test('a change the other browser already undid is not built again', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    const laptop = await otherBrowser(ana);
    await laptop.refresh();
    await laptop.sharing.removeFromChart(id, [leo.key], laptop.identity);
    await assert.rejects(ana.sharing.changeRole(id, leo.key, 'view', ana.identity), /changed meanwhile/);
    assert.equal((await ana.state(id)).members[leo.key], undefined);
    assert.equal(await ana.sharing.removeFromChart(id, [leo.key], ana.identity), false);
});

test('two browsers making the same group at once end up in one', async () => {
    const ana = await browser('Ana');
    const laptop = await otherBrowser(ana);
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 1, 1);
    for (const store of ['charts', 'sync']) await laptop.db.put(store, await ana.db.get(store, id));
    await laptop.addRow(id, 2, 2);
    await Promise.all([ana.refresh(), laptop.refresh()]);
    await ana.sendAndRefresh();
    await laptop.sendAndRefresh();
    await ana.refresh();
    await sameChart(id, ana, laptop);
    assert.deepEqual(await ana.rows(id), [[1, 1], [2, 2]]);
    assert.equal((await ana.state(id)).gv, 1);
});

test('contacts follow the identity to its other browsers', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const laptop = await otherBrowser(ana);
    await ana.contacts.addContacts([{ npub: leo.key, name: '', label: 'Leo from work' }], ana.identity);
    await laptop.contacts.addContacts([{ npub: mei.key, name: 'Mei' }, { npub: ana.key, name: 'me' }, { npub: 'nonsense', name: 'x' }], laptop.identity);
    await ana.refresh();
    await laptop.refresh();
    await laptop.flush();
    await ana.refresh();
    const names = async b => [...(await b.contacts.contactsOf(b.identity)).values()].map(b.contacts.shownName);
    assert.deepEqual(await names(ana), ['Leo from work', 'Mei']);
    assert.deepEqual(await names(laptop), ['Leo from work', 'Mei']);
    await ana.contacts.deleteContact(mei.key, ana.identity);
    await ana.contacts.labelContact(leo.key, '', ana.identity);
    await ana.flush();
    await laptop.refresh();
    assert.deepEqual(await names(laptop), [`${leo.key.slice(0, 6)}…${leo.key.slice(-4)}`]);
    const id = await sharedChart(leo, [ana]);
    assert.ok(id);
    assert.deepEqual(await names(ana), ['Leo']);
});

test('a new private chart gets its group with the first changes sent', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart();
    await ana.addRow(id, 100, 5);
    await ana.flush();
    assert.ok((await ana.record(id)).group);
    const laptop = await otherBrowser(ana);
    await laptop.refresh();
    assert.deepEqual(await laptop.rows(id), [[100, 5]]);
});

test('a chart two accounts of one device are invited to belongs to the first, and passes to the other when that one leaves', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const bot = await browser('Bot', { device: leo });
    const id = await ana.newChart();
    await ana.addRow(id, 100, 5);
    await ana.shareWith(id, [leo, bot]);
    await leo.acceptAll();
    await bot.refresh();
    assert.equal((await bot.sync.invitesOf(bot.identity)).length, 1);
    await bot.acceptAll();
    assert.deepEqual([(await leo.record(id)).identityKey, (await leo.record(id)).alsoOf], [leo.key, [bot.key]]);
    assert.deepEqual(await bot.sync.invitesOf(bot.identity), []);
    await ana.refresh();
    assert.deepEqual((await ana.access(id)).members.map(m => [m.name, m.accepted]).sort(), [['Bot', true], ['Leo', true]]);

    await ana.addRow(id, 200, 6);
    await ana.flush();
    await bot.refresh();
    assert.equal((await bot.rows(id)).length, 2);

    await leo.sharing.removeOrLeaveChart(id, leo.identity);
    assert.equal(await leo.chart(id), undefined);
    await bot.refresh();
    assert.equal((await bot.record(id)).identityKey, bot.key);
    assert.equal((await bot.rows(id)).length, 2);
    await ana.refresh();
    assert.deepEqual((await ana.access(id)).members.map(m => m.name), ['Bot']);
});

test('an account that leaves a chart another account holds takes nothing from that one', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const bot = await browser('Bot', { device: leo });
    const id = await sharedChart(ana, [leo, bot]);
    await bot.sharing.removeOrLeaveChart(id, bot.identity);
    assert.deepEqual((await leo.record(id)).alsoOf, []);
    await ana.refresh();
    await leo.refresh();
    await bot.refresh();
    assert.deepEqual([(await leo.record(id)).identityKey, (await leo.record(id)).alsoOf, (await leo.rows(id)).length], [leo.key, [], 1]);
    assert.deepEqual((await ana.access(id)).members.map(m => m.name), ['Leo']);
});

test('the owner\'s account holds a chart it shares with another account on the same device', async () => {
    const ana = await browser('Ana');
    const bot = await browser('Bot');
    const id = await sharedChart(ana, [bot]);
    await bot.addRow(id, 200, 6);
    const owner = await browser('Ana', { privateKey: ana.privateKey, device: bot });
    await owner.refresh();
    assert.deepEqual([(await owner.record(id)).identityKey, (await owner.rows(id)).length], [ana.key, 2]);
    await owner.flush();
    await bot.refresh();
    assert.deepEqual([(await bot.record(id)).identityKey, (await bot.record(id)).alsoOf], [ana.key, [bot.key]]);
    await ana.refresh();
    assert.equal((await ana.rows(id)).length, 2);
});

test('of two accounts, the one that may edit holds the chart', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const bot = await browser('Bot', { device: leo });
    const id = await sharedChart(ana, [leo], 'view');
    await ana.shareWith(id, [bot], 'edit');
    await bot.acceptAll();
    assert.deepEqual([(await bot.record(id)).identityKey, (await bot.chart(id)).acceptingEdits], [bot.key, true]);
    assert.deepEqual((await leo.record(id)).alsoOf, [leo.key]);
    await leo.refresh();
    assert.deepEqual([(await leo.record(id)).identityKey, (await leo.record(id)).alsoOf], [bot.key, [leo.key]]);
});

test('a chart restored without its group, and deleted meanwhile, is offered as a copy', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart();
    await ana.addRow(id, 100, 5);
    const restored = await ana.chart(id);
    await ana.refresh();
    await ana.sharing.removeOrLeaveChart(id, ana.identity);
    await ana.db.put('charts', restored);
    await ana.db.put('sync', ana.store.newRecord({ id, identityKey: ana.key }));
    await ana.refresh();
    const { ended, notice } = await ana.record(id);
    assert.deepEqual([ended, notice], ['deleted', { type: 'deleted', unsent: true }]);
    assert.deepEqual(await ana.rows(id), [[100, 5]]);
});

test('after many entries the owner posts a full state, and a new browser needs little more', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    for (let i = 0; i < 70; i++) await Promise.all([0, 1, 2].map(n => leo.addRow(id, 1000 + i * 3 + n, n)).concat(leo.flush()));
    await leo.flush();
    const before = (await leo.record(id)).position;
    for (let i = 0; before + i <= 206; i++) { await leo.rename(id, `name ${i}`); await leo.flush(); }
    await ana.refresh();
    const { full, position } = await ana.record(id);
    assert.ok(full.covers > 200, `covers ${full.covers} of ${position}`);
    const [[kept]] = await server.control('sql', { query: `SELECT COUNT(*) FROM group_entries WHERE kind = 'pieces' AND group_id = '${(await ana.record(id)).group}'` });
    assert.ok(kept <= 3, `${kept} pieces entries kept`);
    const tablet = await otherBrowser(leo);
    await tablet.refresh();
    await leo.refresh();
    await ana.refresh();
    await sameChart(id, ana, leo, tablet);
});

const sql = query => server.control('sql', { query });
/** Text that gzip can't make smaller. */
const noise = () => randomBytes(135_000).toString('base64');

test('a removal starts everyone afresh from the owner\'s chart, and what they haven\'t sent yet stays', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo, mei]);
    await leo.addRow(id, 200, 6);
    await leo.flush();
    await mei.addRow(id, 300, 7);
    const { group } = await ana.record(id);
    const before = await ana.state(id);
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    const now = await ana.state(id);
    assert.deepEqual([now.key.n, !!now.full, now.full === before.full], [before.key.n + 1, true, false]);
    assert.deepEqual(await sql(`SELECT count(*) FROM group_entries WHERE group_id = '${group}' AND kind = 'pieces'`), [[0]]);
    await mei.refresh();
    await ana.refresh();
    for (const b of [ana, mei]) assert.deepEqual([await b.rows(id), (await b.record(id)).unsent, (await b.record(id)).stopped], [[[100, 5], [200, 6], [300, 7]], {}, null]);
    await sameChart(id, ana, mei);
    assert.deepEqual(await mei.sync.copiesSetAside(mei.identity), []);
});

test('what only one member\'s copy holds is set aside when someone loses access', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo, mei]);
    const chart = await mei.chart(id);
    await mei.db.put('charts', { ...chart, chartName: 'Only here', _v: { ...chart._v, '["chartName"]': [Date.now(), 'zzzzzzzz'] } });
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await mei.refresh();
    assert.equal((await mei.chart(id)).chartName, 'Reading');
    const copies = await mei.sync.copiesSetAside(mei.identity);
    assert.deepEqual(copies.map(({ why, chart: copy }) => [why, copy.chartName]), [['changed', 'Only here']]);
    assert.deepEqual(mei.events.at(-1), ['sync:chart_updated', { chartId: id, replaced: true }]);
});

test('someone can be taken off while others go on writing', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo, mei]);
    const honest = server.fetch;
    let interruptions = 3;
    server.fetch = async (b, url, options) => {
        if (b === ana && url.endsWith('/push') && interruptions-- > 0) {
            const { record } = await mei.store.writeOwn(mei.store.chartHolder(id), () => new Map([['["chartName"]', JSON.stringify(`Name ${interruptions}`)]]));
            const [{ item }] = await mei.write.piecesEntries(record, new Map(Object.entries(record.unsent)), { identity: mei.identity, schema: CURRENT_SCHEMA_VERSION });
            await mei.network.pushItems([item], mei.identity);
        }
        return honest.call(server, b, url, options);
    };
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    assert.deepEqual([(await ana.state(id)).gone, !!(await ana.state(id)).full], [[leo.key], true]);
    await mei.refresh();
    assert.equal((await mei.chart(id)).chartName, 'Name 0');
    interruptions = 99;
    await ana.sharing.changeRole(id, mei.key, 'view', ana.identity);
    server.fetch = honest;
    assert.deepEqual([(await ana.state(id)).members[mei.key].role, (await ana.state(id)).full], ['view', undefined]);
    await ana.refresh();
    assert.ok((await ana.state(id)).full);
    await mei.refresh();
    await sameChart(id, ana, mei);
});

test('an invite that can\'t be read is looked at once, not at every refresh', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await ana.newChart('Reading');
    await ana.shareWith(id, [leo]);
    const { group } = await ana.record(id);
    await sql(`UPDATE group_entries SET keys = NULL WHERE group_id = '${group}' RETURNING 1`);
    const fetches = () => server.requests.filter(r => r.browser === 'Leo' && r.path === '/api/groups/fetch' && r.body.groups[group]).length;
    await leo.refresh();
    const before = fetches();
    await leo.refresh();
    assert.deepEqual([fetches(), await leo.sync.invitesOf(leo.identity)], [before, []]);
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await ana.shareWith(id, [leo]);
    await leo.refresh();
    assert.equal((await leo.sync.invitesOf(leo.identity)).length, 1);
});

test('what others wouldn\'t take stays on this device and costs them nothing else', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    const odd = JSON.parse(`${'['.repeat(40)}${']'.repeat(40)}`);
    await ana.edit(id, (chart) => { Object.assign(chart, { odd, long: 'x'.repeat(300_000) }); });
    await ana.shareWith(id, [leo]);
    await leo.acceptAll();
    await ana.edit(id, (chart) => { Object.assign(chart, { odd: [odd], chartName: 'New name' }); });
    await ana.flush();
    await leo.refresh();
    const { chartName, odd: theirs, long } = await leo.chart(id);
    assert.deepEqual([chartName, theirs, long, await leo.rows(id), (await ana.record(id)).unsent], ['New name', undefined, undefined, [[100, 5]], {}]);
    assert.equal((await ana.chart(id)).long.length, 300_000);
});

test('a chart too large for one full state can still lose a member', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo, mei]);
    await ana.edit(id, (chart) => { chart.notes = Array.from({ length: 16 }, (_, i) => ({ id: i + 1, timestamp: i, text: noise() })); });
    await ana.flush();
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await mei.refresh();
    assert.deepEqual([(await ana.state(id)).gone, (await ana.state(id)).full, (await mei.record(id)).stopped], [[leo.key], undefined, null]);
    await mei.addRow(id, 200, 6);
    await mei.flush();
    await ana.refresh();
    assert.deepEqual(await ana.rows(id), [[100, 5], [200, 6]]);
    await assert.rejects(ana.shareWith(id, [leo]), { name: 'Error' });
    await ana.edit(id, (chart) => { chart.notes = chart.notes.slice(0, 2); });
    await ana.sendAndRefresh();
    assert.ok((await ana.state(id)).full);
    await mei.refresh();
    await sameChart(id, ana, mei);
});

test('fields no app knows make way when a chart is too large with them', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo]);
    await leo.edit(id, (chart) => { for (let i = 0; i < 16; i++) chart[`junk${i}`] = noise(); });
    await leo.flush();
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await ana.shareWith(id, [mei]);
    await mei.acceptAll();
    for (const b of [ana, mei]) assert.deepEqual([await b.rows(id), Object.keys(await b.chart(id)).filter(field => field.startsWith('junk'))], [[[100, 5]], []]);
});

test('names on a chart come from its owner, whoever may edit', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const id = await sharedChart(ana, [leo, mei]);
    await ana.flush();
    await leo.edit(id, (chart) => { Object.assign(chart, { ownerName: 'Leo', chartName: 'By Leo', memberNames: { ...chart.memberNames, [mei.key]: 'Zed' } }); });
    await leo.flush();
    for (const b of [mei, ana]) {
        await b.refresh();
        const { ownerName, chartName, memberNames } = await b.chart(id);
        assert.deepEqual([ownerName, chartName, memberNames[mei.key]], ['Ana', 'By Leo', 'Mei']);
    }
});

test('a tab that was open during a rename goes by the new name', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await sharedChart(ana, [leo]);
    const [anasTab, leosTab] = [await otherTab(ana), await otherTab(leo)];
    await ana.init.setDisplayName(ana.identity.userId, 'Ana Duarte');
    await leo.init.setDisplayName(leo.identity.userId, 'Leo Brandt');

    await anasTab.addRow(id, 200, 6);
    await anasTab.flush();
    await leo.refresh();
    assert.equal((await leo.chart(id)).ownerName, 'Ana Duarte');

    const second = await ana.newChart('Second');
    await ana.shareWith(second, [leo]);
    await leosTab.acceptAll();
    await ana.refresh();
    assert.deepEqual((await ana.access(second)).members.map(m => m.name), ['Leo Brandt']);

    await anasTab.teams.createTeam('Class 3', [], anasTab.identity);
    const [{ members }] = await ana.teams.listTeams(ana.identity, await ana.contacts.contactsOf(ana.identity));
    assert.deepEqual(members.map(m => m.name), ['Ana Duarte']);
});

test('requests by people without the link make room for those who have it', async () => {
    const [ana, leo, eve] = await people('Ana', 'Leo', 'Eve');
    const id = await sharedChart(ana, []);
    const link = await ana.sharing.chartLink(id, 'view', ana.identity);
    await server.control('config', { key: 'MAX_JOIN_REQUESTS_PER_LINK', value: 1 });
    const { hash } = new URL(link.url);
    await eve.follow({ url: link.url.replace(hash, `${hash.slice(0, -4)}0000`) });
    assert.equal(await leo.follow(link), 'too_many');
    await ana.refresh();
    assert.deepEqual((await ana.record(id)).requests, []);
    assert.equal(await leo.follow(link), 'ok');
    await server.control('config', { key: 'MAX_JOIN_REQUESTS_PER_LINK', value: 100 });
    await ana.refresh();
    assert.deepEqual((await ana.access(id)).requests.map(r => r.name), ['Leo']);
});

/** Send a chart entries that are small to send and large to unpack. */
async function sendHuge(owner, id, count) {
    const { group, keys } = await owner.record(id);
    const { key } = await owner.state(id);
    const text = JSON.stringify({ chart: id, schema: CURRENT_SCHEMA_VERSION, pieces: [], deleted: [], junk: 'x'.repeat(30 * 1024 * 1024) });
    const entry = await owner.formats.seal({ type: 'pieces', group, chart: id, key: key.id, schema: CURRENT_SCHEMA_VERSION }, text, keys[key.id], owner.identity);
    await owner.network.pushItems(Array.from({ length: count }, () => ({ type: 'pieces', entry })), owner.identity);
}

test('an invite that unpacks to too much is dropped and not read again, and a large one still counts', async () => {
    const [mal, ana, leo] = await people('Mal', 'Ana', 'Leo');
    const huge = await mal.newChart('Huge');
    await mal.shareWith(huge, [leo]);
    await sendHuge(mal, huge, 4);
    const large = await ana.newChart('Large');
    await ana.edit(large, (page) => {
        for (let i = 0; i < 20000; i++) ana.countSeries.appendObservation(page, { xValue: i * 86400, siloId: 0, timing: 1, counts: { corrects: i % 97 } });
    });
    await ana.shareWith(large, [leo]);
    await sendHuge(ana, large, 1);
    await leo.refresh();
    assert.deepEqual(await invitesTo(leo), ['Large']);
    const fetches = () => server.requests.filter(r => r.browser === 'Leo' && r.path === '/api/groups/fetch').length;
    const before = fetches();
    await leo.refresh();
    assert.equal(fetches(), before);
    await leo.acceptAll();
    assert.equal((await leo.rows(large)).length, 20000);
});

test('an invite whose reading ends the app is given up after two tries, until it changes', async () => {
    const [mal, leo] = await people('Mal', 'Leo');
    const id = await mal.newChart('Trouble');
    await mal.shareWith(id, [leo]);
    const { group } = await mal.record(id);
    const triesHere = async () => (await leo.db.get('meta', `invites:${leo.key}`))?.[group]?.tried?.times;
    const crash = async (times) => {
        const tab = await otherTab(leo);
        tab.context.DecompressionStream = class { writable = new WritableStream(); readable = { getReader: () => ({ read: () => new Promise(() => {}) }) }; };
        tab.refresh();
        for (let i = 0; i < 200 && await triesHere() !== times; i++) await new Promise((resolve) => { setTimeout(resolve, 20); });
        assert.equal(await triesHere(), times);
    };
    await crash(1);
    await crash(2);
    await leo.refresh();
    assert.deepEqual(await invitesTo(leo), []);
    await mal.sharing.removeFromChart(id, [leo.key], mal.identity);
    await mal.shareWith(id, [leo]);
    await crash(1);
    await leo.refresh();
    assert.deepEqual([await invitesTo(leo), await triesHere()], [['Trouble'], undefined]);
});

test('moving a chart takes along what another device sent, and makes no copy while the server is out of reach', async () => {
    const ana = await browser('Ana');
    const work = await browser('Ana at work');
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    await ana.refresh();
    const phone = await otherBrowser(ana);
    await phone.refresh();
    await phone.addRow(id, 200, 6);
    await phone.flush();
    const made = [];
    const move = () => ana.sharing.moveChart(id, work.identity, ana.identity, async (chart) => { made.push(chart); return 'new-id'; });
    ana.offline = true;
    await assert.rejects(move());
    ana.offline = false;
    assert.deepEqual([made.length, await ana.rows(id)], [0, [[100, 5]]]);
    assert.equal(await move(), 'new-id');
    assert.deepEqual(made.map(chart => chart.series.xValues), [[100, 200]]);
});

test('a copy made for a move stays when the server\'s answer about the old chart is lost', async () => {
    const ana = await browser('Ana');
    const work = await browser('Ana at work');
    const id = await ana.newChart('Reading');
    await ana.refresh();
    await ana.openChart();
    const { fetch } = server;
    server.fetch = async (from, url, options) => {
        const response = await fetch.call(server, from, url, options);
        if (url.endsWith('/api/groups/push')) throw new TypeError('fetch failed');
        return response;
    };
    try {
        await assert.rejects(ana.sharing.moveChart(id, work.identity, ana.identity, ana.storage.importChart));
    } finally {
        server.fetch = fetch;
    }
    await ana.refresh();
    assert.deepEqual((await ana.db.getAll('charts')).map(chart => [chart.chartName, chart.publicKey]), [['Reading', work.key]]);
});

test('removing or moving a chart without a group tells the other pages', async () => {
    const ana = await browser('Ana');
    const work = await browser('Ana at work');
    const [removed, moved] = [await ana.newChart(), await ana.newChart()];
    await ana.sharing.removeOrLeaveHere(removed, ana.identity);
    await ana.sharing.moveChart(moved, work.identity, ana.identity, async () => 'new-id');
    assert.deepEqual(ana.events, [removed, moved].map(chartId => ['sync:chart_removed', { chartId }]));
});

test('an entry someone adds while a series is deleted keeps its count when the series comes back, on every device', async () => {
    for (const heardFirst of [true, false]) {
        const [ana, leo] = await people('Ana', 'Leo');
        const id = await sharedChart(ana, [leo]);
        await ana.openChart(id);
        const page = (await ana.load('static/SCC/chartState.js')).chartState;
        const { eventBus, EVENTS } = await ana.load('static/SCC/eventBus.js');
        const { hideCountSeries } = await ana.load('static/SCC/series/countSeries.js');
        hideCountSeries(page, 'corrects');
        eventBus.emit(EVENTS.COUNT_SERIES_REMOVED, { id: 'corrects' });
        await ana.storage.flushPendingSave();
        await ana.flush();
        await leo.addRow(id, 200, 7);
        await leo.sendAndRefresh();
        assert.equal((await leo.chart(id)).series.corrects, undefined);
        if (heardFirst) {
            await ana.refresh();
            await ana.storage.takeReceived(id);
        }
        await ana.undo.performUndo(page, ana.identity);
        await ana.storage.flushPendingSave();
        await ana.flush();
        await ana.sendAndRefresh();
        await leo.sendAndRefresh();
        const tablet = await otherBrowser(leo);
        await tablet.refresh();
        await sameChart(id, ana, leo, tablet);
        assert.deepEqual(await tablet.rows(id), [[100, 5], [200, 7]], `heard first: ${heardFirst}`);
    }
});
