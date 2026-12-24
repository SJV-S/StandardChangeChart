
/**
 * `Map.groupBy`, which browsers have only since the end of 2023.
 * @template T, K
 * @param {Iterable<T>} items
 * @param {(item: T) => K} keyOf
 * @returns {Map<K, T[]>}
 */
export function groupBy(items, keyOf) {
    const groups = new Map();
    for (const item of items) {
        const key = keyOf(item);
        if (groups.has(key)) groups.get(key).push(item);
        else groups.set(key, [item]);
    }
    return groups;
}

/**
 * @param {Array<number>} arr
 * @returns {number}
 */
export function median(arr) {
    if (!arr || arr.length === 0) return NaN;

    // Filter out NaN and null values
    const validValues = arr.filter(val => val !== null && !isNaN(val));

    if (validValues.length === 0) return NaN;

    // Sort the array
    const sorted = [...validValues].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);

    // If odd length, return middle element
    // If even length, return average of two middle elements
    if (sorted.length % 2 === 0) {
        return (sorted[mid - 1] + sorted[mid]) / 2;
    } else {
        return sorted[mid];
    }
}

/**
 * @param {Array<number>} arr
 * @returns {number}
 */
export function mean(arr) {
    if (!arr || arr.length === 0) return NaN;

    // Filter out NaN and null values
    const validValues = arr.filter(val => val !== null && !isNaN(val));

    if (validValues.length === 0) return NaN;

    const sum = validValues.reduce((acc, val) => acc + val, 0);
    return sum / validValues.length;
}

/**
 * @param {Array<number>} arr
 * @returns {number}
 */
export function min(arr) {
    if (!arr || arr.length === 0) return NaN;

    // Filter out NaN and null values
    const validValues = arr.filter(val => val !== null && !isNaN(val));

    if (validValues.length === 0) return NaN;

    return Math.min(...validValues);
}

/**
 * @param {Array<number>} arr
 * @returns {number}
 */
export function max(arr) {
    if (!arr || arr.length === 0) return NaN;

    // Filter out NaN and null values
    const validValues = arr.filter(val => val !== null && !isNaN(val));

    if (validValues.length === 0) return NaN;

    return Math.max(...validValues);
}

/**
 * @param {Array<number>} arr
 * @returns {number}
 */
export function first(arr) {
    if (!arr || arr.length === 0) return NaN;

    const validValues = arr.filter(val => val !== null && !isNaN(val));

    if (validValues.length === 0) return NaN;

    return validValues[0];
}

/**
 * @param {Array<number>} arr
 * @returns {number}
 */
export function last(arr) {
    if (!arr || arr.length === 0) return NaN;

    const validValues = arr.filter(val => val !== null && !isNaN(val));

    if (validValues.length === 0) return NaN;

    return validValues[validValues.length - 1];
}

/**
 * @param {Array<number>} arr
 * @returns {number}
 */
export function sum(arr) {
    if (!arr || arr.length === 0) return NaN;

    // Filter out NaN and null values
    const validValues = arr.filter(val => val !== null && !isNaN(val));

    if (validValues.length === 0) return NaN;

    return validValues.reduce((acc, val) => acc + val, 0);
}

/**
 * @param {Array<number>} arr
 * @returns {number}
 */
export function count(arr) {
    if (!arr || arr.length === 0) return NaN;

    const validValues = arr.filter(val => val !== null && !isNaN(val));

    if (validValues.length === 0) return NaN;

    return validValues.length;
}

export function percentileOf(arr, p) {
    const valid = arr.filter(v => v !== null && v !== undefined && !isNaN(v));
    if (valid.length === 0) return NaN;
    const sorted = [...valid].sort((a, b) => a - b);
    const index = (p / 100) * (sorted.length - 1);
    const lower = Math.floor(index);
    const upper = Math.ceil(index);
    if (lower === upper) return sorted[lower];
    return sorted[lower] + (index - lower) * (sorted[upper] - sorted[lower]);
}

export function p5(arr)  { return percentileOf(arr, 5);  }
export function p25(arr) { return percentileOf(arr, 25); }
export function p75(arr) { return percentileOf(arr, 75); }
export function p95(arr) { return percentileOf(arr, 95); }

/**
 * @param {Array<number>} xArr
 * @param {Array<number>} yArr
 * @param {function} aggFn
 * @returns {{x: Array<number>, y: Array<number>}}
 */
export function aggregateByX(xArr, yArr, aggFn) {
    if (!xArr || !yArr || xArr.length === 0) {
        return { x: [], y: [] };
    }

    // Group y values by x position
    const groups = new Map();
    for (let i = 0; i < xArr.length; i++) {
        const x = xArr[i];
        const y = yArr[i];
        if (!groups.has(x)) {
            groups.set(x, []);
        }
        groups.get(x).push(y);
    }

    // Apply aggregation function to each group
    const aggX = [];
    const aggY = [];

    // Sort by x position to maintain order
    const sortedX = Array.from(groups.keys()).sort((a, b) => a - b);

    for (const x of sortedX) {
        aggX.push(x);
        aggY.push(aggFn(groups.get(x)));
    }

    return { x: aggX, y: aggY };
}

/**
 * @param {Array<number>} xArr
 * @param {Array<number>} yArr
 * @param {function} aggFn
 * @param {number} windowSize
 * @returns {{x: Array<number>, y: Array<number|null>}}
 */
export function rollingWindow(xArr, yArr, aggFn, windowSize) {
    if (!xArr || !yArr || xArr.length === 0) {
        return { x: [], y: [] };
    }
    if (windowSize < 2) {
        return { x: [...xArr], y: [...yArr] };
    }

    const outX = [];
    const outY = [];

    for (let i = 0; i < xArr.length; i++) {
        outX.push(xArr[i]);

        if (i < windowSize - 1) {
            outY.push(null);
            continue;
        }

        const windowValues = [];
        let hasInvalid = false;
        for (let j = i - windowSize + 1; j <= i; j++) {
            const v = yArr[j];
            if (v === null || v === undefined || (typeof v === 'number' && isNaN(v))) {
                hasInvalid = true;
                break;
            }
            windowValues.push(v);
        }

        if (hasInvalid) {
            outY.push(null);
        } else {
            outY.push(aggFn(windowValues));
        }
    }

    return { x: outX, y: outY };
}

/**
 * @param {Array<number>} values readings in time order
 * @returns {?{open: number, high: number, low: number, close: number}}
 */
export function ohlc(values) {
    if (!values.length) return null;
    return { open: values[0], high: Math.max(...values), low: Math.min(...values), close: values[values.length - 1] };
}

/**
 * @param {Array<number>} values
 * @returns {{lower: number, upper: number, n: number}}
 */
export function spreadRange(values) {
    return { lower: Math.min(...values), upper: Math.max(...values), n: values.length };
}

/**
 * @param {Array<number>} values
 * @param {number} lower
 * @param {number} upper
 * @returns {{lower: number, upper: number, n: number}}
 */
export function spreadPercentile(values, lower, upper) {
    return { lower: percentileOf(values, lower), upper: percentileOf(values, upper), n: values.length };
}

/**
 * @param {Array<number>} values
 * @returns {{sd: number, n: number}}
 */
export function spreadSd(values) {
    const n = values.length;
    if (n < 2) return { sd: NaN, n };
    const m = values.reduce((a, v) => a + v, 0) / n;
    return { sd: Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / (n - 1)), n };
}
