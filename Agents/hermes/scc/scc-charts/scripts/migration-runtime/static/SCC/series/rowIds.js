export const ROW_ID_LENGTH = 5;
export const ROW_ID = new RegExp(`^[0-9A-Za-z]{${ROW_ID_LENGTH}}$`);
const ID_CHARACTERS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const ROW_ID_RANGE = ID_CHARACTERS.length ** ROW_ID_LENGTH;

/** @param {number} length @returns {string} */
export function randomCharacters(length) {
    let text = '';
    while (text.length < length) {
        for (const byte of crypto.getRandomValues(new Uint8Array(length * 2))) {
            // 248 is the largest multiple of 62 in a byte, so every character is equally likely.
            if (byte < 248 && text.length < length) text += ID_CHARACTERS[byte % ID_CHARACTERS.length];
        }
    }
    return text;
}

/** @param {number} limit @returns {number} */
function randomBelow(limit) {
    return crypto.getRandomValues(new Uint32Array(1))[0] % limit;
}

/** @param {string} id @returns {number} */
function rowIdNumber(id) {
    return [...id].reduce((sum, character) => sum * ID_CHARACTERS.length + ID_CHARACTERS.indexOf(character), 0);
}

/** @param {number} number @returns {string} */
function rowIdText(number) {
    let text = '';
    for (let i = 0; i < ROW_ID_LENGTH; i++) {
        text = ID_CHARACTERS[number % ID_CHARACTERS.length] + text;
        number = Math.floor(number / ID_CHARACTERS.length);
    }
    return text;
}

/** @param {string} ids @param {number} index @returns {string} */
export function rowIdAt(ids, index) {
    return ids.slice(index * ROW_ID_LENGTH, (index + 1) * ROW_ID_LENGTH);
}

/**
 * An ID for a row added after every row in `idsAtSameX`.
 * @param {string[]} idsAtSameX
 * @returns {string}
 */
export function newRowId(idsAtSameX) {
    if (!idsAtSameX.length) return rowIdText(randomBelow(ROW_ID_RANGE / 2));
    const highest = Math.max(...idsAtSameX.map(rowIdNumber));
    const room = ROW_ID_RANGE - 1 - highest;
    if (room > 0) return rowIdText(highest + 1 + randomBelow(Math.ceil(room / 1000)));
    const taken = new Set(idsAtSameX);
    for (;;) {
        const id = randomCharacters(ROW_ID_LENGTH);
        if (!taken.has(id)) return id;
    }
}

/**
 * Gives out IDs for rows added to a series, each above the ones at its time.
 * @param {object} series
 * @returns {(xValue: number) => string}
 */
export function rowIdGiver(series) {
    const highestAt = new Map();
    const note = (x, id) => {
        if (id.length === ROW_ID_LENGTH && !(highestAt.get(x) >= id)) highestAt.set(x, id);
        return id;
    };
    series.xValues.forEach((x, i) => note(x, rowIdAt(series.ids || '', i)));
    return x => note(x, newRowId(highestAt.has(x) ? [highestAt.get(x)] : []));
}

/**
 * Give every row without an ID one, in the rows' current order.
 * @param {object} series
 * @returns {boolean}
 */
export function fillRowIds(series) {
    const count = series.xValues?.length || 0;
    if ((series.ids?.length || 0) === count * ROW_ID_LENGTH) return false;
    const give = rowIdGiver(series);
    series.ids = series.xValues.map((x, i) => {
        const own = rowIdAt(series.ids || '', i);
        return own.length === ROW_ID_LENGTH ? own : give(x);
    }).join('');
    return true;
}

/**
 * @param {string} ids
 * @param {number} index
 * @returns {string}
 */
export function withoutRowId(ids, index) {
    return ids.slice(0, index * ROW_ID_LENGTH) + ids.slice((index + 1) * ROW_ID_LENGTH);
}
