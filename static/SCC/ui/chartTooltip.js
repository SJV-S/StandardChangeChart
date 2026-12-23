import { eventBus, EVENTS } from '../eventBus.js';
import { parseMarkup } from '../engine/svgRenderer.js';

const CURSOR_OFFSET_PX = 14;
const EDGE_MARGIN_PX = 8;
const USES_STORAGE_KEY = 'scc_tooltip_uses';
const USES_TO_LEARN = 3;

let el = null;
let shownMarkup = null;
let uses = null;

function element() {
    if (!el) {
        el = document.createElement('div');
        el.className = 'fixed pointer-events-none text-sm';
        el.style.zIndex = '9999';
        el.style.display = 'none';
        el.style.lineHeight = '1.3';
        el.style.whiteSpace = 'nowrap';
        document.body.appendChild(el);
    }
    return el;
}

/** @param {string} markup chart pseudo-HTML: b, i, u, s, sup, sub, em, br */
function fill(markup) {
    if (markup === shownMarkup) return;
    shownMarkup = markup;
    const { lines } = parseMarkup(markup);
    el.replaceChildren(...lines.map(parts => {
        const line = document.createElement('div');
        for (const { text, style } of parts) {
            const span = document.createElement('span');
            span.textContent = text;
            if (style) span.style.cssText = style;
            line.appendChild(span);
        }
        return line;
    }));
}

function style(color) {
    Object.assign(el.style, { background: color, color: 'white', borderRadius: '4px', padding: '4px 8px' });
}

function placeBesidePointer(x, y) {
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const right = x + CURSOR_OFFSET_PX;
    const left = right + w <= window.innerWidth - EDGE_MARGIN_PX ? right : x - CURSOR_OFFSET_PX - w;
    el.style.left = `${Math.max(EDGE_MARGIN_PX, left)}px`;
    el.style.top = `${Math.min(Math.max(EDGE_MARGIN_PX, y - h / 2), window.innerHeight - h - EDGE_MARGIN_PX)}px`;
}

/**
 * @param {{markup: string, color: string, x: number, y: number}|null} tip x, y: client px of the pointer
 */
export function showChartTooltip(tip) {
    if (!tip) {
        if (el && el.style.display !== 'none') el.style.display = 'none';
        return;
    }
    element();
    fill(tip.markup);
    style(tip.color);
    el.style.display = 'block';
    placeBesidePointer(tip.x, tip.y);
}

/** @returns {Object<string, number>} */
function usesById() {
    if (!uses) {
        try { uses = JSON.parse(localStorage.getItem(USES_STORAGE_KEY)) || {}; }
        catch { uses = {}; }
    }
    return uses;
}

/** @param {string} id the tooltip whose feature the user just used */
export function noteTooltipUse(id) {
    const counts = usesById();
    counts[id] = (counts[id] || 0) + 1;
    localStorage.setItem(USES_STORAGE_KEY, JSON.stringify(counts));
}

/** @param {{id?: string}} tooltip @returns {boolean} */
function learned(tooltip) {
    return !!tooltip.id && (usesById()[tooltip.id] || 0) >= USES_TO_LEARN;
}

export function resetTooltipUses() {
    uses = {};
    localStorage.removeItem(USES_STORAGE_KEY);
}

export function init() {
    eventBus.subscribe(EVENTS.CHART_POINTER_MOVED, ({ tooltip, clientX, clientY, dragging }) => {
        showChartTooltip(!dragging && tooltip && !learned(tooltip) ? { ...tooltip, x: clientX, y: clientY } : null);
    }, true);
    eventBus.subscribe(EVENTS.CHART_POINTER_LEFT, () => showChartTooltip(null), true);
}
