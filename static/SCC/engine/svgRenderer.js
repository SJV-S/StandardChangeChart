const SVG_NS = 'http://www.w3.org/2000/svg';
const LINE_SPACING = 1.3;
const MID_SHIFT = 0.35;
const LAYERS = ['below', 'marks', 'axis', 'upper', 'labels'];
const HALO_WIDTH = 8;
const CASING_WIDTH = 2;
const SPREAD_STROKE = 1;
const CLIP_TICK = 3;
const TAG_STYLES = {
    sup: 'font-size:70%', sub: 'font-size:70%', s: 'text-decoration:line-through', u: 'text-decoration:underline',
    b: 'font-weight:bold', i: 'font-style:italic', a: 'cursor:pointer', span: '', em: 'font-style:italic;font-weight:bold'
};
const ENTITIES = { mu: 'μ', amp: '&', lt: '<', gt: '>', nbsp: ' ', times: '×', plusmn: '±', deg: '°' };
const r2 = v => Math.round(v * 100) / 100;
/** @param {*} value from the chart, so it may be anything @param {number} otherwise @returns {number} */
const numberOr = (value, otherwise) => (Number.isFinite(+value) ? +value : otherwise);
let uid = 0;

/**
 * @param {string} dash
 * @param {number} width
 * @returns {string}
 */
export function dashStyle(dash, width) {
    const r = Math.max(+width || 1, 3);
    switch (dash) {
        case 'dot': return `${r}px,${r}px`;
        case 'dash': return `${3 * r}px,${3 * r}px`;
        case 'longdash': return `${5 * r}px,${5 * r}px`;
        case 'dashdot': return `${3 * r}px,${r}px,${r}px,${r}px`;
        case 'longdashdot': return `${5 * r}px,${2 * r}px,${r}px,${2 * r}px`;
        default: return '';
    }
}

/**
 * Plotly's marker symbol outlines, for a marker of the given size.
 * @param {string} symbol
 * @param {number} size
 * @returns {string}
 */
export function symbolPath(symbol, size) {
    const t = size / 2;
    const s2 = Math.SQRT2;
    const s3 = Math.sqrt(3);
    const n = r2(t);
    switch (symbol) {
        case 'square': return `M${n},${n}H-${n}V-${n}H${n}Z`;
        case 'diamond': { const a = r2(1.3 * t); return `M${a},0L0,${a}L-${a},0L0,-${a}Z`; }
        case 'cross': {
            const a = r2(0.4 * t), b = r2(1.2 * t);
            return `M${b},${a}H${a}V${b}H-${a}V${a}H-${b}V-${a}H-${a}V-${b}H${a}V-${a}H${b}Z`;
        }
        case 'x': {
            const a = r2(0.8 * t / s2);
            const ne = `l${a},${a}`, se = `l${a},-${a}`, sw = `l-${a},-${a}`, nw = `l-${a},${a}`;
            return `M0,${a}${ne}${se}${sw}${se}${sw}${nw}${sw}${nw}${ne}${nw}${ne}Z`;
        }
        case 'triangle-up': { const a = r2(2 * t / s3); return `M-${a},${r2(t / 2)}H${a}L0,-${r2(t)}Z`; }
        case 'triangle-down': { const a = r2(2 * t / s3); return `M-${a},-${r2(t / 2)}H${a}L0,${r2(t)}Z`; }
        case 'triangle-left': { const a = r2(2 * t / s3); return `M${r2(t / 2)},-${a}V${a}L-${r2(t)},0Z`; }
        case 'triangle-right': { const a = r2(2 * t / s3); return `M-${r2(t / 2)},-${a}V${a}L${r2(t)},0Z`; }
        case 'pentagon': {
            const a = r2(0.951 * t), b = r2(0.588 * t), c = r2(-t), d = r2(-0.309 * t);
            return `M${a},${d}L${b},${r2(0.809 * t)}H-${b}L-${a},${d}L0,${c}Z`;
        }
        case 'hexagon': {
            const a = r2(t), b = r2(t / 2), c = r2(t * s3 / 2);
            return `M${c},-${b}V${b}L0,${a}L-${c},${b}V-${b}L0,-${a}Z`;
        }
        case 'hexagon2': {
            const a = r2(t), b = r2(t / 2), c = r2(t * s3 / 2);
            return `M-${b},${c}H${b}L${a},0L${b},-${c}H-${b}L-${a},0Z`;
        }
        case 'octagon': {
            const a = r2(0.924 * t), b = r2(0.383 * t);
            return `M-${b},-${a}H${b}L${a},-${b}V${b}L${b},${a}H-${b}L-${a},${b}V-${b}Z`;
        }
        case 'star': {
            const k = 1.4 * t;
            const a = r2(0.225 * k), b = r2(0.951 * k), c = r2(0.363 * k), d = r2(0.588 * k), e = r2(-k),
                f = r2(-0.309 * k), g = r2(0.118 * k), h = r2(0.809 * k);
            return `M${a},${f}H${b}L${c},${g}L${d},${h}L0,${r2(0.382 * k)}L-${d},${h}L-${c},${g}L-${b},${f}H-${a}L0,${e}Z`;
        }
        case 'x-thin': return `M${n},${n}L-${n},-${n}M${n},-${n}L-${n},${n}`;
        case 'line-ew': { const a = r2(1.4 * t); return `M${a},0H-${a}`; }
        case 'line-ns': { const a = r2(1.4 * t); return `M0,${a}V-${a}`; }
        default: return `M${n},0A${n},${n} 0 1,1 0,-${n}A${n},${n} 0 0,1 ${n},0Z`;
    }
}

function convertEntities(text) {
    return text.replace(/&(#\d+|#x[\da-fA-F]+|[a-z]+);/g, (match, code) => {
        if (code.charAt(0) === '#') {
            const n = code.charAt(1) === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
            return n > 1114111 ? match : String.fromCodePoint(n);
        }
        return ENTITIES[code] || match;
    });
}

/**
 * Plotly's pseudo-HTML: b, i, u, s, sup, sub, span, em and br; entities decoded; anything else is literal text.
 * @param {string} markup
 * @returns {{lines: Array<Array<{text: string, style: string}>>, multiline: boolean}}
 */
export function parseMarkup(markup) {
    const source = String(markup ?? '').replace(/(\r\n?|\n)/g, ' ');
    const multiline = /<br(\s+.*)?>/i.test(source);
    const lines = [[]];
    const stack = [];
    for (const part of source.split(/(<[^<>]*>)/)) {
        if (!part) continue;
        const match = part.match(/<(\/?)([^ >]*)(\s+(.*))?>/i);
        const tag = match && match[2].toLowerCase();
        if (tag === 'br') {
            lines.push([]);
        } else if (!match || !(tag in TAG_STYLES)) {
            lines[lines.length - 1].push({ text: convertEntities(part), style: stack.filter(Boolean).join(';') });
        } else if (match[1]) {
            if (stack.length) stack.pop();
        } else {
            stack.push(TAG_STYLES[tag]);
        }
    }
    return { lines, multiline };
}

const colorCache = new Map();
let colorContext = null;

/**
 * Plotly's colour split: an rgb() colour and a separate opacity.
 * @param {string} color
 * @returns {{rgb: string, alpha: number}}
 */
export function splitColor(color) {
    if (colorCache.has(color)) return colorCache.get(color);
    colorContext ??= document.createElement('canvas').getContext('2d');
    colorContext.fillStyle = '#000';
    colorContext.fillStyle = color;
    const v = colorContext.fillStyle;
    let result;
    if (v.startsWith('#')) {
        result = { rgb: `rgb(${parseInt(v.slice(1, 3), 16)}, ${parseInt(v.slice(3, 5), 16)}, ${parseInt(v.slice(5, 7), 16)})`, alpha: 1 };
    } else {
        const [r, g, b, a = 1] = v.match(/[\d.]+/g).map(Number);
        result = { rgb: `rgb(${r}, ${g}, ${b})`, alpha: a };
    }
    colorCache.set(color, result);
    return result;
}

const paint = (prop, color) => {
    const { rgb, alpha } = splitColor(color);
    return `${prop}: ${rgb}; ${prop}-opacity: ${alpha}`;
};

function fontStyle(font) {
    return `font-family: ${font.family}; font-size: ${numberOr(font.size, 12)}px; ${paint('fill', font.color)}; `
        + `font-weight: ${font.weight || 'normal'}; font-style: normal; font-variant: normal; white-space: pre;`;
}

function fillText(textEl, markup) {
    textEl.textContent = '';
    const { lines, multiline } = parseMarkup(markup);
    const appendRuns = (parent, runs) => {
        for (const run of runs) {
            if (run.style) {
                const tspan = document.createElementNS(SVG_NS, 'tspan');
                tspan.style.cssText = run.style;
                tspan.textContent = run.text;
                parent.appendChild(tspan);
            } else {
                parent.appendChild(document.createTextNode(run.text));
            }
        }
    };
    if (!multiline) {
        appendRuns(textEl, lines[0]);
        return;
    }
    lines.forEach((runs, i) => {
        const tspan = document.createElementNS(SVG_NS, 'tspan');
        tspan.setAttribute('class', 'line');
        tspan.setAttribute('dy', `${i * LINE_SPACING}em`);
        appendRuns(tspan, runs);
        textEl.appendChild(tspan);
    });
}

function positionText(textEl, x, y) {
    textEl.setAttribute('x', x);
    textEl.setAttribute('y', y);
    for (const line of textEl.querySelectorAll('tspan.line')) {
        line.setAttribute('x', x);
        line.setAttribute('y', y);
    }
}

let tester = null;
let testRef = null;
const boxCache = new Map();

function ensureTester() {
    if (tester?.isConnected) return;
    tester = document.createElementNS(SVG_NS, 'svg');
    tester.style.cssText = 'position:absolute;left:-10000px;top:-10000px;width:9000px;height:9000px;z-index:1;';
    testRef = document.createElementNS(SVG_NS, 'path');
    testRef.setAttribute('d', 'M0,0H1V1H0Z');
    testRef.style.cssText = 'stroke-width:0;fill:black;';
    tester.appendChild(testRef);
    document.body.appendChild(tester);
}

/** @param {SVGElement} node @returns {{left: number, top: number, width: number, height: number}} */
function measure(node, cacheKey) {
    if (cacheKey && boxCache.has(cacheKey)) return boxCache.get(cacheKey);
    ensureTester();
    const clone = node.cloneNode(true);
    tester.appendChild(clone);
    const box = clone.getBoundingClientRect();
    const ref = testRef.getBoundingClientRect();
    tester.removeChild(clone);
    const result = { left: box.left - ref.left, top: box.top - ref.top, width: box.width, height: box.height, right: box.right - ref.left, bottom: box.bottom - ref.top };
    if (cacheKey) {
        if (boxCache.size > 10000) boxCache.clear();
        boxCache.set(cacheKey, result);
    }
    return result;
}

export function clearMeasureCache() {
    boxCache.clear();
}

function el(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null) continue;
        if (k === 'style') node.style.cssText = v;
        else node.setAttribute(k, v);
    }
    return node;
}

function setAttrs(node, attrs) {
    for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null) {
            if (node.hasAttribute(k)) node.removeAttribute(k);
        } else if (node.getAttribute(k) !== String(v)) {
            node.setAttribute(k, v);
        }
    }
}

function strokeStyle(stroke, width, dash, opacity = 1) {
    const parts = [`opacity: ${numberOr(opacity, 1)}`];
    if (stroke) parts.push(paint('stroke', stroke));
    parts.push(`stroke-width: ${numberOr(width, 0)}px`);
    const dashes = dashStyle(dash, width);
    if (dashes) parts.push(`stroke-dasharray: ${dashes}`);
    return parts;
}

export class SvgRenderer {
    /** @param {HTMLElement} host */
    constructor(host) {
        this.host = host;
        this.id = `ce${++uid}`;
        this.container = document.createElement('div');
        this.container.className = 'engine-svg-container';
        this.container.style.position = 'relative';
        this.svg = el('svg', { class: 'main-svg', xmlns: SVG_NS });
        this.svg.style.background = 'white';
        this.svg.style.position = 'absolute';
        this.svg.style.top = '0';
        this.svg.style.left = '0';
        this.defs = el('defs');
        this.clips = {};
        for (const name of ['x', 'y', 'xy', 'plot']) {
            const clip = el('clipPath', { id: `${this.id}-clip-${name}` });
            clip.appendChild(el('rect'));
            this.defs.appendChild(clip);
            this.clips[name] = clip.firstChild;
        }
        this.svg.appendChild(this.defs);
        this.background = el('rect', { class: 'bg', x: 0, y: 0, style: 'fill: rgb(255, 255, 255); fill-opacity: 1; stroke-width: 0;' });
        this.svg.appendChild(this.background);
        this.layers = {};
        for (const name of LAYERS) {
            const g = el('g', { class: `layer-${name}` });
            this.svg.appendChild(g);
            this.layers[name] = g;
        }
        this.layers.marks.setAttribute('clip-path', `url(#${this.id}-clip-plot)`);
        this.pointRing = el('circle', { class: 'point-ring', style: 'display: none; pointer-events: none; fill: none; stroke: rgba(210, 40, 40, 0.9); stroke-width: 2.5px;' });
        this.svg.appendChild(this.pointRing);
        this.elements = new Map();
        this.signatures = new Map();
        this.container.appendChild(this.svg);
        host.insertBefore(this.container, host.firstChild);
    }

    /** @param {object} scene */
    render(scene) {
        const { width, height, plot } = scene;
        this.scene = scene;
        this.container.style.width = `${width}px`;
        this.container.style.height = `${height}px`;
        setAttrs(this.svg, { width, height });
        setAttrs(this.background, { width, height });
        setAttrs(this.clips.x, { x: plot.left, y: 0, width: plot.width, height });
        setAttrs(this.clips.y, { x: 0, y: plot.top, width, height: plot.height });
        setAttrs(this.clips.xy, { x: plot.left, y: plot.top, width: plot.width, height: plot.height });
        setAttrs(this.clips.plot, { x: 0, y: 0, width: plot.width, height: plot.height });
        this.layers.marks.setAttribute('transform', `translate(${plot.left},${plot.top})`);

        const seen = new Set();
        this.yLabelLeft = Infinity;
        this.yLabelBoxes = [];
        for (const name of LAYERS) {
            const layer = this.layers[name];
            let index = 0;
            const place = (node) => {
                const at = layer.children[index];
                if (at !== node) layer.insertBefore(node, at || null);
                index++;
            };
            for (const mark of scene.layers[name]) {
                if (mark.type === 'axisTitle') continue;
                place(this.draw(mark, plot));
                seen.add(mark.key);
            }
            for (const mark of scene.layers[name]) {
                if (mark.type !== 'axisTitle') continue;
                place(this.drawAxisTitle(mark, plot));
                seen.add(mark.key);
            }
        }
        for (const [key, node] of this.elements) {
            if (seen.has(key)) continue;
            node.remove();
            this.elements.delete(key);
            this.signatures.delete(key);
        }
    }

    /** @param {object[]} marks marks already drawn, redrawn in place */
    patch(marks) {
        for (const mark of marks) {
            if (this.elements.has(mark.key)) this.draw(mark, this.scene.plot);
        }
    }

    draw(mark, plot) {
        const signature = JSON.stringify(mark, (k, v) => (k === 'series' || k === 'meta' ? undefined : v)) + (mark.type === 'tickLabel' ? plot.left + ',' + plot.top + ',' + plot.width + ',' + plot.height : '');
        let node = this.elements.get(mark.key);
        if (node && this.signatures.get(mark.key) === signature) {
            if (mark.type === 'tickLabel' && mark.axis === 'y') this.trackYLabel(node, mark);
            return node;
        }
        const fresh = this[`create_${mark.type}`](mark, plot);
        if (node) node.replaceWith(fresh);
        node = fresh;
        node.dataset.key = mark.key;
        if (mark.visible === false) node.style.display = 'none';
        this.elements.set(mark.key, node);
        this.signatures.set(mark.key, signature);
        return node;
    }

    clipUrl(clip) {
        return clip ? `url(#${this.id}-clip-${clip})` : null;
    }

    create_path(mark) {
        const style = strokeStyle(mark.stroke, mark.stroke ? mark.width : 0, mark.dash, mark.opacity);
        if (mark.join) style.push(`stroke-linejoin: ${mark.join}`);
        style.push(mark.fill ? paint('fill', mark.fill) : 'fill: rgb(0, 0, 0); fill-opacity: 0');
        const g = el('g', { class: 'shape-group', 'clip-path': this.clipUrl(mark.clip) });
        if (mark.casing) {
            const casing = [`opacity: ${mark.opacity ?? 1}`, paint('stroke', mark.casing), `stroke-width: ${mark.width + CASING_WIDTH}px`, 'fill: none'];
            const dashes = dashStyle(mark.dash, mark.width);
            if (dashes) casing.push(`stroke-dasharray: ${dashes}`);
            if (mark.join) casing.push(`stroke-linejoin: ${mark.join}`);
            g.appendChild(el('path', { class: 'casing', d: mark.d, style: casing.join('; ') + ';' }));
        }
        g.appendChild(el('path', { d: mark.d, 'fill-rule': 'evenodd', style: style.join('; ') + ';' }));
        return g;
    }

    create_trace(mark) {
        const g = el('g', { class: 'trace', style: 'stroke-miterlimit: 2; opacity: 1;' });
        if (mark.halo) g.appendChild(this.traceHalo(mark));
        if (mark.bars?.length) g.appendChild(this.errorBars(mark));
        if (mark.segments.length && mark.line.width > 0) {
            const style = ['vector-effect: non-scaling-stroke', 'fill: none', paint('stroke', mark.line.color), `stroke-width: ${mark.line.width}px`, 'opacity: 1'];
            const dashes = dashStyle(mark.line.dash, mark.line.width);
            if (dashes) style.push(`stroke-dasharray: ${dashes}`);
            const styleText = style.join('; ') + ';';
            const lines = el('g', { class: 'lines' });
            for (const segment of mark.segments) {
                if (segment.length) lines.appendChild(el('path', { class: 'js-line', d: 'M' + segment.join('L'), style: styleText }));
            }
            g.appendChild(lines);
        }
        if (mark.points?.length) {
            const m = mark.marker;
            const d = symbolPath(m.symbol, m.size);
            const style = [`opacity: ${m.opacity ?? 1}`, `stroke-width: ${m.lineWidth}px`, paint('fill', m.color)];
            if (m.lineWidth) style.push(paint('stroke', m.lineColor));
            const styleText = style.join('; ') + ';';
            const points = el('g', { class: 'points' });
            for (const [x, y] of mark.points) {
                points.appendChild(el('path', { class: 'point', d, transform: `translate(${x},${y})`, style: styleText }));
            }
            g.appendChild(points);
        }
        if (mark.candles?.length) g.appendChild(this.candles(mark));
        return g;
    }

    errorBars(mark) {
        const { cap, color } = mark.barStyle;
        const half = cap / 2;
        const style = `fill: none; ${paint('stroke', color)}; stroke-width: ${SPREAD_STROKE}px;`;
        const end = (x, y, clipped, outward) => clipped
            ? `M${r2(x - CLIP_TICK)},${r2(y - outward * CLIP_TICK)}L${r2(x)},${r2(y)}L${r2(x + CLIP_TICK)},${r2(y - outward * CLIP_TICK)}`
            : `M${r2(x - half)},${r2(y)}H${r2(x + half)}`;
        const group = el('g', { class: 'bars' });
        for (const bar of mark.bars) {
            const single = bar.top === bar.bottom && !bar.clippedTop && !bar.clippedBottom;
            const d = single
                ? end(bar.x, bar.top, false)
                : `M${r2(bar.x)},${r2(bar.top)}V${r2(bar.bottom)}` + end(bar.x, bar.top, bar.clippedTop, -1) + end(bar.x, bar.bottom, bar.clippedBottom, 1);
            group.appendChild(el('path', { class: 'bar', d, style }));
        }
        return group;
    }

    candles(mark) {
        const half = mark.candleStyle.width / 2;
        const group = el('g', { class: 'candles' });
        for (const c of mark.candles) {
            const bodyTop = Math.min(c.open, c.close);
            const bodyBottom = Math.max(c.open, c.close);
            const fill = c.up ? 'fill: none' : paint('fill', c.color);
            const style = `${fill}; ${paint('stroke', c.color)}; stroke-width: ${SPREAD_STROKE}px;`;
            const x = r2(c.x);
            const wick = `M${x},${r2(c.high)}V${r2(bodyTop)}M${x},${r2(bodyBottom)}V${r2(c.low)}`;
            const body = bodyTop === bodyBottom
                ? `M${r2(c.x - half)},${r2(bodyTop)}H${r2(c.x + half)}`
                : `M${r2(c.x - half)},${r2(bodyTop)}H${r2(c.x + half)}V${r2(bodyBottom)}H${r2(c.x - half)}Z`;
            const candle = el('g', { class: 'candle' });
            candle.appendChild(el('path', { d: wick, style: `fill: none; ${paint('stroke', c.color)}; stroke-width: ${SPREAD_STROKE}px;` }));
            candle.appendChild(el('path', { d: body, style }));
            group.appendChild(candle);
        }
        return group;
    }

    traceHalo(mark) {
        const halo = el('g', { class: 'halo' });
        const showsLine = mark.line.width > 0;
        if (showsLine) {
            const style = `fill: none; stroke: ${mark.halo}; stroke-width: ${mark.line.width + HALO_WIDTH}px; stroke-linecap: round; stroke-linejoin: round;`;
            for (const segment of mark.segments) {
                if (segment.length) halo.appendChild(el('path', { d: 'M' + segment.join('L'), style }));
            }
        }
        const r = (mark.marker?.size || 0) / 2 + HALO_WIDTH / 2;
        for (const [x, y] of mark.points || []) {
            halo.appendChild(el('circle', { cx: x, cy: y, r, style: `fill: ${mark.halo};` }));
        }
        const pad = HALO_WIDTH / 2;
        const half = (mark.candleStyle?.width || 0) / 2;
        for (const c of mark.candles || []) {
            halo.appendChild(el('rect', {
                x: c.x - half - pad, y: c.high - pad, width: 2 * (half + pad), height: c.low - c.high + 2 * pad,
                style: `fill: ${mark.halo};`
            }));
        }
        return halo;
    }

    textNode(markup, font, anchor) {
        const text = el('text', { 'text-anchor': anchor, style: fontStyle(font) });
        fillText(text, markup);
        return text;
    }

    create_tickLabel(mark, plot) {
        const g = el('g', { class: `${mark.axis}tick` });
        const fs = mark.font.size;
        let attrs;
        if (mark.axis === 'x') {
            attrs = { anchor: 'middle', x: 0, y: plot.top + plot.height + 1 + fs, transform: `translate(${mark.pos},${mark.standoff})` };
        } else if (mark.axis === 'y') {
            attrs = { anchor: 'end', x: plot.left - 1, y: fs * MID_SHIFT, transform: `translate(${-mark.standoff},${mark.pos})` };
        } else {
            attrs = { anchor: 'start', x: plot.left + plot.width + 1, y: fs * MID_SHIFT, transform: `translate(${mark.standoff},${mark.pos})` };
        }
        const text = this.textNode(mark.text, mark.font, attrs.anchor);
        positionText(text, attrs.x, attrs.y);
        text.setAttribute('transform', attrs.transform);
        g.appendChild(text);
        if (mark.axis === 'y') this.trackYLabel(g, mark);
        return g;
    }

    trackYLabel(g, mark) {
        const box = measure(g, `ylabel|${mark.text}|${JSON.stringify(mark.font)}|${g.firstChild.getAttribute('x')}|${mark.standoff}|${mark.pos}`);
        this.yLabelLeft = Math.min(this.yLabelLeft, box.left);
        this.yLabelBoxes.push(box);
    }

    drawAxisTitle(mark, plot) {
        const font = { ...mark.font, size: r2(mark.font.size) };
        const fs = mark.font.size;
        const left = Number.isFinite(this.yLabelLeft) ? this.yLabelLeft : plot.left;
        const x = left + 0.5 - fs * MID_SHIFT;
        const y = plot.top + plot.height / 2;
        const signature = JSON.stringify([mark, x, y, this.yLabelBoxes]);
        let node = this.elements.get(mark.key);
        if (node && this.signatures.get(mark.key) === signature) return node;
        const g = el('g', { class: 'g-ytitle' });
        const text = this.textNode(mark.text, font, 'middle');
        positionText(text, x, y);
        text.setAttribute('transform', `rotate(-90,${x},${y})`);
        g.appendChild(text);
        const shift = this.titleScoot(g);
        if (shift > 0) g.setAttribute('transform', `translate(${-shift},0)`);
        g.dataset.key = mark.key;
        if (node) node.replaceWith(g);
        this.elements.set(mark.key, g);
        this.signatures.set(mark.key, signature);
        return g;
    }

    /** Plotly's title 'avoid' rule: move a left axis title clear of overlapping tick labels. */
    titleScoot(g) {
        const f = measure(g);
        let k = 0;
        for (const bb of this.yLabelBoxes) {
            if (f.left <= bb.right && bb.left <= f.right && f.top <= bb.bottom && bb.top <= f.bottom) k = Math.max(k, f.right - bb.left);
        }
        return Math.min(f.left, k);
    }

    create_annotation(mark) {
        const outer = el('g', { class: 'annotation', style: 'opacity: 1;' });
        const rotor = el('g', { class: 'annotation-text-g' });
        const inner = el('g', { class: 'cursor-pointer' });
        const { borderWidth: F, pad } = mark.box;
        const N = F + pad;
        const anchor = { left: 'start', right: 'end' }[mark.align] || 'middle';
        const fitted = font => {
            const node = this.textNode(mark.markup, font, anchor);
            positionText(node, 0, 0);
            return { text: node, m: measure(node, `ann|${mark.markup}|${JSON.stringify(font)}|${mark.align}`) };
        };
        let { text, m } = fitted(mark.font);
        if (mark.maxWidth && m.width + 2 * N > mark.maxWidth) {
            ({ text, m } = fitted({ ...mark.font, size: mark.font.size * Math.max(1, mark.maxWidth - 2 * N) / m.width }));
        }
        const B = Math.round(m.width + 2 * N);
        const q = Math.round(m.height + 2 * N);
        const angle = mark.angle || 0;
        const centre = {};
        if (mark.rotatedOffsets) {
            const a = angle * Math.PI / 180;
            const u = B * mark.factor.x + mark.shift.x;
            const v = q * mark.factor.y + mark.shift.y;
            centre.x = mark.anchor.x + u * Math.cos(a) - v * Math.sin(a);
            centre.y = mark.anchor.y + u * Math.sin(a) + v * Math.cos(a);
        } else {
            for (const axis of ['x', 'y']) {
                const a = (angle + (axis === 'x' ? 0 : -90)) * Math.PI / 180;
                const extent = Math.abs(B * Math.cos(a)) + Math.abs(q * Math.sin(a));
                centre[axis] = mark.anchor[axis] + extent * mark.factor[axis] + mark.shift[axis];
            }
        }
        const rect = el('rect', {
            class: 'bg', x: F / 2, y: F / 2, width: B - F, height: q - F,
            style: `stroke-width: ${F}px; ${paint('stroke', mark.box.border)}; ${paint('fill', mark.box.bg)};`
        });
        positionText(text, N - m.left, N - m.top);
        inner.setAttribute('transform', `translate(${Math.round(centre.x - B / 2)},${Math.round(centre.y - q / 2)})`);
        rotor.setAttribute('transform', `rotate(${angle},${centre.x},${centre.y})`);
        inner.appendChild(rect);
        inner.appendChild(text);
        rotor.appendChild(inner);
        outer.appendChild(rotor);
        return outer;
    }

    /** @param {{x: number, y: number, r: number}|null} ring */
    showPointRing(ring) {
        if (!ring) {
            if (this.pointRing.style.display !== 'none') this.pointRing.style.display = 'none';
            return;
        }
        setAttrs(this.pointRing, { cx: ring.x, cy: ring.y, r: ring.r });
        this.pointRing.style.display = '';
    }

    /** @param {string} key @returns {Element|null} */
    elementOf(key) {
        return this.elements.get(key) || null;
    }

    destroy() {
        this.container.remove();
        this.elements.clear();
        this.signatures.clear();
    }
}
