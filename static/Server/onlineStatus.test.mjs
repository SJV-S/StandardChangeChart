import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const settle = () => new Promise(resolve => setTimeout(resolve, 5));

async function openPage(options = {}) {
    const page = { pings: 0, serverUp: true, reconnects: 0, visibility: 'visible', sockets: [], listeners: {}, usesServer: true, heard: {} };
    Object.assign(page, options);
    const listen = (name, run) => { (page.listeners[name] ??= new Set()).add(run); };
    const context = vm.createContext({
        AbortController, setTimeout, clearTimeout, console: { log() {}, warn() {} }, navigator: { onLine: true },
        setInterval: (run) => { page.minute = async () => { run(); await settle(); }; },
        window: { addEventListener: listen },
        document: { addEventListener: listen, removeEventListener() {}, get visibilityState() { return page.visibility; } },
        io: () => {
            const socket = { connected: true, on() {}, emit() {}, connect() {}, disconnect() { this.connected = false; } };
            page.sockets.push(socket);
            return socket;
        },
    });
    const mocks = {
        '../SCC/config.js': { TIMING_MS: { HEALTH_PING_INTERVAL: 60000, HEALTH_PING_TIMEOUT: 5000 }, APP_VERSION: '1' },
        '../SCC/eventBus.js': { EVENTS: { SYNC_SERVER_RECONNECTED: 'back', SYNC_READY: 'ready', USER_PREFERENCE_CHANGED: 'preference' }, eventBus: { emit() { page.reconnects++; }, subscribe(event, run) { page.heard[event] = run; } } },
        './client-api.js': { api: async () => { page.pings++; if (!page.serverUp) throw new Error('down'); return { ok: true }; } },
        '../SCC/util/pages.js': { serverOrigin: () => 'https://scc.test' },
        './crypto.js': { signText: async () => '' },
        './init.js': { migrateOnServer: async () => {}, isSyncEnabled: () => page.usesServer, SERVER_USE: 'server' },
    };
    const modules = new Map();
    const load = async (name) => {
        if (!modules.has(name)) {
            const mock = mocks[name];
            modules.set(name, mock
                ? new vm.SyntheticModule(Object.keys(mock), function () { for (const [key, value] of Object.entries(mock)) this.setExport(key, value); }, { context })
                : new vm.SourceTextModule(await readFile(new URL(name, import.meta.url), 'utf8'), { context }));
        }
        return modules.get(name);
    };
    const status = await load('./onlineStatus.js');
    await status.link(load);
    await status.evaluate();
    await settle();
    page.isOnline = status.namespace.isOnline;
    page.statusText = () => status.namespace.getStatusText().text;
    page.turn = async (on) => { page.usesServer = on; page.heard.preference({ key: 'server' }); await settle(); };
    page.socket = modules.get('./identitySocket.js').namespace;
    page.show = async (visibility) => { page.visibility = visibility; for (const run of page.listeners.visibilitychange) run(); await settle(); };
    page.pingsIn = async (run) => { const before = page.pings; await run(); return page.pings - before; };
    return page;
}

const connect = (page, userId) => page.socket.connectIdentity({ userId }, () => {});

test('a page checks once when it opens, and each minute while it is visible without a live connection', async () => {
    const page = await openPage();
    assert.equal(page.pings, 1);
    assert.equal(await page.pingsIn(page.minute), 1);
});

test('no check while any connection is live, and checks again once none is', async () => {
    const page = await openPage();
    connect(page, 'ana');
    connect(page, 'bot');
    page.sockets[0].connected = false;
    assert.equal(await page.pingsIn(page.minute), 0);
    page.sockets[1].connected = false;
    assert.equal(await page.pingsIn(page.minute), 1);
});

test('a hidden page that never connected doesn\'t check until it is shown', async () => {
    const page = await openPage();
    await page.show('hidden');
    assert.equal(await page.pingsIn(page.minute), 0);
    assert.equal(await page.pingsIn(() => page.show('visible')), 1);
});

test('a hidden page whose connection dropped notices the server going and coming back', async () => {
    const page = await openPage();
    connect(page, 'ana');
    await page.show('hidden');
    page.sockets[0].connected = false;
    page.serverUp = false;
    await page.minute();
    assert.equal(page.isOnline(), false);
    page.serverUp = true;
    await page.minute();
    assert.deepEqual([page.isOnline(), page.reconnects], [true, 1]);
});

test('while the server is thought to be away, a page keeps checking even with a live connection', async () => {
    const page = await openPage();
    page.serverUp = false;
    await page.minute();
    page.serverUp = true;
    connect(page, 'ana');
    await page.show('hidden');
    await page.minute();
    assert.deepEqual([page.isOnline(), page.reconnects], [true, 1]);
});

test('with the server off a page never checks or connects, and turning it on counts as the server coming back', async () => {
    const page = await openPage({ usesServer: false });
    connect(page, 'ana');
    await page.minute();
    await page.show('visible');
    page.heard.ready();
    await settle();
    assert.deepEqual([page.pings, page.sockets.length, page.isOnline(), page.statusText()], [0, 0, false, 'v1 · not using our server']);
    await page.turn(true);
    assert.deepEqual([page.pings, page.reconnects, page.isOnline()], [1, 1, true]);
    await page.turn(false);
    assert.equal(await page.pingsIn(page.minute), 0);
});
