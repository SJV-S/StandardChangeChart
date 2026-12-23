import { CURRENT_SCHEMA_VERSION } from '../SCC/import/jsonBackwardsCompatibility.js';
import { after, before, test } from 'node:test';
import { Server, Browser, agreedContent, newPrivateKey, assert } from './testBench.mjs';

let server;
before(() => { server = new Server(); });
after(() => server.stop());

const browser = (name, options = {}) => new Browser(server, name, { privateKey: newPrivateKey(), ...options }).start();
const otherBrowser = b => browser(b.displayName, { privateKey: b.privateKey });
const people = (...names) => Promise.all(names.map(name => browser(name)));
const keys = browsers => browsers.map(b => b.key);
const sameChart = async (id, ...browsers) => {
    const contents = await Promise.all(browsers.map(b => agreedContent(b, id)));
    for (const content of contents.slice(1)) assert.deepEqual(content, contents[0]);
};
const settle = async (...browsers) => {
    for (let round = 0; round < 3; round++) for (const b of browsers) { await b.refresh(); await b.flush(); }
};
const backup = name => server.control('snapshot', { name });
const restore = name => server.control('restore', { name, epoch: `${name}-${Math.random()}` });

async function sharedChart(owner, members, role = 'edit') {
    const id = await owner.newChart('Reading');
    await owner.addRow(id, 100, 5);
    await owner.shareWith(id, members, role);
    for (const member of members) await member.acceptAll();
    await settle(owner, ...members);
    return id;
}

async function teamOf(creator, members) {
    const team = await creator.teams.createTeam('Third grade', keys(members), creator.identity);
    for (const member of members) await member.acceptAll();
    await settle(creator, ...members);
    return team;
}

/** Put an entry into a stream as a server could, whatever its own checks would say. */
async function inject(id, holder, author, { content, head = {}, by = author.key, ...row } = {}) {
    const record = await holder.record(id);
    const state = holder.stream.stateOf(record);
    const sealed = await author.formats.seal({ type: 'pieces', group: record.group, chart: id, key: state.key.id, schema: CURRENT_SCHEMA_VERSION, ...head },
        { chart: id, schema: CURRENT_SCHEMA_VERSION, pieces: [], deleted: [], ...content }, record.keys[state.key.id], author.identity);
    await server.control('inject', { group: record.group, entry: { kind: 'pieces', sender: by, key_id: state.key.id, ...sealed, ...row } });
}

const renamed = (name, ms = Date.now() + 60000) => ({ pieces: [[['chartName'], [ms, 'zzzzzzzz'], name]] });
const reported = b => server.requests.filter(r => r.browser === b.name && r.path === '/api/sync/verify-fail').map(r => r.body.reason);

test('entries from people who may not write are dropped, whatever the server serves', async () => {
    const [ana, leo, viewer, stranger] = await people('Ana1', 'Leo1', 'Viewer1', 'Stranger1');
    const id = await sharedChart(ana, [leo]);
    await ana.shareWith(id, [viewer], 'view');
    await viewer.acceptAll();
    await leo.refresh();
    await inject(id, viewer, viewer, { content: renamed('by the viewer') });
    await inject(id, viewer, stranger, { content: renamed('by a stranger') });
    await inject(id, viewer, viewer, { content: renamed('as Leo'), by: leo.key });
    await inject(id, leo, leo, { content: renamed('far future', Date.now() + 3 * 86400_000) });
    await inject(id, leo, leo, { content: renamed('for another chart'), head: { chart: 'other' } });
    await ana.addRow(id, 200, 6);
    await settle(ana, leo, viewer);
    await sameChart(id, ana, leo, viewer);
    assert.equal((await leo.chart(id)).chartName, 'Reading');
    assert.deepEqual(await leo.rows(id), [[100, 5], [200, 6]]);
    assert.deepEqual(reported(leo).sort(), ['an entry is ahead of its time', 'an entry is badly signed or belongs elsewhere', 'an entry is by someone who may not write']);
});

test('edits after a demotion or removal don\'t count, even when the server stores them', async () => {
    const [ana, leo, mei] = await people('Ana2', 'Leo2', 'Mei2');
    const id = await sharedChart(ana, [leo, mei]);
    await ana.sharing.changeRole(id, leo.key, 'view', ana.identity);
    await inject(id, ana, leo, { content: renamed('demoted') });
    await ana.refresh();
    const keyBefore = await ana.record(id);
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    const { group } = keyBefore;
    const old = (await ana.state(id)).key.id;
    assert.notEqual(old, Object.keys(keyBefore.keys)[0]);
    await inject(id, { record: async () => keyBefore, stream: ana.stream }, leo, { content: renamed('removed, old key') });
    await mei.refresh();
    await ana.refresh();
    assert.equal((await mei.chart(id)).chartName, 'Reading');
    assert.equal((await ana.chart(id)).chartName, 'Reading');
    assert.ok(group);
});

test('a state the owner did not sign stops the chart and changes nothing', async () => {
    const [ana, leo, thief] = await people('Ana3', 'Leo3', 'Thief3');
    const id = await sharedChart(ana, [leo]);
    const { group, state, chain } = await ana.record(id);
    const forged = { ...JSON.parse(state.text), gv: 9, prev: chain.at(-1) };
    forged.members[thief.key] = { role: 'edit', since: 9 };
    const signed = await thief.formats.signValue(thief.formats.CONTEXTS.state, forged, thief.identity);
    await server.control('inject', { group, entry: { kind: 'owner', sender: ana.key, gv: 9, state: signed.text, state_sig: signed.sig, key_id: forged.key.id } });
    await leo.refresh();
    const record = await leo.record(id);
    assert.equal(record.stopped, 'a group state is badly signed');
    assert.equal((await leo.state(id)).members[thief.key], undefined);
    assert.deepEqual(await leo.rows(id), [[100, 5]]);
});

test('a leave from before someone was invited again has no effect', async () => {
    const [ana, leo, mei] = await people('Ana4', 'Leo4', 'Mei4');
    const id = await sharedChart(ana, [leo, mei]);
    const { group } = await leo.record(id);
    await leo.sharing.removeOrLeaveChart(id, leo.identity);
    const [[text, sig]] = await server.control('sql', { query: `SELECT text, sig FROM group_entries WHERE kind = 'leave' AND group_id = '${group}'` });
    await ana.refresh();
    await ana.shareWith(id, [leo]);
    await leo.acceptAll();
    await server.control('inject', { group, entry: { kind: 'leave', sender: leo.key, text, sig } });
    await leo.refresh();
    await leo.addRow(id, 300, 3);
    await leo.flush();
    await mei.refresh();
    assert.deepEqual(await mei.rows(id), [[100, 5], [300, 3]]);
    assert.ok(await leo.chart(id));
});

test('an invite for a chart someone else owns is a conflict, not a replacement', async () => {
    const [ana, leo, thief] = await people('Ana5', 'Leo5', 'Thief5');
    const id = await sharedChart(ana, [leo]);
    const fake = { ...await ana.chart(id), chartName: 'Fake', publicKey: thief.key };
    await thief.db.put('charts', fake);
    await thief.db.put('sync', thief.store.newRecord({ id, identityKey: thief.key }));
    await thief.shareWith(id, [leo]);
    await leo.refresh();
    const [invite] = await leo.sync.invitesOf(leo.identity);
    assert.deepEqual([invite.conflict, invite.by, invite.name], [true, thief.key, 'Fake']);
    await leo.acceptAll();
    assert.equal((await leo.chart(id)).chartName, 'Reading');
    assert.equal((await leo.record(id)).owner, ana.key);
});

test('a browser never goes back to an older state, and its owner posts the newer one again', async () => {
    const [ana, leo, mei] = await people('Ana6', 'Leo6', 'Mei6');
    const id = await sharedChart(ana, [leo, mei]);
    await backup('six');
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await mei.refresh();
    await leo.refresh();
    assert.equal((await leo.record(id)).ended, 'removed');
    await mei.addRow(id, 300, 3);
    await mei.flush();
    await restore('six');
    await mei.refresh();
    assert.equal((await mei.record(id)).stopped, 'behind');
    assert.equal((await mei.state(id)).members[leo.key], undefined);
    await leo.refresh();
    assert.deepEqual([(await leo.record(id)).ended, await leo.sync.invitesOf(leo.identity)], ['removed', []]);
    await settle(ana, mei);
    assert.equal((await mei.record(id)).stopped, null);
    await sameChart(id, ana, mei);
    assert.deepEqual(await ana.rows(id), [[100, 5], [300, 3]]);
    assert.deepEqual([Object.keys((await ana.state(id)).members), (await ana.state(id)).gone], [[mei.key], [leo.key]]);
    await leo.refresh();
    assert.equal((await leo.record(id)).ended, 'removed');
});

test('writers bring back what a restored server lost', async () => {
    const [ana, leo] = await people('Ana7', 'Leo7');
    const id = await sharedChart(ana, [leo]);
    const tablet = await otherBrowser(ana);
    await tablet.refresh();
    await backup('seven');
    await leo.addRow(id, 200, 2);
    await leo.flush();
    await ana.rename(id, 'New name');
    await ana.flush();
    await ana.refresh();
    const later = await ana.newChart('Later');
    await ana.addRow(later, 1, 1);
    await ana.refresh();
    await restore('seven');
    await settle(ana, leo, tablet);
    await sameChart(id, ana, leo, tablet);
    assert.equal((await tablet.chart(id)).chartName, 'New name');
    assert.deepEqual(await tablet.rows(id), [[100, 5], [200, 2]]);
    assert.deepEqual(await tablet.rows(later), [[1, 1]]);
});

test('a chart deleted after the backup stays deleted', async () => {
    const [ana, leo] = await people('Ana8', 'Leo8');
    const id = await sharedChart(ana, [leo]);
    const away = await otherBrowser(leo);
    await away.refresh();
    await backup('eight');
    await ana.sharing.removeOrLeaveChart(id, ana.identity);
    await leo.refresh();
    await restore('eight');
    await leo.refresh();
    assert.equal(await leo.chart(id), undefined);
    await ana.refresh();
    assert.equal(await ana.chart(id), undefined);
    await away.refresh();
    assert.equal(await away.chart(id), undefined);
});

test('an accept the server lost is sent again', async () => {
    const [ana, leo] = await people('Ana9', 'Leo9');
    const id = await ana.newChart('Reading');
    await ana.shareWith(id, [leo]);
    await backup('nine');
    await leo.acceptAll();
    await restore('nine');
    await settle(leo, ana);
    assert.equal((await ana.access(id)).members[0].accepted, true);
    assert.deepEqual(await leo.sync.invitesOf(leo.identity), []);
});

test('a leave the server lost is sent again, until the owner invites the person again', async () => {
    const [ana, leo] = await people('Ana9b', 'Leo9b');
    const id = await sharedChart(ana, [leo]);
    await backup('nine b');
    await leo.sharing.removeOrLeaveChart(id, leo.identity);
    await leo.refresh();
    await restore('nine b');
    await leo.refresh();
    assert.equal(await leo.chart(id), undefined);
    await ana.refresh();
    await leo.refresh();
    assert.deepEqual([await leo.chart(id), (await ana.access(id)).members], [undefined, []]);
    await ana.shareWith(id, [leo]);
    await leo.acceptAll();
    assert.equal((await leo.rows(id)).length, 1);
});

test('a contact list the server lost is posted again', async () => {
    const ana = await browser('Ana');
    await backup('contacts');
    await ana.contacts.addContacts([{ npub: '2'.repeat(64), name: 'Leo' }], ana.identity);
    await ana.refresh();
    await restore('contacts');
    await ana.refresh();
    const laptop = await otherBrowser(ana);
    await laptop.refresh();
    assert.deepEqual([...(await laptop.contacts.contactsOf(laptop.identity)).values()].map(c => c.name), ['Leo']);
});

test('team states the server lost are handed back, and charts go on', async () => {
    const [ana, leo, mei] = await people('Ana10', 'Leo10', 'Mei10');
    const team = await teamOf(ana, [leo]);
    const id = await ana.newChart('Reading');
    await ana.shareWith(id, [], 'edit', [team]);
    await settle(ana, leo);
    await backup('ten');
    await ana.teams.addToTeam(team, [mei.key], ana.identity);
    await mei.acceptAll();
    await settle(ana, leo, mei);
    await restore('ten');
    await settle(leo, mei, ana, leo, mei);
    assert.deepEqual((await leo.team(team)).record.state.text, (await ana.team(team)).record.state.text);
    assert.equal((await leo.team(team)).record.stopped, null);
    await mei.addRow(id, 300, 3);
    await settle(mei, ana, leo);
    await sameChart(id, ana, leo, mei);
    assert.deepEqual(await leo.rows(id), [[300, 3]]);
});

test('a team made after the backup is handed back whole', async () => {
    const [ana, leo] = await people('Ana11', 'Leo11');
    await backup('eleven');
    const team = await teamOf(ana, [leo]);
    await restore('eleven');
    await settle(leo, ana, leo);
    const { members, name } = await leo.team(team);
    assert.deepEqual([name, members.map(m => m.name).sort()], ['Third grade', ['Ana11', 'Leo11']]);
    assert.equal((await leo.team(team)).record.stopped, null);
});

test('a team someone left after the backup doesn\'t come back to them', async () => {
    const [ana, leo, mei] = await people('Ana11b', 'Leo11b', 'Mei11b');
    const team = await teamOf(ana, [leo, mei]);
    await ana.teams.setTeamRole(team, leo.key, 'admin', ana.identity);
    await settle(leo, mei);
    await backup('eleven b');
    for (const person of [leo, mei]) await person.teams.leaveTeam(team, person.identity);
    await restore('eleven b');
    for (let i = 0; i < 2; i++) {
        await settle(leo, mei, ana);
        assert.deepEqual([await leo.team(team), await mei.team(team)], [undefined, undefined]);
    }
    assert.deepEqual((await ana.team(team)).members.map(m => m.name).sort(), ['Ana11b', 'Leo11b']);
});

test('a team that went another way after a restore counts again only once accepted', async () => {
    const [ana, leo, mei, sam] = await people('Ana12', 'Leo12', 'Mei12', 'Sam12');
    const team = await teamOf(ana, [leo]);
    await ana.teams.setTeamRole(team, leo.key, 'admin', ana.identity);
    await settle(leo, ana);
    const tablet = await otherBrowser(leo);
    await tablet.refresh();
    await backup('twelve');
    const behind = await otherBrowser(ana);
    await behind.refresh();
    await ana.teams.addToTeam(team, [mei.key], ana.identity);
    await leo.refresh();
    await tablet.refresh();
    await restore('twelve');
    await behind.teams.addToTeam(team, [sam.key], behind.identity);
    await leo.refresh();
    const { stopped, notice } = (await leo.team(team)).record;
    assert.equal(stopped, 'forked');
    assert.deepEqual([Object.keys(notice.mine).includes(mei.key), Object.keys(notice.servers).includes(sam.key)], [true, true]);
    await tablet.refresh();
    assert.equal((await tablet.team(team)).record.stopped, 'forked');
    await leo.sync.acceptForkedTeam(team, leo.identity);
    assert.equal((await leo.team(team)).record.stopped, null);
    assert.ok((await leo.team(team)).members.some(m => m.npub === sam.key));
    await tablet.refresh();
    assert.deepEqual([(await tablet.team(team)).record.stopped, (await tablet.team(team)).record.notice], [null, null]);
});

test('an entry at a newer schema stops an older app, which keeps its place and its edits', async () => {
    const [ana, leo] = await people('Ana13', 'Leo13');
    const id = await sharedChart(ana, [leo]);
    await leo.addRow(id, 200, 2);
    await inject(id, ana, ana, { head: { schema: 99 } });
    await leo.refresh();
    const { stopped, unsent, position } = await leo.record(id);
    assert.equal(stopped, 'schema');
    assert.equal(Object.keys(unsent).length, 1);
    await leo.refresh();
    assert.equal((await leo.record(id)).position, position);
});

test('the server turns away entries at another schema than its own', async () => {
    const ana = await browser('Ana14');
    const id = await ana.newChart();
    await ana.refresh();
    await server.control('config', { key: 'CURRENT_SCHEMA_VERSION', value: 99 });
    await ana.addRow(id, 1, 1);
    await ana.flush();
    await server.control('config', { key: 'CURRENT_SCHEMA_VERSION', value: CURRENT_SCHEMA_VERSION });
    assert.equal((await ana.record(id)).stopped, 'schema');
    assert.ok(ana.toasts.includes('Update the app to sync. Your changes are kept on this device.'));
    await ana.refresh();
    await ana.flush();
    assert.deepEqual([(await ana.record(id)).stopped, (await ana.record(id)).unsent], [null, {}]);
});

/** From now on the server's answers about a group reach a browser as `change` leaves them. @returns {() => void} to end that */
function tamper(b, group, change) {
    const honest = server.fetch;
    server.fetch = async (who, url, options) => {
        const response = await honest.call(server, who, url, options);
        if (who !== b || !url.endsWith('/api/groups/fetch') || response.status !== 200) return response;
        const answer = await response.json();
        for (const part of answer.groups) if (part.group === group) change(part);
        return new Response(JSON.stringify(answer), { status: 200 });
    };
    return () => { server.fetch = honest; };
}
const sql = query => server.control('sql', { query });
const newEpoch = () => sql(`UPDATE server_meta SET value = '${Math.random()}' WHERE key = 'epoch' RETURNING key`);
const members = async (b, id) => Object.fromEntries(Object.entries((await b.state(id)).members).map(([npub, { role }]) => [npub, role]));
/** Both lists the owner is shown when the server had another one. */
const noticeOf = async (b, id) => (await b.record(id)).notice;

test('lists of people that two of the owner\'s browsers changed apart become one, and whoever was taken off stays off', async () => {
    const [ana, leo, mei, zed, viv] = await people('Ana15', 'Leo15', 'Mei15', 'Zed15', 'Viv15');
    const id = await sharedChart(ana, [leo, mei, viv]);
    const tablet = await otherBrowser(ana);
    await tablet.refresh();
    await backup('fifteen');
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await ana.sharing.changeRole(id, viv.key, 'view', ana.identity);
    await mei.refresh();
    await mei.addRow(id, 300, 3);
    await mei.flush();
    await restore('fifteen');
    await tablet.shareWith(id, [zed], 'view');
    await tablet.rename(id, 'From the tablet');
    await tablet.flush();
    await mei.refresh();
    assert.deepEqual([(await mei.record(id)).stopped, (await mei.state(id)).members[leo.key]], ['behind', undefined]);
    await leo.refresh();
    await ana.refresh();
    const expected = { [mei.key]: 'edit', [viv.key]: 'view', [zed.key]: 'view' };
    assert.deepEqual(await members(ana, id), expected);
    assert.deepEqual((await ana.state(id)).gone, [leo.key]);
    const { type, mine, servers, now } = await noticeOf(ana, id);
    assert.deepEqual([type, Object.keys(mine).includes(leo.key), Object.keys(servers).includes(leo.key), Object.keys(now).sort()], ['restored', false, true, Object.keys(expected).sort()]);
    await zed.acceptAll();
    await settle(mei, ana, tablet, viv, zed);
    for (const b of [mei, tablet, viv, zed]) assert.deepEqual([(await b.record(id)).stopped, await members(b, id)], [null, expected]);
    await sameChart(id, ana, mei, tablet, viv, zed);
    assert.deepEqual([(await mei.chart(id)).chartName, await ana.rows(id)], ['From the tablet', [[100, 5], [300, 3]]]);
    const { keys } = await leo.record(id);
    assert.equal(keys[(await ana.state(id)).key.id], undefined);
});

test('a removal and a demotion stay in force when the server goes on with a state made without them', async () => {
    const [ana, leo, viv, mei] = await people('Ana16', 'Leo16', 'Viv16', 'Mei16');
    const id = await sharedChart(ana, [leo, viv, mei]);
    const { group } = await ana.record(id);
    const tablet = await otherBrowser(ana);
    await tablet.refresh();
    await backup('sixteen');
    for (let i = 0; i < 4; i++) await tablet.change(id, tablet.states.renewGroup(), { withFull: true });
    const [[state, sig, hash, gv, key]] = await sql(`SELECT hex(state), state_sig, state_hash, gv, key_id FROM group_entries WHERE group_id = '${group}' ORDER BY entry_id DESC LIMIT 1`);
    await server.control('restore', { name: 'sixteen', epoch: (await ana.record(id)).epoch });
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await ana.sharing.changeRole(id, viv.key, 'view', ana.identity);
    await settle(ana, mei);
    await server.control('inject', { group, entry: { kind: 'owner', sender: ana.key, gv, state: Buffer.from(state, 'hex').toString(), state_sig: sig, state_hash: hash, key_id: key } });
    for (const b of [ana, mei]) {
        await b.refresh();
        assert.deepEqual(await members(b, id), { [viv.key]: 'view', [mei.key]: 'edit' });
        assert.ok((await b.record(id)).stopped);
    }
});

test('an entry put in before a removal is gone again with the removal', async () => {
    const [ana, leo, mei] = await people('Ana17', 'Leo17', 'Mei17');
    const id = await sharedChart(ana, [leo, mei]);
    const before = await leo.record(id);
    const { group } = before;
    const removal = before.position + 1;
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await inject(id, { record: async () => before, stream: leo.stream }, leo, { content: renamed('after the removal', Date.now() + 1000) });
    const moves = [[removal + 1, 100000], [removal, removal + 1], [100000, removal]];
    for (const [from, to] of moves) await sql(`UPDATE group_entries SET entry_id = ${to} WHERE group_id = '${group}' AND entry_id = ${from} RETURNING 1`);
    await sql(`UPDATE groups SET full_entry = ${removal + 1}, compacted = 0 WHERE group_id = '${group}' RETURNING 1`);
    await mei.refresh();
    assert.deepEqual([(await mei.chart(id)).chartName, await members(mei, id)], ['Reading', { [mei.key]: 'edit' }]);
    await newEpoch();
    await settle(ana, mei);
    const tablet = await otherBrowser(mei);
    await tablet.refresh();
    for (const b of [ana, mei, tablet]) assert.equal((await b.chart(id)).chartName, 'Reading');
});

test('someone who may only view can\'t write through a team of the server\'s invention', async () => {
    const [ana, leo, viv, mei] = await people('Ana18', 'Leo18', 'Viv18', 'Mei18');
    const team = await teamOf(ana, [leo]);
    const id = await sharedChart(ana, [mei]);
    await ana.shareWith(id, [], 'edit', [team]);
    await ana.shareWith(id, [viv], 'view');
    await viv.acceptAll();
    await settle(ana, mei, viv, leo);
    const { CONTEXTS, signValue } = viv.formats;
    const { sha256 } = await viv.load('static/Server/crypto.js');
    const states = [];
    for (const { text } of (await ana.team(team)).record.states) {
        const state = { ...JSON.parse(text), prev: states.length ? await sha256(states.at(-1).state.text) : null, members: { [viv.key]: { role: 'admin', since: 1 }, [ana.key]: { role: 'member', since: 1 } } };
        states.push({ id: states.length + 1, at: Date.now(), kind: 'owner', by: viv.key, state: await signValue(CONTEXTS.state, state, viv.identity) });
    }
    const named = { team, gv: states.length, hash: await sha256(states.at(-1).state.text) };
    const honest = tamper(mei, team, (part) => { if (part.states) part.states = states; });
    await inject(id, viv, viv, { content: renamed('by a viewer'), head: { via: named } });
    await mei.refresh();
    assert.deepEqual([(await mei.chart(id)).chartName, (await mei.record(id)).stopped], ['Reading', 'team']);
    honest();
});

test('a chart\'s ID belongs to its owner, so nobody else can be put in their place', async () => {
    const [ana, leo, thief] = await people('Ana19', 'Leo19', 'Thief19');
    const id = await sharedChart(ana, [leo]);
    const { group } = await leo.record(id);
    const { since } = (await leo.state(id)).members[leo.key];
    const { CONTEXTS, signValue } = thief.formats;
    const taken = { group, kind: 'chart', chart: id, owner: thief.key, members: { [leo.key]: { role: 'edit', since } }, teams: {}, gone: [], links: {}, key: { n: 1, id: '0'.repeat(32) }, gv: since, deleted: false, prev: null };
    const entry = { id: 1, at: Date.now(), kind: 'owner', by: thief.key, state: await signValue(CONTEXTS.state, taken, thief.identity) };
    const tablet = await otherBrowser(leo);
    const honest = tamper(tablet, group, (part) => { Object.assign(part, { start: true, entries: [entry] }); });
    await tablet.refresh();
    assert.deepEqual([await tablet.chart(id), await tablet.record(id), await tablet.sync.invitesOf(tablet.identity)], [undefined, undefined, []]);
    honest();

    const other = await ana.newChart('Spelling');
    await ana.shareWith(other, [leo]);
    await leo.refresh();
    const [invite] = await leo.sync.invitesOf(leo.identity);
    const swapped = tamper(leo, invite.group, (part) => { if (part.entries) part.entries = [{ ...entry, state: entry.state }]; });
    await leo.sync.acceptInvites([invite.group], leo.identity).catch(() => {});
    assert.equal(await leo.chart(other), undefined);
    swapped();
    await leo.sync.acceptInvites([invite.group], leo.identity);
    assert.equal((await leo.record(other)).owner, ana.key);
});

test('no answer makes a browser forget the newest state it knows', async () => {
    const [ana, leo, mei] = await people('Ana20', 'Leo20', 'Mei20');
    const id = await sharedChart(ana, [leo, mei]);
    const team = await teamOf(ana, [leo, mei]);
    const { group } = await ana.record(id);
    await backup('twenty');
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    await ana.teams.removeFromTeam(team, [leo.key], ana.identity);
    await mei.refresh();
    const known = [(await mei.record(id)).state.text, (await mei.team(team)).record.state.text];
    await restore('twenty');
    for (const entries of [[], [{ id: 1, at: 1, kind: 'owner', by: ana.key, state: { text: '{}', sig: '' } }], [null], [{ kind: 'owner' }], [{ id: 1, kind: 'pieces' }]]) {
        const honest = [group, team].map(id_ => tamper(mei, id_, (part) => { if (part.entries) Object.assign(part, { start: true, entries }); }));
        await mei.refresh();
        for (const end of honest.reverse()) end();
        assert.deepEqual([(await mei.record(id)).state.text, (await mei.team(team)).record.state.text], known);
        assert.deepEqual(await mei.rows(id), [[100, 5]]);
    }
    await mei.refresh();
    assert.deepEqual([(await mei.record(id)).state.text, (await mei.record(id)).stopped], [known[0], 'behind']);
    assert.equal((await mei.team(team)).record.state.text, known[1]);
});

test('a group that can\'t be read keeps no other from syncing', async () => {
    const [ana, leo] = await people('Ana21', 'Leo21');
    const [broken, fine] = [await sharedChart(ana, [leo]), await sharedChart(ana, [leo])];
    const { group } = await leo.record(broken);
    const record = await ana.record(broken);
    const state = { ...JSON.parse(record.state.text), gv: 50, prev: record.chain.at(-1) };
    const { CONTEXTS, signValue } = ana.formats;
    const keys = await signValue(CONTEXTS.keys, { group, gv: 50, n: state.key.n, id: state.key.id, wrapped: {}, teams: {}, older: 5 }, ana.identity);
    const signed = await signValue(CONTEXTS.state, state, ana.identity);
    await server.control('inject', { group, entry: { kind: 'owner', sender: ana.key, gv: 50, state: signed.text, state_sig: signed.sig, key_id: state.key.id, keys: keys.text, keys_sig: keys.sig } });
    await inject(broken, ana, ana, { content: { pieces: [[['chartName'], [Date.now(), 'zzzzzzzz'], JSON.parse(`${'['.repeat(3000)}${']'.repeat(3000)}`)]] } });
    await inject(broken, ana, ana, { content: { pieces: [[['chartName'], [Date.now(), 'zzzzzzzz'], 'With something odd'], [['odd'], [5, 'zzzzzzzz'], JSON.parse('{"__proto__": 1}')]] } });
    await inject(broken, ana, ana, { content: { pieces: 5 } });
    await inject(broken, ana, ana, { content: { pieces: [5, [], [['chartName']]] } });
    await ana.addRow(fine, 200, 6);
    await ana.flush();
    await leo.refresh();
    assert.deepEqual(await leo.rows(fine), [[100, 5], [200, 6]]);
    assert.deepEqual([(await leo.chart(broken)).chartName, (await leo.record(broken)).stopped], ['Reading', null]);
    for (const entries of [5, [null], [{ id: 1, kind: 'owner', by: 5, state: 7 }], [{ id: {}, kind: 'leave', leave: 'x' }]]) {
        const honest = tamper(leo, group, (part) => { part.entries = entries; });
        await ana.addRow(fine, 300 + (await ana.rows(fine)).length, 7);
        await ana.addRow(broken, 300 + (await ana.rows(broken)).length, 7);
        await ana.flush();
        await leo.refresh();
        honest();
        assert.equal((await leo.rows(fine)).length, (await ana.rows(fine)).length);
    }
    await leo.refresh();
    assert.equal((await leo.record(broken)).stopped, null);
    assert.equal((await leo.rows(broken)).length, (await ana.rows(broken)).length);
});

test('a fork of a team is settled only by an accept made after the one here', async () => {
    const [ana, leo, mal] = await people('Ana22', 'Leo22', 'Mal22');
    const team = await teamOf(ana, [leo, mal]);
    const acceptOf = async () => (await sql(`SELECT hex(text), sig FROM invite_answers WHERE group_id = '${team}' AND npub = '${leo.key}'`))[0];
    const first = await acceptOf();
    await ana.teams.removeFromTeam(team, [leo.key], ana.identity);
    await leo.refresh();
    await ana.teams.addToTeam(team, [leo.key], ana.identity);
    await leo.acceptAll();
    assert.equal((await leo.team(team)).members.length, 3);
    await ana.teams.setTeamRole(team, mal.key, 'admin', ana.identity);
    await settle(leo, mal, ana);
    await backup('twentytwo');
    await ana.teams.removeFromTeam(team, [mal.key], ana.identity);
    await leo.refresh();
    await restore('twentytwo');
    await mal.teams.teamLink(team, mal.identity);
    const current = await acceptOf();
    for (const [text, sig] of [current, first]) {
        await sql(`UPDATE invite_answers SET text = CAST(x'${text}' AS TEXT), sig = '${sig}' WHERE group_id = '${team}' AND npub = '${leo.key}' RETURNING 1`);
        await newEpoch();
        await leo.refresh();
        const { record, members: people_ } = await leo.team(team);
        assert.deepEqual([record.stopped, people_.some(m => m.npub === mal.key)], ['forked', false]);
    }
});

test('an accept made on another device before a removal doesn\'t bring back the team from then', async () => {
    const [ana, leo, mal] = await people('Ana23', 'Leo23', 'Mal23');
    const team = await ana.teams.createTeam('Third grade', keys([leo, mal]), ana.identity);
    await mal.acceptAll();
    const tablet = await otherBrowser(leo);
    for (const b of [leo, tablet]) await b.refresh();
    for (const b of [leo, tablet]) {
        await b.sync.acceptInvites((await b.sync.invitesOf(b.identity)).map(invite => invite.group), b.identity);
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    const [first, second] = await Promise.all([leo, tablet].map(async b => (await b.team(team)).record.accept));
    assert.ok(JSON.parse(second.text).at > JSON.parse(first.text).at);
    await backup('twentythree');
    const honest = tamper(leo, team, (part) => { if (part.accept) part.accept = first; });
    await ana.teams.removeFromTeam(team, [mal.key], ana.identity);
    await leo.refresh();
    honest();
    await restore('twentythree');
    tamper(leo, team, (part) => { if (part.entries) part.accept = second; });
    const push = server.fetch;
    server.fetch = async (who, url, options) => (url.endsWith('/push') && options.body.includes('team_state')
        ? new Response(JSON.stringify({ epoch: 'x', now: Date.now(), results: JSON.parse(options.body).items.map(() => ({ status: 'invalid' })) })) : push.call(server, who, url, options));
    await leo.refresh();
    const { record, members: people_ } = await leo.team(team);
    assert.deepEqual([record.stopped, people_.some(m => m.npub === mal.key)], ['forked', false]);
    delete server.fetch;
});

test('a team admin can\'t fix its name or a member\'s for all time', async () => {
    const [ana, leo, eve] = await people('Ana24', 'Leo24', 'Eve24');
    const team = await teamOf(ana, [leo, eve]);
    await ana.teams.setTeamRole(team, eve.key, 'admin', ana.identity);
    await settle(ana, leo, eve);
    const holder = eve.store.teamHolder(eve.key, team);
    const { record, content } = await eve.store.readHeld(holder);
    const full = eve.pieces.fullStateOf(content, holder.pieces);
    const spoilt = { team: { name: 'Losers' }, member: 'Loser' };
    full.pieces = full.pieces.map(([key, , value]) => [key, [2 ** 53 - 1, 'zzzzzzzz'], spoilt[key[0]] ?? value]);
    const { item } = await eve.write.ownerEntry(record, eve.states.renewGroup(), { identity: eve.identity, teams: await eve.store.teamsOf(eve.identity), schema: CURRENT_SCHEMA_VERSION, withFull: true, full: () => full });
    assert.equal((await eve.network.pushItems([item], eve.identity)).results[0].status, 'ok');
    await settle(ana, leo);
    await ana.teams.removeFromTeam(team, [eve.key], ana.identity);
    await ana.teams.renameTeam(team, 'Fourth grade', ana.identity);
    const tablet = await otherBrowser(ana);
    await settle(ana, leo, tablet);
    for (const b of [ana, leo, tablet]) {
        const { name, members: people_ } = await b.team(team);
        assert.deepEqual([name, people_.filter(m => m.name === 'Loser')], ['Fourth grade', []]);
    }
});

test('an old leave doesn\'t end a chart that someone has through a team', async () => {
    const [ana, leo] = await people('Ana23', 'Leo23');
    const id = await sharedChart(ana, [leo]);
    await leo.sharing.removeOrLeaveChart(id, leo.identity);
    const { group } = await ana.record(id);
    const [[text, sig]] = await sql(`SELECT text, sig FROM group_entries WHERE kind = 'leave' AND group_id = '${group}'`);
    await ana.refresh();
    await ana.shareWith(id, [], 'edit', [await teamOf(ana, [leo])]);
    await settle(ana, leo);
    await newEpoch();
    const honest = tamper(leo, group, (part) => { delete part.entries; part.left = { id: 1, kind: 'leave', by: leo.key, leave: { text, sig } }; });
    await leo.refresh();
    honest();
    assert.deepEqual([(await leo.record(id)).ended, await leo.rows(id)], [undefined, [[100, 5]]]);
});

test('a new device knows from the old one who was taken off', async () => {
    const [ana, leo] = await people('Ana24', 'Leo24');
    const id = await sharedChart(ana, [leo]);
    await backup('twentyfour');
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    const states = await ana.store.statesToKnow(ana.identity);
    await restore('twentyfour');
    const tablet = await otherBrowser(ana);
    await tablet.store.keepKnownStates(ana.key, states);
    await tablet.refresh();
    assert.equal(await tablet.chart(id), undefined);
    await ana.refresh();
    await tablet.refresh();
    assert.deepEqual(await members(tablet, id), {});
});

test('a false clock at the server leaves the versions others gave alone', async () => {
    const [ana, leo] = await people('Ana25', 'Leo25');
    const id = await sharedChart(ana, [leo]);
    await leo.rename(id, 'By Leo');
    await leo.flush();
    await ana.refresh();
    const version = (await ana.chart(id))._v['["chartName"]'];
    const honest = server.fetch;
    server.fetch = async (...args) => {
        const response = await honest.apply(server, args);
        const answer = await response.json();
        return new Response(JSON.stringify({ ...answer, ...(answer.now ? { now: answer.now - 20 * 3600_000 } : {}) }), { status: response.status });
    };
    await ana.change(id, ana.states.renewGroup(), { withFull: true });
    server.fetch = honest;
    assert.deepEqual((await ana.chart(id))._v['["chartName"]'], version);
});

test('a removal that comes with the stream keeps the changes that were never sent, as one the server announces', async () => {
    const [ana, leo, zed] = await people('Ana26', 'Leo26', 'Zed26');
    const id = await sharedChart(ana, [leo, zed]);
    const { group } = await leo.record(id);
    await leo.addRow(id, 200, 6);
    await leo.rename(id, 'Leo\'s work');
    await ana.sharing.removeFromChart(id, [zed.key], ana.identity);
    const { api } = await leo.load('static/Server/client-api.js');
    const { groups: [kept] } = await (await api('/api/groups/fetch', { method: 'POST', identity: leo.identity, body: { groups: { [group]: {} } } })).json();
    await ana.sharing.removeFromChart(id, [leo.key], ana.identity);
    const [[state, sig, entryId, gv]] = await server.control('sql', {
        query: `SELECT hex(state), state_sig, entry_id, gv FROM group_entries WHERE group_id = '${group}' AND kind = 'owner' ORDER BY entry_id DESC LIMIT 1`,
    });
    const removal = { id: entryId, at: Date.now(), kind: 'owner', by: ana.key, state: { text: Buffer.from(state, 'hex').toString(), sig } };
    const honest = server.fetch;
    server.fetch = async (from, url, options) => {
        const response = await honest.call(server, from, url, options);
        if (from !== leo || !url.endsWith('/api/groups/fetch')) return response;
        const answer = await response.json();
        answer.groups = answer.groups.map(g => (g.group === group ? { ...kept, entries: [...kept.entries, removal], gv } : g));
        return new Response(JSON.stringify(answer), { status: 200 });
    };
    try {
        await leo.refresh();
    } finally {
        server.fetch = honest;
    }
    const record = await leo.record(id);
    assert.deepEqual([record.ended, record.notice, Object.keys(record.unsent).length], ['removed', { type: 'removed', unsent: true }, 2]);
    assert.deepEqual([(await leo.chart(id)).chartName, await leo.rows(id)], ['Leo\'s work', [[100, 5], [200, 6]]]);
});

test('an owner\'s correction of a name from the future reaches everyone', async () => {
    const [ana, leo, zed] = await people('Ana30', 'Leo30', 'Zed30');
    const id = await sharedChart(ana, [leo, zed]);
    const honest = server.fetch;
    server.fetch = async (from, ...rest) => {
        const response = await honest.call(server, from, ...rest);
        if (from !== leo) return response;
        const answer = await response.json();
        return new Response(JSON.stringify({ ...answer, ...(answer.now ? { now: answer.now + 23 * 3600_000 } : {}) }), { status: response.status });
    };
    await leo.refresh();
    await leo.rename(id, 'Stuck');
    await leo.flush();
    server.fetch = honest;
    await ana.refresh();
    assert.equal((await ana.chart(id)).chartName, 'Stuck');
    await ana.rename(id, 'Corrected');
    await ana.sendAndRefresh();
    await zed.refresh();
    assert.deepEqual([(await ana.chart(id)).chartName, (await zed.chart(id)).chartName], ['Corrected', 'Corrected']);
});

test('a server time more than a day off is not used: nothing is sent, and the changes are kept', async () => {
    const ana = await browser('Ana31');
    const id = await ana.newChart();
    await ana.refresh();
    const honest = server.fetch;
    for (const wrong of [0, Date.now() - 2 * 86400_000, Date.now() + 3650 * 86400_000, 'x']) {
        server.fetch = async (...args) => {
            const response = await honest.apply(server, args);
            const answer = await response.json();
            return new Response(JSON.stringify({ ...answer, ...(answer.now ? { now: wrong } : {}) }), { status: response.status });
        };
        await ana.rename(id, `With ${wrong}`);
        await assert.rejects(ana.flush());
        const [version] = (await ana.record(id)).unsent['["chartName"]'];
        assert.ok(Math.abs(version[0] - Date.now()) < 60_000);
    }
    server.fetch = honest;
    assert.equal(ana.toasts.filter(toast => /clock/.test(toast.message ?? toast)).length, 1);
    await ana.flush();
    assert.deepEqual((await ana.record(id)).unsent, {});
});
