// Simulated browsers for the sync tests: each has its own modules, storage and clock, and talks to the real group routes.
import strict from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { CURRENT_SCHEMA_VERSION } from '../SCC/import/jsonBackwardsCompatibility.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** The folder of the agents' client. */
export const CLIENT = path.join(ROOT, 'Agents/hermes/scc/scc-charts/scripts');

export class Server {
    constructor() {
        this.process = spawn(path.join(ROOT, '.venv/bin/python'), [path.join(ROOT, 'scripts/group_test_bridge.py'), String(CURRENT_SCHEMA_VERSION)], { stdio: ['pipe', 'pipe', 'inherit'] });
        this.waiting = new Map();
        this.count = 0;
        this.online = true;
        this.requests = [];
        this.listeners = new Map();
        createInterface({ input: this.process.stdout }).on('line', (line) => {
            const { id, events, ...answer } = JSON.parse(line);
            for (const [event, data, room] of events) for (const listen of this.listeners.get(room) ?? []) listen(event, data);
            this.waiting.get(id)(answer);
            this.waiting.delete(id);
        });
    }

    ask(message) {
        return new Promise((resolve) => {
            const id = ++this.count;
            this.waiting.set(id, resolve);
            this.process.stdin.write(`${JSON.stringify({ id, ...message })}\n`);
        });
    }

    control = (control, fields = {}) => this.ask({ control, ...fields }).then(answer => answer.result);

    async fetch(browser, url, { method = 'GET', headers = {}, body } = {}) {
        if (!this.online || browser.offline) throw new TypeError('fetch failed');
        const { pathname, search } = new URL(url);
        this.requests.push({ browser: browser.name, path: pathname, body: body && JSON.parse(body) });
        const { status, body: text } = await this.ask({ method, path: pathname + search, headers, body });
        return new Response(status === 204 ? null : text, { status, headers: { 'Content-Type': 'application/json' } });
    }

    stop() {
        this.process.stdin.end();
    }
}

/** IndexedDB as idb wraps it: one write transaction at a time, and none survives waiting for anything else. */
class FakeDb {
    data = {};
    keyPaths = {};
    lastWrite = Promise.resolve();
    objectStoreNames = { contains: name => name in this.data };

    createObjectStore(name, { keyPath } = {}) {
        this.data[name] = new Map();
        this.keyPaths[name] = keyPath;
    }

    transaction(names, mode = 'readonly') {
        const scope = [names].flat();
        const before = this.lastWrite;
        let pending = 0;
        let finished = false;
        let finish;
        const done = new Promise((resolve) => { finish = resolve; });
        if (mode === 'readwrite') this.lastWrite = before.then(() => done);
        const settle = () => setImmediate(() => {
            if (pending || finished) return;
            finished = true;
            finish();
        });
        before.then(settle);
        const request = (store, action) => {
            if (!scope.includes(store)) throw new Error(`"${store}" is not in this transaction`);
            if (finished) throw new Error(`TransactionInactiveError on "${store}"`);
            pending++;
            return before.then(() => structuredClone(action(this.data[store]))).finally(() => { pending--; settle(); });
        };
        const writable = () => { if (mode !== 'readwrite') throw new Error('ReadOnlyError'); };
        const objectStore = name => ({
            get: key => request(name, rows => rows.get(key)),
            getAll: () => request(name, rows => [...rows.values()]),
            getAllKeys: () => request(name, rows => [...rows.keys()]),
            getKey: key => request(name, rows => (rows.has(key) ? key : undefined)),
            count: () => request(name, rows => rows.size),
            put: (value, key) => { writable(); const row = structuredClone(value); return request(name, rows => { rows.set(this.keyPaths[name] ? row[this.keyPaths[name]] : key, row); }); },
            delete: (key) => { writable(); return request(name, rows => { rows.delete(key); }); },
            clear: () => { writable(); return request(name, rows => { rows.clear(); }); },
        });
        return { objectStore, store: objectStore(scope[0]), done };
    }

    get = (store, key) => this.transaction(store).store.get(key);
    getAll = store => this.transaction(store).store.getAll();
    getAllKeys = store => this.transaction(store).store.getAllKeys();
    getKey = (store, key) => this.transaction(store).store.getKey(key);
    count = store => this.transaction(store).store.count();
    put = (store, value, key) => this.transaction(store, 'readwrite').store.put(value, key);
    delete = (store, key) => this.transaction(store, 'readwrite').store.delete(key);
}

const sources = new Map();

export class Browser {
    /**
     * @param {Server} server
     * @param {string} name
     * @param {{privateKey: string, displayName?: string, clockMs?: number, device?: Browser, migration?: string}} options `device`
     *     shares its storage, as another tab or account of it; `migration` makes this the next version of the app, whose schema
     *     comes from that function
     */
    constructor(server, name, { privateKey, displayName = name, clockMs = 0, device, migration }) {
        Object.assign(this, { server, name, privateKey, displayName, clockMs, migration, toasts: [], events: [], offline: false });
        this.databases = device?.databases ?? new Map();
    }

    async start() {
        const browser = this;
        class ShiftedDate extends Date {
            constructor(...args) { super(...(args.length ? args : [Date.now() + browser.clockMs])); }
            static now() { return Date.now() + browser.clockMs; }
        }
        this.context = vm.createContext({
            crypto, TextEncoder, TextDecoder, CompressionStream, DecompressionStream, Response, Blob, URL, URLSearchParams, atob, btoa, structuredClone,
            console: { ...console, warn: (...args) => this.toasts.push(['warn', ...args]), log() {} },
            Date: ShiftedDate, setTimeout: (run, ms) => setTimeout(run, ms / 1000), clearTimeout,
            location: { protocol: 'https:', origin: 'https://scc.test', pathname: '/', search: '', hash: '' }, navigator: {}, queueMicrotask,
            window: { addEventListener() {}, innerWidth: 1280 }, document: { addEventListener() {}, visibilityState: 'visible' }, sessionStorage: new Map(),
            fetch: (url, options) => server(this).fetch(this, url, options),
        });
        vm.runInContext('delete Map.groupBy; delete Object.groupBy;', this.context);
        this.modules = new Map();
        this.init = await this.load('static/Server/init.js');
        const accounts = await this.init.openIdentityDb();
        const alone = !await accounts.count('identities');
        const record = this.init.identityRecord(await this.init.identityKeysFromPayload({ nostrPrivateKey: this.privateKey }), this.displayName, 'Both', { primary: alone, active: alone });
        await accounts.put('identities', record);
        await this.init.initServerSync();
        this.identity = await this.init.setActiveIdentity(record.userId);
        this.key = this.identity.publicKey;
        const { openChartsDb } = await this.load('static/Server/chartsDb.js');
        this.db = await openChartsDb();
        const { eventBus, EVENTS } = await this.load('static/SCC/eventBus.js');
        for (const event of [EVENTS.SYNC_CHART_UPDATED, EVENTS.SYNC_CHART_REMOVED]) eventBus.subscribe(event, data => this.events.push([event, data]), true);
        this.pieces = await this.load('static/SCC/storage/pieces.js');
        this.countSeries = await this.load('static/SCC/series/countSeries.js');
        this.sync = await this.load('static/Server/groupSync.js');
        this.store = await this.load('static/Server/groupStore.js');
        this.states = await this.load('static/Server/groupState.js');
        this.stream = await this.load('static/Server/groupStream.js');
        this.formats = await this.load('static/Server/groupFormats.js');
        this.write = await this.load('static/Server/groupWrite.js');
        this.network = await this.load('static/Server/groupNetwork.js');
        this.sharing = await this.load('static/Server/sharing.js');
        this.teams = await this.load('static/Server/teams.js');
        this.protocol7 = await this.load('static/Server/protocol7.js');
        this.contacts = await this.load('static/Server/contacts.js');
        return this;
    }

    set syncEnabled(on) {
        this.init.setUserPreference('syncAllChartsToServer', on);
    }

    openDB = async (name, version, { upgrade }) => {
        if (!this.databases.has(name)) {
            const db = new FakeDb();
            upgrade(db);
            this.databases.set(name, db);
        }
        return this.databases.get(name);
    };

    mocks = {
        'static/lib/idb.js': () => ({ openDB: this.openDB }),
        'static/SCC/ui/toaster.js': () => ({ createToast: options => { this.toasts.push(options.message); return { remove() {} }; }, createConfirmToast: () => {} }),
        'static/SCC/engine/liveChart.js': () => ({ getEngine: () => null }),
        'static/Server/identitySocket.js': () => ({ connectIdentity: (_, callback) => { this.hear = callback; }, disconnectIdentity() {}, connectedUserIds: () => [], isAnySocketLive: () => false }),
    };

    async load(file) {
        const module = await this.link(file);
        if (module.status === 'unlinked') await module.link((specifier, from) => this.link(this.resolve(specifier, from.identifier)));
        if (module.status === 'linked') await module.evaluate();
        return module.namespace;
    }

    resolve = (specifier, from) => (specifier.startsWith('/') ? specifier.slice(1) : path.join(path.dirname(from), specifier));

    async link(file) {
        if (!this.modules.has(file)) this.modules.set(file, this.create(file));
        return this.modules.get(file);
    }

    async create(file) {
        const mock = this.mocks[file]?.();
        if (mock) {
            return new vm.SyntheticModule(Object.keys(mock), function () { for (const [name, value] of Object.entries(mock)) this.setExport(name, value); }, { context: this.context, identifier: file });
        }
        if (!sources.has(file)) sources.set(file, await readFile(path.join(ROOT, file), 'utf8'));
        return new vm.SourceTextModule(this.migration ? this.nextVersionOf(file) : sources.get(file), { context: this.context, identifier: file });
    }

    nextVersionOf(file) {
        const source = sources.get(file);
        if (file !== 'static/SCC/import/jsonBackwardsCompatibility.js') return source;
        const next = source.replace(`CURRENT_SCHEMA_VERSION = ${CURRENT_SCHEMA_VERSION};`, `CURRENT_SCHEMA_VERSION = ${CURRENT_SCHEMA_VERSION + 1};`)
            .replace('PIECE_MIGRATIONS = {};', `PIECE_MIGRATIONS = { ${CURRENT_SCHEMA_VERSION}: ${this.migration} };`);
        strict.equal(next.length, source.length + this.migration.length + 6);
        return next;
    }

    /** Make a chart as `createChart` does, without a group yet. */
    async newChart(name = 'Reading') {
        const id = crypto.randomUUID();
        const chart = {
            ...this.pieces.emptyChart(), id, chartName: name, chartType: 'Daily', _schemaVersion: CURRENT_SCHEMA_VERSION, publicKey: this.key,
            traceStyles: {}, lineStyles: { trend: {} }, PhaseLines: {}, AimLines: {}, CelLines: {}, notes: [], shared: false, acceptingEdits: false, lastModified: 1,
        };
        chart.series.corrects = [];
        chart.series.errors = [];
        this.pieces.versionCountSeries(chart);
        await this.db.put('charts', chart);
        await this.db.put('sync', this.store.newRecord({ id, identityKey: this.key }));
        return id;
    }

    /** The storage a chart page uses, with the chart open. */
    async openChart(id) {
        this.storage ??= await this.load('static/SCC/storage/chartStorage.js');
        this.undo ??= await this.load('static/SCC/storage/undoStack.js');
        await this.storage.initStorage();
        return id && this.storage.loadChart(id);
    }

    chart = id => this.db.get('charts', id);
    record = id => this.db.get('sync', id);

    /** Change a chart as its page would, then save. */
    async edit(id, change) {
        return this.store.writeOwn(this.store.chartHolder(id), (stored) => {
            const before = this.pieces.piecesOf(stored);
            const page = structuredClone(stored);
            change(page);
            return this.pieces.changesSince(before, this.pieces.piecesOf(page));
        });
    }

    addRow = (id, xValue, corrects) => this.edit(id, page => this.countSeries.appendObservation(page, { xValue, siloId: 0, timing: 1, counts: { corrects } }));

    rename = (id, name) => this.edit(id, (page) => { page.chartName = name; });

    async share(id) {
        const group = await this.formats.chartGroupId(this.key, id);
        await this.sync.createGroup(this.store.chartHolder(id), { group, kind: 'chart' }, this.identity);
        return group;
    }

    /** Share charts as the Share dialog does. */
    shareWith = (ids, people, role = 'edit', teams = []) => this.sharing.shareCharts([ids].flat(), { people: people.map(p => p.key), teams, role }, this.identity);
    state = async id => this.stream.stateOf(await this.record(id));
    access = async id => this.sharing.accessTo(id, this.identity, await this.contacts.contactsOf(this.identity));
    team = async id => (await this.teams.listTeams(this.identity, await this.contacts.contactsOf(this.identity))).find(team => team.id === id);

    /** Open a join link and ask to be let in. */
    async follow({ url }, name = this.displayName) {
        const [, group, link] = new URL(url).pathname.match(/^\/join\/([0-9a-f]+)\/([0-9a-f]+)$/);
        return this.sharing.joinThroughLink(group, link, this.formats.readLinkFragment(new URL(url).hash.slice(1)), name, this.identity);
    }

    change = (id, change, options) => this.sync.changeGroup(this.store.chartHolder(id), change, this.identity, options);
    invite = (id, people, role = 'edit') => this.change(id, this.states.addMembers(people.map(p => p.key), role));
    /** The app sends what is left right after a refresh; waiting for it here keeps tests from racing with it. */
    refresh = async () => {
        await this.sync.refreshAll(this.identity, () => this.protocol7.switchCharts(this.identity));
        await this.flush();
    };
    flush = () => this.sync.flush(this.identity);
    sendAndRefresh = async () => { await this.flush(); await this.refresh(); };

    async acceptAll() {
        await this.refresh();
        await this.sync.acceptInvites((await this.sync.invitesOf(this.identity)).map(invite => invite.group), this.identity);
    }

    async rows(id) {
        const chart = await this.chart(id);
        const { corrects } = chart.series;
        return chart.series.xValues.map((x, i) => [x, Array.isArray(corrects) ? corrects[i] : corrects]);
    }
}

const server = browser => browser.server;

const plain = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/** Each simulated browser has its own Object and Array, so values are compared by what they hold. */
export const assert = Object.assign((...args) => strict(...args), strict, {
    deepEqual: (actual, expected, message) => strict.deepEqual(plain(actual), plain(expected), message),
});

/** What every copy of a chart must agree on. */
export async function agreedContent(browser, id) {
    const chart = await browser.chart(id);
    const { expandChart } = await browser.load('static/SCC/storage/compactJson.js');
    expandChart(chart);
    return JSON.parse(JSON.stringify({ pieces: Object.fromEntries([...browser.pieces.piecesOf(chart)].sort()), v: chart._v ?? {}, deleted: chart._deleted ?? {} }));
}

const OLD_KEY = '00112233445566778899aabbccddeeff'.repeat(2);

/** A chart as protocol 7 had it, at schema 32, where a constant column is stored as one value. */
export function oldChart(owner, fields = {}) {
    return {
        id: crypto.randomUUID(), _schemaVersion: 32, chartKey: OLD_KEY, publicKey: owner.key, ownerName: owner.name, chartName: 'Reading', chartType: 'Daily',
        series: { xValues: [200, 100], siloIds: 0, timing: 1, corrects: [6, 5], errors: null }, traceStyles: {}, lineStyles: { trend: {} },
        PhaseLines: {}, notes: [{ text: 'hello', author: 'x', timestamp: 5 }], collaborators: [], shared: false, acceptingEdits: false, lastModified: 9,
        _sections: { series: 10, chartName: 10, notes: 10 }, ...fields,
    };
}

/** A P-256 key someone had before Nostr, and the record with which both keys say that it became their Nostr key. */
export async function oldKeyOf(b) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const oldKey = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64');
    const text = `scc-identity-migration-v1\n${oldKey}\n${b.key}`;
    const { signText } = await b.load('static/Server/crypto.js');
    const oldSig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(text));
    return { oldKey, record: { old_key: oldKey, nostr_key: b.key, nostr_sig: await signText(b.identity, text), old_sig: Buffer.from(oldSig).toString('base64') } };
}

/** Store a protocol-7 chart on the server as `author` pushed it. */
export async function seedProtocol7(server, chart, owner, { mode = 'private', rev = 3, author = owner, members = [], left = [], migrated = [] } = {}) {
    const { signText, nostrWrapKey, sha256Bytes, decodeB64 } = await owner.load('static/Server/crypto.js');
    const { encryptCompressed } = await owner.load('static/Server/compress.js');
    const key = await crypto.subtle.importKey('raw', Buffer.from(OLD_KEY, 'hex'), 'AES-GCM', true, ['encrypt', 'decrypt']);
    const { chartKey, publicKey, shared, acceptingEdits, ...content } = chart;
    const data = await encryptCompressed(key, content, `${chart.id}:${rev}`);
    const access = await Promise.all([owner, ...members, ...left].map(async b => ({
        key: b.key, wrapped_key: await nostrWrapKey(key, b.privateKey, b.key, chart.id), ...(b === owner ? {} : { scope: mode }),
        ...(left.includes(b) ? { left_at: 50, left_sig: await signText(b.identity, `tc2-left\n${chart.id}\n50`), wrapped_key: '' } : {}),
    })));
    await server.control('protocol7', {
        owner: owner.key, access, migrated,
        chart: {
            chart_uuid: chart.id, rev, hv: 2, mode, owner_key: owner.key, author_key: author.key, data,
            header_sig: await signText(owner.identity, `tc2-header\n${chart.id}\n2\n${mode}\n${owner.key}`),
            signature: await signText(author.identity, `tc2-content\n${chart.id}\n${rev}\n${await sha256Bytes(decodeB64(data))}`),
        },
    });
}

/** The agents' client, scc.py, as a process with an account of its own. It reaches the test server over HTTP. */
export class Agent {
    /** @param {Server} server @param {string} name @param {{privateKey: string}} options */
    constructor(server, name, { privateKey }) {
        Object.assign(this, { server, name, privateKey, path: process.env.PATH });
    }

    async start() {
        this.http = createServer(async (request, response) => {
            let body = '';
            for await (const chunk of request) body += chunk;
            const { method, url, headers } = request;
            this.server.requests.push({ browser: this.name, path: url, body: body && JSON.parse(body) });
            const answer = await this.server.ask({ method, path: url, headers, body: body || undefined });
            response.writeHead(answer.status, { 'Content-Type': 'application/json' });
            response.end(answer.body);
        });
        await new Promise(resolve => this.http.listen(0, '127.0.0.1', resolve));
        this.home = await mkdtemp(path.join(tmpdir(), 'scc-agent-'));
        this.url = `http://127.0.0.1:${this.http.address().port}`;
        const { nostrPublicKey, sha256 } = await import('./crypto.js');
        this.key = nostrPublicKey(this.privateKey);
        await writeFile(this.file('identity.json'), JSON.stringify({
            serverUrl: this.url, userId: await sha256(this.key), displayName: this.name, nostrPrivateKey: this.privateKey, serverMigrated: true,
        }));
        return this;
    }

    file = name => path.join(this.home, name);

    /** @param {...string} args @returns {Promise<{code: number, out: string}>} what the command printed */
    run = (...args) => this.python(path.join(CLIENT, 'scc.py'), ...args);

    /** @param {string} script @param {...string} args @returns {Promise<{code: number, out: string}>} */
    python(script, ...args) {
        return new Promise((resolve) => {
            execFile(path.join(ROOT, '.venv/bin/python'), [script, ...args],
                { env: { PATH: this.path, SCC_IDENTITY_FILE: this.file('identity.json') } },
                (error, stdout, stderr) => resolve({ code: error?.code ?? 0, out: `${stdout}${stderr}`.trim() }));
        });
    }

    /** @param {string} code @param {string} input @param {...string} args @returns {Promise<string>} what some Python printed */
    feed(code, input, ...args) {
        return new Promise((resolve, reject) => {
            const run = execFile(path.join(ROOT, '.venv/bin/python'), ['-c', code, ...args], { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
            run.stdin.end(input);
        });
    }

    /** @returns {Promise<string>} what a command printed that has to work */
    async do(...args) {
        const { code, out } = await this.run(...args);
        strict.equal(code, 0, `scc.py ${args.join(' ')}: ${out}`);
        return out;
    }

    async write(name, text) {
        await writeFile(this.file(name), text);
        return this.file(name);
    }

    async stop() {
        this.http.close();
        await rm(this.home, { recursive: true });
    }
}

let people = 0;
export const newPrivateKey = () => String(++people).padStart(8, '0').padStart(64, '3');
