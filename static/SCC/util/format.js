
import { LIMITS } from '../config.js';
import { escapeHtml } from './dom.js';

export function isMissing(value) { return value == null; }

const LOCAL_DECIMAL_SEPARATOR = new Intl.NumberFormat().formatToParts(1.5)
    .find(part => part.type === 'decimal')?.value === ',' ? ',' : '.';

/**
 * @param {string} text
 * @param {string} [decimalSeparator]
 * @returns {number|null}
 */
export function parseTypedNumber(text, decimalSeparator = LOCAL_DECIMAL_SEPARATOR) {
    const typed = String(text ?? '').trim();
    if (typed === '') return null;
    if (!/^[0-9.,]+$/.test(typed)) return NaN;

    const separators = typed.replace(/[0-9]/g, '');
    const last = Math.max(typed.lastIndexOf('.'), typed.lastIndexOf(','));
    const mixed = separators.includes('.') && separators.includes(',');
    const lone = separators.length === 1 && (typed.length - last - 1 !== 3 || typed[last] === decimalSeparator);
    const point = mixed || lone ? last : typed.length;

    const whole = typed.slice(0, point);
    const fraction = typed.slice(point + 1);
    const groups = whole.split(/[.,]/);
    const grouped = groups.length === 1 || (
        new Set(whole.replace(/[0-9]/g, '')).size === 1
        && /^[0-9]{1,3}$/.test(groups[0])
        && groups.slice(1).every(group => /^[0-9]{3}$/.test(group))
    );
    if (!grouped || whole + fraction === '') return NaN;
    return Number(`${groups.join('') || '0'}.${fraction || '0'}`);
}

/**
 * @param {number} value
 * @param {string} [decimalSeparator]
 * @returns {string}
 */
export function formatTypedNumber(value, decimalSeparator = LOCAL_DECIMAL_SEPARATOR) {
    const plain = String(value).includes('e')
        ? value.toLocaleString('en-US', { useGrouping: false, maximumSignificantDigits: 15 })
        : String(value);
    return plain.replace('.', decimalSeparator);
}

/**
 * @param {number} value
 * @returns {string}
 */
export function formatValue(value) {
    if (value === null || value === undefined || isNaN(value)) {
        return '—';
    }
    if (value >= 1000) {
        return Math.round(value).toLocaleString();
    }
    if (value >= 100) {
        return value.toFixed(1);
    }
    if (value >= 1) {
        return value.toFixed(2);
    }
    return value.toFixed(3);
}

/**
 * @param {string} text
 * @returns {string}
 */
export function toPlotlyText(text) {
    return escapeHtml(text).replace(/\n/g, '<br>');
}

/**
 * @param {string} text
 * @returns {string}
 */
export function clampCredit(text) {
    return String(text ?? '').slice(0, LIMITS.MAX_CREDIT_LENGTH);
}

/**
 * @param {object} chart
 * @returns {boolean}
 */
export function clampCredits(chart) {
    if (!chart.credits || typeof chart.credits !== 'object') return false;
    let changed = false;
    for (const index of [0, 1]) {
        const text = chart.credits[index];
        if (typeof text === 'string' && text.length > LIMITS.MAX_CREDIT_LENGTH) {
            chart.credits[index] = clampCredit(text);
            changed = true;
        }
    }
    return changed;
}
