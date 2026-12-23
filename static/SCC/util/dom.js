import { LAYOUT, TIMING_MS } from '../config.js';


/** @returns {HTMLElement|null} */
export function getChartDiv() {
    return document.getElementById('chart');
}

/**
 * @param {*} str
 * @returns {string}
 */
export function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

const INPUTS_WITHOUT_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

/**
 * @param {Element} element
 * @returns {boolean}
 */
export function takesTypedText(element) {
    return (element.tagName === 'INPUT' && !INPUTS_WITHOUT_TEXT.has(element.type))
        || element.tagName === 'TEXTAREA' || element.tagName === 'SELECT' || element.isContentEditable === true;
}

/** @returns {number} */
export function measureDefaultContainerHeight() {
    return Math.round(document.getElementById('chart-area').clientHeight * LAYOUT.CONTAINER_HEIGHT_SHARE);
}

/**
 * @param {Function} show
 * @param {Function} hide
 */
export function peek(show, hide) {
    show();
    TIMING_MS.PEEK_SCHEDULE.forEach((delay, i) => setTimeout(i % 2 === 0 ? hide : show, delay));
}
