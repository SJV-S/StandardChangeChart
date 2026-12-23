
import { xPositionToDate, parseLocalDate, utcDay } from './dates.js';
import { formatValue } from './format.js';

/**
 * @param {object} state
 * @param {number} xPos
 * @param {number} originUtc
 * @returns {number|null}
 */
export function xPosToDaysSinceOrigin(state, xPos, originUtc) {
    const date = xPositionToDate(state, xPos);
    if (!date) return null;
    return (utcDay(date) - originUtc) / 86400000;
}

/**
 * @param {string} originISO
 * @returns {number}
 */
export function parseOriginToUtc(originISO) {
    return utcDay(parseLocalDate(originISO));
}

export const FIT_METHODS = Object.freeze({
    THEIL_SEN: 'Theil-Sen',
    LEAST_SQUARES: 'Least-squares',
    QUARTER_INTERSECT: 'Quarter-intersect',
    SPLIT_MIDDLE_LINE: 'Split-middle-line',
    MEAN: 'Mean',
    MEDIAN: 'Median',
    POWER_LAW: 'Power law'
});

export const BOUNCE_ENVELOPES = Object.freeze({
    NONE: 'None',
    PERCENTILE_5_95: 'Percentile',
    INTERQUARTILE: 'Interquartile range',
    STD_DEV: 'Standard deviation',
    CONFIDENCE_90: '90% confidence interval'
});

const DEFAULT_FIT_METHOD = FIT_METHODS.THEIL_SEN;
const DEFAULT_BOUNCE_ENVELOPE = BOUNCE_ENVELOPES.NONE;

const LEVEL_FIT_METHODS = Object.freeze([FIT_METHODS.MEAN, FIT_METHODS.MEDIAN]);
const ZERO_AWARE_METHODS = Object.freeze([FIT_METHODS.THEIL_SEN, FIT_METHODS.QUARTER_INTERSECT, FIT_METHODS.SPLIT_MIDDLE_LINE, FIT_METHODS.MEDIAN]);
export const MIN_NONZERO_POINTS = 2;
export const TOO_MANY_ZEROS = 'too-many-zeros';

/**
 * @param {string} method
 * @returns {string}
 */
export function tooManyZerosMessage(method) {
    return `A ${isLevelFit(method) ? 'level' : 'trend line'} can't be placed: too many zeros.`;
}

/**
 * @param {string} method
 * @returns {boolean}
 */
export function countsZeros(method) {
    return ZERO_AWARE_METHODS.includes(method);
}

/**
 * @param {string} method
 * @returns {boolean}
 */
export function isLevelFit(method) {
    return LEVEL_FIT_METHODS.includes(method);
}

export const MIN_POINTS = 5;

/**
 * @param {number[]} values
 * @returns {number|null}
 */
function median(values) {
    if (!values || values.length === 0) return null;

    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);

    if (sorted.length % 2 === 0) {
        return (sorted[mid - 1] + sorted[mid]) / 2;
    }
    return sorted[mid];
}

/**
 * @param {number[]} arr
 * @param {number} p
 * @returns {number|null}
 */
function percentile(arr, p) {
    if (!arr || arr.length === 0) return null;

    const sorted = [...arr].sort((a, b) => a - b);
    const index = (p / 100) * (sorted.length - 1);
    const lower = Math.floor(index);
    const upper = Math.ceil(index);

    if (lower === upper) {
        return sorted[lower];
    }

    // Linear interpolation
    const fraction = index - lower;
    return sorted[lower] * (1 - fraction) + sorted[upper] * fraction;
}

/**
 * @param {number[]} arr
 * @returns {number}
 */
function standardDeviation(arr) {
    if (!arr || arr.length === 0) return 0;

    const n = arr.length;
    const mean = arr.reduce((a, b) => a + b, 0) / n;
    const squaredDiffs = arr.map(v => Math.pow(v - mean, 2));
    const avgSquaredDiff = squaredDiffs.reduce((a, b) => a + b, 0) / n;
    return Math.sqrt(avgSquaredDiff);
}

/**
 * @param {number[]} arr
 * @returns {number|null}
 */
function mean(arr) {
    if (!arr || arr.length === 0) return null;
    return arr.reduce((a, b) => a + b, 0) / arr.length;
}

/**
 * @param {number[]} x
 * @param {number[]} y
 * @returns {{slope: number, intercept: number}|null}
 */
function theilSenFit(x, y) {
    if (x.length !== y.length) {
        console.error('x and y arrays must have same length');
        return null;
    }

    const n = x.length;
    if (n < MIN_POINTS) {
        return null;
    }

    // Calculate all pairwise slopes
    const slopes = [];
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            const dx = x[j] - x[i];
            if (dx !== 0) {
                const dy = y[j] - y[i];
                slopes.push(dy / dx);
            }
        }
    }

    if (slopes.length === 0) {
        console.error('All x values are identical');
        return null;
    }

    const slope = median(slopes);

    // Calculate intercepts for each point, take median
    const intercepts = x.map((xi, i) => y[i] - slope * xi);
    const intercept = median(intercepts);

    return { slope, intercept };
}

/**
 * @param {number[]} x
 * @param {number[]} y
 * @returns {{slope: number, intercept: number}|null}
 */
function leastSquaresFit(x, y) {
    if (x.length !== y.length) {
        console.error('x and y arrays must have same length');
        return null;
    }

    const n = x.length;
    if (n < MIN_POINTS) {
        return null;
    }

    const sumX = x.reduce((a, b) => a + b, 0);
    const sumY = y.reduce((a, b) => a + b, 0);
    const sumXY = x.reduce((acc, xi, i) => acc + xi * y[i], 0);
    const sumX2 = x.reduce((acc, xi) => acc + xi * xi, 0);

    const denominator = n * sumX2 - sumX * sumX;
    if (denominator === 0) {
        console.error('Cannot compute least-squares: denominator is zero');
        return null;
    }

    const slope = (n * sumXY - sumX * sumY) / denominator;
    const intercept = (sumY - slope * sumX) / n;

    return { slope, intercept };
}

/**
 * @param {number[]} x
 * @param {number[]} y
 * @returns {{slope: number, intercept: number}|null}
 */
function quarterIntersectFit(x, y) {
    if (x.length !== y.length) {
        console.error('x and y arrays must have same length');
        return null;
    }

    const n = x.length;
    if (n < MIN_POINTS) {
        return null;
    }

    // Find the midpoint of x values
    const midX = median(x);

    // Split data into first and second halves
    const firstHalf = { x: [], y: [] };
    const secondHalf = { x: [], y: [] };

    for (let i = 0; i < n; i++) {
        if (x[i] < midX) {
            firstHalf.x.push(x[i]);
            firstHalf.y.push(y[i]);
        } else if (x[i] > midX) {
            secondHalf.x.push(x[i]);
            secondHalf.y.push(y[i]);
        }
        // Points exactly at midX are excluded
    }

    // Need at least one point in each half
    if (firstHalf.x.length === 0 || secondHalf.x.length === 0) {
        console.error('Cannot split data into two halves');
        return null;
    }

    // Find median of each quarter
    const x1 = median(firstHalf.x);
    const y1 = median(firstHalf.y);
    const x2 = median(secondHalf.x);
    const y2 = median(secondHalf.y);

    // Calculate slope and intercept
    const dx = x2 - x1;
    if (dx === 0) {
        console.error('Quarter medians have same x value');
        return null;
    }

    const slope = (y2 - y1) / dx;
    const intercept = y1 - slope * x1;

    return { slope, intercept };
}

/**
 * @param {number[]} x
 * @param {number[]} y
 * @returns {{slope: number, intercept: number}|null}
 */
function splitMiddleLineFit(x, y) {
    const qi = quarterIntersectFit(x, y);
    if (!qi) return null;

    // Calculate the trend line at each x
    const trend = x.map(xi => qi.slope * xi + qi.intercept);

    // Calculate residuals (differences from trend)
    const differences = y.map((yi, i) => yi - trend[i]);

    // Find median difference - this ensures half above, half below
    const medianDiff = median(differences);

    return { slope: qi.slope, intercept: qi.intercept + medianDiff };
}

/**
 * @param {number[]} x
 * @param {number[]} y
 * @returns {{slope: number, intercept: number}|null}
 */
function meanFit(x, y) {
    if (!y || y.length < MIN_POINTS) {
        return null;
    }

    const meanY = mean(y);
    return { slope: 0, intercept: meanY };
}

/**
 * @param {number[]} x
 * @param {number[]} y
 * @returns {{slope: number, intercept: number}|null}
 */
function medianFit(x, y) {
    if (!y || y.length < MIN_POINTS) {
        return null;
    }

    const medianY = median(y);
    return { slope: 0, intercept: medianY };
}

/**
 * @param {number[]} sorted
 * @param {number} t
 * @param {boolean} inclusive
 * @returns {number}
 */
function countBelow(sorted, t, inclusive) {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid] < t || (inclusive && sorted[mid] === t)) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

/**
 * @param {number[]} twoSided
 * @param {number[]} upTo
 * @param {number[]} from
 * @returns {number|null}
 */
function kendallBalance(twoSided, upTo, from) {
    const sortNumbers = arr => Float64Array.from(arr).sort();
    const two = sortNumbers(twoSided);
    const up = sortNumbers(upTo);
    const down = sortNumbers(from);
    const scoreAfter = t => (two.length - countBelow(two, t, true)) - countBelow(two, t, true)
        + (up.length - countBelow(up, t, true)) - countBelow(down, t, true);
    const scoreBefore = t => (two.length - countBelow(two, t, false)) - countBelow(two, t, false)
        + (up.length - countBelow(up, t, false)) - countBelow(down, t, false);
    const breaks = [...new Set([...two, ...up, ...down])].sort((a, b) => a - b);
    if (breaks.length === 0) return null;

    let lo = -Infinity;
    if (two.length + up.length > 0) {
        let a = 0, b = breaks.length - 1;
        while (a < b) {
            const mid = (a + b) >> 1;
            if (scoreAfter(breaks[mid]) <= 0) b = mid;
            else a = mid + 1;
        }
        lo = breaks[a];
    }
    let hi = Infinity;
    if (two.length + down.length > 0) {
        let a = 0, b = breaks.length - 1;
        while (a < b) {
            const mid = (a + b + 1) >> 1;
            if (scoreBefore(breaks[mid]) >= 0) a = mid;
            else b = mid - 1;
        }
        hi = breaks[a];
    }
    if (Number.isFinite(lo) && Number.isFinite(hi)) return (lo + hi) / 2;
    if (Number.isFinite(lo)) return lo;
    return Number.isFinite(hi) ? hi : null;
}

/**
 * @param {number[]} values
 * @param {number[]} zeroFloors
 * @returns {number|null}
 */
function medianWithZeros(values, zeroFloors) {
    return zeroFloors.length === 0 ? median(values) : kendallBalance(values, [], zeroFloors);
}

/**
 * @param {number[]} values
 * @param {number[]} zeroFloors
 * @returns {number|null}
 */
function placedMedian(values, zeroFloors) {
    if (zeroFloors.length === 0) return median(values);
    const zerosAtFloor = median([...values, ...zeroFloors]);
    const zerosFarBelow = median([...values, ...zeroFloors.map(() => -Infinity)]);
    return zerosAtFloor === zerosFarBelow ? zerosAtFloor : null;
}

/**
 * Fits a line to log10 values that include zeros, without putting any number in place of a zero.
 *
 * A zero has no log, so a fit must either drop it, substitute a number for it (Avanza: half the
 * floor) or treat it as "somewhere below the floor", the floor being 1 ÷ minutes on Count Per
 * Minute and 1 on Simple Count. Theil-Sen, Quarter-intersect, Split-middle-line and Median do the
 * last: Theil-Sen is the Akritas–Theil–Sen estimator (Akritas, Murphy & LaValley 1995), the slope
 * where Kendall's S between x and the residuals is zero, a pair voting only when its order is
 * certain, the middle of the range when S is zero over a range; its height puts a zero below each
 * value at or above its floor. Quarter-intersect, Split-middle-line and Median refuse when one of
 * their medians lands on a zero (TOO_MANY_ZEROS). Least-squares, Mean and Power law drop zeros.
 *
 * Daily counts 2, 8, 0.
 * Today the zero is dropped, leaving only 2 → 8: rising ×4 a day, plainly wrong since the count ended at zero.
 * Substituting a number gives an answer that depends on the number: 0.5 → falling ÷2 a day, 0.1 → ÷4.5 a day, 0.01 → faster still.
 * Zero-aware: Theil-Sen takes the middle of the slopes between pairs of days:
 * - day 1 → 2 (2 → 8): rising ×4 a day, exact
 * - day 2 → 3 (8 → 0): falling at least ÷8 a day, since 0 is below 1
 * - day 1 → 3 (2 → 0): falling at least ÷1.4 a day
 * Whatever the zero really was, the middle slope lies between ÷1.4 and ÷8 a day; the method takes the middle of that range, ÷3.4 a day.
 *
 * @param {number[]} x
 * @param {number[]} y log10 of the values above zero
 * @param {number[]} zeroX
 * @param {number[]} zeroFloors log10 of each zero's floor
 * @param {string} method
 * @returns {{slope: number, intercept: number}|{error: string}|null}
 */
export function fitWithZeros(x, y, zeroX, zeroFloors, method) {
    if (x.length + zeroX.length < MIN_POINTS || x.length < MIN_NONZERO_POINTS) return null;
    switch (method) {
        case FIT_METHODS.THEIL_SEN:
            return theilSenWithZeros(x, y, zeroX, zeroFloors);
        case FIT_METHODS.QUARTER_INTERSECT:
            return quarterIntersectWithZeros(x, y, zeroX, zeroFloors);
        case FIT_METHODS.SPLIT_MIDDLE_LINE: {
            const qi = quarterIntersectWithZeros(x, y, zeroX, zeroFloors);
            if (!qi || qi.error) return qi;
            const shift = placedMedian(
                y.map((yi, i) => yi - (qi.slope * x[i] + qi.intercept)),
                zeroFloors.map((floor, k) => floor - (qi.slope * zeroX[k] + qi.intercept))
            );
            return shift === null ? { error: TOO_MANY_ZEROS } : { slope: qi.slope, intercept: qi.intercept + shift };
        }
        case FIT_METHODS.MEDIAN: {
            const level = placedMedian(y, zeroFloors);
            return level === null ? { error: TOO_MANY_ZEROS } : { slope: 0, intercept: level };
        }
        default:
            return null;
    }
}

/**
 * @param {number[]} x
 * @param {number[]} y
 * @param {number[]} zeroX
 * @param {number[]} zeroFloors
 * @param {number} slope
 * @param {number} intercept
 * @returns {number|null}
 */
function lineHeightWithZeros(x, y, zeroX, zeroFloors, slope, intercept) {
    return medianWithZeros(
        y.map((yi, i) => yi - (slope * x[i] + intercept)),
        zeroFloors.map((floor, k) => floor - (slope * zeroX[k] + intercept))
    );
}

/**
 * @param {number[]} x
 * @param {number[]} y
 * @param {number[]} zeroX
 * @param {number[]} zeroFloors
 * @returns {{slope: number, intercept: number}|null}
 */
function theilSenWithZeros(x, y, zeroX, zeroFloors) {
    const pairSlopes = [];
    for (let i = 0; i < x.length; i++) {
        for (let j = i + 1; j < x.length; j++) {
            if (x[j] !== x[i]) pairSlopes.push((y[j] - y[i]) / (x[j] - x[i]));
        }
    }
    const fromZeroForward = [];
    const toZeroBackward = [];
    zeroX.forEach((zx, k) => {
        for (let j = 0; j < x.length; j++) {
            const dx = x[j] - zx;
            if (dx > 0) fromZeroForward.push((y[j] - zeroFloors[k]) / dx);
            else if (dx < 0) toZeroBackward.push((y[j] - zeroFloors[k]) / dx);
        }
    });
    const slope = kendallBalance(pairSlopes, fromZeroForward, toZeroBackward);
    if (slope === null) return null;
    const intercept = lineHeightWithZeros(x, y, zeroX, zeroFloors, slope, 0);
    return intercept === null ? null : { slope, intercept };
}

/**
 * @param {number[]} x
 * @param {number[]} y
 * @param {number[]} zeroX
 * @param {number[]} zeroFloors
 * @returns {{slope: number, intercept: number}|{error: string}|null}
 */
function quarterIntersectWithZeros(x, y, zeroX, zeroFloors) {
    const midX = median([...x, ...zeroX]);
    const half = keep => ({
        x: [...x.filter(keep), ...zeroX.filter(keep)],
        y: y.filter((_, i) => keep(x[i])),
        zeroFloors: zeroFloors.filter((_, k) => keep(zeroX[k]))
    });
    const first = half(xi => xi < midX);
    const second = half(xi => xi > midX);
    if (first.x.length === 0 || second.x.length === 0) return null;

    const x1 = median(first.x);
    const x2 = median(second.x);
    if (x2 === x1) return null;
    const y1 = placedMedian(first.y, first.zeroFloors);
    const y2 = placedMedian(second.y, second.zeroFloors);
    if (y1 === null || y2 === null) return { error: TOO_MANY_ZEROS };

    const slope = (y2 - y1) / (x2 - x1);
    return { slope, intercept: y1 - slope * x1 };
}

/**
 * @param {object} state
 * @param {number[]} x
 * @param {number[]} y
 * @param {number} originUtc
 * @returns {{slope: number, intercept: number, isPowerLaw: true}|null}
 */
function powerLawFit(state, x, y, originUtc, lineFit = FIT_METHODS.THEIL_SEN) {
    if (x.length !== y.length) {
        console.error('x and y arrays must have same length');
        return null;
    }

    // Convert chart x-positions to days since power law origin
    const daysX = [];
    const filteredY = [];
    for (let i = 0; i < x.length; i++) {
        const days = xPosToDaysSinceOrigin(state, x[i], originUtc);
        if (days && days > 0) {
            daysX.push(days);
            filteredY.push(y[i]);
        }
    }

    if (daysX.length < MIN_POINTS) {
        return null;
    }

    const logX = daysX.map(d => Math.log10(d));

    const result = lineFit === FIT_METHODS.LEAST_SQUARES ? leastSquaresFit(logX, filteredY) : theilSenFit(logX, filteredY);
    if (!result) return null;

    return {
        slope: result.slope,
        intercept: result.intercept,
        isPowerLaw: true
    };
}

/**
 * @param {object} state
 * @param {number[]} x
 * @param {number[]} y
 * @param {string} method
 * @param {Object} [options]
 * @param {number} [options.originUtc]
 * @param {string} [options.powerLawFit]
 * @param {{x: number[], floors: number[]}} [options.zeros]
 * @returns {{slope: number, intercept: number}|{error: string}|null}
 */
export function fit(state, x, y, method = DEFAULT_FIT_METHOD, options = {}) {
    const zeros = options.zeros;
    if (zeros?.x.length && countsZeros(method)) return fitWithZeros(x, y, zeros.x, zeros.floors, method);
    switch (method) {
        case FIT_METHODS.THEIL_SEN:
            return theilSenFit(x, y);
        case FIT_METHODS.LEAST_SQUARES:
            return leastSquaresFit(x, y);
        case FIT_METHODS.QUARTER_INTERSECT:
            return quarterIntersectFit(x, y);
        case FIT_METHODS.SPLIT_MIDDLE_LINE:
            return splitMiddleLineFit(x, y);
        case FIT_METHODS.MEAN:
            return meanFit(x, y);
        case FIT_METHODS.MEDIAN:
            return medianFit(x, y);
        case FIT_METHODS.POWER_LAW:
            return powerLawFit(state, x, y, options.originUtc, options.powerLawFit);
        default:
            console.warn(`Unknown fit method: ${method}, using ${DEFAULT_FIT_METHOD}`);
            return theilSenFit(x, y);
    }
}

/**
 * @param {number[]} yLog
 * @param {number[]} x
 * @param {number} slope
 * @param {number} intercept
 * @param {string} envelope
 * @param {number} percentileLower
 * @param {number} percentileUpper
 * @returns {{upper: number, lower: number}|null}
 */
export function calculateBounceBounds(yLog, x, slope, intercept, envelope = DEFAULT_BOUNCE_ENVELOPE, percentileLower = 5, percentileUpper = 95) {
    if (envelope === BOUNCE_ENVELOPES.NONE) {
        return null;
    }

    if (!yLog || yLog.length === 0) {
        return null;
    }

    // Calculate fitted trend for original data points
    const trendAtData = x.map(xi => slope * xi + intercept);

    // Calculate residuals in log-space
    const residuals = yLog.map((yi, i) => yi - trendAtData[i]);

    let bounds;

    switch (envelope) {
        case BOUNCE_ENVELOPES.PERCENTILE_5_95:
            bounds = {
                upper: percentile(residuals, percentileUpper),
                lower: percentile(residuals, percentileLower)
            };
            break;

        case BOUNCE_ENVELOPES.INTERQUARTILE:
            bounds = {
                upper: percentile(residuals, 75),
                lower: percentile(residuals, 25)
            };
            break;

        case BOUNCE_ENVELOPES.STD_DEV:
            const meanResidual = mean(residuals);
            const std = standardDeviation(residuals);
            bounds = {
                upper: meanResidual + std,
                lower: meanResidual - std
            };
            break;

        case BOUNCE_ENVELOPES.CONFIDENCE_90:
            const meanCI = mean(residuals);
            const stdError = standardDeviation(residuals) / Math.sqrt(residuals.length);
            const margin = 1.645 * stdError;  // 90% CI z-score
            bounds = {
                upper: meanCI + margin,
                lower: meanCI - margin
            };
            break;

        default:
            return null;
    }

    return bounds;
}

/**
 * @param {number[]} residuals
 * @param {string} envelope
 * @param {number} percentileLower
 * @param {number} percentileUpper
 * @returns {{upper: number, lower: number}|null}
 */
export function calculateBounceBoundsFromResiduals(residuals, envelope = DEFAULT_BOUNCE_ENVELOPE, percentileLower = 5, percentileUpper = 95) {
    if (envelope === BOUNCE_ENVELOPES.NONE) return null;
    if (!residuals || residuals.length === 0) return null;

    switch (envelope) {
        case BOUNCE_ENVELOPES.PERCENTILE_5_95:
            return { upper: percentile(residuals, percentileUpper), lower: percentile(residuals, percentileLower) };
        case BOUNCE_ENVELOPES.INTERQUARTILE:
            return { upper: percentile(residuals, 75), lower: percentile(residuals, 25) };
        case BOUNCE_ENVELOPES.STD_DEV: {
            const m = mean(residuals);
            const s = standardDeviation(residuals);
            return { upper: m + s, lower: m - s };
        }
        case BOUNCE_ENVELOPES.CONFIDENCE_90: {
            const m = mean(residuals);
            const se = standardDeviation(residuals) / Math.sqrt(residuals.length);
            return { upper: m + 1.645 * se, lower: m - 1.645 * se };
        }
        default:
            return null;
    }
}

/**
 * @param {number[]} xPositions
 * @param {number} slope
 * @param {number} intercept
 * @param {{upper: number, lower: number}} bounds
 * @returns {{upperY: number[], lowerY: number[]}}
 */
export function calculateBounceLines(xPositions, slope, intercept, bounds) {
    if (!bounds) {
        return null;
    }

    // Calculate bounce lines in log-space
    const logUpper = xPositions.map(xi => slope * xi + intercept + bounds.upper);
    const logLower = xPositions.map(xi => slope * xi + intercept + bounds.lower);

    // Convert back to linear scale for Plotly
    const upperY = logUpper.map(v => Math.pow(10, v));
    const lowerY = logLower.map(v => Math.pow(10, v));

    return { upperY, lowerY };
}

export const POWER_LAW_FITS = Object.freeze([FIT_METHODS.THEIL_SEN, FIT_METHODS.LEAST_SQUARES]);
export const BAND_SHAPES = Object.freeze({ FIXED: 'fixed', FITTED: 'fitted' });
export const MAX_BANDS = 4;
export const FITTED_PERCENTILE_RANGE = Object.freeze([1, 99]);
const GOLDEN = (Math.sqrt(5) - 1) / 2;
const QUANTILE_SEARCH_STEPS = 200;

/**
 * @param {number[]} sorted
 * @param {number} q
 * @returns {number}
 */
function sampleQuantile(sorted, q) {
    return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1))];
}

/**
 * @param {number[]} x
 * @param {number[]} y
 * @param {number} q
 * @param {number} slope
 * @returns {{loss: number, intercept: number}}
 */
function quantileLoss(x, y, q, slope) {
    const residuals = y.map((yi, i) => yi - slope * x[i]);
    const intercept = sampleQuantile([...residuals].sort((a, b) => a - b), q);
    let loss = 0;
    for (const r of residuals) {
        const u = r - intercept;
        loss += u >= 0 ? q * u : (q - 1) * u;
    }
    return { loss, intercept };
}

/**
 * The loss is convex in the slope once the intercept is chosen best for it, so a golden-section search finds the minimum.
 * @param {number[]} x
 * @param {number[]} y
 * @param {number} q
 * @returns {{slope: number, intercept: number}|null}
 */
export function quantileFit(x, y, q) {
    if (x.length !== y.length || x.length < MIN_POINTS) return null;
    const centre = leastSquaresFit(x, y);
    if (!centre) return null;
    const xs = [Math.min(...x), Math.max(...x)];
    const ys = [Math.min(...y), Math.max(...y)];
    const scale = (ys[1] - ys[0]) / (xs[1] - xs[0] || 1) || 1;
    let [a, b] = [centre.slope - 10 * scale, centre.slope + 10 * scale];
    let c = b - GOLDEN * (b - a);
    let d = a + GOLDEN * (b - a);
    let fc = quantileLoss(x, y, q, c).loss;
    let fd = quantileLoss(x, y, q, d).loss;
    for (let i = 0; i < QUANTILE_SEARCH_STEPS; i++) {
        if (fc <= fd) {
            [b, d, fd] = [d, c, fc];
            c = b - GOLDEN * (b - a);
            fc = quantileLoss(x, y, q, c).loss;
        } else {
            [a, c, fc] = [c, d, fd];
            d = a + GOLDEN * (b - a);
            fd = quantileLoss(x, y, q, d).loss;
        }
    }
    const slope = (a + b) / 2;
    return { slope, intercept: quantileLoss(x, y, q, slope).intercept };
}

/**
 * @param {object} state
 * @param {number[]} x
 * @param {{isPowerLaw: boolean, originUtc: number}} kind
 * @returns {number[]}
 */
function fitSpaceX(state, x, { isPowerLaw, originUtc }) {
    if (!isPowerLaw) return x;
    return x.map(xi => {
        const days = xPosToDaysSinceOrigin(state, xi, originUtc);
        return days > 0 ? Math.log10(days) : NaN;
    });
}

/**
 * @param {object} state
 * @param {number} x
 * @param {{slope: number, intercept: number}} line
 * @param {{isPowerLaw: boolean, originUtc: number}} kind
 * @returns {number}
 */
function evaluateFitLine(state, x, line, { isPowerLaw, originUtc }) {
    return isPowerLaw ? evaluatePowerLaw(state, x, line, originUtc) : line.slope * x + line.intercept;
}

/**
 * @param {object} state
 * @param {number[]} x
 * @param {number[]} logY
 * @param {{slope: number, intercept: number}} trend
 * @param {Array<[number, number]>} percentiles
 * @param {string} shape
 * @param {{isPowerLaw: boolean, originUtc: number}} kind
 * @returns {Array<{lower: number, upper: number, lowerFit: {slope: number, intercept: number}, upperFit: {slope: number, intercept: number}}>|null}
 */
export function fitBands(state, x, logY, trend, percentiles, shape, kind) {
    const fx = fitSpaceX(state, x, kind);
    const keep = fx.map(Number.isFinite);
    const px = fx.filter((_, i) => keep[i]);
    const py = logY.filter((_, i) => keep[i]);
    const residuals = py.map((yi, i) => yi - (trend.slope * px[i] + trend.intercept));
    const edge = p => {
        if (shape === BAND_SHAPES.FITTED) return quantileFit(px, py, p / 100);
        return { slope: trend.slope, intercept: trend.intercept + percentile(residuals, p) };
    };
    const bands = [];
    const usable = p => shape === BAND_SHAPES.FITTED ? Math.min(FITTED_PERCENTILE_RANGE[1], Math.max(FITTED_PERCENTILE_RANGE[0], p)) : p;
    for (const [lower, upper] of percentiles.map(pair => pair.map(usable))) {
        const lowerFit = edge(lower);
        const upperFit = edge(upper);
        if (!lowerFit || !upperFit) return null;
        bands.push({ lower, upper, lowerFit, upperFit });
    }
    return bands;
}

/**
 * @param {object} state
 * @param {Array<{slope: number, intercept: number}>} lines
 * @param {number} from
 * @param {number} to
 * @param {{isPowerLaw: boolean, originUtc: number}} kind
 * @returns {number|null}
 */
export function firstCrossing(state, lines, from, to, kind) {
    const at = x => lines.map(line => evaluateFitLine(state, x, line, kind));
    const start = at(from);
    for (let x = Math.floor(from) + 1; x <= to; x++) {
        const now = at(x);
        if (!now.every(Number.isFinite)) continue;
        for (let i = 0; i < lines.length; i++) {
            for (let j = i + 1; j < lines.length; j++) {
                if (Math.sign(start[i] - start[j]) !== Math.sign(now[i] - now[j])) return x;
            }
        }
    }
    return null;
}

/**
 * @param {object} state
 * @param {number} x
 * @param {Object} fitResult
 * @param {number} originUtc
 * @returns {number}
 */
export function evaluatePowerLaw(state, x, fitResult, originUtc) {
    const days = xPosToDaysSinceOrigin(state, x, originUtc);
    return fitResult.slope * Math.log10(days) + fitResult.intercept;
}

const MIN_CURVE_POINTS = 200;

/**
 * @param {object} state
 * @param {number} originUtc
 * @returns {(x: number) => number} days since the origin, even between two columns with a date
 */
export function daysAlongColumns(state, originUtc) {
    const known = new Map();
    const daysAt = column => {
        if (!known.has(column)) known.set(column, xPosToDaysSinceOrigin(state, column, originUtc));
        return known.get(column);
    };
    const dated = columns => columns.find(column => daysAt(column) !== null);
    return x => {
        const before = dated([Math.floor(x), Math.floor(x) - 1]);
        const after = dated([Math.ceil(x), Math.ceil(x) + 1]);
        if (before === undefined || after === undefined) return NaN;
        if (before === after) return daysAt(before);
        return daysAt(before) + (x - before) / (after - before) * (daysAt(after) - daysAt(before));
    };
}

/**
 * @param {object} state
 * @param {number} x1
 * @param {number} x2
 * @param {Object} fitResult
 * @param {number} [yOffset=0]
 * @param {number} originUtc
 * @param {(x: number) => number} [daysAt] from daysAlongColumns, shared by the curves of one line
 * @returns {string}
 */
export function generatePowerLawPath(state, x1, x2, fitResult, yOffset = 0, originUtc, daysAt = daysAlongColumns(state, originUtc)) {
    const parts = [];

    const columns = Math.max(1, Math.abs(x2 - x1));
    const steps = Math.round(columns * Math.ceil(MIN_CURVE_POINTS / columns));

    for (let i = 0; i <= steps; i++) {
        const chartX = x1 + i * (x2 - x1) / steps;
        const days = daysAt(chartX);
        const logDays = Math.log10(days);
        const logY = fitResult.slope * logDays + fitResult.intercept + yOffset;
        const y = Math.pow(10, logY);
        if (!(days > 0)) continue;
        const cmd = parts.length ? 'L' : 'M';
        parts.push(`${cmd}${chartX},${y}`);
    }

    return parts.join(' ');
}

const NO_CHANGE = '1.00';
// Five columns stand for a month.
const WEEKS_PER_WEEKLY_COLUMN = 365.25 / 7 / 60;

/**
 * @param {number} slope
 * @param {number} unit
 * @returns {string}
 */
export function formatCelerationLabel(slope, unit) {
    const cel = Math.pow(10, slope * unit);
    const factor = (cel < 1 ? 1 / cel : cel).toFixed(2);
    return `${cel < 1 && factor !== NO_CHANGE ? '\u00f7' : '\u00d7'}${factor}`;
}

/**
 * @param {number} intercept
 * @returns {string}
 */
export function formatLevelLabel(intercept) {
    return formatValue(Math.pow(10, intercept));
}

/**
 * @param {number} slope
 * @returns {string}
 */
export function formatPowerLawLabel(slope) {
    return `b=${slope.toFixed(2)}`;
}

/**
 * @param {number} slope
 * @param {number} unit
 * @param {string} unitName
 * @returns {string}
 */
export function formatDoublingTimeLabel(slope, unit, unitName) {
    if (Math.pow(10, Math.abs(slope * unit)).toFixed(2) === NO_CHANGE) {
        return 'no change';
    }

    const doublingTime = Math.log10(2) / Math.abs(slope) * (unitName === 'week' ? WEEKS_PER_WEEKLY_COLUMN : 1);
    const symbol = slope > 0 ? '\u00d72' : '\u00f72';
    const plural = unitName + (doublingTime === 1 ? '' : 's');

    return `${doublingTime.toFixed(1)} ${plural} to ${symbol}`;
}
