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

/** A team made by `creator` that `members` have joined. */
async function teamOf(creator, members, name = 'Third grade') {
    const team = await creator.teams.createTeam(name, keys(members), creator.identity);
    for (const member of members) await member.acceptAll();
    for (const b of [...members, creator]) { await b.flush(); await b.refresh(); }
    return team;
}

async function teamChart(owner, team, role = 'edit', name = 'Reading') {
    const id = await owner.newChart(name);
    await owner.addRow(id, 100, 5);
    await owner.shareWith(id, [], role, [team]);
    return id;
}

test('whoever makes a team is in it at once', async () => {
    const ana = await browser('Ana');
    const team = await ana.teams.createTeam('Third grade', [], ana.identity);
    assert.deepEqual((await ana.team(team)).members.map(m => [m.name, m.role, m.accepted]), [['Ana', 'admin', true]]);
});

test('a new name reaches the team, the charts someone is on and the ones they share', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const team = await teamOf(ana, [leo, mei]);
    await ana.contacts.addContacts([{ npub: leo.key, name: 'Leo' }], ana.identity);
    const anas = await ana.newChart('Hers');
    await ana.shareWith(anas, [leo, mei]);
    const leos = await leo.newChart('His');
    await leo.shareWith(leos, [mei]);
    for (const b of [leo, mei]) await b.acceptAll();
    await ana.refresh();
    server.online = false;
    await leo.init.setDisplayName(leo.identity.userId, 'Leo Brandt');
    await assert.rejects(leo.sync.tellNewName(leo.identity));
    server.online = true;
    await leo.refresh();
    await leo.flush();
    for (const b of [ana, mei, ana, mei]) { await b.refresh(); await b.flush(); }
    const inTeam = (await mei.team(team)).members.find(m => m.npub === leo.key).name;
    assert.deepEqual([inTeam, (await mei.chart(anas)).memberNames[leo.key], (await mei.chart(leos)).ownerName], ['Leo Brandt', 'Leo Brandt', 'Leo Brandt']);
    assert.equal((await ana.contacts.contactsOf(ana.identity)).get(leo.key).name, 'Leo Brandt');
});

test('a team is joined once, and its charts appear by themselves', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const team = await ana.teams.createTeam('Third grade', keys([leo, mei]), ana.identity);
    const early = await teamChart(ana, team, 'edit', 'Early');
    await leo.refresh();
    const [invite] = await leo.sync.invitesOf(leo.identity);
    assert.deepEqual([invite.kind, invite.name, invite.byName, invite.role], ['team', 'Third grade', 'Ana', 'member']);
    assert.equal(await leo.chart(early), undefined);
    await leo.acceptAll();
    await leo.refresh();
    assert.deepEqual(await leo.rows(early), [[100, 5]]);
    const later = await teamChart(ana, team, 'view', 'Later');
    await ana.flush();
    await leo.refresh();
    assert.deepEqual([(await leo.chart(early)).acceptingEdits, (await leo.chart(later)).acceptingEdits], [true, false]);
    assert.deepEqual(await leo.sync.invitesOf(leo.identity), []);
    await leo.flush();
    await ana.refresh();
    const { members, name, isAdmin } = await ana.team(team);
    assert.deepEqual([name, isAdmin, members.map(m => [m.name, m.role, m.accepted]).sort()],
        ['Third grade', true, [['', 'member', false], ['Ana', 'admin', true], ['Leo', 'member', true]]]);
    assert.deepEqual((await leo.team(team)).members.map(m => m.name).sort(), ['Ana', 'Leo']);
    assert.deepEqual((await ana.access(early)).teams.map(t => [t.name, t.role]), [['Third grade', 'edit']]);
    assert.equal(Object.values((await leo.chart(later)).teamNames)[0], 'Third grade');
    const tablet = await otherBrowser(leo);
    await tablet.refresh();
    assert.deepEqual(await tablet.rows(early), [[100, 5]]);
});

test('a team joined on one device is there on the others, with its charts', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const tablet = await otherBrowser(leo);
    const team = await ana.teams.createTeam('Third grade', [leo.key], ana.identity);
    const id = await teamChart(ana, team);
    for (const b of [leo, tablet]) {
        await b.refresh();
        assert.deepEqual((await b.sync.invitesOf(b.identity)).map(invite => invite.name), ['Third grade']);
    }
    await leo.acceptAll();
    await tablet.refresh();
    assert.deepEqual([await tablet.sync.invitesOf(tablet.identity), await tablet.rows(id)], [[], [[100, 5]]]);
});

test('only the team asks to be accepted, not each of its charts, and neither is fetched again', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const team = await ana.teams.createTeam('Third grade', [leo.key], ana.identity);
    await teamChart(ana, team);
    await leo.refresh();
    assert.deepEqual((await leo.sync.invitesOf(leo.identity)).map(invite => invite.kind), ['team']);
    const before = server.requests.length;
    await leo.refresh();
    assert.deepEqual(server.requests.slice(before).map(r => r.path).filter(path => path.endsWith('/fetch')), []);
    await ana.change(await teamChart(ana, team), { touches: [], removes: true, apply: () => true });
    await leo.refresh();
    assert.deepEqual((await leo.sync.invitesOf(leo.identity)).map(invite => invite.kind), ['team']);
});

test('members write through the team, and a chart\'s other readers can check them', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const team = await teamOf(ana, [leo]);
    const id = await teamChart(ana, team);
    await ana.shareWith(id, [mei]);
    await mei.acceptAll();
    await leo.refresh();
    await leo.addRow(id, 200, 6);
    await leo.flush();
    assert.deepEqual((await leo.record(id)).unsent, {});
    await mei.addRow(id, 300, 7);
    await mei.flush();
    for (const b of [ana, mei, leo]) await b.refresh();
    await sameChart(id, ana, leo, mei);
    assert.deepEqual(await mei.rows(id), [[100, 5], [200, 6], [300, 7]]);
    assert.equal(await mei.team(team), undefined);
    assert.deepEqual((await mei.access(id)).teams.map(t => t.name), ['Third grade']);
});

test('an entry is sent again when the team has changed meanwhile', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const team = await teamOf(ana, [leo]);
    const id = await teamChart(ana, team);
    await leo.refresh();
    await ana.teams.addToTeam(team, [mei.key], ana.identity);
    await leo.addRow(id, 200, 6);
    await leo.flush();
    assert.deepEqual((await leo.record(id)).unsent, {});
    await ana.refresh();
    assert.deepEqual(await ana.rows(id), [[100, 5], [200, 6]]);
});

test('whoever joins later opens charts whose key was wrapped under an earlier team key', async () => {
    const [ana, leo, mei, sam] = await people('Ana', 'Leo', 'Mei', 'Sam');
    const team = await teamOf(ana, [leo, mei]);
    const theirs = await teamChart(leo, team, 'edit', 'Leo\'s');
    await ana.teams.removeFromTeam(team, [mei.key], ana.identity);
    await ana.teams.addToTeam(team, [sam.key], ana.identity);
    await sam.acceptAll();
    await sam.refresh();
    assert.deepEqual(await sam.rows(theirs), [[100, 5]]);
    await leo.refresh();
    await leo.addRow(theirs, 200, 1);
    await leo.flush();
    await sam.refresh();
    assert.deepEqual(await sam.rows(theirs), [[100, 5], [200, 1]]);
});

test('removing someone takes the team\'s charts from them and changes every key', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const team = await teamOf(ana, [leo, mei]);
    const own = await teamChart(ana, team, 'edit', 'Ana\'s');
    const theirs = await teamChart(mei, team, 'edit', 'Mei\'s');
    await leo.refresh();
    await leo.addRow(own, 200, 6);
    await ana.teams.removeFromTeam(team, [leo.key], ana.identity);
    await leo.flush();
    await leo.refresh();
    for (const id of [own, theirs]) assert.equal((await leo.record(id)).ended, 'removed');
    assert.deepEqual((await leo.record(own)).notice, { type: 'removed', unsent: true });
    assert.equal(await leo.team(team), undefined);
    const before = (await mei.state(theirs)).key.id;
    await mei.refresh();
    assert.notEqual((await mei.state(theirs)).key.id, before);
    await ana.refresh();
    const { state } = (await ana.store.teamsOf(ana.identity)).get(team);
    for (const [b, id] of [[ana, own], [mei, theirs]]) assert.equal((await b.record(id)).wrappedFor.teams[team], state.key.id);
    await mei.addRow(own, 300, 7);
    await mei.flush();
    await ana.refresh();
    assert.deepEqual(await ana.rows(own), [[100, 5], [300, 7]]);
});

test('someone with a chart in two ways has the higher role and keeps it through the other', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const team = await teamOf(ana, [leo]);
    const id = await teamChart(ana, team, 'view');
    await ana.shareWith(id, [leo], 'edit');
    await leo.acceptAll();
    await leo.refresh();
    assert.equal((await leo.chart(id)).acceptingEdits, true);
    await leo.sharing.removeOrLeaveChart(id, leo.identity);
    await leo.refresh();
    assert.ok(await leo.chart(id));
    assert.equal((await leo.chart(id)).acceptingEdits, false);
    await ana.sharing.removeFromChart(id, [team], ana.identity);
    await leo.refresh();
    assert.equal((await leo.record(id)).ended, 'removed');
});

test('an owner who leaves keeps their charts, and the team loses them', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const team = await teamOf(ana, [leo]);
    const id = await teamChart(leo, team);
    await ana.refresh();
    assert.deepEqual(await ana.rows(id), [[100, 5]]);
    await leo.teams.leaveTeam(team, leo.identity);
    assert.equal(await leo.team(team), undefined);
    assert.deepEqual((await leo.state(id)).teams, {});
    await ana.refresh();
    assert.equal((await ana.record(id)).ended, 'removed');
    assert.deepEqual((await ana.team(team)).members.map(m => m.name), ['Ana']);
});

test('the last admin has to choose another first', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const team = await teamOf(ana, [leo]);
    await assert.rejects(ana.teams.leaveTeam(team, ana.identity), /last_admin/);
    await ana.teams.setTeamRole(team, leo.key, 'admin', ana.identity);
    await ana.teams.leaveTeam(team, ana.identity);
    await leo.refresh();
    const { members, isAdmin } = await leo.team(team);
    assert.deepEqual([isAdmin, members.map(m => m.name)], [true, ['Leo']]);
    assert.notEqual(members, []);
});

test('deleting a team keeps every chart with its owner', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const team = await teamOf(ana, [leo]);
    const own = await teamChart(ana, team, 'edit', 'Ana\'s');
    const theirs = await teamChart(leo, team, 'edit', 'Leo\'s');
    await leo.refresh();
    await ana.refresh();
    await ana.teams.deleteTeam(team, ana.identity);
    await ana.refresh();
    await leo.refresh();
    assert.deepEqual([(await ana.state(own)).teams, (await leo.state(theirs)).teams], [{}, {}]);
    assert.deepEqual([(await leo.record(own)).ended, (await ana.record(theirs)).ended], ['removed', 'removed']);
    assert.equal(await leo.team(team), undefined);
});

test('a team link lets people in once an admin approves', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const team = await teamOf(ana, [leo]);
    const id = await teamChart(ana, team);
    await ana.teams.setTeamRole(team, leo.key, 'admin', ana.identity);
    const link = await ana.teams.teamLink(team, ana.identity);
    assert.equal(await mei.follow(link, 'Mei'), 'ok');
    await leo.refresh();
    const { requests } = await leo.team(team);
    assert.deepEqual(requests.map(r => [r.name, r.role]), [['Mei', 'member']]);
    await leo.sharing.approveRequests(leo.store.teamHolder(leo.key, team), [mei.key], leo.identity);
    await mei.refresh();
    await mei.refresh();
    assert.deepEqual(await mei.rows(id), [[100, 5]]);
    assert.equal((await mei.team(team)).name, 'Third grade');
    await mei.flush();
    await ana.refresh();
    const joined = (await ana.team(team)).members.find(m => m.name === 'Mei');
    assert.equal(joined.via, (await ana.team(team)).links[0].id);
    await ana.teams.deleteTeamLink(team, joined.via, ana.identity);
    await ana.flush();
    assert.deepEqual((await ana.team(team)).links, []);
});

test('two admins changing the team at once both get their change in', async () => {
    const [ana, leo, mei, sam] = await people('Ana', 'Leo', 'Mei', 'Sam');
    const team = await teamOf(ana, [leo]);
    await ana.teams.setTeamRole(team, leo.key, 'admin', ana.identity);
    await leo.refresh();
    await Promise.all([ana.teams.addToTeam(team, [mei.key], ana.identity), leo.teams.addToTeam(team, [sam.key], leo.identity)]);
    await ana.refresh();
    await leo.refresh();
    assert.deepEqual((await ana.team(team)).members.map(m => m.npub).sort(), keys([ana, leo, mei, sam]).sort());
    assert.equal((await ana.team(team)).record.state.text, (await leo.team(team)).record.state.text);
});

test('an admin removed meanwhile cannot change the team', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const team = await teamOf(ana, [leo]);
    await ana.teams.setTeamRole(team, leo.key, 'admin', ana.identity);
    await leo.refresh();
    await ana.teams.setTeamRole(team, leo.key, 'member', ana.identity);
    await assert.rejects(leo.teams.addToTeam(team, [mei.key], leo.identity), /no longer an admin/);
});

test('someone taken off a team and added again can join again', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    const team = await teamOf(ana, [leo, mei]);
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    await ana.shareWith(id, [], 'edit', [team]);
    await leo.refresh();
    await ana.teams.removeFromTeam(team, [leo.key], ana.identity);
    await ana.refresh();
    await leo.refresh();
    assert.equal(await leo.team(team), undefined);
    await ana.addRow(id, 200, 6);
    await ana.teams.addToTeam(team, [leo.key], ana.identity);
    await ana.sendAndRefresh();
    await leo.refresh();
    assert.deepEqual((await leo.sync.invitesOf(leo.identity)).map(invite => invite.name), ['Third grade']);
    await leo.acceptAll();
    await leo.refresh();
    assert.deepEqual([(await leo.team(team)).members.length, await leo.rows(id)], [3, [[100, 5], [200, 6]]]);
});
