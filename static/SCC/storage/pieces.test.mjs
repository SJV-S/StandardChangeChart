import test from 'node:test';
import assert from 'node:assert/strict';
import {
    piecesOf, writePieces, mergePieces, fullStateOf, newerThan, changesSince, writeOwnChanges, baseOf, baseAfterSave, receivedSince,
    emptyChart, versionCountSeries, isWritablePiece, startWithoutHistory, listedPieces, NO_VERSION
} from './pieces.js';
import { fillRowIds, newRowId, ROW_ID_LENGTH } from '../series/rowIds.js';
import { MAX_COUNT_SERIES, appendObservation, apartOf, createCountSeries, getCountSeriesIds, hideCountSeries, removeObservation } from '../series/countSeries.js';

const plain = value => JSON.parse(JSON.stringify(value));
const NOW = 1_800_000_000_000;

function chart() {
    const c = {
        id: 'chart-1', _schemaVersion: 33, chartName: 'Reading', chartType: 'Daily', chartCapacity: 280, chartWindow: 140,
        celerationZoom: 1, yDecades: [-3, 3], siloMode: 'timeSlice', siloWidthUnits: 0, binDay: 1,
        Silos: [{ id: 0, label: null, startDate: '2026-12-06T05:00:00.000Z' }],
        series: { xValues: [], siloIds: [], timing: [], ids: '' }, traceStyles: {}, lineStyles: { phase: { color: 'red' }, trend: {} },
        PhaseLines: {}, AimLines: {}, CelLines: {}, LineCuts: {}, TextNotes: {}, notes: [], memberNames: {},
        chartKey: 'secret', publicKey: 'owner', shared: true, acceptingEdits: true, lastModified: 5,
    };
    createCountSeries(c, { id: 'corrects', preset: 'corrects' });
    createCountSeries(c, { id: 'errors', preset: 'errors' });
    versionCountSeries(c);
    return c;
}

function addRow(c, xValue, counts) {
    appendObservation(c, { xValue, siloId: 0, timing: 1, counts });
}

/** A device: its stored record, its page and the page's base. */
class Device {
    constructor(record, clock = () => NOW) {
        this.record = structuredClone(record);
        this.page = structuredClone(record);
        this.base = baseOf(this.page);
        this.clock = clock;
        this.lastMs = 0;
        this.sent = [];
    }

    save() {
        const changes = changesSince(this.base.pieces, piecesOf(this.page));
        const { written, lastMs } = writeOwnChanges(this.record, changes, { now: this.clock(), lastMs: this.lastMs });
        this.lastMs = lastMs;
        this.base = baseAfterSave(this.base, piecesOf(this.page), written);
        const entry = { pieces: [], deleted: [] };
        for (const [key, [version, value]] of written) {
            if (value === undefined) entry.deleted.push([JSON.parse(key), version]);
            else entry.pieces.push([JSON.parse(key), version[0] ? version : 0, JSON.parse(value)]);
        }
        this.sent.push(plain(entry));
        return entry;
    }

    receive(entry) {
        mergePieces(this.record, plain(entry));
        this.save();
        const changes = receivedSince(this.record, this.base);
        writePieces(this.page, changes, this.record._v);
        this.base = baseOf(this.page);
        this.base.versions = { ...this.record._v };
        this.base.deleted = { ...this.record._deleted };
        return changes;
    }
}

const content = c => ({ pieces: Object.fromEntries([...piecesOf(c)].sort()), v: c._v ?? {}, deleted: c._deleted ?? {} });
const sameContent = (a, b) => assert.deepEqual(content(a), content(b));

test('a chart survives being split into pieces and written back', () => {
    const c = chart();
    addRow(c, 100, { corrects: 5 });
    addRow(c, 50, { corrects: 2, errors: 1 });
    c.PhaseLines['1765400000000'] = { id: 1765400000000, text: 'Start' };
    c.notes.push({ id: 7, text: 'b', timestamp: 2 }, { id: 5, text: 'a', timestamp: 1 });
    const copy = emptyChart();
    mergePieces(copy, plain(fullStateOf(c)));
    sameContent(copy, c);
    assert.deepEqual(copy.series.xValues, [50, 100]);
    assert.deepEqual(copy.series.errors, [1, null]);
    assert.deepEqual(copy.notes.map(n => n.id), [5, 7]);
    assert.equal(copy.chartKey, undefined);
});

test('rows that two devices add offline both stay', () => {
    const start = chart();
    const [a, b] = [new Device(start), new Device(start)];
    addRow(a.page, 100, { corrects: 5 });
    addRow(b.page, 100, { corrects: 6 });
    addRow(b.page, 200, { errors: 1 });
    const [fromA, fromB] = [a.save(), b.save()];
    a.receive(fromB);
    b.receive(fromA);
    sameContent(a.record, b.record);
    assert.deepEqual([...a.record.series.corrects].sort(), [5, 6, null]);
    assert.deepEqual(piecesOf(a.page), piecesOf(a.record));
    assert.deepEqual(a.record.series.xValues, [100, 100, 200]);
});

test('the most recent change to one value wins, on every device', () => {
    const start = chart();
    const a = new Device(start, () => NOW);
    const b = new Device(start, () => NOW + 5000);
    a.page.chartName = 'From A';
    b.page.chartName = 'From B';
    const [fromA, fromB] = [a.save(), b.save()];
    a.receive(fromB);
    b.receive(fromA);
    assert.equal(a.page.chartName, 'From B');
    assert.equal(b.page.chartName, 'From B');
});

test('an edit made after seeing a value beats it even when the clock is behind', () => {
    const start = chart();
    const a = new Device(start, () => NOW + 3600_000);
    const b = new Device(start, () => NOW);
    a.page.chartName = 'Ahead';
    b.receive(a.save());
    b.page.chartName = 'After it';
    a.receive(b.save());
    assert.equal(a.page.chartName, 'After it');
});

test('a deleted row stays deleted, and one edited elsewhere afterwards comes back', () => {
    const start = chart();
    addRow(start, 100, { corrects: 5 });
    const a = new Device(start, () => NOW);
    const b = new Device(start, () => NOW + 1000);
    removeObservation(a.page, 0);
    const fromA = a.save();
    a.receive(fullStateOf(start));
    assert.deepEqual(a.page.series.xValues, []);
    b.page.series.corrects[0] = 9;
    const fromB = b.save();
    b.receive(fromA);
    a.receive(fromB);
    sameContent(a.record, b.record);
    assert.deepEqual(a.page.series.corrects, [9]);
});

test('deleting a count series does not overwrite newer edits to its rows', () => {
    const start = chart();
    addRow(start, 100, { corrects: 5, errors: 2 });
    const a = new Device(start, () => NOW);
    const b = new Device(start, () => NOW + 1000);
    delete a.page.series.errors;
    delete a.page.traceStyles.errors;
    delete a.page.lineStyles.trend.errors;
    const fromA = a.save();
    assert.deepEqual(fromA.pieces, []);
    assert.deepEqual(fromA.deleted.map(([key]) => key).sort(), [['series', 'errors'], ['style', 'errors']]);
    b.page.series.corrects[0] = 7;
    const fromB = b.save();
    a.receive(fromB);
    b.receive(fromA);
    sameContent(a.record, b.record);
    assert.deepEqual(a.page.series.corrects, [7]);
    assert.equal(a.page.series.errors, undefined);
});

test('undoing a deleted series sends its values again', () => {
    const start = chart();
    addRow(start, 100, { corrects: 5, errors: 2 });
    const [a, b] = [new Device(start), new Device(start)];
    const before = structuredClone(a.page);
    delete a.page.series.errors;
    delete a.page.traceStyles.errors;
    b.receive(a.save());
    a.page = before;
    b.receive(a.save());
    assert.deepEqual(b.page.series.errors, [2]);
    sameContent(a.record, b.record);
});

test('merging in any order, with repeats, gives one chart', () => {
    const start = chart();
    for (let i = 0; i < 6; i++) addRow(start, i, { corrects: i });
    let tick = 0;
    const devices = Array.from({ length: 3 }, () => new Device(start, () => NOW + (tick = (tick * 7 + 13) % 50)));
    const random = (() => { let s = 42; return n => (s = (s * 1103515245 + 12345) % 2147483648) % n; })();
    for (let step = 0; step < 120; step++) {
        const d = devices[random(3)];
        const { page } = d;
        const action = random(6);
        if (action === 0) addRow(page, random(10), { corrects: random(9) });
        else if (action === 1 && page.series.xValues.length) {
            const index = random(page.series.xValues.length);
            removeObservation(page, index);
        } else if (action === 2 && page.series.xValues.length) page.series.corrects[random(page.series.xValues.length)] = random(99);
        else if (action === 3) page.chartName = `name ${random(99)}`;
        else if (action === 4) page.AimLines[String(random(3) + 1)] = { id: 1, y: random(50) };
        else delete page.AimLines[String(random(3) + 1)];
        d.save();
        if (random(4) === 0) {
            const from = devices[random(3)];
            const sent = from.sent[random(from.sent.length || 1)];
            if (sent) d.receive(sent);
        }
    }
    const entries = devices.flatMap(d => d.sent);
    for (const d of devices) {
        for (const entry of entries.slice().sort(() => random(3) - 1)) d.receive(entry);
        for (const entry of entries.slice(0, 20)) d.receive(entry);
    }
    sameContent(devices[0].record, devices[1].record);
    sameContent(devices[1].record, devices[2].record);
    for (const d of devices) assert.deepEqual(piecesOf(d.page), piecesOf(d.record));
});

test('two different rows made under one key end up the same on both devices', () => {
    const start = chart();
    const [a, b] = [new Device(start), new Device(start)];
    for (const [device, corrects] of [[a, 5], [b, 6]]) {
        appendObservation(device.page, { xValue: 100, siloId: 0, timing: 1, counts: { corrects, errors: 1 } });
        device.page.series.ids = 'abcde';
    }
    const [fromA, fromB] = [a.save(), b.save()];
    a.receive(fromB);
    b.receive(fromA);
    sameContent(a.record, b.record);
    assert.deepEqual([a.page.series.corrects, b.page.series.corrects], [[6], [6]]);
    assert.equal(newerThan(b.record, start).size, 1);
    const behind = structuredClone(start);
    mergePieces(behind, plain(fromA));
    assert.equal(newerThan(b.record, behind).size, 1);
    assert.equal(newerThan(behind, b.record).size, 0);
});

test('a page keeps received changes it has not shown yet', () => {
    const start = chart();
    const [a, b] = [new Device(start), new Device(start)];
    b.page.chartUrl = 'example.org';
    mergePieces(a.record, plain(b.save()));
    a.page.chartName = 'Mine';
    a.save();
    assert.equal(a.record.chartUrl, 'example.org');
    assert.equal(a.record.chartName, 'Mine');
    assert.deepEqual([...receivedSince(a.record, a.base)], [['["chartUrl"]', '"example.org"']]);
});

test('newerThan finds what another copy lacks or holds older', () => {
    const start = chart();
    addRow(start, 100, { corrects: 5 });
    const a = new Device(start);
    a.page.chartName = 'New';
    addRow(a.page, 200, { corrects: 1 });
    removeObservation(a.page, 0);
    a.save();
    const newer = newerThan(a.record, start);
    assert.deepEqual([...newer.keys()].map(key => JSON.parse(key)[0]).sort(), ['chartName', 'row', 'row']);
    assert.equal([...newer.values()].filter(([version]) => version === NO_VERSION).length, 1);
    assert.equal(newerThan(start, a.record).size, 0);
});

test('count series keep the order they were added in', () => {
    const start = chart();
    const a = new Device(start);
    createCountSeries(a.page, { id: 'series-zz', name: 'First' });
    createCountSeries(a.page, { id: 'series-aa', name: 'Second' });
    const b = new Device(start);
    b.receive(a.save());
    assert.deepEqual(Object.keys(b.page.series).filter(id => id.startsWith('series-')), ['series-zz', 'series-aa']);
    assert.deepEqual(Object.keys(b.page.series).slice(-4), ['corrects', 'errors', 'series-zz', 'series-aa']);
});

test('row IDs are filled in once and rows at one time keep the order they were added in', () => {
    const series = { xValues: [5, 5, 5, 7], siloIds: [0, 0, 0, 0], timing: [1, 1, 1, 1] };
    assert.ok(fillRowIds(series));
    assert.ok(!fillRowIds(series));
    assert.equal(series.ids.length, 4 * ROW_ID_LENGTH);
    const atFive = series.ids.match(/.{5}/g).slice(0, 3);
    assert.deepEqual([...atFive].sort((a, b) => a < b ? -1 : 1), atFive);
    const ids = ['00000'];
    for (let i = 0; i < 9000; i++) ids.push(newRowId(ids.slice(-1)));
    assert.equal(new Set(ids).size, ids.length);
    assert.match(newRowId(['zzzzz']), /^[0-9A-Za-z]{5}$/);
});

test('pieces that could reach outside a chart are refused', () => {
    const c = chart();
    const before = content(c);
    const version = [NOW + 1, 'attacker'];
    const hostile = [
        [['chartKey'], 'x'], [['publicKey'], 'x'], [['shared'], false], [['id'], 'x'], [['__proto__'], { a: 1 }], [['series'], {}],
        [['_v'], {}], [['line', '__proto__', '1'], {}], [['line', 'Silos', '1'], {}], [['frame', 'constructor'], {}],
        [['style', '__proto__'], {}], [['series', 'xValues'], true], [['series', 'ids'], true], [['note', '4'], { id: 5 }],
        [['row', '5:abcde'], [6, 0, 1, {}]], [['row', 'x:abcde'], [5, 0, 1, {}]], [['row', '5:abcd'], [5, 0, 1, {}]],
        [['unknown', 'x'], 1], ['chartName', 'x'], [[], 1], [['member', 'k'], { a: 1 }],
    ];
    mergePieces(c, { pieces: hostile.map(([key, value]) => [key, version, value]), deleted: [[['frame', 'silos'], version], [['series', 'timing'], version]] });
    assert.deepEqual(content(c), before);
    assert.ok(!isWritablePiece(['frame', 'silos'], undefined));
    mergePieces(c, { pieces: [[['chartName'], [1.5, 'x'], 'x'], [['chartName'], ['9', 'x'], 'x'], [['chartName'], [-1, 'x'], 'x'], [['chartName'], null, 'x']] });
    assert.deepEqual(content(c), before);
});

test('a chart made from another starts without its history', () => {
    const c = chart();
    c.memberNames = { key: 'Ana' };
    const a = new Device(c);
    a.page.chartName = 'Changed';
    a.save();
    startWithoutHistory(a.record);
    assert.equal(a.record._deleted, undefined);
    assert.equal(a.record.memberNames, undefined);
    assert.deepEqual(Object.keys(a.record._v), ['["series","corrects"]', '["series","errors"]']);
});

test('lists of pieces merge by the same rule', () => {
    const contacts = listedPieces(([kind, id], value) => kind === 'contact' && typeof id === 'string' && (value === undefined || typeof value.name === 'string'));
    const a = { pieces: {} };
    const b = { pieces: {} };
    const add = (list, id, value, now) => writeOwnChanges(list, new Map([[JSON.stringify(['contact', id]), value && JSON.stringify(value)]]), { now }, contacts);
    add(a, 'ana', { name: 'Ana' }, NOW);
    add(b, 'ana', { name: 'Ana', label: 'Dr. A' }, NOW + 1);
    add(b, 'leo', { name: 'Leo' }, NOW);
    mergePieces(a, plain(fullStateOf(b, contacts)), contacts);
    mergePieces(b, plain(fullStateOf(a, contacts)), contacts);
    assert.deepEqual(plain(a), plain(b));
    assert.equal(a.pieces['["contact","ana"]'].label, 'Dr. A');
    add(a, 'leo', null, NOW + 5);
    mergePieces(b, plain(fullStateOf(a, contacts)), contacts);
    assert.deepEqual(Object.keys(b.pieces), ['["contact","ana"]']);
    mergePieces(b, { pieces: [[['chartName'], [NOW + 9, 'x'], 'x']] }, contacts);
    assert.deepEqual(Object.keys(b.pieces), ['["contact","ana"]']);
});

const accepted = (key, value, version = [9, 'aaaaaaaa']) => {
    const chart = emptyChart();
    return mergePieces(chart, value === undefined ? { deleted: [[key, version]] } : { pieces: [[key, version, value]] }).size === 1;
};

test('a piece of the wrong kind is left out, whoever sends it', () => {
    for (const [key, value] of [
        [['chartName'], 'x'], [['chartName'], null], [['credits'], { 0: 'x' }], [['tags'], ['a']], [['someday'], [{ new: 1 }]], [['minuteChart'], true],
        [['row', '5:abcde'], [5, 0, null, { corrects: '__SKIP__', errors: 1.5 }]], [['note', '7'], { id: 7 }], [['note', 'x'], { id: 'x' }],
        [['frame', 'silos'], { Silos: [{ id: 0 }], binDay: null }], [['style', 'corrects'], { styles: {} }],
    ]) assert.ok(accepted(key, value), JSON.stringify([key, value]));
    for (const [key, value] of [
        [['chartName'], ['x']], [['chartName'], 5], [['credits'], 'x'], [['tags'], 'a'], [[''], 1], [['legend'], []], [[], 1], [['chartName', 5], 'x'],
        [['row', '5:abcde'], [5, -1, 1, {}]], [['row', '5:abcde'], [5, 0, '1', {}]], [['row', '5:abcde'], [5, 0, 1, { corrects: 'x' }]], [['row', '5:abcde'], [5, 0, 1, { xValues: 1 }]],
        [['row', '5.0:abcde'], [5, 0, 1, {}]], [['note', '7'], { id: ['7'] }], [['frame', 'silos'], { Silos: 5 }], [['style', 'corrects'], { styles: 5 }], [['series', '12'], true],
        [['someday'], 1 / 0], [['someday'], JSON.parse('{"__proto__": 1}')], [['someday'], JSON.parse(`${'['.repeat(40)}${']'.repeat(40)}`)],
        [['someday'], 'x'.repeat(300_000)], [['someday'], '\u00e9'.repeat(50_000)], [['x'.repeat(2000)], 1],
    ]) assert.ok(!accepted(key, value), JSON.stringify([key, value]).slice(0, 100));
});

test('a version is a whole number with eight letters or digits, or none', () => {
    for (const version of [0, [1, ''], [2 ** 53 - 1, 'Aa0Zz9xx']]) assert.ok(accepted(['chartName'], 'x', version));
    for (const version of [1, [0, 'aaaaaaaa'], [1.5, 'aaaaaaaa'], [2 ** 53, 'aaaaaaaa'], [5, 'aaa'], [5, 'aaaaaaa\n'], [5, '\u{1f600}\u{1f600}\u{1f600}\u{1f600}'], ['5', 'aaaaaaaa'], null, [5]]) {
        assert.ok(!accepted(['chartName'], 'x', version), JSON.stringify(version));
    }
});

test('of two values with one version the same one wins everywhere', () => {
    const winner = (a, b) => {
        const chart = emptyChart();
        for (const value of [a, b]) mergePieces(chart, { pieces: [[['someday'], [5, 'aaaaaaaa'], value]] });
        return chart.someday;
    };
    for (const [smaller, greater] of [['a', 'b'], [10, 9], ['\u{1f600}', '\ufffd'], [{ 10: 0, 9: 0 }, { 9: 0, 10: 1 }], [{ b: 1, a: 1 }, { a: 2, b: 0 }], [1e21, 9]]) {
        assert.deepEqual([winner(smaller, greater), winner(greater, smaller)], [greater, greater]);
    }
});

test('values an old chart holds in another type are sent in the right one', () => {
    const pieces = piecesOf({ ...emptyChart(), chartName: 7, credits: ['a', 'b'], chartWindow: '140', legend: 'x', series: { xValues: [5, 6], siloIds: [0.5, 0], timing: ['2', ''], corrects: ['3', 'x'], ids: 'aaaaabbbbb' } });
    const value = (...key) => JSON.parse(pieces.get(JSON.stringify(key)) ?? 'null');
    assert.deepEqual([value('chartName'), value('credits'), value('frame', 'chart'), value('legend')], ['7', { 0: 'a', 1: 'b' }, { chartWindow: 140 }, null]);
    assert.deepEqual([value('row', '5:aaaaa'), value('row', '6:bbbbb')], [[5, 0, 2, { corrects: 3 }], [6, 0, null, {}]]);
});

/** The same small random numbers in every run. */
function randomFrom(seed) {
    return (below) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % below; };
}
const wholeOf = c => plain({ pieces: Object.fromEntries([...piecesOf(c)].map(([key, value]) => [key, JSON.parse(value)])), v: c._v ?? {}, deleted: c._deleted ?? {}, shown: getCountSeriesIds(c), columns: getCountSeriesIds(c).map(id => c.series[id]) });

test('entries that delete series and bring them back give the same chart in any order', () => {
    for (let seed = 1; seed <= 400; seed++) {
        const random = randomFrom(seed);
        const ids = ['a', 'b', 'c'];
        const entries = Array.from({ length: 12 }, (_, i) => {
            const id = ids[random(3)];
            const version = [random(12) + 1, 'aaaaaaa'.concat(random(3))];
            if (random(3) === 0) return { deleted: [[['series', id], version]] };
            if (random(2)) return { pieces: [[['series', id], version, true]] };
            return { pieces: [[['row', `${random(4)}:aaaaa`], random(3) ? version : 0, null]] };
        });
        for (const { pieces = [] } of entries) for (const piece of pieces) if (piece[0][0] === 'row') piece[2] = [Number(piece[0][1][0]), 0, 1, Object.fromEntries(ids.filter(() => random(2)).map(id => [id, random(9)]))];
        const merged = (order) => {
            const c = emptyChart();
            for (const entry of order) mergePieces(c, entry);
            return wholeOf(c);
        };
        const inOrder = merged(entries);
        assert.deepEqual(merged([...entries].reverse()), inOrder, `seed ${seed}`);
        assert.deepEqual(merged(entries.map(entry => [random(1000), entry]).sort((a, b) => a[0] - b[0]).map(([, entry]) => entry)), inOrder, `seed ${seed}`);
    }
});

test('a chart shows its first series only, whatever the order they come in, and the next one when one goes', () => {
    const many = MAX_COUNT_SERIES + 20;
    const pieces = [...Array.from({ length: many }, (_, i) => [['series', `s${i}`], [i + 1, ''], true]), [['row', '5:aaaaa'], 0, [5, 0, 1, { s0: 1, [`s${MAX_COUNT_SERIES}`]: 7 }]]];
    const [a, b] = [emptyChart(), emptyChart()];
    mergePieces(a, { pieces });
    for (const piece of [...pieces].reverse()) mergePieces(b, { pieces: [piece] });
    assert.deepEqual(wholeOf(a), wholeOf(b));
    assert.deepEqual([getCountSeriesIds(a).length, apartOf(a).series.length], [MAX_COUNT_SERIES, 20]);
    assert.equal(fullStateOf(a).pieces.length, pieces.length);
    mergePieces(a, { deleted: [[['series', 's0'], [9999, '']]] });
    assert.deepEqual(a.series[`s${MAX_COUNT_SERIES}`], [7]);
});

test('thousands of series and rows make no table of all of them', () => {
    const c = emptyChart();
    const pieces = [];
    for (let i = 0; i < 5000; i++) pieces.push([['series', `s${i}`], [i + 1, ''], true], [['row', `${i}:aaaaa`], 0, [i, 0, 1, {}]]);
    mergePieces(c, { pieces });
    assert.equal(getCountSeriesIds(c).reduce((cells, id) => cells + c.series[id].length, 0), MAX_COUNT_SERIES * 5000);
});

test('a full state leaves out the counts of deleted series, and whoever reads it lets go of them', () => {
    const c = chart();
    addRow(c, 5, { corrects: 3, errors: 4 });
    const other = structuredClone(c);
    for (const each of [c, other]) mergePieces(each, { deleted: [[['series', 'errors'], [9, 'aaaaaaaa']]] });
    assert.deepEqual(Object.values(apartOf(other).counts), [{ errors: 4 }]);
    const full = fullStateOf(c);
    assert.ok(!JSON.stringify(full.pieces.filter(([key]) => key[0] === 'row')).includes('errors'));
    mergePieces(other, full);
    assert.deepEqual(apartOf(other), { series: [], counts: {} });
    const copy = structuredClone(c);
    startWithoutHistory(copy);
    assert.deepEqual(apartOf(copy), { series: [], counts: {} });
});

test('a series that is brought back sends the rows with its counts, and one made anew has none of the old ones', () => {
    const c = chart();
    addRow(c, 5, { corrects: 3, errors: 4 });
    const before = structuredClone(c);
    writeOwnChanges(c, new Map([['["series","errors"]', null]]), { now: 50 });
    const { written } = writeOwnChanges(c, new Map([['["series","errors"]', 'true']]), { now: 60 });
    const newcomer = structuredClone(before);
    mergePieces(newcomer, { deleted: [[['series', 'errors'], [50, 'aaaaaaaa']]] });
    const joined = emptyChart();
    mergePieces(joined, fullStateOf(newcomer));
    const entry = { pieces: [...written].map(([key, [version, value]]) => [JSON.parse(key), version, JSON.parse(value)]) };
    mergePieces(joined, entry);
    assert.deepEqual([c.series.errors, joined.series.errors], [[4], [4]]);
    hideCountSeries(c, 'errors');
    createCountSeries(c, { id: 'errors' });
    assert.deepEqual([c.series.errors, apartOf(c).counts], [[null], {}]);
});
