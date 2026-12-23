// Run: node --test static/SCC/util/entryDates.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { dateName, entryDateName, entryMomentName, isSameUnit, stepDate } from './entryDates.js';

const now = new Date(2026, 11, 17, 14, 5);
const at = (...parts) => Math.floor(new Date(...parts).getTime() / 1000);

test('days', () => {
    const daily = { chartType: 'Daily' };
    assert.equal(dateName(daily, now, now), 'Today, Thu 17 Dec');
    assert.equal(dateName(daily, new Date(2026, 11, 16), now), 'Yesterday, Wed 16 Dec');
    assert.equal(dateName(daily, new Date(2025, 11, 17), now), 'Wed 17 Dec 2025');
    assert.equal(entryDateName(daily, at(2026, 11, 17, 9, 5), now), 'Today 09:05');
    assert.equal(entryDateName(daily, at(2026, 11, 15, 0, 0), now), 'Tue 15 Dec 00:00');
    assert.equal(entryMomentName(daily, at(2026, 11, 15, 9, 5)), '09:05');
});

test('a chart of minutes is entered by the day', () => {
    const minutes = { chartType: 'MinuteXUnit' };
    assert.equal(dateName(minutes, now, now), 'Today, Thu 17 Dec');
    assert.equal(isSameUnit(minutes, new Date(2026, 11, 17, 8), now), true);
    assert.equal(stepDate(minutes, now, -1).getTime(), new Date(2026, 11, 16).getTime());
});

test('weeks begin on the day the chart says', () => {
    const sunday = { chartType: 'Weekly', binDay: 0 };
    const monday = { chartType: 'Weekly', binDay: 1 };
    assert.equal(dateName(sunday, now, now), 'This week, 13–19 Dec');
    assert.equal(dateName(monday, now, now), 'This week, 14–20 Dec');
    assert.equal(dateName(sunday, new Date(2026, 11, 1), now), '29 Nov–5 Dec');
    assert.equal(entryDateName(sunday, at(2026, 11, 13, 9), now), 'This week');
    assert.equal(entryDateName(monday, at(2026, 11, 13, 9), now), 'Last week');
    assert.equal(isSameUnit(sunday, new Date(2026, 11, 13), new Date(2026, 11, 19)), true);
});

test('months and years', () => {
    const january = new Date(2027, 0, 3);
    assert.equal(dateName({ chartType: 'Monthly' }, new Date(2026, 11, 31), january), 'Last month, Dec 2026');
    assert.equal(entryDateName({ chartType: 'Monthly' }, at(2026, 9, 31), january), 'Oct 2026');
    assert.equal(entryMomentName({ chartType: 'Monthly' }, at(2026, 9, 31)), 'Sat 31 Oct');
    assert.equal(dateName({ chartType: 'Yearly' }, january, january), 'This year, 2027');
    assert.equal(entryDateName({ chartType: 'Yearly' }, at(2024, 5, 1), january), '2024');
});
