import { openChartsDb, META } from './chartsDb.js';

const OFFSET_KEY = 'clockOffset';
// Smaller shifts are network delay, not a wrong clock.
const NOTICEABLE_MS = 2000;
// Others refuse a change that is further ahead than this.
const MOST_MS = 24 * 60 * 60 * 1000;

let offset = null;

/** @returns {Promise<void>} */
export async function loadServerClock() {
    if (offset !== null) return;
    const stored = await (await openChartsDb()).get(META, OFFSET_KEY) ?? 0;
    offset ??= Math.abs(stored) > MOST_MS ? 0 : stored;
}

/** @returns {number} Unix ms by the server's clock, as of its last answer */
export function serverNow() {
    return Date.now() + (offset ?? 0);
}

/** @param {number|undefined} now the server's, in Unix ms @returns {Promise<boolean>} false when it is too far from this device's clock for either to be trusted */
export async function noteServerTime(now) {
    if (now === undefined) return true;
    const measured = now - Date.now();
    if (!(Math.abs(measured) <= MOST_MS)) return false;
    if (offset !== null && Math.abs(measured - offset) < NOTICEABLE_MS) return true;
    offset = measured;
    await (await openChartsDb()).put(META, offset, OFFSET_KEY);
    return true;
}
