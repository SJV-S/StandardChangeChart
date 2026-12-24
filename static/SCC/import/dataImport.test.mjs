import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import vm from 'node:vm';

const ROOT = new URL('../../../', import.meta.url);
const COUNTRY = { dayFirst: 'en-GB', monthFirst: 'en-US' };

async function importer(locale = COUNTRY.monthFirst, file = 'dataImport.js') {
    class Format extends Intl.DateTimeFormat { constructor(_, options) { super(locale, options); } }
    const context = vm.createContext({ console, structuredClone, crypto, Uint8Array, ArrayBuffer, Date, TextDecoder, Intl: { DateTimeFormat: Format, NumberFormat: Intl.NumberFormat, PluralRules: Intl.PluralRules }, FileReader: class { readAsArrayBuffer({ bytes }) { this.onload({ target: { result: bytes } }); } }, document: { getElementById: () => null }, location: new URL('http://localhost/') });
    const library = (await readdir(new URL('static/lib/', ROOT))).find(name => /xlsx/i.test(name));
    vm.runInContext(await readFile(new URL(`static/lib/${library}`, ROOT), 'utf8'), context);
    const modules = new Map();
    const moduleAt = async (url) => {
        if (!modules.has(url)) modules.set(url, readFile(new URL(url), 'utf8').then(source => new vm.SourceTextModule(source, { context, identifier: url })));
        return modules.get(url);
    };
    const module = await moduleAt(new URL(`static/SCC/import/${file}`, ROOT).href);
    await module.link((specifier, from) => moduleAt(new URL(specifier.replace(/^\//, ROOT.href), from.identifier).href));
    await module.evaluate();
    return { ...module.namespace, XLSX: context.XLSX };
}

const day = (timestamp) => {
    const date = new Date(timestamp * 1000);
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-');
};
const cleaned = ({ cleanImportData }, rows) => {
    const { valid, invalid, partial, notes } = cleanImportData(rows.map(([date, count]) => ({ A: date, B: count })), { date: 'A', counts: { corrects: 'B' } });
    return structuredClone({ days: valid.map(row => day(row.timestamp)), counts: valid.map(row => row.counts.corrects), refused: invalid.length + partial.length, notes });
};
const counts = (tool, ...texts) => cleaned(tool, texts.map(text => ['2024-01-15', text])).counts;
const days = (tool, ...texts) => cleaned(tool, texts.map(text => [text, 1])).days;

test('numbers are read with the decimal mark their column uses', async () => {
    const tool = await importer();
    assert.deepEqual(counts(tool, '12,5', '0,5', '1,234', '1.234,5', '1.234'), [12.5, 0.5, 1.234, 1234.5, 1234]);
    assert.deepEqual(counts(tool, '12.5', '1,234', '1,234.5', '1 234', '1,234,567', '1.234', '50%', '1e3', 7), [12.5, 1234, 1234.5, 1234, 1234567, 1.234, 50, 1000, 7]);
    assert.deepEqual(cleaned(tool, [['2024-01-15', '3 of 5'], ['2024-01-15', '1,23,4'], ['2024-01-15', '-2']]).refused, 3);
    assert.match(cleaned(tool, [['2024-01-15', '1,234']]).notes.join(), /"1,234" is read as 1234/);
    assert.deepEqual(cleaned(tool, [['2024-01-15', '1,234'], ['2024-01-16', '1.5']]).notes, []);
});

test('dates are read in the order their column uses', async () => {
    const [american, british] = [await importer(), await importer(COUNTRY.dayFirst)];
    for (const tool of [american, british]) {
        assert.deepEqual(days(tool, '05.01.2024', '15.01.2024'), ['2024-1-5', '2024-1-15']);
        assert.deepEqual(days(tool, '05/01/2024', '15/01/2024'), ['2024-1-5', '2024-1-15']);
        assert.deepEqual(days(tool, '01/05/2024', '01/15/2024'), ['2024-1-5', '2024-1-15']);
        assert.deepEqual(days(tool, '15-01-24', '05-01-2024 10:30'), ['2024-1-15', '2024-1-5']);
        assert.deepEqual(days(tool, '2024-01-15', '2024-1-5', '2024-01', '01/2024', '15-Jul-2024'), ['2024-1-15', '2024-1-5', '2024-1-1', '2024-1-1', '2024-7-15']);
        assert.deepEqual(days(tool, '31.02.2024', '2024-13-01'), []);
    }
    assert.deepEqual(days(american, '05/01/2024'), ['2024-5-1']);
    assert.deepEqual(days(british, '05/01/2024'), ['2024-1-5']);
    assert.equal(cleaned(british, [['05/01/2024', 1]]).notes.length, 1);
    assert.deepEqual(cleaned(british, [['05/01/2024', 1], ['15/01/2024', 1]]).notes, []);
});

test('a CSV file keeps what its numbers and dates say', async () => {
    const tool = await importer();
    const gridOf = text => tool.readGrid(new Uint8Array(Buffer.from(text)), true).grid.slice(1);
    const both = text => { const { days, counts, refused } = cleaned(tool, gridOf(text)); return { days, counts, refused }; };
    assert.deepEqual(both('Date;Count\n05.01.2024;12,5\n\n15.01.2024;0,5\n'), { days: ['2024-1-5', '2024-1-15'], counts: [12.5, 0.5], refused: 0 });
    assert.deepEqual(both('Date,Count\n2024-01-15,"1,234"\n2024-01-16,12.5\n2024-01-17,3\n'), { days: ['2024-1-15', '2024-1-16', '2024-1-17'], counts: [1234, 12.5, 3], refused: 0 });
    assert.deepEqual(both('Date,Count\n1/2/2024,1\n1/15/2024,2\n'), { days: ['2024-1-2', '2024-1-15'], counts: [1, 2], refused: 0 });
});

test('dates of an Excel file stay on their day', async () => {
    const tool = await importer();
    const { XLSX } = tool;
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, { '!ref': 'A1:B2', A1: { t: 'n', v: 45306, z: 'yyyy-mm-dd' }, B1: { t: 'n', v: 4.5 }, A2: { t: 's', v: '2024-01-16' }, B2: { t: 's', v: '4,5' } }, 'S');
    const { grid } = tool.readGrid(new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })), false);
    const { days, counts } = cleaned(tool, grid);
    assert.deepEqual([days, counts], [['2024-1-15', '2024-1-16'], [4.5, 4.5]]);
});

test('a CSV date that does not exist is refused, not moved to another day', async () => {
    const tool = await importer();
    const { grid } = tool.readGrid(new Uint8Array(Buffer.from('Date,Count\n2026-02-28,1\n2026-02-30,2\n2026-04-31,3\n30-Feb-2026,4\n28-Feb-2026,5\n')), true);
    const { days, refused } = cleaned(tool, grid.slice(1));
    assert.deepEqual([days, refused], [['2026-2-28', '2026-2-28'], 3]);
});

test('days without a time go at noon, and times are kept', async () => {
    const tool = await importer();
    const hours = (...dates) => {
        const { valid } = tool.cleanImportData(dates.map(date => ({ A: date, B: 1 })), { date: 'A', counts: { corrects: 'B' } });
        return structuredClone(valid.map(row => new Date(row.timestamp * 1000).getHours()));
    };
    assert.deepEqual(hours('2026-09-01', '01.09.2026', '1-Sep-2026', '2026', 45306, new Date(2026, 8, 1)), [12, 12, 12, 12, 12, 12]);
    assert.deepEqual(hours('05/01/2026 00:00', '05/01/2026 10:30'), [0, 10]);
});

test('a line width from someone else\'s chart can\'t put anything into the marker preview', async () => {
    const { markerPreviewSVG } = await importer(COUNTRY.monthFirst, 'importUI.js');
    const preview = lineWidth => markerPreviewSVG({ showLine: true, lineColor: '#000', markerColor: '#000', markerSymbol: 'circle', markerSize: 8, lineWidth });
    const plain = preview(1);
    for (const hostile of ['1"/><a href="/sync/x">open</a>', ['"><b>'], { width: 2 }, null, undefined]) assert.equal(preview(hostile), plain);
    assert.match(preview(2.5), /stroke-width="2.5"/);
    assert.equal(preview('2.5'), preview(2.5));
});

test('a column that is left out says which cell could not be read', async () => {
    const tool = await importer();
    const notes = async text => structuredClone(tool.leftOutNotes(await tool.prepareImport({ name: 'x.csv', bytes: new Uint8Array(Buffer.from(text)) })));
    assert.deepEqual(await notes('Date,Count\n2024-01-01,1\n2024-01-02,2\n'), []);
    assert.deepEqual(await notes('Date,Count\n2024-01-01,1\n2024-01-02,2\nweek three,3\n'), ['"Date" can\'t be used: too many of its cells can\'t be read as a date, such as "week three".']);
    assert.deepEqual(await notes('Date,Count\n2024-01-01,1\n2024-01-02,2\n2024-01-03,about three\n'), ['"Count" can\'t be used: too many of its cells can\'t be read as a number, such as "about three".']);
    assert.deepEqual(await notes('Date,Count,Place,Empty\n2024-01-01,1,home,\n2024-01-02,2,school,\n'), ['2 columns left out: too few dates or numbers in them.']);
});
