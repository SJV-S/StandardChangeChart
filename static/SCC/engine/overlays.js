import {
    TIMING, WINDOW_UNITS, getDefaultTraceConfig, COLOR_NONE, STROKE_MARKER_WIDTH, SILO_LABEL_VERTICAL, SILO_LABEL_INSET,
    LEGEND_INSET, LEGEND_POSITION_OUTSIDE, LEGEND_MIN_WIDTH, COLORS, onXAggLabel, errorBarLabel, activeErrorBars
} from '../config.js';
import { getCountSeriesIds } from '../series/countSeries.js';
import { combineOf } from '../series/calculatedSeries.js';
import { drawableRows } from '../series/tracePipeline.js';
import { siloDisplayName, siloLabelLayout } from '../util/silos.js';
import { icons } from '../ui/icons.js';

const escAttr = v => String(v).replace(/[&"'<>]/g, c => ({ '&': '&amp;', '"': '&quot;', "'": '&#39;', '<': '&lt;', '>': '&gt;' }[c]));
const DASH_MAP = { solid: '', dash: '6,3', dot: '2,3', dashdot: '6,3,2,3', longdash: '10,5', longdashdot: '10,5,2,5' };
export const SILO_LABEL_LAYER_ID = 'silo-label-layer';
const LEGEND_RIGHT_POSITIONS = ['top-right', 'bottom-right'];

/**
 * The plot area as the layout states it (unrounded), which the HTML overlays are placed against.
 * @param {object} frame
 * @returns {{left: number, top: number, width: number, height: number}}
 */
export function plotBox(frame) {
    return { left: frame.margin.l, top: frame.margin.t, width: frame.layoutPlotWidth, height: frame.layoutPlotHeight };
}

/**
 * @param {object} state
 * @param {(seriesKey: string, aggId: string) => boolean} revealed
 * @returns {Array<object>}
 */
export function legendItems(state, revealed) {
    const items = [];
    [...getCountSeriesIds(state), TIMING].forEach(seriesKey => {
        if (seriesKey === TIMING && !state.minuteChart) return;
        drawableRows(state, seriesKey).forEach(([aggId, config]) => {
            if (!revealed(seriesKey, aggId)) return;
            items.push({
                displayName: config.seriesName,
                visible: state.seriesVisibility?.[seriesKey]?.[aggId] !== false,
                config, baseSeriesKey: seriesKey, aggId,
                onXAgg: config.onXAgg || 'raw',
                acrossXAgg: config.acrossXAgg || null
            });
        });
    });
    return items;
}

/**
 * @param {object} item
 * @param {string} chartType
 * @returns {string}
 */
export function legendLabel(item, chartType) {
    if (combineOf(item.config)) return item.displayName;
    const onX = item.onXAgg || 'raw';
    const acrossX = item.acrossXAgg;
    if (onX === 'raw' && !acrossX) return item.displayName;
    const parts = [];
    if (onX !== 'raw') parts.push(onXAggLabel(onX));
    const bars = item.config ? errorBarLabel(item.config) : '';
    if (bars) parts.push(bars);
    if (acrossX) {
        const unit = WINDOW_UNITS[chartType]?.abbrev || 'x';
        const fn = acrossX.fn === 'percentile' ? `P${acrossX.p}` : acrossX.fn.charAt(0).toUpperCase() + acrossX.fn.slice(1);
        parts.push(`${fn} ${unit}${acrossX.window}`);
    }
    return `${item.displayName} (${parts.join(', ')})`;
}

function regularPolygon(cx, cy, r, n, rotation) {
    const pts = [];
    for (let i = 0; i < n; i++) {
        const a = (rotation + i * 360 / n) * Math.PI / 180;
        pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
    }
    return pts.join(' ');
}

function starPoints(cx, cy, r) {
    const pts = [];
    for (let i = 0; i < 10; i++) {
        const rad = i % 2 === 0 ? r : r * 0.382;
        const a = (-90 + i * 36) * Math.PI / 180;
        pts.push(`${(cx + rad * Math.cos(a)).toFixed(2)},${(cy + rad * Math.sin(a)).toFixed(2)}`);
    }
    return pts.join(' ');
}

function crossPoints(cx, cy, r, rotation = 0) {
    const t = r / 3;
    const raw = [[t, r], [-t, r], [-t, t], [-r, t], [-r, -t], [-t, -t], [-t, -r], [t, -r], [t, -t], [r, -t], [r, t], [t, t]];
    const a = rotation * Math.PI / 180;
    const cos = Math.cos(a), sin = Math.sin(a);
    return raw.map(([x, y]) => `${(cx + x * cos - y * sin).toFixed(2)},${(cy + x * sin + y * cos).toFixed(2)}`).join(' ');
}

/** @param {object} config @returns {string} */
function errorBarGlyph(config) {
    const color = config.lineColor === COLOR_NONE ? 'gray' : escAttr(config.lineColor);
    return `<path d="M20,2V18M17,2H23M17,18H23" stroke="${color}" stroke-width="1" fill="none"/>`;
}

/** @param {object} config @returns {string} */
function candleGlyph(config) {
    const red = config.candleColors !== 'mono';
    const mono = config.markerColor === COLOR_NONE ? 'black' : escAttr(config.markerColor);
    const up = red ? COLORS.CANDLE_UP : mono;
    const down = red ? COLORS.CANDLE_DOWN : mono;
    return `<path d="M14,2V6M14,14V18" stroke="${up}" stroke-width="1"/><rect x="11.5" y="6" width="5" height="8" fill="white" stroke="${up}" stroke-width="1"/>`
        + `<path d="M26,4V8M26,15V18" stroke="${down}" stroke-width="1"/><rect x="23.5" y="8" width="5" height="7" fill="${down}" stroke="${down}" stroke-width="1"/>`;
}

/**
 * @param {string} seriesKey
 * @param {object} config
 * @param {number} scale
 * @returns {string}
 */
export function markerSvg(seriesKey, config, scale = 1) {
    const hasLine = config.showLine;
    const hasMarker = config.markerSymbol !== 'none';
    const markerSize = config.markerSize || getDefaultTraceConfig(seriesKey).markerSize;
    const cx = 20, cy = 10;
    let inner = '';
    const dashArray = DASH_MAP[config.lineDash] || '';
    const dashAttr = dashArray ? ` stroke-dasharray="${dashArray}"` : '';
    const lw = Math.max(config.lineWidth || 1, 1);
    const lineColor = (hasLine && config.lineColor !== COLOR_NONE) ? escAttr(config.lineColor) : 'transparent';
    inner += `<line x1="5" y1="${cy}" x2="35" y2="${cy}" stroke="${lineColor}" stroke-width="${lw}"${dashAttr}/>`;
    if (hasMarker) {
        const r = Math.min(Math.round(markerSize * scale) / 2, 9);
        const fill = config.markerColor === COLOR_NONE ? 'none' : escAttr(config.markerColor);
        const noEdge = config.markerEdgeColor === COLOR_NONE;
        const stroke = noEdge ? 'none' : escAttr(config.markerEdgeColor);
        const strokeW = noEdge ? 0 : 1;
        const poly = points => `<polygon points="${points}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeW}"/>`;
        switch (config.markerSymbol) {
            case 'square': inner += `<rect x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeW}"/>`; break;
            case 'diamond': inner += poly(regularPolygon(cx, cy, r, 4, -90)); break;
            case 'triangle-up': inner += poly(regularPolygon(cx, cy, r, 3, -90)); break;
            case 'triangle-down': inner += poly(regularPolygon(cx, cy, r, 3, 90)); break;
            case 'triangle-left': inner += poly(regularPolygon(cx, cy, r, 3, 180)); break;
            case 'triangle-right': inner += poly(regularPolygon(cx, cy, r, 3, 0)); break;
            case 'pentagon': inner += poly(regularPolygon(cx, cy, r, 5, -90)); break;
            case 'hexagon': inner += poly(regularPolygon(cx, cy, r, 6, -90)); break;
            case 'hexagon2': inner += poly(regularPolygon(cx, cy, r, 6, 0)); break;
            case 'octagon': inner += poly(regularPolygon(cx, cy, r, 8, -67.5)); break;
            case 'star': inner += poly(starPoints(cx, cy, r)); break;
            case 'cross': inner += poly(crossPoints(cx, cy, r, 0)); break;
            case 'x': inner += poly(crossPoints(cx, cy, r, 45)); break;
            case 'x-thin': inner += `<path d="M${cx - r},${cy - r}L${cx + r},${cy + r}M${cx + r},${cy - r}L${cx - r},${cy + r}" stroke="${fill}" stroke-width="${STROKE_MARKER_WIDTH}" fill="none"/>`; break;
            case 'line-ew': inner += `<line x1="${cx - r}" y1="${cy}" x2="${cx + r}" y2="${cy}" stroke="${fill}" stroke-width="${STROKE_MARKER_WIDTH}"/>`; break;
            case 'line-ns': inner += `<line x1="${cx}" y1="${cy - r}" x2="${cx}" y2="${cy + r}" stroke="${fill}" stroke-width="${STROKE_MARKER_WIDTH}"/>`; break;
            default: inner += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeW}"/>`;
        }
    }
    if (config.onXAgg === 'ohlc') inner = `<line x1="5" y1="${cy}" x2="35" y2="${cy}" stroke="${lineColor}" stroke-width="${lw}"${dashAttr}/>` + candleGlyph(config);
    else if (activeErrorBars(config)) inner = errorBarGlyph(config) + inner;
    if (!inner) inner = `<line x1="4" y1="${cy}" x2="16" y2="${cy}" stroke="gray" stroke-width="2"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20" width="40" height="20">${inner}</svg>`;
}

/**
 * @param {object} frame
 * @returns {{viewportScale: number, heightScale: number, scale: number}}
 */
export function legendScale(frame) {
    const viewportScale = Math.max(0.5, Math.min(1.1, Math.sqrt(frame.th / 900)));
    const heightScale = Math.sqrt(frame.hs);
    return { viewportScale, heightScale, scale: viewportScale * heightScale };
}

/**
 * @param {object} frame
 * @returns {{min: number, max: number}} pixel widths the legend may be resized between
 */
export function legendWidthLimits(frame) {
    const { heightScale, scale } = legendScale(frame);
    const max = plotBox(frame).width - 2 * Math.round(LEGEND_INSET * scale);
    return { min: Math.min(LEGEND_MIN_WIDTH * heightScale, max), max };
}

/**
 * @param {object} legend
 * @returns {'left'|'right'} edge of the legend its resize grip sits on
 */
export function legendGripSide(legend) {
    return !legend?.customPosition && LEGEND_RIGHT_POSITIONS.includes(legend?.position) ? 'left' : 'right';
}

/**
 * Top-left corner, in host coordinates, the legend takes at each named position it can use.
 * @param {HTMLElement} container #custom-legend, already filled
 * @param {object} frame
 * @param {{left: number, top: number}|null} outsideAnchor
 * @returns {Object<string, {left: number, top: number, width: number, height: number}>}
 */
export function legendSlots(container, frame, outsideAnchor) {
    const plot = plotBox(frame);
    const offset = Math.round(LEGEND_INSET * legendScale(frame).scale);
    const width = container.offsetWidth;
    // The drag section shows only on hover, so a slot is sized by the legend without it.
    const height = container.offsetHeight - (container.querySelector('.legend-drag-section')?.offsetHeight || 0);
    const left = plot.left + offset;
    const right = plot.left + plot.width - width - offset;
    const top = plot.top + offset;
    const bottom = plot.top + plot.height - height - offset;
    const slots = {
        'top-left': { left, top },
        'top-right': { left: right, top },
        'bottom-left': { left, top: bottom },
        'bottom-right': { left: right, top: bottom }
    };
    slots[LEGEND_POSITION_OUTSIDE] = outsideAnchor ? { ...outsideAnchor } : { ...slots['top-left'] };
    for (const slot of Object.values(slots)) Object.assign(slot, { width, height });
    return slots;
}

/**
 * Renders the legend's items and places it; interactions are attached by the legend GUI.
 * @param {HTMLElement} container #custom-legend
 * @param {HTMLElement} host chart element
 * @param {object} state
 * @param {object} frame
 * @param {(seriesKey: string, aggId: string) => boolean} revealed
 * @param {{left: number, top: number}|null} [outsideAnchor] host coordinates of the slot outside the chart
 */
export function renderLegend(container, host, state, frame, revealed, outsideAnchor = null) {
    if (!container) return;
    const items = legendItems(state, revealed);
    container.innerHTML = '';
    if (!items.length) {
        container.style.display = 'none';
        return;
    }
    container.style.display = 'flex';
    const { viewportScale, heightScale, scale } = legendScale(frame);
    container.style.setProperty('--legend-height-scale', heightScale);
    container.style.gap = `${Math.round(2 * scale)}px`;
    container.style.padding = `${Math.round(6 * scale)}px`;

    for (const item of items) {
        const div = document.createElement('div');
        div.className = 'legend-item group';
        div.dataset.baseKey = item.baseSeriesKey;
        div.dataset.aggId = item.aggId;
        div.style.gap = `${Math.round(4 * scale)}px`;
        div.style.padding = `${Math.round(2 * scale)}px ${Math.round(4 * scale)}px`;
        const marker = document.createElement('span');
        marker.className = 'legend-marker';
        marker.innerHTML = markerSvg(item.baseSeriesKey, item.config, viewportScale);
        const label = document.createElement('span');
        label.className = 'legend-label';
        label.textContent = legendLabel(item, frame.chartType);
        label.style.fontSize = `${Math.round(14 * scale)}px`;
        const note = document.createElement('span');
        note.className = 'legend-note-icon invisible group-hover:visible ml-auto flex-shrink-0 items-center justify-center cursor-pointer text-gray-400 hover:text-gray-600';
        note.innerHTML = icons.otherPen();
        div.append(marker, label, note);
        if (!item.visible) div.classList.add('legend-item-hidden');
        container.appendChild(div);
    }
    const drag = document.createElement('div');
    drag.className = 'legend-drag-section';
    drag.innerHTML = `<div class="legend-drag-handle">
        Click here to drag legend.
        <span class="legend-drag-icon">${icons.handRegular()}</span>
    </div>`;
    container.appendChild(drag);
    const grip = document.createElement('div');
    grip.className = 'legend-resize-grip';
    grip.dataset.side = legendGripSide(state.legend);
    container.appendChild(grip);
    if (container.parentElement !== host) host.appendChild(container);

    const width = state.legend?.width;
    if (width) {
        const { min, max } = legendWidthLimits(frame);
        container.style.width = Math.max(min, Math.min(max, width * scale)) + 'px';
        container.style.maxWidth = 'none';
    } else {
        container.style.width = '';
        container.style.maxWidth = '';
    }

    const plot = plotBox(frame);
    container.style.position = 'absolute';
    container.style.right = 'auto';
    container.style.bottom = 'auto';
    if (state.legend?.customPosition) {
        const { xFrac, yFrac } = state.legend.customPosition;
        const x = plot.left + xFrac * plot.width;
        const y = plot.top + yFrac * plot.height;
        container.style.left = Math.max(plot.left, Math.min(plot.left + plot.width - container.offsetWidth, x)) + 'px';
        container.style.top = Math.max(plot.top, Math.min(plot.top + plot.height - container.offsetHeight, y)) + 'px';
    } else {
        const slots = legendSlots(container, frame, outsideAnchor);
        const slot = slots[state.legend?.position] || slots['top-right'];
        container.style.left = slot.left + 'px';
        container.style.top = slot.top + 'px';
    }
    container.style.display = state.legend?.show === false ? 'none' : 'flex';
}

/**
 * @param {HTMLElement} host
 * @param {object} state
 * @param {object} frame
 * @param {Array<object>} silos
 * @returns {HTMLElement|null}
 */
export function renderSiloLabels(host, state, frame, silos) {
    let layer = host.querySelector(`#${SILO_LABEL_LAYER_ID}`);
    if (silos.length <= 1) {
        layer?.remove();
        return null;
    }
    const plot = plotBox(frame);
    const { xRange } = frame;
    if (!layer) {
        layer = document.createElement('div');
        layer.id = SILO_LABEL_LAYER_ID;
    }
    if (layer.parentElement !== host) host.appendChild(layer);
    Object.assign(layer.style, {
        position: 'absolute', left: `${plot.left}px`, top: `${plot.top}px`, width: `${plot.width}px`, height: `${plot.height}px`,
        overflow: 'hidden', pointerEvents: 'none', zIndex: '5'
    });
    layer.innerHTML = '';
    const xScale = plot.width / (xRange[1] - xRange[0]);
    for (const silo of silos) {
        if (!silo) continue;
        const layout = siloLabelLayout(state, silo.id);
        const el = document.createElement('div');
        el.className = 'silo-label';
        el.dataset.siloId = String(silo.id);
        Object.assign(el.style, {
            position: 'absolute', pointerEvents: 'auto', fontSize: `${layout.fontSize}px`, color: layout.color,
            transformOrigin: 'center center', transform: layout.orientation === SILO_LABEL_VERTICAL ? 'rotate(-90deg)' : 'none'
        });
        const text = document.createElement('span');
        text.className = 'silo-label-text';
        text.textContent = siloDisplayName(state, silo.id);
        el.appendChild(text);
        layer.appendChild(el);
        const left = (silo.startX - xRange[0]) * xScale;
        const box = { left, width: (silo.endX - xRange[0]) * xScale - left, height: plot.height };
        const vertical = layout.orientation === SILO_LABEL_VERTICAL;
        const extent = vertical ? { w: el.offsetHeight, h: el.offsetWidth } : { w: el.offsetWidth, h: el.offsetHeight };
        let cx;
        let cy;
        if (layout.custom) {
            cx = box.left + layout.custom.xFrac * box.width;
            cy = layout.custom.yFrac * box.height;
        } else {
            const [row, col] = layout.position.split('-');
            cx = col === 'left' ? box.left + SILO_LABEL_INSET + extent.w / 2 : box.left + box.width - SILO_LABEL_INSET - extent.w / 2;
            cy = row === 'top' ? SILO_LABEL_INSET + extent.h / 2 : row === 'center' ? box.height / 2 : box.height - SILO_LABEL_INSET - extent.h / 2;
        }
        el.style.left = (cx - el.offsetWidth / 2) + 'px';
        el.style.top = (cy - el.offsetHeight / 2) + 'px';
    }
    return layer;
}
