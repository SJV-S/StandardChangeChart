import { after, before, beforeEach, test } from 'node:test';
import { Agent, Browser, Server, assert, newPrivateKey } from './testBench.mjs';

let server;
before(() => { server = new Server(); });
beforeEach(() => { server.requests.length = 0; });
after(() => server.stop());

const browser = async (name, options = {}) => {
    const b = await new Browser(server, name, { privateKey: newPrivateKey(), ...options }).start();
    b.requests = await b.load('static/Server/contactRequests.js');
    return b;
};
const otherBrowser = b => browser(b.displayName, { privateKey: b.privateKey });
const people = (...names) => Promise.all(names.map(name => browser(name)));
const add = (b, other, fields = {}) => b.requests.addByCode({ npub: other.key, name: other.displayName, ...fields }, b.identity);
const cards = async b => (await b.requests.contactRequestsOf(b.identity)).map(({ npub, name }) => [npub, name]);
const contacts = async b => [...(await b.contacts.contactsOf(b.identity)).values()].map(({ npub, name, label }) => [npub, name, ...(label ? [label] : [])]);
const onServer = () => server.control('sql', { query: 'SELECT sender, recipient, declined, text FROM contact_requests' });
const pushed = b => server.requests.filter(r => r.browser === b.name && r.path === '/api/groups/push').flatMap(r => r.body.items).filter(item => item.type.startsWith('contact_'));

test('whoever is added is asked, and accepting puts each in the other\'s contacts', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    assert.equal(await add(ana, leo, { label: 'Leo from 3B' }), true);
    await ana.flush();
    assert.equal(JSON.stringify(await onServer()).includes('Leo from 3B'), false);
    await leo.refresh();
    assert.deepEqual([await cards(leo), await contacts(leo)], [[[ana.key, 'Ana']], []]);

    const tablet = await otherBrowser(leo);
    await tablet.refresh();
    assert.equal((await cards(tablet)).length, 1);
    await leo.requests.acceptContactRequests([ana.key], leo.identity);
    assert.deepEqual([await cards(leo), await contacts(leo), await contacts(ana)], [[], [[ana.key, 'Ana']], [[leo.key, 'Leo', 'Leo from 3B']]]);
    await leo.flush();
    await tablet.refresh();
    assert.deepEqual([await cards(tablet), await contacts(tablet), await onServer()], [[], [[ana.key, 'Ana']], []]);
    await ana.refresh();
    assert.deepEqual(await cards(ana), []);
});

test('nobody is asked about someone they have already, or when both add each other', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    await leo.contacts.addContacts([{ npub: ana.key, name: 'Ana' }], leo.identity);
    await add(ana, leo);
    await ana.flush();
    await leo.refresh();
    assert.deepEqual([await cards(leo), await onServer()], [[], []]);

    await add(ana, mei);
    await add(mei, ana);
    await Promise.all([ana.flush(), mei.flush()]);
    await Promise.all([ana.refresh(), mei.refresh()]);
    assert.deepEqual([await cards(ana), await cards(mei), await onServer()], [[], [], []]);
});

test('adding someone whose request waits accepts it, and asks them nothing', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    await add(ana, leo);
    await ana.flush();
    await leo.refresh();
    assert.equal(await add(leo, ana, { name: '' }), false);
    await leo.flush();
    assert.deepEqual([await cards(leo), await contacts(leo), await onServer()], [[], [[ana.key, 'Ana']], []]);
    assert.deepEqual(pushed(leo).map(item => item.type), ['contact_answer']);
});

test('a decline holds for later requests, and the sender hears nothing of it', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    await add(ana, leo);
    await ana.flush();
    await leo.refresh();
    await leo.requests.declineContactRequests([ana.key], leo.identity);
    await add(ana, leo);
    await ana.flush();
    await leo.refresh();
    assert.deepEqual([await cards(leo), await contacts(leo), await onServer()], [[], [], [[ana.key, leo.key, 1, null]]]);
    assert.deepEqual([ana.toasts, await contacts(ana)], [[], [[leo.key, 'Leo']]]);
    await add(leo, ana);
    await leo.flush();
    await ana.refresh();
    assert.deepEqual([await cards(ana), await onServer()], [[], []]);
});

test('someone added without a connection is asked once there is one, unless they were deleted before', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    ana.offline = true;
    await add(ana, leo);
    await add(ana, mei);
    await assert.rejects(ana.flush());
    await ana.contacts.deleteContact(mei.key, ana.identity);
    ana.offline = false;
    await ana.flush();
    await Promise.all([leo.refresh(), mei.refresh()]);
    assert.deepEqual([await cards(leo), await cards(mei)], [[[ana.key, 'Ana']], []]);

    leo.offline = true;
    await assert.rejects(leo.requests.declineContactRequests([ana.key], leo.identity));
    assert.equal((await cards(leo)).length, 1);
    await leo.requests.acceptContactRequests([ana.key], leo.identity);
    assert.deepEqual([await cards(leo), (await onServer()).length], [[], 1]);
    leo.offline = false;
    await leo.refresh();
    assert.deepEqual([await cards(leo), await onServer()], [[], []]);
});

test('only the user adding someone by their code asks them', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const id = await ana.newChart();
    await ana.shareWith(id, [leo]);
    await leo.acceptAll();
    await leo.flush();
    await ana.refresh();
    assert.deepEqual([(await contacts(leo)).length, pushed(ana), pushed(leo)], [1, [], []]);
});

test('requests the server makes up, or shows again after the answer, reach nobody', async () => {
    const [ana, leo, eve] = await people('Ana', 'Leo', 'Eve');
    await add(ana, leo);
    await ana.flush();
    const [[, , , text]] = await onServer();
    const { body } = server.requests.findLast(r => r.browser === 'Ana' && r.body?.items?.some(item => item.type === 'contact_request'));
    const { request } = body.items.find(item => item.type === 'contact_request');
    assert.equal(request.text, text);
    const take = async (b, ...listed) => { await b.requests.takeContactRequests(listed, b.identity); return cards(b); };
    assert.deepEqual(await take(leo, { npub: eve.key, ...request }), []);
    assert.deepEqual(await take(leo, { npub: ana.key, ...request, text: text.replace('"at":', '"at":1') }, { npub: ana.key }, null, 3), []);
    assert.deepEqual(await take(eve, { npub: ana.key, ...request }), []);
    assert.deepEqual(await take(leo, { npub: ana.key, ...request }), [[ana.key, 'Ana']]);
    await leo.requests.declineContactRequests([ana.key], leo.identity);
    assert.deepEqual(await take(leo, { npub: ana.key, ...request }), []);
});

test('a server that does not know requests yet breaks nothing, and gets them later', async () => {
    const [ana, leo] = await people('Ana', 'Leo');
    const real = server.ask;
    server.ask = async (message) => {
        const items = message.path === '/api/groups/push' && JSON.parse(message.body).items;
        const answer = await real.call(server, items?.some?.(item => item.type.startsWith('contact_')) ? { ...message, path: '/api/groups', method: 'GET' } : message);
        if (!answer.body) return answer;
        const { contact_requests, ...body } = JSON.parse(answer.body);
        if (items && items.some(item => item.type.startsWith('contact_'))) return { status: 200, body: JSON.stringify({ epoch: 'x', now: Date.now(), results: items.map(() => ({ status: 'invalid', error: 'unknown type' })) }) };
        return { ...answer, body: JSON.stringify(body) };
    };
    try {
        await add(ana, leo);
        await ana.flush();
        await ana.refresh();
        assert.equal(pushed(ana).length, 1);
    } finally {
        server.ask = real;
    }
    const later = await browser('Ana', { privateKey: ana.privateKey, device: ana });
    await later.flush();
    await leo.refresh();
    assert.deepEqual(await cards(leo), [[ana.key, 'Ana']]);
});

test('too many requests waiting are said once, and the contact stays', async () => {
    const [ana, leo, mei] = await people('Ana', 'Leo', 'Mei');
    await server.control('config', { key: 'MAX_CONTACT_REQUESTS', value: 1 });
    try {
        await add(ana, leo);
        await add(ana, mei);
        await ana.flush();
        await ana.flush();
        assert.equal(ana.toasts.filter(message => /hasn't been told yet/.test(message)).length, 1);
        assert.equal((await contacts(ana)).length, 2);
    } finally {
        await server.control('config', { key: 'MAX_CONTACT_REQUESTS', value: 100 });
    }
});

test('an agent sees who added it, and its answer reaches the app', async () => {
    const [ana, eve] = await Promise.all([browser('Ana'), browser('Eve', { displayName: 'Ana' })]);
    const { npubOf } = await ana.load('static/Server/crypto.js');
    const hermes = await new Agent(server, 'Hermes', { privateKey: newPrivateKey() }).start();
    try {
        for (const b of [ana, eve]) { await b.requests.addByCode({ npub: hermes.key, name: 'Hermes' }, b.identity); await b.flush(); }
        assert.match(await hermes.do('invites'), /'Ana' \(not a contact, npub1\w+\) added you as a contact\n/);
        assert.match(await hermes.do('whoami'), /"contactRequests": 2/);
        assert.match((await hermes.run('accept')).out, /from different people/);
        assert.match((await hermes.run('accept', 'Ana')).out, /no invite matches/);
        assert.match(await hermes.do('decline', npubOf(eve.key)), /Declined 'Ana' as a contact/);
        assert.match(await hermes.do('accept', npubOf(ana.key)), /'Ana' is in your contacts/);
        assert.equal(await hermes.do('invites'), 'no invites');
        const app = await browser('Hermes', { privateKey: hermes.privateKey });
        await app.refresh();
        assert.deepEqual([await contacts(app), await cards(app)], [[[ana.key, 'Ana']], []]);
        await ana.requests.addByCode({ npub: hermes.key, name: 'Hermes' }, ana.identity);
        await ana.flush();
        assert.equal(await hermes.do('invites'), 'no invites');
        assert.equal((await onServer()).filter(([sender]) => sender === ana.key).length, 0);
    } finally {
        await hermes.stop();
    }
});
