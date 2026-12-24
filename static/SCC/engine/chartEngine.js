import { CHART_TYPE_CONFIG, TRANSPARENT, LEGEND_POSITION_OUTSIDE } from '../config.js';
import { buildFrame, buildScales, predictFrame as predict, normalisedDimensions } from './frame.js';
import { buildSeries, fitLineEwSize } from './series.js';
import { drawableStyle, revealedKey, revealedSeries } from '../series/tracePipeline.js';
import { buildScene, applyHighlights, hoverMarks } from './scene.js';
import { SvgRenderer, clearMeasureCache } from './svgRenderer.js';
import { renderLegend, renderSiloLabels, plotBox, legendItems, legendLabel } from './overlays.js';
import { escapeHtml } from '../util/dom.js';
import { siloDisplayName, siloLabelLayout } from '../util/silos.js';
import { hoverTargets } from './lines.js';
import { exportSvg, exportPng, exportPngBlob } from './export.js';

const HOVER_DISTANCE = 20;
const POINT_GRAB_PX = 8;
const LINE_PRIORITY_PX = 3;
const LINE_STICKY_PX = 8;
const POINT_RING_GAP = 4;
const POINT_RING_MIN_RADIUS = 6;
const TOOLTIP_FALLBACK_COLOR = '#444';

function segmentDistance(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const length2 = dx * dx + dy * dy;
    const t = length2 ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / length2)) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

/**
 * @param {{d: number, hit: object}} line
 * @param {{over: boolean}} point
 * @param {?object} previousHit
 * @returns {boolean}
 */
function lineHolds(line, point, previousHit) {
    if (point.over) return false;
    return line.d <= (previousHit?.key === line.hit.key ? LINE_STICKY_PX : LINE_PRIORITY_PX);
}

/**
 * @param {Array<{x: number[], y: number[]}>} series
 * @returns {{x: number, y: number|undefined}}
 */
function latestPoint(series) {
    const latest = { x: 0, y: undefined };
    for (const s of series) {
        s.x.forEach((x, i) => {
            if (Number.isFinite(x) && Number.isFinite(s.y[i]) && x > latest.x) Object.assign(latest, { x, y: s.y[i] });
        });
    }
    return latest;
}

const SCROLL_MARGIN_PX = 80;

export class ChartEngine {
    /**
     * @param {object} options
     * @param {object} options.state
     * @param {HTMLElement} options.host chart element (#chart)
     * @param {HTMLElement} [options.scroller] element the chart scrolls in
     * @param {HTMLElement} [options.legend] #custom-legend
     * @param {() => ({left: number, top: number})} [options.legendOutside] host coordinates of the legend's slot outside the chart
     * @param {{emit: Function}} [options.bus]
     * @param {{cel: Function, aim: Function, phase: Function}} [options.hoverLabels]
     * @param {Function} [options.rateLabel]
     */
    constructor({ state, host, scroller = null, legend = null, legendOutside = null, bus = null, hoverLabels = null, rateLabel = null }) {
        this.state = state;
        this.host = host;
        this.legendEl = legend;
        this.legendOutside = legendOutside;
        this.scroller = scroller;
        this.bus = bus;
        this.hoverLabels = hoverLabels;
        this.rateLabel = rateLabel;
        this.renderer = new SvgRenderer(host);
        this.view = { panStart: 0, overlays: new Map(), highlights: new Map(), hoverEnabled: true };
        this.viewport = null;
        this.frame = null;
        this.scales = null;
        this.series = null;
        this.scene = null;
        this.revealed = null;
        this.pending = null;
        this.reasons = new Set();
        this.withData = false;
        this.onFontsLoaded = () => {
            clearMeasureCache();
            this.invalidate('fonts');
        };
        document.fonts?.addEventListener('loadingdone', this.onFontsLoaded);
    }

    /** @param {{containerWidth: number, containerHeight: number, naturalHeight: number, narrow: boolean}} viewport */
    initialise(viewport) {
        this.viewport = viewport;
        this.view.panStart = 0;
        this.latestPending = true;
        if (this.withData) {
            this.reasons.add('data');
            this.renderNow('init');
            return;
        }
        this.renderNow('init');
        requestAnimationFrame(() => {
            this.withData = true;
            this.invalidate('data');
        });
    }

    /** @param {object} state */
    setState(state) {
        this.state = state;
        this.redrawOverlays();
    }

    /**
     * @param {string} seriesKey
     * @param {string} aggId
     * @returns {boolean}
     */
    isSeriesRevealed(seriesKey, aggId) {
        return !this.revealed || this.revealed.has(revealedKey(seriesKey, aggId));
    }

    /**
     * Render once, with data, at a given container height, without measuring the page or writing to the state.
     * @param {number} height
     */
    renderAt(height) {
        this.viewport = { containerWidth: 0, containerHeight: height, naturalHeight: height, narrow: false };
        this.withData = true;
        this.renderNow('snapshot');
    }

    /** After `renderAt`: widen the picture until it reaches from the chart's start to its latest data. */
    widenToLatest() {
        const { chartWindow } = normalisedDimensions(this.state);
        const { x } = latestPoint(this.series);
        if (x <= chartWindow) return;
        const { capacity, snapInterval } = CHART_TYPE_CONFIG[this.state.chartType] || CHART_TYPE_CONFIG.Daily;
        this.state = { ...this.state, chartWindow: Math.min(capacity, Math.ceil(x / snapInterval) * snapInterval) };
        this.renderNow('snapshot');
    }

    flush() {
        if (this.pending) this.renderNow();
    }

    /** @param {string} reason */
    invalidate(reason = 'update') {
        this.reasons.add(reason);
        if (this.pending) return;
        this.pending = requestAnimationFrame(() => {
            this.pending = null;
            this.renderNow();
        });
    }

    /** @param {string} [reason] */
    renderNow(reason) {
        if (reason) this.reasons.add(reason);
        if (!this.viewport) return;
        if (this.pending) {
            cancelAnimationFrame(this.pending);
            this.pending = null;
        }
        this.series = this.withData ? buildSeries(this.state) : null;
        const latest = this.series && this.latestPending ? latestPoint(this.series) : null;
        if (latest) {
            this.latestPending = false;
            this.view.panStart = this.clampedPan(latest.x - normalisedDimensions(this.state).chartWindow, Math.ceil);
        }
        this.frame = buildFrame(this.state, this.viewport, this.view);
        this.scales = buildScales(this.frame);
        if (this.series) this.revealed = revealedSeries(this.series.map(s => s.trace));
        this.scene = buildScene(this.state, this.frame, this.series, this.view, this.rateLabel);
        this.renderer.render(this.scene);
        if (latest) this.scrollToShow(latest.x, latest.y);
        const box = plotBox(this.frame);
        const revealed = (seriesKey, aggId) => this.isSeriesRevealed(seriesKey, aggId);
        const outside = this.state.legend?.position === LEGEND_POSITION_OUTSIDE ? this.legendOutsideAnchor() : null;
        const legendKey = this.series && JSON.stringify([legendItems(this.state, revealed), this.state.legend, box, outside, this.frame.th, this.frame.hs, this.frame.chartType]);
        const legend = !!legendKey && legendKey !== this.legendKey;
        if (legend) {
            renderLegend(this.legendEl, this.host, this.state, this.frame, revealed, outside);
            this.legendKey = legendKey;
        }
        const silos = this.scene.silos.filter(Boolean);
        const siloKey = JSON.stringify([silos.map(s => [s.id, s.startX, s.endX, siloDisplayName(this.state, s.id), siloLabelLayout(this.state, s.id)]), box, this.frame.xRange]);
        const siloLabels = siloKey !== this.siloKey;
        if (siloLabels) {
            renderSiloLabels(this.host, this.state, this.frame, this.scene.silos);
            this.siloKey = siloKey;
        }
        const reasons = [...this.reasons];
        this.reasons.clear();
        this.bus?.emit('chart:rendered', { reasons, legend, siloLabels });
    }

    /** @returns {{left: number, top: number}|null} */
    legendOutsideAnchor() {
        return this.legendOutside?.() ?? null;
    }

    get pan() {
        return this.view.panStart;
    }

    panToLatest() {
        this.latestPending = true;
        this.invalidate('pan');
    }

    /**
     * @param {number} x
     * @param {(value: number) => number} [round]
     * @returns {number}
     */
    clampedPan(x, round = Math.round) {
        const config = CHART_TYPE_CONFIG[this.state.chartType] || CHART_TYPE_CONFIG.Daily;
        const max = Math.max(0, config.capacity - normalisedDimensions(this.state).chartWindow);
        const snapped = round(x / config.snapInterval) * config.snapInterval;
        return Math.min(max, Math.max(0, snapped));
    }

    /**
     * @param {number} x
     * @param {(value: number) => number} [round]
     */
    setPan(x, round) {
        this.latestPending = false;
        this.view.panStart = this.clampedPan(x, round);
        this.invalidate('pan');
    }

    /** @param {number} x @returns {boolean} */
    isXInView(x) {
        if (!this.frame) return false;
        const [lo, hi] = this.frame.xRange;
        return x >= lo && x <= hi;
    }

    /**
     * Scrolls the page's chart area as little as needed to bring a point into it.
     * @param {number} x
     * @param {number} [y]
     */
    scrollToShow(x, y) {
        this.flush();
        const { scroller, frame, scales } = this;
        if (!scroller || !frame) return;
        const svg = this.renderer.svg.getBoundingClientRect();
        const view = scroller.getBoundingClientRect();
        const { plot } = frame;
        const shift = (px, start, size, axis, viewStart, viewSize) => {
            if (!Number.isFinite(px)) return 0;
            const at = Math.min(start + size, Math.max(start, px)) - viewStart;
            const margin = Math.min(SCROLL_MARGIN_PX, viewSize / 4);
            const lead = Math.min(Math.max(margin, axis), viewSize / 4);
            return at < lead ? at - lead : Math.max(0, at - viewSize + margin);
        };
        scroller.scrollBy({
            left: shift(svg.left + scales.x.toPx(x), svg.left + plot.left, plot.width, plot.left, view.left, scroller.clientWidth),
            top: y > 0 ? shift(svg.top + scales.y.toPx(y), svg.top + plot.top, plot.height, plot.top, view.top, scroller.clientHeight) : 0,
            behavior: 'instant'
        });
    }

    /** @returns {number} */
    showMargin() {
        const config = CHART_TYPE_CONFIG[this.state.chartType] || CHART_TYPE_CONFIG.Daily;
        return Math.min(config.snapInterval, normalisedDimensions(this.state).chartWindow / 4);
    }

    /**
     * @param {number} x
     * @returns {{pan: number, fits: boolean}}
     */
    panShowing(x) {
        const current = this.frame.panStart;
        const [lo, hi] = this.frame.xRange.map(edge => edge - current);
        const margin = Math.min(this.showMargin(), (hi - lo) / 4);
        const fits = pan => x >= pan + lo + margin && x <= pan + hi - margin;
        if (fits(current)) return { pan: current, fits: true };
        const pan = x < current + lo + margin
            ? this.clampedPan(x - lo - margin, Math.floor)
            : this.clampedPan(x - hi + margin, Math.ceil);
        return fits(pan) ? { pan, fits: true } : { pan: this.clampedPan(x - (lo + hi) / 2), fits: false };
    }

    /** @param {number} x */
    panToShow(x) {
        const { pan } = this.panShowing(x);
        if (pan !== this.frame.panStart) this.setPan(pan);
    }

    /** @param {object} overrides @returns {object} */
    predictFrame(overrides) {
        return predict(this.state, this.viewport, overrides);
    }

    /** @param {string} key @param {object[]|Function|null} marks */
    setOverlay(key, marks) {
        if (marks) this.view.overlays.set(key, marks);
        else this.view.overlays.delete(key);
        this.invalidate('overlay');
    }

    /** @param {string} key @param {string|null} kind */
    setHighlight(key, kind) {
        if (kind) this.view.highlights.set(key, kind);
        else this.view.highlights.delete(key);
        this.patchScene([], k => k === key || k.startsWith(`${key}:`));
    }

    /** @param {object} flags {fanHover, creditHover, urlHover} */
    setHover(flags) {
        Object.assign(this.view, flags);
        if (this.scene) this.patchScene(hoverMarks(this.state, this.frame, this.scales, this.scene.context, this.view));
    }

    /**
     * Swap in replacement marks and re-apply highlights to the affected ones, redrawing only those elements.
     * @param {object[]} replacements marks with the keys of marks already in the scene
     * @param {(key: string) => boolean} [affects]
     */
    patchScene(replacements, affects = () => false) {
        if (!this.scene) return;
        const byKey = new Map(replacements.map(m => [m.key, m]));
        const { base, layers } = this.scene;
        const changed = [];
        for (const name of Object.keys(base)) {
            base[name].forEach((mark, i) => {
                const next = byKey.get(mark.key);
                if (!next && !affects(mark.key)) return;
                if (next) base[name][i] = next;
                layers[name][i] = applyHighlights([base[name][i]], this.view.highlights)[0];
                changed.push(layers[name][i]);
            });
        }
        this.renderer.patch(changed);
    }

    /** @param {boolean} enabled */
    setHoverEnabled(enabled) {
        this.view.hoverEnabled = enabled;
        if (!enabled) this.showPointRing(null);
    }

    /** Forget the legend and silo-label signatures so the next render redraws both. */
    redrawOverlays() {
        this.legendKey = null;
        this.siloKey = null;
        this.invalidate('overlays');
    }

    /** @param {string} group @returns {Element[]} */
    elementsOfGroup(group) {
        if (!this.scene) return [];
        return Object.values(this.scene.layers).flat().filter(m => m.group === group)
            .map(m => this.elementOf(m.key)).filter(Boolean);
    }

    /**
     * @param {string} key
     * @param {number} clientX
     * @param {number} clientY
     * @param {number} [pad]
     * @returns {boolean}
     */
    hitBox(key, clientX, clientY, pad = 0) {
        const box = this.boxOf(key);
        if (!box || (box.width === 0 && box.height === 0)) return false;
        return clientX >= box.left - pad && clientX <= box.right + pad && clientY >= box.top - pad && clientY <= box.bottom + pad;
    }

    /**
     * Data coordinates of a client point; null outside the plot.
     * @param {number} clientX
     * @param {number} clientY
     * @returns {{x: number, y: number, px: number, py: number}|null}
     */
    dataAt(clientX, clientY) {
        if (!this.frame) return null;
        const rect = this.renderer.svg.getBoundingClientRect();
        const px = clientX - rect.left;
        const py = clientY - rect.top;
        const { plot } = this.frame;
        if (px < plot.left || px > plot.left + plot.width || py < plot.top || py > plot.top + plot.height) return null;
        return { x: this.scales.x.fromPx(px), y: this.scales.y.fromPx(py), px, py };
    }

    /** @param {string} key @returns {Element|null} */
    elementOf(key) {
        return this.renderer.elementOf(key);
    }

    /** @param {string} key @returns {DOMRect|null} */
    boxOf(key) {
        return this.elementOf(key)?.getBoundingClientRect() || null;
    }

    /** @returns {Array<object>} */
    get lines() {
        return this.hoverLabels ? hoverTargets(this.state, this.frame, this.hoverLabels) : [];
    }

    /**
     * The line or data point nearest the pointer. A line label under the pointer counts as distance 0; a point counts as 0 within its grab margin and wins ties. A shaded range is hit only where nothing else is.
     * @param {number} clientX
     * @param {number} clientY
     * @returns {{kind: 'line'|'series', key: string, label: string, color: string}|null}
     */
    hitTest(clientX, clientY) {
        if (!this.frame) return null;
        const rect = this.renderer.svg.getBoundingClientRect();
        const px = clientX - rect.left;
        const py = clientY - rect.top;
        const last = this.lastHit;
        if (last && last.scene === this.scene && last.px === px && last.py === py) return last.hit;
        const line = this.lineHit(px, py, clientX, clientY);
        const point = this.pointHit(px, py);
        const hit = line && (!point || line.d < point.d || lineHolds(line, point, last?.hit)) ? line.hit : point?.hit || this.bandHit(px, py);
        this.lastHit = { scene: this.scene, px, py, hit };
        return hit;
    }

    inPlot(px, py) {
        const { plot } = this.frame;
        return px >= plot.left && px <= plot.left + plot.width && py >= plot.top && py <= plot.top + plot.height;
    }

    lineHit(px, py, clientX, clientY) {
        if (!this.hoverLabels) return null;
        const inPlot = this.inPlot(px, py);
        const labelsChecked = new Set();
        let best = null;
        let bestD = HOVER_DISTANCE;
        for (const target of this.lines) {
            const lineKey = target.key.split(':').slice(0, 2).join(':');
            if (!lineKey.startsWith('cel:') && !labelsChecked.has(lineKey)) {
                labelsChecked.add(lineKey);
                if (this.hitBox(`${lineKey}:label`, clientX, clientY)) {
                    best = { ...target, key: lineKey };
                    bestD = 0;
                }
            }
            if (!inPlot || target.band) continue;
            let ax = this.scales.x.toPx(target.x[0]);
            let ay = this.scales.y.toPx(target.y[0]);
            for (let i = 1; i < target.x.length; i++) {
                const bx = this.scales.x.toPx(target.x[i]);
                const by = this.scales.y.toPx(target.y[i]);
                const d = segmentDistance(px, py, ax, ay, bx, by);
                if (d < bestD) {
                    best = target;
                    bestD = d;
                }
                ax = bx;
                ay = by;
            }
        }
        return best && { d: bestD, hit: { kind: 'line', key: best.key, label: best.label, color: best.color } };
    }

    /** The smallest shaded range under the pointer. */
    bandHit(px, py) {
        if (!this.inPlot(px, py)) return null;
        let best = null;
        let bestArea = Infinity;
        for (const { band, key, label, color } of this.lines) {
            if (!band) continue;
            const [left, right] = [this.scales.x.toPx(band.x0), this.scales.x.toPx(band.x1)];
            const [top, bottom] = [this.scales.y.toPx(band.y1), this.scales.y.toPx(band.y0)];
            const area = (right - left) * (bottom - top);
            if (px < left || px > right || py < top || py > bottom || area >= bestArea) continue;
            best = { kind: 'line', key, label, color };
            bestArea = area;
        }
        return best;
    }

    pointHit(px, py) {
        if (!this.series || !this.inPlot(px, py)) return null;
        let best = null;
        let bestD = HOVER_DISTANCE;
        for (const s of this.series) {
            if (!s.visible || s.role === 'shadow') continue;
            const t = s.trace;
            const candles = t.meta.kind === 'candles' ? t.meta.values : null;
            const radius = t.mode.includes('markers') ? t.marker.size / 2 : 0;
            const halfBody = candles ? fitLineEwSize(t.candles.width, this.frame, 1) / 2 : 0;
            for (let i = 0; i < s.x.length; i++) {
                if (!(Number.isFinite(s.y[i]) && s.y[i] > 0 && Number.isFinite(s.x[i]))) continue;
                const tx = this.scales.x.toPx(s.x[i]);
                const ty = this.scales.y.toPx(s.y[i]);
                const candle = candles?.[i];
                if (candle) {
                    const top = this.scales.y.toPx(candle.high);
                    const bottom = this.scales.y.toPx(candle.low);
                    const dx = Math.max(Math.abs(px - tx) - halfBody, 0);
                    const dy = Math.max(top - py, py - bottom, 0);
                    const d = Math.hypot(dx, dy);
                    if (d <= bestD) {
                        best = { s, i, tx, ty: Math.min(Math.max(py, top), bottom), radius: halfBody };
                        bestD = d;
                    }
                    continue;
                }
                if (!this.inPlot(tx, ty)) continue;
                const d = Math.hypot(tx - px, ty - py) - radius;
                if (d <= bestD) {
                    best = { s, i, tx, ty, radius };
                    bestD = d;
                }
            }
        }
        if (!best) return null;
        const { s, i, tx, ty, radius } = best;
        const t = s.trace;
        const config = drawableStyle(s.seriesKey, this.state.traceStyles?.[s.seriesKey]?.[s.aggId]) ?? {};
        const name = legendLabel({ displayName: config.seriesName ?? s.seriesKey, onXAgg: s.onXAgg, acrossXAgg: s.acrossXAgg, config }, this.state.chartType);
        const color = [radius ? t.marker.color : null, t.candles?.color, t.line.color].find(c => c && c !== TRANSPARENT) || TOOLTIP_FALLBACK_COLOR;
        return {
            d: Math.max(0, bestD - POINT_GRAB_PX),
            over: bestD <= 0,
            hit: {
                kind: 'series', key: `series:${s.role}:${s.seriesKey}:${s.aggId}`,
                seriesKey: s.seriesKey, aggId: s.aggId, dataX: s.x[i],
                label: `Click to edit ${escapeHtml(name)}`, color,
                point: { x: tx, y: ty, r: Math.max(radius + POINT_RING_GAP, POINT_RING_MIN_RADIUS) }
            }
        };
    }

    /** @param {{x: number, y: number, r: number}|null} point in SVG px */
    showPointRing(point) {
        this.renderer.showPointRing(point && this.view.hoverEnabled ? point : null);
    }

    /** @returns {{left: number, top: number, width: number, height: number}} */
    get plotBox() {
        return plotBox(this.frame);
    }

    /** @param {{blackAndWhite?: boolean}} [options] */
    exportSvg(options = {}) {
        return exportSvg(this, options);
    }

    /** @param {{blackAndWhite?: boolean, scale?: number}} [options] */
    exportPng(options = {}) {
        return exportPng(this, options);
    }

    /** @param {{blackAndWhite?: boolean, scale?: number}} [options] @returns {Promise<Blob>} */
    exportPngBlob(options = {}) {
        return exportPngBlob(this, options);
    }

    destroy() {
        if (this.pending) cancelAnimationFrame(this.pending);
        document.fonts?.removeEventListener('loadingdone', this.onFontsLoaded);
        this.renderer.destroy();
    }
}

