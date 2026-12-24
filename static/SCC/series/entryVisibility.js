import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { MISSING, SKIP, TIMING } from '../config.js';
import { getEngine } from '../engine/liveChart.js';
import { createToast, createConfirmToast } from '../ui/toaster.js';
import { isSeriesShown } from '../ui/customLegend.js';
import { maxYDecadeSpan, Y_LIMIT } from '../ui/dimensionsModal.js';
import { moveStartDate } from '../ui/startDateModal.js';
import { adjustDateByChartUnit, dateToXPosition, createDate, internalToUserDate, timestampToDate, userToInternalDate } from '../util/dates.js';
import { resolveSilo, isXInSilo, isDistributionMode, siloIdOf } from '../util/silos.js';

const LOG_EPSILON = 1e-9;
const MAX_START_DATE_STEPS = 100000;
const RECENT_UNITS = 30;
const DECLINED_KEY = 'scc-charts-not-to-move';

let notice = null;

/** @param {number} value @returns {number} */
const decadeBelow = value => Math.floor(Math.log10(value) + LOG_EPSILON);
/** @param {number} value @returns {number} */
const decadeAbove = value => Math.ceil(Math.log10(value) - LOG_EPSILON);

/**
 * @param {object} values
 * @param {string} type
 * @param {number} step
 * @returns {object}
 */
function stepStartValues(values, type, step) {
    switch (type) {
        case 'daily': {
            const d = createDate(values.year, values.month - 1, values.sunday + 7 * step);
            return { sunday: d.getDate(), month: d.getMonth() + 1, year: d.getFullYear() };
        }
        case 'weekly': {
            const d = createDate(values.year, values.month - 1 + step, 1);
            return { month: d.getMonth() + 1, year: d.getFullYear() };
        }
        case 'monthly':
            return { year: values.year + step };
        case 'yearly':
            return { decade: values.decade + 10 * step };
        case 'minutexunit':
        case 'intraday': {
            const d = createDate(values.year, values.month - 1, values.day);
            if (type === 'minutexunit') d.setHours(values.hour + step);
            else d.setDate(d.getDate() + step);
            return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours() };
        }
        default:
            return values;
    }
}

/**
 * @param {Date} date
 * @param {object} silo
 * @returns {Date|null}
 */
function startDateShowing(date, silo) {
    const step = dateToXPosition(chartState, date, silo) <= silo.startX ? -1 : 1;
    const type = chartState.chartType.toLowerCase();
    const engine = getEngine();
    const margin = engine.showMargin();
    let values = internalToUserDate(silo.startDate, chartState.chartType);
    let inSilo = null;
    for (let i = 0; i < MAX_START_DATE_STEPS; i++) {
        values = stepStartValues(values, type, step);
        const startDate = userToInternalDate(chartState, values);
        const x = dateToXPosition(chartState, date, { ...silo, startDate });
        if (isXInSilo(x, silo)) {
            if (x - margin >= silo.startX && x + margin <= silo.endX && engine.panShowing(x).fits) return startDate;
            inSilo ??= startDate;
        } else if (inSilo) {
            return inSilo;
        }
    }
    return inSilo;
}

/**
 * @param {Date} date
 * @param {number} siloId
 * @returns {{x?: number, startDate?: Date}|null}
 */
function dateFix(date, siloId) {
    if (isDistributionMode(chartState)) return null;
    const silo = resolveSilo(chartState, siloId);
    if (!silo?.startDate) return null;
    const x = dateToXPosition(chartState, date, silo);
    if (!Number.isFinite(x)) return null;
    if (isXInSilo(x, silo)) return getEngine().isXInView(x) ? null : { x };
    const startDate = startDateShowing(date, silo);
    return startDate ? { startDate } : null;
}

/**
 * @param {Object<string, number|null>} counts
 * @param {number} timing
 * @param {number[]} yDecades
 * @returns {{high: number|null, low: number|null}}
 */
function countFix(counts, timing, [lo, hi]) {
    const minute = !!chartState.minuteChart;
    const recordFloor = minute ? 1 / timing : 0;
    const top = 10 ** hi;
    const highs = [];
    const lows = [];
    const reachHigh = value => {
        if (value > top) highs.push(Math.min(decadeAbove(value), Y_LIMIT[1]));
    };

    for (const [seriesKey, count] of Object.entries(counts)) {
        if (count === MISSING || count === SKIP || !isSeriesShown(seriesKey)) continue;
        const value = count / (minute ? timing : 1);
        if (value >= Math.max(recordFloor, 10 ** lo)) {
            reachHigh(value);
        } else if (!chartState.placeZerosBelowFloor && value > 0 && value >= recordFloor) {
            lows.push(Math.max(decadeBelow(value), Y_LIMIT[0]));
        }
    }
    if (minute && isSeriesShown(TIMING)) reachHigh(1 / timing);

    return {
        high: highs.length ? Math.max(...highs) : null,
        low: lows.length ? Math.min(...lows) : null
    };
}

/**
 * @param {number[]} yDecades
 * @param {{high: number|null, low: number|null}} reach
 * @param {number} maxSpan
 * @returns {number[]}
 */
function widenedYDecades([lo, hi], { high, low }, maxSpan) {
    let newLo = low === null ? lo : Math.min(lo, low);
    let newHi = high === null ? hi : Math.max(hi, high);
    if (newHi - newLo > maxSpan) {
        if (low === null) newLo = newHi - maxSpan;
        else if (high === null) newHi = newLo + maxSpan;
    }
    return [newLo, newHi];
}

/**
 * @param {Date} date
 * @param {number} siloId
 * @param {Object<string, number|null>} counts
 * @param {number} timing
 */
function scrollToEntry(date, siloId, counts, timing) {
    if (isDistributionMode(chartState)) return;
    const x = dateToXPosition(chartState, date, resolveSilo(chartState, siloId));
    const shown = Object.entries(counts).find(([seriesKey, count]) => count > 0 && isSeriesShown(seriesKey));
    getEngine().scrollToShow(x, shown && shown[1] / (chartState.minuteChart ? timing : 1));
}

/**
 * @param {object} fix
 * @param {Date} fix.date
 * @param {number} fix.siloId
 * @param {{x?: number, startDate?: Date}|null} fix.dates
 * @param {number[]|null} fix.yDecades
 * @param {(change: Function) => void} keepEntryDate
 */
function applyFix({ date, siloId, dates, yDecades }, keepEntryDate) {
    const engine = getEngine();
    if (!engine) return;
    if (dates?.startDate) {
        keepEntryDate(() => moveStartDate(dates.startDate, siloId));
        engine.panToShow(dateToXPosition(chartState, date, resolveSilo(chartState, siloId)));
    } else if (dates) {
        engine.panToShow(dates.x);
    }
    if (yDecades && (yDecades[0] !== chartState.yDecades[0] || yDecades[1] !== chartState.yDecades[1])) {
        eventBus.emit(EVENTS.Y_DECADES_CHANGED, yDecades);
    }
}

/**
 * @param {object} entry
 * @param {Date} entry.date
 * @param {number} entry.siloId
 * @param {number} entry.timing
 * @param {Object<string, number|null>} entry.counts
 * @param {(change: Function) => void} keepEntryDate
 */
export function offerToShowEntry({ date, siloId, timing, counts }, keepEntryDate) {
    const engine = getEngine();
    if (!engine?.frame) return;

    const dates = dateFix(date, siloId);
    const current = engine.frame.yDecades;
    const reach = countFix(counts, timing, current);
    const countHidden = reach.high !== null || reach.low !== null;
    if (!dates && !countHidden) {
        scrollToEntry(date, siloId, counts, timing);
        return;
    }

    const maxSpan = Math.max(maxYDecadeSpan(), current[1] - current[0], 1);
    const fixWith = targetReach => () => {
        applyFix({
            date, siloId, dates,
            yDecades: countHidden ? widenedYDecades(current, targetReach, maxSpan) : null
        }, keepEntryDate);
        scrollToEntry(date, siloId, counts, timing);
    };

    notice?.remove();
    if (reach.high !== null && reach.low !== null && reach.high - reach.low > maxSpan) {
        notice = createToast({
            message: 'Your new points are too far apart to show at once.',
            buttons: [
                { label: 'Show the higher', onClick: fixWith({ high: reach.high, low: null }), type: 'secondary' },
                { label: 'Show the lower', onClick: fixWith({ high: null, low: reach.low }), type: 'secondary' },
                { label: 'No', type: 'secondary' }
            ],
            layout: 'vertical-buttons'
        });
        return;
    }

    const outside = dates && countHidden ? 'date and count' : dates ? 'date' : 'count';
    notice = createConfirmToast({
        message: `The data point you just added is outside your ${outside} window. Adjust chart so that you can see it?`,
        onYes: fixWith(reach)
    });
}

/** @returns {string[]} the charts this device was told to leave as they are */
const declinedCharts = () => JSON.parse(localStorage.getItem(DECLINED_KEY) ?? '[]');

/**
 * Entries made on another device can lie before the chart's first day or after its last, where nothing is drawn.
 * Old ones that were left out on purpose, such as by an import, aren't asked about.
 * @returns {{date: Date, siloId: number, startDate: Date, end: string}|null}
 */
function recentOffChart() {
    const { series: { xValues, siloIds } } = chartState;
    const since = adjustDateByChartUnit(chartState, new Date(), -RECENT_UNITS);
    const recent = xValues.map((x, i) => ({ date: timestampToDate(x), siloId: siloIdOf(siloIds[i]) }))
        .filter(({ date }) => date >= since).sort((a, b) => a.date - b.date);
    const offChart = (entry, isOff) => {
        const silo = entry && resolveSilo(chartState, entry.siloId);
        return !!silo?.startDate && isOff(dateToXPosition(chartState, entry.date, silo), silo);
    };
    const latest = recent.at(-1);
    const isAfter = offChart(latest, (x, silo) => x >= silo.endX);
    const entry = isAfter ? latest : recent.find(candidate => offChart(candidate, (x, silo) => x <= silo.startX));
    const startDate = entry && startDateShowing(entry.date, resolveSilo(chartState, entry.siloId));
    return startDate ? { ...entry, startDate, end: isAfter ? 'after its last day' : 'before its first day' } : null;
}

/** @param {(change: Function) => void} keepEntryDate */
export function offerToShowHidden(keepEntryDate) {
    const { id, hasTimestamps } = chartState;
    if (!getEngine()?.frame || notice?.isConnected || !hasTimestamps || isDistributionMode(chartState) || declinedCharts().includes(id)) return;
    const found = recentOffChart();
    if (!found) return;
    const { date, siloId, startDate, end } = found;
    notice = createConfirmToast({
        message: `This chart has entries ${end}. Move the chart so that you can see them?`,
        onYes: () => { if (chartState.id === id) applyFix({ date, siloId, dates: { startDate }, yDecades: null }, keepEntryDate); },
        onNo: () => localStorage.setItem(DECLINED_KEY, JSON.stringify([...declinedCharts(), id])),
    });
}
