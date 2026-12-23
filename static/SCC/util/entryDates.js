import { adjustDateByChartUnit, snapToChartBoundary, timestampToDate } from './dates.js';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NEAR = { weekly: ['This week', 'Last week'], monthly: ['This month', 'Last month'], yearly: ['This year', 'Last year'] };

/** @typedef {{chartType: string, binDay?: number}} Dated what a chart's dates are counted by */

/** @param {Dated} chart @returns {string} 'weekly', 'monthly', 'yearly' or 'daily', which also stands for anything shorter */
function unitOf(chart) {
    const unit = (chart.chartType || 'Daily').toLowerCase();
    return unit in NEAR ? unit : 'daily';
}

/** @param {Dated} chart @param {Date} date @returns {Date} the first day of its week, month or year, or the day itself */
const firstDayOf = (chart, date) => snapToChartBoundary({ ...chart, chartType: unitOf(chart) }, date);

/** @param {Dated} chart @param {Date} date @param {number} units @returns {Date} the first day of another one */
export const stepDate = (chart, date, units) => adjustDateByChartUnit({ ...chart, chartType: unitOf(chart) }, date, units);

/** @param {Dated} chart @param {Date} a @param {Date} b @returns {boolean} whether both are in the same day, week, month or year of the chart */
export const isSameUnit = (chart, a, b) => firstDayOf(chart, a).getTime() === firstDayOf(chart, b).getTime();

/** @param {Dated} chart @param {Date} date @param {Date} now @returns {string|undefined} */
const nearName = (chart, date, now) => (NEAR[unitOf(chart)] ?? ['Today', 'Yesterday']).find((_, back) => isSameUnit(chart, date, stepDate(chart, now, -back)));

/** @param {Dated} chart @param {Date} date @param {Date} now @returns {string} */
function exactName(chart, date, now) {
    const first = firstDayOf(chart, date);
    const year = first.getFullYear() === now.getFullYear() ? '' : ` ${first.getFullYear()}`;
    switch (unitOf(chart)) {
        case 'yearly': return String(first.getFullYear());
        case 'monthly': return `${MONTHS[first.getMonth()]} ${first.getFullYear()}`;
        case 'weekly': {
            const last = new Date(first.getFullYear(), first.getMonth(), first.getDate() + 6);
            const month = first.getMonth() === last.getMonth() ? '' : ` ${MONTHS[first.getMonth()]}`;
            return `${first.getDate()}${month}–${last.getDate()} ${MONTHS[last.getMonth()]}${year}`;
        }
        default: return `${DAYS[first.getDay()]} ${first.getDate()} ${MONTHS[first.getMonth()]}${year}`;
    }
}

/** @param {Dated} chart @param {Date} date @param {Date} [now] @returns {string} such as "Today, Thu 17 Dec" or "29 Nov–5 Dec" */
export function dateName(chart, date, now = new Date()) {
    return [nearName(chart, date, now), exactName(chart, date, now)].filter(Boolean).join(', ');
}

/** @param {Date} date @returns {string} */
const timeOfDay = date => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

/** @param {Dated} chart @param {number} time Unix seconds @param {Date} [now] @returns {string} such as "Yesterday 14:02" or "Last week" */
export function entryDateName(chart, time, now = new Date()) {
    const date = timestampToDate(time);
    const name = nearName(chart, date, now) ?? exactName(chart, date, now);
    return unitOf(chart) === 'daily' ? `${name} ${timeOfDay(date)}` : name;
}

/** @param {Dated} chart @param {number} time Unix seconds @returns {string} where in its day, week, month or year it is, such as "14:02" or "Thu 17 Dec" */
export function entryMomentName(chart, time) {
    const date = timestampToDate(time);
    return unitOf(chart) === 'daily' ? timeOfDay(date) : `${DAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]}`;
}
