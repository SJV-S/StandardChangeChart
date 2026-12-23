import { SvgRenderer } from './svgRenderer.js';
import { fanShown } from './fan.js';
import { SILO_LABEL_LAYER_ID, legendSlots } from './overlays.js';
import { LEGEND_POSITION_OUTSIDE } from '../config.js';

const INK = '#000000';
const LIGHT_GRID_GRAY = '#d4d4d4';
const NEAR_WHITE_LUMINANCE = 230;
const GRID_PRINT_COLORS = { 'grid:major-v': INK, 'grid:major-h': INK, 'grid:sub-h': INK, 'grid:minor-v': LIGHT_GRID_GRAY, 'grid:minor-h': LIGHT_GRID_GRAY };
const BAND_PRINT_OPACITY = 0.4;
const PNG_SCALE = 3;
const CSS_DPI = 96;
const METERS_PER_INCH = 0.0254;
const PNG_SIGNATURE_BYTES = 8;
const PNG_IHDR_CHUNK_BYTES = 25;
let crcTable = null;
let colorParser = null;

function parseColor(color) {
    if (typeof color !== 'string' || !CSS.supports('color', color)) return null;
    colorParser ??= document.createElement('canvas').getContext('2d');
    colorParser.fillStyle = '#000';
    colorParser.fillStyle = color;
    const normalized = colorParser.fillStyle;
    const [r, g, b, a = 1] = normalized.startsWith('#')
        ? [1, 3, 5].map(i => parseInt(normalized.slice(i, i + 2), 16))
        : normalized.match(/[\d.]+/g).map(Number);
    return { luminance: 0.299 * r + 0.587 * g + 0.114 * b, alpha: a };
}

/**
 * @param {string} color
 * @param {boolean} isFill
 * @returns {string}
 */
export function toPrintColor(color, isFill) {
    const parsed = parseColor(color);
    if (!parsed || parsed.alpha === 0 || parsed.luminance >= NEAR_WHITE_LUMINANCE) return color;
    const level = isFill ? Math.round(parsed.luminance) : 0;
    return `rgba(${level}, ${level}, ${level}, ${parsed.alpha})`;
}

function printMark(mark) {
    const m = structuredClone({ ...mark, series: undefined, meta: undefined });
    if (m.stroke) m.stroke = toPrintColor(m.stroke, false);
    if (m.fill) m.fill = toPrintColor(m.fill, true);
    if (m.band) m.opacity = BAND_PRINT_OPACITY;
    if (m.line) m.line.color = GRID_PRINT_COLORS[m.key] ?? toPrintColor(m.line.color, false);
    if (m.marker) {
        m.marker.color = toPrintColor(m.marker.color, false);
        m.marker.lineColor = toPrintColor(m.marker.lineColor, false);
    }
    if (m.barStyle) m.barStyle.color = toPrintColor(m.barStyle.color, false);
    if (m.candleStyle) m.candleStyle.color = toPrintColor(m.candleStyle.color, false);
    for (const candle of m.candles ?? []) candle.color = toPrintColor(candle.color, false);
    if (m.font) m.font.color = toPrintColor(m.font.color, false);
    if (m.box) {
        m.box.bg = toPrintColor(m.box.bg, true);
        m.box.border = toPrintColor(m.box.border, false);
    }
    return m;
}

/**
 * @param {object} scene
 * @returns {object}
 */
export function blackAndWhiteScene(scene) {
    const layers = Object.fromEntries(Object.entries(scene.layers).map(([name, marks]) => [name, marks.map(printMark)]));
    const grid = layers.marks.filter(m => m.key in GRID_PRINT_COLORS);
    const minorFirst = [...grid.filter(m => GRID_PRINT_COLORS[m.key] !== INK), ...grid.filter(m => GRID_PRINT_COLORS[m.key] === INK)];
    let n = 0;
    layers.marks = layers.marks.map(m => (m.key in GRID_PRINT_COLORS ? minorFirst[n++] : m));
    const spines = layers.below.filter(m => m.key.startsWith('spine:'));
    layers.below = layers.below.filter(m => !m.key.startsWith('spine:'));
    const lastTopTick = layers.upper.map(m => m.key.startsWith('tick:top:')).lastIndexOf(true);
    const fixed = spines.filter(m => !m.key.includes('dynamic'));
    const dynamic = spines.filter(m => m.key.includes('dynamic'));
    layers.upper = [...layers.upper.slice(0, lastTopTick + 1), ...fixed, ...layers.upper.slice(lastTopTick + 1), ...dynamic];
    return { ...scene, layers };
}

function withoutHiddenFan(scene, state) {
    if (fanShown(state, scene.frame)) return scene;
    const notFan = m => !m.key.startsWith('fan:');
    return { ...scene, layers: Object.fromEntries(Object.entries(scene.layers).map(([k, v]) => [k, v.filter(notFan)])) };
}

const escapeText = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

let textMeasurer = null;

/**
 * @param {HTMLElement} labelEl
 * @returns {string} the label's text, shortened with an ellipsis as the page shows it
 */
function shownLabelText(labelEl) {
    const text = labelEl.textContent;
    if (labelEl.scrollWidth <= labelEl.clientWidth) return text;
    textMeasurer ??= document.createElement('canvas').getContext('2d');
    const style = getComputedStyle(labelEl);
    textMeasurer.font = `${style.fontSize} ${style.fontFamily}`;
    const room = labelEl.clientWidth;
    let end = text.length;
    while (end > 0 && textMeasurer.measureText(text.slice(0, end) + '…').width > room) end--;
    return text.slice(0, end).trimEnd() + '…';
}

function legendSvg(legendEl, scale, blackAndWhite) {
    const legendRect = legendEl.getBoundingClientRect();
    const w = Math.ceil(legendRect.width * scale);
    const h = Math.ceil(legendRect.height * scale);
    const style = getComputedStyle(legendEl);
    const radius = parseFloat(style.borderRadius) * scale || 4 * scale;
    let inner = `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="${radius}" ry="${radius}" fill="${style.backgroundColor || 'rgba(255,255,255,0.9)'}" stroke="${style.borderColor || '#ccc'}" stroke-width="${scale}"/>`;
    legendEl.querySelectorAll('.legend-item:not(.legend-line-item)').forEach(item => {
        const markerEl = item.querySelector('.legend-marker svg');
        const labelEl = item.querySelector('.legend-label');
        if (!markerEl || !labelEl) return;
        const mr = markerEl.getBoundingClientRect();
        const lr = labelEl.getBoundingClientRect();
        const fontSize = parseFloat(getComputedStyle(labelEl).fontSize) * scale;
        inner += `<g${item.classList.contains('legend-item-hidden') ? ' opacity="0.5"' : ''}>`;
        inner += `<svg x="${(mr.left - legendRect.left) * scale}" y="${(mr.top - legendRect.top) * scale}" width="${mr.width * scale}" height="${mr.height * scale}" viewBox="${markerEl.getAttribute('viewBox') || '0 0 40 20'}">${markerEl.innerHTML}</svg>`;
        inner += `<text x="${(lr.left - legendRect.left) * scale}" y="${(lr.top - legendRect.top) * scale + fontSize * 0.85}" font-family="Arial, sans-serif" font-size="${fontSize}" fill="#000">${escapeText(shownLabelText(labelEl))}</text></g>`;
    });
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${inner}</svg>`;
    return blackAndWhite ? svg.replace(/\b(fill|stroke)="([^"]*)"/g, (_, attr, c) => `${attr}="${toPrintColor(c, false)}"`) : svg;
}

function visibleLegend(el) {
    return el && el.style.display !== 'none' && el.querySelectorAll('.legend-item:not(.legend-line-item)').length ? el : null;
}

function siloLabelsSvg(host, blackAndWhite) {
    const layer = host.querySelector(`#${SILO_LABEL_LAYER_ID}`);
    if (!layer) return '';
    const origin = host.querySelector('.engine-svg-container').getBoundingClientRect();
    const bounds = layer.getBoundingClientRect();
    let out = '';
    for (const label of layer.querySelectorAll('.silo-label')) {
        const style = getComputedStyle(label);
        const box = label.getBoundingClientRect();
        if (box.right <= bounds.left || box.left >= bounds.right || box.bottom <= bounds.top || box.top >= bounds.bottom) continue;
        const cx = box.left + box.width / 2 - origin.left;
        const cy = box.top + box.height / 2 - origin.top;
        const vertical = style.transform && style.transform !== 'none';
        const color = blackAndWhite ? toPrintColor(style.color, false) : style.color;
        out += `<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central" font-family="${escapeText(style.fontFamily).replace(/"/g, '&quot;')}" `
            + `font-size="${style.fontSize}" font-weight="${style.fontWeight}" fill="${color}" style="white-space: pre"`
            + `${vertical ? ` transform="rotate(-90,${cx},${cy})"` : ''}>${escapeText(label.textContent)}</text>`;
    }
    if (!out) return '';
    const clip = `<clipPath id="silo-label-clip"><rect x="${bounds.left - origin.left}" y="${bounds.top - origin.top}" width="${bounds.width}" height="${bounds.height}"/></clipPath>`;
    return `${clip}<g class="silo-labels" clip-path="url(#silo-label-clip)">${out}</g>`;
}

function renderOffscreen(scene) {
    const holder = document.createElement('div');
    holder.style.cssText = 'position:absolute;left:-20000px;top:0;';
    document.body.appendChild(holder);
    const renderer = new SvgRenderer(holder);
    renderer.render(scene);
    for (const node of renderer.svg.querySelectorAll('[style*="display: none"]')) node.remove();
    // non-scaling strokes keep their screen width when the exported image is scaled up
    for (const node of renderer.svg.querySelectorAll('[style*="vector-effect"]')) node.style.removeProperty('vector-effect');
    const markup = new XMLSerializer().serializeToString(renderer.svg);
    renderer.destroy();
    holder.remove();
    return markup;
}

/**
 * A legend outside the chart has no room in the image, so it goes to the plot's top-left corner.
 * @param {import('./chartEngine.js').ChartEngine} engine
 * @param {HTMLElement} legend
 * @returns {string}
 */
function legendOrigin(engine, legend) {
    const { position, customPosition } = engine.state.legend || {};
    if (position === LEGEND_POSITION_OUTSIDE && !customPosition) {
        const { left, top } = legendSlots(legend, engine.frame, null)['top-left'];
        return `${left} ${top}`;
    }
    return `${parseFloat(legend.style.left)} ${parseFloat(legend.style.top)}`;
}

/**
 * @param {import('./chartEngine.js').ChartEngine} engine
 * @param {{blackAndWhite?: boolean}} options
 * @returns {string}
 */
export function exportSvg(engine, { blackAndWhite = false } = {}) {
    let scene = withoutHiddenFan(engine.scene, engine.state);
    if (blackAndWhite) scene = blackAndWhiteScene(scene);
    const chart = renderOffscreen(scene);
    const legend = visibleLegend(engine.legendEl);
    const extra = siloLabelsSvg(engine.host, blackAndWhite)
        + (legend ? `<g transform="translate(${legendOrigin(engine, legend)})">${legendSvg(legend, 1, blackAndWhite)}</g>` : '');
    const close = chart.lastIndexOf('</svg>');
    return chart.slice(0, close) + extra + chart.slice(close);
}

/**
 * @param {import('./chartEngine.js').ChartEngine} engine
 * @param {{blackAndWhite?: boolean, scale?: number}} options
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function exportPng(engine, { blackAndWhite = false, scale = PNG_SCALE } = {}) {
    const svg = exportSvg(engine, { blackAndWhite });
    const { width, height } = engine.frame;
    const img = new Image();
    await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
}

function crc32(bytes) {
    crcTable ??= Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    let crc = 0xffffffff;
    for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

function physChunk(dpi) {
    const pixelsPerMeter = Math.round(dpi / METERS_PER_INCH);
    const chunk = new Uint8Array(21);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, 9);
    chunk.set(new TextEncoder().encode('pHYs'), 4);
    view.setUint32(8, pixelsPerMeter);
    view.setUint32(12, pixelsPerMeter);
    chunk[16] = 1;
    view.setUint32(17, crc32(chunk.subarray(4, 17)));
    return chunk;
}

/**
 * PNG marked with the DPI that makes it print and paste at the chart's on-screen size.
 * @param {import('./chartEngine.js').ChartEngine} engine
 * @param {{blackAndWhite?: boolean, scale?: number}} options
 * @returns {Promise<Blob>}
 */
export async function exportPngBlob(engine, { blackAndWhite = false, scale = PNG_SCALE } = {}) {
    const canvas = await exportPng(engine, { blackAndWhite, scale });
    const png = new Uint8Array(await (await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))).arrayBuffer());
    const afterHeader = PNG_SIGNATURE_BYTES + PNG_IHDR_CHUNK_BYTES;
    return new Blob([png.subarray(0, afterHeader), physChunk(CSS_DPI * scale), png.subarray(afterHeader)], { type: 'image/png' });
}
