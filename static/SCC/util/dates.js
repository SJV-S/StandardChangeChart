/**
 * Date handling policy
 *
 * Storage: every data point is a Unix timestamp in seconds, an exact moment
 * that is the same on every device.
 *
 * Timezone: dates and clock times are always derived from a timestamp in the
 * viewer's local timezone (getDate, getHours), never in UTC. A user sees the
 * date and time they entered, as long as they view it from the same timezone.
 *
 * Boundaries: a chart position snaps to the first of its period
 * (snapToChartBoundary). Daily = the day itself, Weekly = the chart's binDay,
 * Monthly = 1st of month, Yearly = January 1st.
 *
 * Silo origins: stored as a Date and normalised on every read by resolveSilo()
 * in silos.js: rounded to the nearest local midnight (absorbing a timezone
 * change since it was saved), then snapped to the type's anchor. Daily = Sunday,
 * Weekly = binDay at or before the 1st, Monthly = Jan 1, Yearly = Jan 1 of the
 * decade. MinuteXUnit and Intraday keep the exact stored moment.
 */

import { CHART_TYPE_CONFIG, DEFAULT_BIN_DAY } from '../config.js';
import {
    resolveSilo, resolveSilos, siloIdForX, getSiloCount, findSiloRecord,
    setSiloStartDate, ensureSiloRecords, isXInSilo, siloUsableRange, siloIdOf,
    isDistributionMode
} from './silos.js';

function getWeeklyBaseMonth(startDate) {
    const d = new Date(startDate);
    d.setDate(d.getDate() + 6);
    return createDate(d.getFullYear(), d.getMonth(), 1);
}

/**
 * @param {Date|string} date
 * @param {number} binDay
 * @returns {Date}
 */
function findNearestBinDay(date, binDay) {
    const d = parseLocalDate(date);
    const daysSinceBinDay = (d.getDay() - binDay + 7) % 7;
    if (daysSinceBinDay > 0) {
        d.setDate(d.getDate() - daysSinceBinDay);
    }
    return d;
}

function getFirstBinDayOfMonth(year, month, binDay) {
    return findNearestBinDay(createDate(year, month, 7), binDay);
}

function getBinDayCountInMonth(year, month, binDay) {
    const d = getFirstBinDayOfMonth(year, month, binDay);
    let count = 0;
    while (d.getMonth() === month) {
        count++;
        d.setDate(d.getDate() + 7);
    }
    return count;
}

function getWeeklyBinPositions(startDate, xmax, binDay) {
    const baseMonth = getWeeklyBaseMonth(startDate);
    const numMonths = Math.ceil((xmax + 5) / 5);
    const positions = [];
    for (let m = 0; m < numMonths; m++) {
        const d = createDate(baseMonth.getFullYear(), baseMonth.getMonth() + m, 1);
        const count = getBinDayCountInMonth(d.getFullYear(), d.getMonth(), binDay);
        for (let i = 0; i < count; i++) {
            const pos = m * 5 + i;
            if (pos <= xmax) positions.push(pos);
        }
    }
    return positions;
}

/**
 * @param {object} state
 * @returns {number}
 */
function getBinDay(state) {
    return state.binDay ?? DEFAULT_BIN_DAY;
}

/**
 * @param {Array<Object>} silos
 * @returns {{positions: number[], ticktext: string[]}}
 */
function getTallySlots(silos) {
    const positions = [];
    const ticktext = [];
    silos.forEach((silo, index) => {
        if (!silo) return;
        for (let local = index === 0 ? 0 : 1; local <= silo.widthX; local++) {
            const opensNextSilo = local === silo.widthX && silos[index + 1];
            positions.push(silo.startX + local);
            ticktext.push(opensNextSilo ? '0' : (local % 10 === 0 ? String(local) : ''));
        }
    });
    return { positions, ticktext };
}

/**
 * @param {object} state
 * @param {Array<Object>} silos
 * @returns {{positions: number[], ticktext: string[]}}
 */
function getWeeklySiloSlots(state, silos) {
    if (isDistributionMode(state)) return getTallySlots(silos);
    const binDay = getBinDay(state);

    const positions = [];
    const ticktext = [];
    silos.forEach((silo, index) => {
        if (!silo?.startDate) return;
        const local = getWeeklyBinPositions(silo.startDate, silo.widthX, binDay);
        local.forEach((pos, idx) => {
            // Already emitted as the previous silo's right edge; a second copy overprints it.
            if (index > 0 && pos === 0) return;
            const opensNextSilo = pos === silo.widthX && silos[index + 1];
            positions.push(silo.startX + pos);
            ticktext.push(opensNextSilo ? '0' : (pos % 10 === 0 ? String(idx) : ''));
        });
    });
    return { positions, ticktext };
}

function nowUnixSeconds() {
    return Math.floor(Date.now() / 1000);
}

function timestampToDate(ts) {
    return new Date(ts * 1000);
}

function dateToTimestamp(date) {
    return Math.floor(date.getTime() / 1000);
}

/**
 * @param {object} state
 * @param {Date} date
 * @returns {Date}
 */
function alignStartDate(state, date) {
    const d = parseLocalDate(date);

    switch ((state.chartType || 'Daily').toLowerCase()) {
        case 'weekly':
            // First go to 1st of previous month
            d.setDate(1);
            d.setMonth(d.getMonth() - 1);
            return findNearestBinDay(d, getBinDay(state));

        case 'monthly':
            // January 1st of previous year
            d.setFullYear(d.getFullYear() - 1);
            d.setMonth(0);
            d.setDate(1);
            return d;

        case 'yearly':
            const decadeStart = d.getFullYear() - (d.getFullYear() % 10 || 10);
            d.setFullYear(decadeStart);
            d.setMonth(0);
            d.setDate(1);
            return d;

        case 'minutexunit': {
            const dt = parseLocalDateTime(date);
            dt.setMinutes(0, 0, 0);
            return dt;
        }

        case 'intraday': {
            // Always the start of the given day (midnight), not the current
            // hour - an intraday chart always begins at 00:00.
            const dt = parseLocalDateTime(date);
            dt.setHours(0, 0, 0, 0);
            return dt;
        }

        case 'daily':
        default:
            // A Sunday goes back a full week, so the first data point never lands on x=0.
            d.setDate(d.getDate() - (d.getDay() || 7));
            return d;
    }
}

/**
 * @param {Date|string} date
 * @returns {Date}
 */
function parseLocalDate(date) {
    if (date instanceof Date) {
        return createDate(date.getFullYear(), date.getMonth(), date.getDate());
    }
    if (typeof date === 'string' && /^-?\d{1,6}-\d{2}-\d{2}$/.test(date)) {
        const [, year, month, day] = date.match(/^(-?\d+)-(\d+)-(\d+)$/).map(Number);
        return createDate(year, month - 1, day);
    }
    // DD-Mon-YYYY format (e.g., "18-Feb-2026")
    if (typeof date === 'string') {
        const monthNames = {Jan:0, Feb:1, Mar:2, Apr:3, May:4, Jun:5,
                           Jul:6, Aug:7, Sep:8, Oct:9, Nov:10, Dec:11};
        const match = date.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
        if (match) {
            const day = Number(match[1]);
            const month = monthNames[match[2]];
            const year = Number(match[3]);
            if (month !== undefined) {
                return createDate(year, month, day);
            }
        }
    }
    // Fallback - parse and normalize to local midnight
    // BUG INVESTIGATION: ISO strings with time component can shift dates across timezone boundaries
    const d = new Date(date);
    return createDate(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * @param {Date|string} date
 * @returns {Date}
 */
function parseLocalDateTime(date) {
    if (date instanceof Date) {
        return new Date(date.getTime());
    }
    return new Date(date);
}

/**
 * @param {object} state
 * @param {Date|string} date
 * @returns {Date}
 */
function snapToChartBoundary(state, date) {
    const chartType = (state.chartType || 'Daily').toLowerCase();
    const preservesTime = chartType === 'minutexunit' || chartType === 'intraday';
    const d = preservesTime ? parseLocalDateTime(date) : parseLocalDate(date);

    switch (chartType) {
        case 'weekly':
            // First day of week = the chart's binDay
            return findNearestBinDay(d, getBinDay(state));
        case 'monthly':
            // First day of month
            d.setDate(1);
            break;
        case 'yearly':
            // First day of year = January 1st
            d.setMonth(0);
            d.setDate(1);
            break;
        case 'minutexunit':
            break;
        case 'intraday':
            // Bin = 20 minutes; snap down to the bin's own start, not the hour
            d.setMinutes(Math.floor(d.getMinutes() / 20) * 20, 0, 0);
            break;
        case 'daily':
        default:
            // No change needed
            break;
    }

    return d;
}

/**
 * @param {object} state
 * @param {Array<number>} xValues
 * @returns {Array<Date>}
 */
function timestampDates(state, xValues) {
    const chartType = (state.chartType || 'Daily').toLowerCase();
    const preservesTime = chartType === 'minutexunit' || chartType === 'intraday';
    return xValues.map(timestamp => {
        const dt = new Date(timestamp * 1000);
        return preservesTime ? dt : createDate(dt.getFullYear(), dt.getMonth(), dt.getDate());
    });
}

/**
 * @param {object} state
 * @returns {boolean}
 */
function ensureSiloStartDates(state) {
    const { xValues, siloIds } = state.series;
    if (!state.hasTimestamps || !xValues?.length) return false;
    const earliestBySilo = new Map();
    timestampDates(state, xValues).forEach((date, i) => {
        const siloId = siloIdOf(siloIds?.[i]);
        const current = earliestBySilo.get(siloId);
        if (current === undefined || date < current) earliestBySilo.set(siloId, date);
    });

    let wrote = false;
    for (const [siloId, earliest] of earliestBySilo) {
        if (siloId >= getSiloCount(state)) continue;  // dormant record — not on the chart
        if (findSiloRecord(state, siloId)?.startDate) continue;
        setSiloStartDate(state, siloId, alignStartDate(state, earliest));
        wrote = true;
    }
    return wrote;
}

/**
 * @param {object} state
 * @param {number} time Unix seconds
 * @param {number} siloId
 * @returns {boolean} whether the chart has a column for it
 */
function isOnChart(state, time, siloId) {
    const silo = resolveSilo(state, siloId);
    if (!silo?.startDate || isDistributionMode(state)) return true;
    return isXInSilo(dateToXPosition(state, timestampDates(state, [time])[0], silo), silo);
}

/**
 * @param {object} state
 * @param {(x: number, silo: object, date: Date) => boolean} [isOn]
 * @returns {Map<number, Date[]>} by silo
 */
function datesOnChart(state, isOn = isXInSilo) {
    const { xValues, siloIds } = state.series;
    const bySilo = new Map();
    if (!state.hasTimestamps || !xValues?.length) return bySilo;
    timestampDates(state, xValues).forEach((date, i) => {
        const siloId = siloIdOf(siloIds?.[i]);
        const silo = resolveSilo(state, siloId);
        if (!silo || !isOn(dateToXPosition(state, date, silo), silo, date)) return;
        if (!bySilo.has(siloId)) bySilo.set(siloId, []);
        bySilo.get(siloId).push(date);
    });
    return bySilo;
}

/**
 * Move the start date of each silo that shows more of these dates from the first of them on.
 * @param {object} state
 * @param {Map<number, Date[]>} datesBySilo
 */
function moveStartToShow(state, datesBySilo) {
    for (const [siloId, dates] of datesBySilo) {
        const silo = resolveSilo(state, siloId);
        if (!silo) continue;
        const shownFrom = origin => dates.filter(date => isXInSilo(dateToXPosition(state, date, origin), origin)).length;
        const shown = shownFrom(silo);
        if (shown === dates.length) continue;
        const startDate = alignStartDate(state, dates.reduce((first, date) => (date < first ? date : first)));
        if (shownFrom({ ...silo, startDate }) > shown) setSiloStartDate(state, siloId, startDate);
    }
}

/**
 * For a chart from an app that drew entries on the first column too: show everything from its start date on.
 * @param {object} state
 */
function showFromStartDate(state) {
    moveStartToShow(state, datesOnChart(state, (x, silo, date) => {
        const stored = findSiloRecord(state, silo.id)?.startDate;
        return x < silo.endX && (x >= silo.startX || (!!stored && date >= parseLocalDate(stored)));
    }));
}

/**
 * @param {object} state
 * @param {string} newType
 */
function changeChartType(state, newType) {
    const before = datesOnChart(state);
    state.chartType = newType;
    state.chartCapacity = CHART_TYPE_CONFIG[newType]?.capacity || 280;
    state.chartWindow = state.chartCapacity / 2;
    moveStartToShow(state, before);
}

/**
 * @param {object} state
 * @param {number} newBinDay
 */
function changeBinDay(state, newBinDay) {
    const before = datesOnChart(state);
    state.binDay = newBinDay;
    for (const silo of resolveSilos(state)) {
        if (silo?.startDate) setSiloStartDate(state, silo.id, userToInternalDate(state, internalToUserDate(silo.startDate, state.chartType)));
    }
    moveStartToShow(state, before);
}

/**
 * @param {object} state
 * @returns {boolean}
 */
function ensureSiloOrigins(state) {
    const count = getSiloCount(state);
    ensureSiloRecords(state, count);

    let wrote = false;

    if (!findSiloRecord(state, 0)?.startDate) {
        setSiloStartDate(state, 0, alignStartDate(state, new Date()));
        wrote = true;
    }

    const chartOrigin = findSiloRecord(state, 0)?.startDate;

    for (let siloId = 1; siloId < count; siloId++) {
        if (findSiloRecord(state, siloId)?.startDate) continue;
        setSiloStartDate(state, siloId, chartOrigin
            ? new Date(chartOrigin)
            : alignStartDate(state, new Date()));
        wrote = true;
    }
    return wrote;
}

/**
 * @param {object} state
 * @param {Array<number>} xValues
 * @param {Array<number>} siloIds
 * @returns {Array<number>}
 */
function timestampsToXPositions(state, xValues, siloIds) {
    if (!xValues || xValues.length === 0) {
        return [];
    }

    if (!state.hasTimestamps) {
        return [...xValues];
    }

    const resolved = new Map();
    const siloFor = (siloId) => {
        if (!resolved.has(siloId)) resolved.set(siloId, resolveSilo(state, siloId));
        return resolved.get(siloId);
    };

    return timestampDates(state, xValues).map((date, i) => {
        const siloId = siloIdOf(siloIds?.[i]);
        return dateToXPosition(state, date, siloFor(siloId));
    });
}

/**
 * @param {object} state
 * @param {number} xPosition
 * @returns {Date|null}
 */
function xPositionToDate(state, xPosition) {
    return xPositionToDateInSilo(state, xPosition, resolveSilo(state, siloIdForX(state, xPosition)));
}

/**
 * A Weekly chart's fifth column has no date in a month with four weeks.
 * @param {object} state
 * @param {number} x
 * @returns {number} the closest column with a date
 */
function nearestDatedX(state, x) {
    return [x, x - 1, x + 1].find(candidate => xPositionToDate(state, candidate)) ?? x;
}

/**
 * @param {object} state
 * @param {Date|string} date
 * @param {number} columns
 * @returns {Date} the date that many of the chart's columns before
 */
function dateColumnsBefore(state, date, columns) {
    const silo = { startDate: alignStartDate(state, date), startX: 0 };
    const x = dateToXPosition(state, date, silo) - columns;
    return xPositionToDateInSilo(state, x, silo) ?? xPositionToDateInSilo(state, x - 1, silo);
}

/**
 * @param {object} state
 * @param {number} xPosition
 * @param {Object|null} silo
 * @returns {Date|null}
 */
function xPositionToDateInSilo(state, xPosition, silo) {
    const chartType = (state.chartType || 'Daily').toLowerCase();
    const preservesTime = chartType === 'minutexunit' || chartType === 'intraday';

    if (!silo?.startDate) return null;

    // Measure from the silo's own left edge. At one full-width silo startX is
    // 0, so this is exactly the pre-silo arithmetic.
    xPosition = xPosition - silo.startX;

    // Use parseLocalDate to get a clean local date without timezone issues -
    // Minute/Intraday use parseLocalDateTime instead since the clock time matters
    const startDate = preservesTime ? parseLocalDateTime(silo.startDate) : parseLocalDate(silo.startDate);

    switch (chartType) {
        case 'minutexunit':
            return new Date(startDate.getTime() + xPosition * 60 * 1000);
        case 'intraday':
            return new Date(startDate.getTime() + xPosition * 20 * 60 * 1000);
        case 'weekly': {
            // 5-per-month: find the binDay at this slot directly
            const baseMonth = getWeeklyBaseMonth(startDate);
            const monthOffset = Math.floor(xPosition / 5);
            const binIndex = Math.round(xPosition - monthOffset * 5);
            const targetDate = createDate(baseMonth.getFullYear(), baseMonth.getMonth() + monthOffset, 1);
            const firstBinDay = getFirstBinDayOfMonth(targetDate.getFullYear(), targetDate.getMonth(), getBinDay(state));
            const binDate = new Date(firstBinDay);
            binDate.setDate(firstBinDay.getDate() + binIndex * 7);
            // Dead zone: the slot's binDay fell into the next month
            if (binDate.getMonth() !== targetDate.getMonth()) return null;
            return binDate;
        }
        case 'monthly': {
            // Use first of month to avoid timezone boundary issues
            const resultDate = createDate(startDate.getFullYear(), startDate.getMonth() + xPosition, 1);
            return resultDate;
        }
        case 'yearly': {
            // Use January 1 to avoid timezone boundary issues (Dec 31 23:00 UTC becomes Jan 1 in UTC+1)
            const resultDate = createDate(startDate.getFullYear() + xPosition, 0, 1);
            return resultDate;
        }
        case 'daily':
        default: {
            const resultDate = new Date(startDate);
            resultDate.setDate(startDate.getDate() + xPosition);
            return resultDate;
        }
    }
}

/**
 * @param {object} state
 * @param {Date|string} date
 * @param {Object|null} silo
 * @returns {number}
 */
function dateToXPosition(state, date, silo) {
    if (!silo) return NaN;
    // A silo with no origin yet draws at its own left edge — at one
    // full-width silo that is 0, exactly the pre-silo behaviour.
    if (!silo.startDate) return silo.startX;

    const chartType = (state.chartType || 'Daily').toLowerCase();
    const preservesTime = chartType === 'minutexunit' || chartType === 'intraday';
    const inputDate = preservesTime ? parseLocalDateTime(date) : parseLocalDate(date);
    const startDate = preservesTime ? parseLocalDateTime(silo.startDate) : parseLocalDate(silo.startDate);

    return silo.startX + offsetFromOrigin(inputDate, startDate, chartType, getBinDay(state));
}

/**
 * @param {Date} inputDate
 * @param {Date} startDate
 * @param {string} chartType
 * @param {number} binDay
 * @returns {number}
 */
function offsetFromOrigin(inputDate, startDate, chartType, binDay) {
    switch (chartType) {
        case 'minutexunit':
            // One x-position = one minute elapsed since startDate
            return Math.round((inputDate.getTime() - startDate.getTime()) / (1000 * 60));
        case 'intraday':
            // One x-position = one 20-minute bin elapsed since startDate
            return Math.floor((inputDate.getTime() - startDate.getTime()) / (1000 * 60 * 20));
        case 'yearly':
            return inputDate.getFullYear() - startDate.getFullYear();
        case 'monthly':
            return (inputDate.getFullYear() - startDate.getFullYear()) * 12 +
                   (inputDate.getMonth() - startDate.getMonth());
        case 'weekly': {
            const binDate = findNearestBinDay(inputDate, binDay);
            const baseMonth = getWeeklyBaseMonth(startDate);
            const monthOffset = (binDate.getFullYear() - baseMonth.getFullYear()) * 12
                              + (binDate.getMonth() - baseMonth.getMonth());
            const firstBinDay = getFirstBinDayOfMonth(binDate.getFullYear(), binDate.getMonth(), binDay);
            const binIndex = Math.round(
                (utcDay(binDate) - utcDay(firstBinDay))
                / (7 * 24 * 60 * 60 * 1000)
            );
            return monthOffset * 5 + binIndex;
        }
        case 'daily':
        default: {
            // DST-safe day arithmetic via Date.UTC normalization
            return Math.round((utcDay(inputDate) - utcDay(startDate)) / (1000 * 60 * 60 * 24));
        }
    }
}

/**
 * @param {Date} date
 * @returns {string}
 */
function formatDateDisplay(date) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                   'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const day = date.getDate();
    const month = months[date.getMonth()];
    const year = date.getFullYear();
    return `${day}-${month}-${year}`;
}

/** @param {Date} date */
function updateDateDisplay(date) {
    const displayElement = document.getElementById('other-date-display');
    if (displayElement) {
        displayElement.textContent = formatDateDisplay(date);
    }
}

/**
 * @param {object} state
 * @param {Date} date
 * @param {number} offset
 * @returns {Date}
 */
function adjustDateByChartUnit(state, date, offset) {
    const currentDate = snapToChartBoundary(state, date);
    const chartType = (state.chartType || 'Daily').toLowerCase();

    switch (chartType) {
        case 'weekly':
            currentDate.setDate(currentDate.getDate() + (offset * 7));
            break;
        case 'monthly':
            currentDate.setMonth(currentDate.getMonth() + offset);
            break;
        case 'yearly':
            currentDate.setFullYear(currentDate.getFullYear() + offset);
            break;
        case 'minutexunit':
            // One x-position = one minute
            currentDate.setMinutes(currentDate.getMinutes() + offset);
            break;
        case 'intraday':
            // One x-position = one 20-minute bin
            currentDate.setMinutes(currentDate.getMinutes() + offset * 20);
            break;
        case 'daily':
        default:
            currentDate.setDate(currentDate.getDate() + offset);
            break;
    }

    return currentDate;
}

/**
 * @param {object} state
 * @param {Date} date
 * @param {Object|null} silo
 * @returns {{date: Date, clamped: boolean}|null}
 */
function clampDateToSilo(state, date, silo) {
    if (!silo?.startDate) return null;

    const x = dateToXPosition(state, date, silo);
    if (!Number.isFinite(x)) return null;
    if (isXInSilo(x, silo)) return { date, clamped: false };

    const { firstX } = siloUsableRange(silo);
    const edgeDate = dateAtSiloEdge(state, silo, x < firstX ? 'first' : 'last');
    return edgeDate ? { date: edgeDate, clamped: true } : null;
}

/**
 * @param {object} state
 * @param {Object} silo
 * @param {'first'|'last'} which
 * @returns {Date|null}
 */
function dateAtSiloEdge(state, silo, which) {
    if (!silo?.startDate) return null;
    const range = siloUsableRange(silo);
    if (!range) return null;

    const { firstX, lastX } = range;
    const startAt = which === 'first' ? firstX : lastX;
    const step = which === 'first' ? 1 : -1;

    for (let i = 0; i <= lastX - firstX; i++) {
        const candidate = startAt + step * i;
        if (candidate < firstX || candidate > lastX) break;
        const date = xPositionToDateInSilo(state, candidate, silo);
        if (date) return date;
    }
    return null;
}

/**
 * @param {Date} date
 * @returns {string}
 */
function formatDateInputValue(date) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                   'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${date.getDate()}-${months[date.getMonth()]}-${date.getFullYear()}`;
}

/**
 * @param {Date} date
 * @returns {string}
 */
function formatDateISO(date) {
    const fullYear = date.getFullYear();
    const year = fullYear < 0 ? `-${String(-fullYear).padStart(6, '0')}` : String(fullYear).padStart(4, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

/**
 * @param {object} state
 * @param {Date} date
 * @returns {string|Date} what a line stores: the day, or the moment on the types that place lines by the clock
 */
function lineDate(state, date) {
    return ['MinuteXUnit', 'Intraday'].includes(state.chartType) ? date : formatDateISO(date);
}

/**
 * @param {Date} date
 * @returns {string}
 */
function formatLocalDateTime(date) {
    const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
    return `${formatDateISO(date)} ${time}`;
}

/** @param {number} timestamp Unix seconds @returns {string} */
function formatDateTime(timestamp) {
    if (!timestamp) return '-';
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const d = new Date(timestamp * 1000);
    const h = String(d.getHours()).padStart(2, '0');
    const m = String(d.getMinutes()).padStart(2, '0');
    return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()} ${h}:${m}`;
}

/**
 * @param {object} state
 * @returns {Date}
 */
function getSnappedToday(state) {
    return snapToChartBoundary(state, new Date());
}

/** @param {object} state */
function updatePlotDateLabel(state) {
    const label = document.querySelector('label[for="entry-date"]');
    if (!label) return;

    const chartType = (state.chartType || 'Daily').toLowerCase();
    const labelText = {
        daily: 'Date',
        weekly: 'Week',
        monthly: 'Month',
        yearly: 'Year',
        minutexunit: 'Time',
        intraday: 'Time'
    };

    label.textContent = labelText[chartType] || 'Date';
}

/**
 * @param {number} year
 * @param {number} month
 * @returns {number[]}
 */
function getSundaysInMonth(year, month) {
    const sundays = [];
    const lastDay = createDate(year, month, 0).getDate();

    for (let day = 1; day <= lastDay; day++) {
        if (createDate(year, month - 1, day).getDay() === 0) {
            sundays.push(day);
        }
    }

    return sundays;
}

/**
 * @param {number} internalYear
 * @returns {string}
 */
function formatYearDisplay(internalYear) {
    if (internalYear >= 1) {
        return `${internalYear} AD`;
    } else {
        return `${1 - internalYear} BC`;
    }
}

/**
 * @param {string|number} input
 * @returns {number|null}
 */
function parseYearInput(input) {
    const str = input.toString().trim().toUpperCase();
    const bcMatch = str.match(/^(\d+)\s*BC$/);
    const adMatch = str.match(/^(\d+)\s*AD$/);

    if (bcMatch) {
        return 1 - parseInt(bcMatch[1]);
    } else if (adMatch) {
        return parseInt(adMatch[1]);
    } else {
        const num = parseInt(str);
        return isNaN(num) ? null : num;
    }
}

/**
 * @param {number} year
 * @param {number} month
 * @param {number} day
 * @returns {Date}
 */
function createDate(year, month, day) {
    const d = new Date(year, month, day);
    // new Date() treats years 0-99 as 1900+year; correct that with setFullYear
    if (year >= 0 && year <= 99) d.setFullYear(year, month, day);
    return d;
}

/**
 * @param {Date} startDate
 * @param {string} chartType
 * @returns {Object}
 */
function internalToUserDate(startDate, chartType) {
    const type = chartType.toLowerCase();

    if (type === 'daily') {
        // startDate is always a Sunday for Daily charts
        return {
            sunday: startDate.getDate(),
            month: startDate.getMonth() + 1,
            year: startDate.getFullYear()
        };
    } else if (type === 'weekly') {
        // The anchor is a binDay at most 6 days before the 1st, so +6 always
        // lands in the month it represents - true for any binDay.
        const targetDate = new Date(startDate);
        targetDate.setDate(startDate.getDate() + 6);
        return {
            month: targetDate.getMonth() + 1,
            year: targetDate.getFullYear()
        };
    } else if (type === 'monthly') {
        return {
            year: startDate.getFullYear()
        };
    } else if (type === 'yearly') {
        const year = startDate.getFullYear();
        return {
            decade: year - (year % 10)
        };
    } else if (type === 'minutexunit' || type === 'intraday') {
        // Unlike the others, the clock hour is meaningful here, not just the date
        return {
            year: startDate.getFullYear(),
            month: startDate.getMonth() + 1,
            day: startDate.getDate(),
            hour: startDate.getHours()
        };
    }

    return {};
}

/**
 * @param {object} state
 * @param {Object} values
 * @returns {Date}
 */
function userToInternalDate(state, values) {
    const type = state.chartType.toLowerCase();

    if (type === 'daily') {
        return createDate(values.year, values.month - 1, values.sunday);
    } else if (type === 'weekly') {
        // The user picks only a month; the anchor is the binDay at or before its 1st
        return findNearestBinDay(createDate(values.year, values.month - 1, 1), getBinDay(state));
    } else if (type === 'monthly') {
        return createDate(values.year, 0, 1);
    } else if (type === 'yearly') {
        return createDate(values.decade, 0, 1);
    } else if (type === 'minutexunit') {
        const d = createDate(values.year, values.month - 1, values.day);
        d.setHours(values.hour, 0, 0, 0);
        return d;
    } else if (type === 'intraday') {
        // Always midnight - the hour is never user-adjustable for this type
        return createDate(values.year, values.month - 1, values.day);
    }

    return new Date();
}

/**
 * @param {Date} date
 * @returns {number} Unix ms of UTC midnight on the date's local day
 */
function utcDay(date) {
    return new Date(0).setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate());
}

function serializeDate(date) {
    if (date instanceof Date) return date.toISOString();
    return date; // already a string or null
}

function deserializeDate(value) {
    if (value instanceof Date) return value;
    if (typeof value === 'string') return new Date(value);
    return value; // null
}

export {
    nowUnixSeconds,
    timestampToDate,
    dateToTimestamp,
    findNearestBinDay,
    getBinDay,
    alignStartDate,
    ensureSiloStartDates,
    timestampDates,
    isOnChart,
    showFromStartDate,
    changeChartType,
    changeBinDay,
    ensureSiloOrigins,
    parseLocalDate,
    snapToChartBoundary,
    timestampsToXPositions,
    getWeeklySiloSlots,
    xPositionToDate,
    nearestDatedX,
    dateColumnsBefore,
    utcDay,
    clampDateToSilo,
    dateAtSiloEdge,
    dateToXPosition,
    formatDateInputValue,
    formatDateISO,
    lineDate,
    formatDateTime,
    formatLocalDateTime,
    updateDateDisplay,
    adjustDateByChartUnit,
    getSnappedToday,
    updatePlotDateLabel,
    getSundaysInMonth,
    formatYearDisplay,
    parseYearInput,
    createDate,
    internalToUserDate,
    userToInternalDate,
    serializeDate,
    deserializeDate
};
