// Run: node --experimental-vm-modules --test static/Server/accountLink.test.mjs
import test, { after } from 'node:test';
import { assert, Browser, newPrivateKey, Server } from './testBench.mjs';

const server = new Server();
after(() => server.stop());

const person = name => new Browser(server, name, { privateKey: newPrivateKey() }).start();

/** A device with only the account the app makes by itself, or with none, as a phone has it. */
async function newDevice(name) {
    const device = await person(name);
    device.links = await device.load('static/Server/accountLink.js');
    return device;
}

const namesOf = async (device) => {
    const all = await (await device.init.openIdentityDb()).getAll('identities');
    return all.sort((a, b) => Number(b.primary) - Number(a.primary) || a.displayName.localeCompare(b.displayName)).map(r => `${r.displayName}${r.primary ? ' (main)' : ''}${r.active ? ' (in use)' : ''}`);
};

/** Go on as a page does after it has taken accounts in. */
async function useAccounts(device) {
    device.init.resetSync();
    await device.init.initServerSync();
    device.identity = device.init.getActiveIdentity();
    device.key = device.identity.publicKey;
}

async function account(device, userId) {
    return device.init.getIdentityKeyMaterial(userId);
}

const partsOf = url => ({ linkId: new URL(url).pathname.split('/').at(-1), secret: new URL(url).hash.slice(1) });

test('connecting a phone brings every account, with its charts and contacts', async () => {
    const computer = await newDevice('Maya');
    const clinic = await computer.init.createSubIdentity('Reading clinic', 'Both');
    const clinicKeys = await account(computer, clinic.userId);
    const own = await computer.newChart('Words read');
    await computer.addRow(own, 1000, 12);
    await computer.contacts.addContacts([{ npub: 'a'.repeat(64), name: 'Sam' }], computer.identity);
    await computer.refresh();
    const second = new Browser(server, 'Reading clinic', { privateKey: clinicKeys.privateKey, device: computer });
    await second.start();
    const theirs = await second.newChart('Self-care steps');
    await second.refresh();
    await computer.init.setActiveIdentity(computer.identity.userId);

    const { linkId, secret } = partsOf((await computer.links.createAccountLink()).url);
    const phone = await newDevice('Unnamed');
    assert.equal(await phone.links.hasNoAccountYet(), true);
    await phone.links.takeAccounts(await phone.links.redeemAccountLink(linkId, secret));
    assert.deepEqual(await namesOf(phone), ['Maya (main) (in use)', 'Reading clinic']);
    assert.equal(await phone.links.hasNoAccountYet(), false);

    await useAccounts(phone);
    await phone.refresh();
    assert.equal(phone.key, computer.key);
    assert.deepEqual(await phone.rows(own), [[1000, 12]]);
    assert.deepEqual([...(await phone.contacts.contactsOf(phone.identity)).values()].map(c => c.name), ['Sam']);
    const other = await account(phone, clinic.userId);
    await phone.sync.refreshAll(other);
    assert.equal((await phone.chart(theirs)).chartName, 'Self-care steps');

    await assert.rejects(phone.links.redeemAccountLink(linkId, secret), /not found/i);
});

test('a new computer gets everything from the phone, also what the server lost', async () => {
    const phone = await newDevice('Jonas');
    const id = await phone.newChart('Kept on the phone');
    await phone.addRow(id, 500, 7);
    await phone.refresh();
    await server.control('snapshot', { name: 'before' });
    const late = await phone.newChart('Lost by the server');
    await phone.addRow(late, 600, 8);
    await phone.refresh();
    await server.control('restore', { name: 'before', epoch: 'later' });

    const computer = await newDevice('Unnamed');
    const link = computer.links.askPhoneForAccounts();
    const waiting = computer.links.awaitAccounts(link, new AbortController().signal);
    await phone.links.giveAccounts(link);
    await phone.refresh();
    await computer.links.takeAccounts(await waiting);
    await useAccounts(computer);
    await computer.refresh();
    assert.deepEqual(await namesOf(computer), ['Jonas (main) (in use)']);
    assert.deepEqual([await computer.rows(id), await computer.rows(late)], [[[500, 7]], [[600, 8]]]);
});

test('accounts that were in use stay when others come in', async () => {
    const computer = await newDevice('Maya');
    const phone = await newDevice('Priya');
    await phone.newChart('Her own');
    const { linkId, secret } = partsOf((await computer.links.createAccountLink()).url);
    await phone.links.takeAccounts(await phone.links.redeemAccountLink(linkId, secret));
    assert.deepEqual(await namesOf(phone), ['Maya (main) (in use)', 'Priya']);

    const again = partsOf((await computer.links.createAccountLink()).url);
    await phone.links.takeAccounts(await phone.links.redeemAccountLink(again.linkId, again.secret));
    assert.deepEqual(await namesOf(phone), ['Maya (main) (in use)', 'Priya']);
});

test('many accounts with many states still fit in one link', async () => {
    const computer = await newDevice('Maya');
    for (let i = 0; i < 12; i++) await computer.init.createSubIdentity(`Account ${i}`, 'Both');
    const { openChartsDb } = await computer.load('static/Server/chartsDb.js');
    const db = await openChartsDb();
    const all = await (await computer.init.openIdentityDb()).getAll('identities');
    const state = JSON.stringify({ kind: 'chart', key: { n: 2 } });
    for (const { nostrPublicKey: key } of all) {
        for (let i = 0; i < 60; i++) await db.put('sync', { id: crypto.randomUUID(), kind: 'chart', group: crypto.randomUUID().replaceAll('-', ''), identityKey: key, owner: key, state: { text: state }, chain: ['f'.repeat(64)], ended: 'left' });
    }
    const { linkId, secret } = partsOf((await computer.links.createAccountLink()).url);
    const phone = await newDevice('Unnamed');
    const { others, states } = await phone.links.redeemAccountLink(linkId, secret);
    assert.equal(others.length, 12);
    assert.ok(Object.keys(states).length > 0);
});

test('a new name reaches the account\'s other devices, and an older one doesn\'t come back', async () => {
    const computer = await newDevice('Maya');
    const { linkId, secret } = partsOf((await computer.links.createAccountLink()).url);
    const phone = await newDevice('Unnamed');
    await phone.links.takeAccounts(await phone.links.redeemAccountLink(linkId, secret));
    await useAccounts(phone);

    await computer.sync.renameIdentity(computer.identity, 'Maya Brandt');
    await computer.sendAndRefresh();
    await phone.refresh();
    assert.equal(phone.init.getDisplayNameCached(), 'Maya Brandt');

    await phone.sync.renameIdentity(phone.identity, 'Maya B.');
    await phone.sendAndRefresh();
    await computer.refresh();
    await phone.refresh();
    assert.deepEqual([computer.init.getDisplayNameCached(), phone.init.getDisplayNameCached()], ['Maya B.', 'Maya B.']);
    assert.deepEqual([...(await computer.contacts.contactsOf(computer.identity)).keys()], []);
});
