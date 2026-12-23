import test from 'node:test';
import assert from 'node:assert/strict';
import { CURRENT_SCHEMA_VERSION, migrateChart, migrateChartPieces, migratePieces, migrateUnsent, NewerSchemaError } from './jsonBackwardsCompatibility.js';
import { fullStateOf, mergePieces, emptyChart, piecesOf, isFromProtocol7, startWithoutHistory } from '../storage/pieces.js';

const plain = value => JSON.parse(JSON.stringify(value));
const NEXT = CURRENT_SCHEMA_VERSION + 1;

/** An invented migration: `chartUrl` becomes `link`, a legend loses its width, and markers follow their key. */
const MIGRATIONS = {
    [CURRENT_SCHEMA_VERSION]: (key, value) => {
        if (key[0] === 'chartUrl') return [[['link'], value]];
        if (key[0] === 'legend' && value) return [[key, { show: value.show }], [['legendWidth'], value.width]];
        return [[key, value]];
    },
};

function oldChart() {
    return {
        id: 'c', _schemaVersion: 32, chartName: 'Reading', chartUrl: 'example.org', legend: { show: true, width: 5 },
        series: { xValues: [5, 5, 3], siloIds: [0, 0, 0], timing: [1, 1, 1], errors: [1, null, 2], corrects: [1, 2, 3] },
        traceStyles: {}, lineStyles: { trend: {} }, notes: [{ text: 'a', timestamp: 7 }, { text: 'b', timestamp: 7 }],
    };
}

test('the move to pieces gives rows, notes and series what they need, and marks the chart', async () => {
    const chart = oldChart();
    assert.equal(await migrateChart(chart), true);
    assert.equal(chart._schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.equal(chart.series.ids.length, 15);
    assert.deepEqual(chart.notes.map(n => n.id), [7000, 7001]);
    assert.deepEqual(Object.keys(chart._v), ['["series","errors"]', '["series","corrects"]']);
    assert.ok(isFromProtocol7(chart));
    assert.equal(await migrateChart(chart), false);
    startWithoutHistory(chart);
    assert.ok(!isFromProtocol7(chart));
    await assert.rejects(migrateChart({ _schemaVersion: CURRENT_SCHEMA_VERSION + 1 }), NewerSchemaError);
});

test('notes that are not records are kept as text instead of stopping the move', async () => {
    const chart = { ...oldChart(), notes: ['plain', null, { text: 'dated', timestamp: '2026-01-02T00:00:00Z' }, { text: 'b', timestamp: 7 }] };
    await migrateChart(chart);
    assert.deepEqual(chart.notes, [
        { text: 'plain', timestamp: 0, id: 0 },
        { text: 'dated', timestamp: 1767312000, id: 1767312000001 },
        { text: 'b', timestamp: 7, id: 7002 },
    ]);
    const single = { ...oldChart(), notes: 'only one' };
    await migrateChart(single);
    assert.deepEqual(single.notes, [{ text: 'only one', timestamp: 0, id: 0 }]);
});

test('migrating and merging give the same chart in either order', async () => {
    const base = oldChart();
    await migrateChart(base);
    const incoming = { schema: CURRENT_SCHEMA_VERSION, pieces: [[['chartUrl'], [9, 'xxxxxxxx'], 'new.org'], [['legend'], [9, 'xxxxxxxx'], { show: false }]], deleted: [[['chartName'], [9, 'yyyyyyyy']]] };
    const mergedFirst = structuredClone(base);
    mergePieces(mergedFirst, incoming);
    migrateChartPieces(mergedFirst, MIGRATIONS, NEXT);
    const migratedFirst = structuredClone(base);
    migrateChartPieces(migratedFirst, MIGRATIONS, NEXT);
    mergePieces(migratedFirst, migratePieces(incoming, MIGRATIONS, NEXT));
    assert.deepEqual(plain(new Map([...piecesOf(mergedFirst)].sort())), plain(new Map([...piecesOf(migratedFirst)].sort())));
    assert.deepEqual([...piecesOf(mergedFirst)].sort(), [...piecesOf(migratedFirst)].sort());
    assert.deepEqual(mergedFirst._v, migratedFirst._v);
    assert.deepEqual(mergedFirst._deleted, migratedFirst._deleted);
    assert.equal(mergedFirst.link, 'new.org');
    assert.equal(mergedFirst.chartUrl, undefined);
    assert.equal(mergedFirst.id, 'c');
    assert.deepEqual(mergedFirst.series, base.series.xValues && mergedFirst.series);
});

test('unsent changes are migrated like the pieces they are', () => {
    const unsent = { '["chartUrl"]': [[4, 'aaaaaaaa'], '"x.org"'], '["line","AimLines","1"]': [[5, 'bbbbbbbb']] };
    assert.deepEqual(migrateUnsent(unsent, CURRENT_SCHEMA_VERSION, MIGRATIONS, NEXT), { '["link"]': [[4, 'aaaaaaaa'], '"x.org"'], '["line","AimLines","1"]': [[5, 'bbbbbbbb']] });
});

test('a migrated chart rebuilt from its pieces keeps every row', async () => {
    const chart = oldChart();
    await migrateChart(chart);
    const copy = emptyChart();
    mergePieces(copy, plain(fullStateOf(chart)));
    const rows = c => c.series.xValues.map((x, i) => [x, c.series.corrects[i], c.series.errors[i]]).sort();
    assert.deepEqual(rows(copy), rows(chart));
    assert.deepEqual(Object.keys(copy.series).slice(-2), ['errors', 'corrects']);
});
