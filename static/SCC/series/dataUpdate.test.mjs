import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const ROOT = new URL('../', import.meta.url);
const noop = () => {};
const camel = name => name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());

/** Just enough of a page for the boxes of Edit entries. */
function fakeDocument() {
    const elements = new Map();
    const document = {
        activeElement: null,
        getElementById: (id) => {
            if (!elements.has(id)) elements.set(id, element());
            return elements.get(id);
        },
        querySelector: selector => document.querySelectorAll(selector)[0] ?? null,
        querySelectorAll: (selector) => {
            const [, rest] = selector.match(/^#data-entry-block (.+)$/) ?? [];
            return rest ? document.getElementById('data-entry-block').querySelectorAll(rest) : [];
        },
        createElement: () => element(), addEventListener: noop,
    };
    function element(dataset = {}, value = '') {
        const listeners = {};
        const made = {
            dataset, value, style: {}, children: [], textContent: '', html: '',
            classList: { contains: () => true, add: noop, remove: noop, toggle: noop },
            addEventListener: (name, listener) => { listeners[name] = listener; },
            fire: (name, event = {}) => listeners[name]?.({ target: made, ...event }),
            appendChild(child) { this.children.push(...child.children); },
            matches: () => true,
            querySelectorAll(selector) {
                const [, name, wanted] = selector.match(/^\[data-([\w-]+)(?:="([^"]*)")?\]$/) ?? [];
                return this.children.filter(child => !name || (wanted === undefined ? camel(name) in child.dataset : child.dataset[camel(name)] === wanted));
            },
            querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
            focus() { document.activeElement = made; },
            setSelectionRange(start, end) { Object.assign(made, { selectionStart: start, selectionEnd: end }); },
        };
        Object.defineProperty(made, 'innerHTML', {
            get: () => made.html,
            set(html) {
                if (made.children.includes(document.activeElement)) document.activeElement = null;
                made.html = html;
                made.children = [...html.matchAll(/<input[^>]*>/g)].map(([tag]) => element(
                    Object.fromEntries([...tag.matchAll(/data-([\w-]+)="([^"]*)"/g)].map(([, name, given]) => [camel(name), given])), tag.match(/value="([^"]*)"/)?.[1]));
            },
        });
        return made;
    }
    return document;
}

async function page() {
    const document = fakeDocument();
    const toasts = [];
    const context = vm.createContext({ console, structuredClone, crypto, document, setTimeout: () => 0, clearTimeout: noop, location: { protocol: 'https:', origin: 'https://scc.test', pathname: '/', search: '', hash: '' } });
    const mocks = {
        'ui/toaster.js': { createToast: ({ message }) => { toasts.push(message); } },
        'series/traceStyles.js': { showRenameSeriesModal: noop },
        'series/entryVisibility.js': { offerToShowEntry: noop, offerToShowHidden: noop },
        'engine/liveChart.js': { getEngine: () => null },
    };
    const modules = new Map();
    const moduleAt = url => modules.get(url) ?? modules.set(url, create(url)).get(url);
    async function create(url) {
        const mock = mocks[url.slice(ROOT.href.length)];
        if (!mock) return new vm.SourceTextModule(await readFile(new URL(url), 'utf8'), { context, identifier: url });
        return new vm.SyntheticModule(Object.keys(mock), function () { for (const [name, value] of Object.entries(mock)) this.setExport(name, value); }, { context, identifier: url });
    }
    const load = async (path) => {
        const module = await moduleAt(new URL(path, ROOT).href);
        if (module.status === 'unlinked') await module.link((specifier, from) => moduleAt(new URL(specifier, from.identifier).href));
        if (module.status === 'linked') await module.evaluate();
        return module.namespace;
    };
    const { chartState } = await load('chartState.js');
    const { eventBus, EVENTS } = await load('eventBus.js');
    const silos = await load('util/silos.js');
    const entry = await load('series/dataEntry.js');
    const update = await load('series/dataUpdate.js');
    const start = new Date(2026, 0, 4);
    chartState.hasTimestamps = true;
    chartState.minuteChart = false;
    silos.setSiloStartDate(chartState, 0, start);
    const noon = Math.floor(new Date(2026, 0, 6, 12) / 1000);
    const setRows = (rows) => {
        chartState.series = {
            xValues: rows.map(([, minutes]) => noon + minutes * 60), siloIds: rows.map(() => 0), timing: rows.map(() => 1),
            corrects: rows.map(([, , count]) => count), errors: rows.map(() => null), ids: rows.map(([id]) => id.padEnd(5, '0')).join(''),
        };
    };
    entry.setEntryDateInActiveSilo(new Date(2026, 0, 6));
    update.init();
    const block = document.getElementById('data-entry-block');
    const box = () => block.querySelector('[data-count-series="corrects"]');
    return {
        chartState, eventBus, EVENTS, entry, update, setRows, document, toasts, block, box,
        shown: () => document.getElementById('current-timestamp-display').textContent,
        show: () => eventBus.emit(EVENTS.NAV_DATA_SUBTAB_SWITCH, { subtab: 'previous' }),
        type: (value) => { box().focus(); box().value = value; box().fire('input'); box().setSelectionRange(value.length, value.length); },
    };
}

test('a received change leaves Edit entries on the same entry, with what was typed', async () => {
    const p = await page();
    p.setRows([['a', 0, 1], ['b', 1, 2], ['c', 2, 3]]);
    p.show();
    p.update.adjustTimestamp(-1);
    assert.match(p.shown(), /3 of 3/);
    p.type('37');
    p.setRows([['new', -5, 9], ['a', 0, 1], ['b', 1, 2], ['c', 2, 4]]);
    p.eventBus.emit(p.EVENTS.STORAGE_CHART_LOADED);
    assert.match(p.shown(), /4 of 4/);
    assert.equal(p.box().value, '37');
    assert.equal(p.document.activeElement, p.box());
    assert.equal(p.box().selectionStart, 2);
    p.update.updateCurrentEntry();
    assert.deepEqual(Array.from(p.chartState.series.corrects), [9, 1, 2, 37]);
    p.setRows([['new', -5, 9], ['a', 0, 1], ['b', 1, 2], ['c', 2, 40]]);
    p.eventBus.emit(p.EVENTS.STORAGE_CHART_LOADED);
    assert.equal(p.box().value, '40');
});

test('an entry that is gone is said to be, and Delete and Update leave the others alone', async () => {
    const p = await page();
    p.setRows([['a', 0, 1], ['b', 1, 2], ['c', 2, 3]]);
    p.show();
    p.update.adjustTimestamp(1);
    p.type('5');
    p.setRows([['a', 0, 1], ['c', 2, 3]]);
    p.eventBus.emit(p.EVENTS.STORAGE_CHART_LOADED);
    p.eventBus.emit(p.EVENTS.UI_TRACE_STYLE_CHANGED);
    assert.match(p.block.html, /no longer here/);
    p.update.deleteCurrentEntry();
    p.update.updateCurrentEntry();
    assert.deepEqual(Array.from(p.chartState.series.corrects), [1, 3]);
    p.update.adjustTimestamp(1);
    assert.match(p.shown(), /2 of 2/);
    assert.equal(p.box().value, '3');
    p.setRows([]);
    p.eventBus.emit(p.EVENTS.STORAGE_CHART_LOADED);
    assert.match(p.block.html, /no longer here/);
    p.show();
    assert.match(p.block.html, /No data available/);
});

test('pasted text that is not a number stays out, and numbers as people write them come in', async () => {
    const p = await page();
    const paste = (data) => {
        let isRefused = false;
        const target = { value: '7', style: {}, focus: noop };
        p.entry.refusePastedText({ data, target, cancelable: true, preventDefault: () => { isRefused = true; } });
        assert.equal(target.value, '7');
        return isRefused;
    };
    for (const text of ['1 of 2', '-5', '\u22125', '3e5', '(5)', '12\t15', '5 100 7', 'twelve']) assert.equal(paste(text), true, text);
    assert.equal(p.toasts[0], 'Can\'t read "1 of 2" as a number.');
    for (const text of ['12', ' 12\n', '12,5', '.5', '1,234,567', '1.234.567', '1 234', '1\u00a0234,5', '1\u202f234\u202f567', '1\'234.5', '-', 'x']) assert.equal(paste(text), false, text);
});
