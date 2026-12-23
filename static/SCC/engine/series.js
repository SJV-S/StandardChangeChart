import { LINE_EW_GAP_PX, COLORS } from '../config.js';
import {
    calculateFrequencies, createFrequencyTraces, createTimingTraces, createFloorShadowTraces
} from '../series/tracePipeline.js';
import { timestampsToXPositions } from '../util/dates.js';
import { resolveSilos, isXInSilo, siloIdOf } from '../util/silos.js';

const LINE_EW_LENGTH_RATIO = 1.4;
const SILO_BOUNDARY_COLOR = 'rgba(0, 0, 0, 0.45)';
const SILO_BOUNDARY_WIDTH_FACTOR = 0.5;
const SHADOW_SUFFIX = 'FloorShadow';

/**
 * @param {number} requested
 * @param {object} frame
 * @param {number} [lengthRatio]
 * @returns {number}
 */
export function fitLineEwSize(requested, frame, lengthRatio = LINE_EW_LENGTH_RATIO) {
    const pxPerUnit = frame.plot.width / Math.abs(frame.xRange[1] - frame.xRange[0]);
    return Math.min(requested, Math.max(pxPerUnit - LINE_EW_GAP_PX, 1) / lengthRatio);
}

/** @param {object} frame @returns {number} */
export function maxCandleWidth(frame) {
    return Math.floor(fitLineEwSize(Infinity, frame, 1));
}

function roleOf(trace) {
    if (trace.meta.seriesName === 'timing') return 'timing';
    return trace.meta.seriesName.endsWith(SHADOW_SUFFIX) ? 'shadow' : 'main';
}

/**
 * @param {object} state
 * @returns {Array<number|null>}
 */
export function entryPositions(state) {
    const silos = resolveSilos(state);
    const siloIds = state.series.siloIds || [];
    return timestampsToXPositions(state, state.series.xValues, siloIds)
        .map((x, i) => (isXInSilo(x, silos[siloIdOf(siloIds[i])]) ? x : null));
}

/**
 * @param {object} state
 * @returns {Array<object>}
 */
export function buildSeries(state) {
    const { xValues, timing } = state.series;
    const positions = entryPositions(state);
    const order = xValues.map((_, i) => i).filter(i => positions[i] !== null)
        .sort((a, b) => (positions[a] - positions[b]) || (xValues[a] - xValues[b]));
    const sort = arr => order.map(i => arr[i]);
    const xPositions = sort(positions);
    const sortedTiming = sort(timing);
    const frequencies = calculateFrequencies(state, sort);

    const traces = [
        ...createFrequencyTraces(state, xPositions, frequencies, (xValues, ids) => timestampsToXPositions(state, xValues, ids)),
        ...createTimingTraces(state, xPositions, sortedTiming),
        ...createFloorShadowTraces(state, xPositions, frequencies)
    ];

    const segmentCount = new Map();
    return traces.map(trace => {
        const base = trace.meta.seriesName.replace(SHADOW_SUFFIX, '');
        const role = roleOf(trace);
        const id = `${role}:${base}:${trace.meta.aggId}`;
        const n = segmentCount.get(id) || 0;
        segmentCount.set(id, n + 1);
        const hidden = state.seriesVisibility?.[base]?.[trace.meta.aggId] === false;
        return {
            key: `series:${id}:seg${n}`,
            seriesKey: base, aggId: trace.meta.aggId, role,
            onXAgg: trace.meta.onXAgg, acrossXAgg: trace.meta.acrossXAgg,
            x: trace.x, y: trace.y, trace,
            visible: !hidden
        };
    });
}

const isPositive = v => Number.isFinite(v) && v > 0;

/**
 * @param {object} s
 * @param {object} frame
 * @param {object} scales
 * @returns {Array<object>}
 */
function candleMarks(s, frame, scales) {
    const values = s.trace.meta.values;
    const { scheme, color } = s.trace.candles;
    const candles = [];
    s.x.forEach((x, i) => {
        const v = values[i];
        if (!v || !Number.isFinite(x)) return;
        const up = v.close >= v.open;
        candles.push({
            x: scales.x.rel(x),
            open: scales.y.rel(v.open), high: scales.y.rel(v.high),
            low: scales.y.rel(v.low), close: scales.y.rel(v.close),
            up, color: scheme === 'redGreen' ? (up ? COLORS.CANDLE_UP : COLORS.CANDLE_DOWN) : color
        });
    });
    return candles;
}

/**
 * @param {object} s
 * @param {object} frame
 * @param {object} scales
 * @returns {Array<object>}
 */
function barMarks(s, frame, scales) {
    const values = s.trace.meta.values;
    const height = frame.plot.height;
    const bars = [];
    s.x.forEach((x, i) => {
        const v = values[i];
        if (!v || v.n < 2 || !Number.isFinite(x) || !isPositive(s.y[i])) return;
        const point = scales.y.rel(s.y[i]);
        if (point < 0 || point > height) return;
        const topPx = isPositive(v.upper) ? scales.y.rel(v.upper) : Infinity;
        const bottomPx = isPositive(v.lower) ? scales.y.rel(v.lower) : Infinity;
        if (topPx > height || bottomPx < 0) return;
        bars.push({
            x: scales.x.rel(x),
            top: Math.max(topPx, 0), bottom: Math.min(bottomPx, height),
            clippedTop: topPx < 0, clippedBottom: bottomPx > height
        });
    });
    return bars;
}

function pixelPoints(xs, ys, scales) {
    return xs.map((x, i) => {
        const y = ys[i];
        return Number.isFinite(y) && y > 0 && Number.isFinite(x) ? [scales.x.rel(x), scales.y.rel(y)] : false;
    });
}

/**
 * @param {Array<object>} series
 * @param {object} frame
 * @param {object} scales
 * @returns {object[]}
 */
export function seriesMarks(series, frame, scales) {
    return series.map(s => {
        const t = s.trace;
        const showLine = t.mode.includes('lines');
        const showMarkers = t.mode.includes('markers');
        const size = t.marker.symbol === 'line-ew' && t.meta.markerSize != null && t.marker.size
            ? fitLineEwSize(t.meta.markerSize, frame)
            : t.marker.size;
        const pts = pixelPoints(s.x, s.y, scales);
        const connectGaps = t.connectgaps !== false;
        const mark = {
            key: s.key, type: 'trace', visible: s.visible,
            segments: showLine ? linePoints(pts, { width: frame.plot.width, height: frame.plot.height, connectGaps, lineWidth: t.line.width }) : [],
            line: { color: t.line.color, width: t.line.width, dash: t.line.dash },
            points: showMarkers ? pts.filter(Boolean) : [],
            marker: {
                symbol: t.marker.symbol, size, color: t.marker.color,
                lineColor: t.marker.line.color, lineWidth: t.marker.line.width
            },
            series: s
        };
        if (t.meta.kind === 'candles') {
            mark.candles = candleMarks(s, frame, scales);
            mark.candleStyle = { ...t.candles, width: fitLineEwSize(t.candles.width, frame, 1) };
        } else if (t.meta.kind === 'bars') {
            mark.bars = barMarks(s, frame, scales);
            mark.barStyle = { ...t.bars, cap: fitLineEwSize(t.bars.cap, frame, 1) };
        }
        return mark;
    });
}

/**
 * @param {Array<object>} silos
 * @param {object} frame
 * @param {object} scales
 * @returns {object|null}
 */
export function siloBoundaryMark(silos, frame, scales) {
    if (silos.length < 2) return null;
    const lo = 10 ** frame.yRange[0];
    const hi = 10 ** frame.yRange[1];
    return {
        key: 'silo:boundaries', type: 'trace', visible: true,
        segments: linePoints(silos.slice(1).flatMap(silo => [[scales.x.rel(silo.startX), scales.y.rel(lo)], [scales.x.rel(silo.startX), scales.y.rel(hi)], false]),
            { width: frame.plot.width, height: frame.plot.height, connectGaps: false, lineWidth: 2.5 * frame.hs * SILO_BOUNDARY_WIDTH_FACTOR }),
        line: { color: SILO_BOUNDARY_COLOR, width: 2.5 * frame.hs * SILO_BOUNDARY_WIDTH_FACTOR, dash: 'solid' },
        points: []
    };
}

const MIN_TOLERANCE = 0.2;
const TOLERANCE_GROWTH = 10;
const MAX_SCREENS_AWAY = 20;

function segmentsIntersect(x1, y1, x2, y2, x3, y3, x4, y4) {
    const a = x2 - x1, b = x3 - x1, c = x4 - x3, d = y2 - y1, e = y3 - y1, f = y4 - y3;
    const det = a * f - c * d;
    if (det === 0) return null;
    const t = (b * f - c * e) / det;
    const u = (b * d - a * e) / det;
    if (u < 0 || u > 1 || t < 0 || t > 1) return null;
    return { x: x1 + a * t, y: y1 + d * t };
}

/**
 * Plotly's scatter line decimation and off-screen clipping (linear shape), on plot-relative pixel points.
 * @param {Array<[number, number]|false>} pts
 * @param {{width: number, height: number, connectGaps: boolean, lineWidth: number}} options
 * @returns {Array<Array<[number, number]>>}
 */
export function linePoints(pts, { width: z, height: O, connectGaps, lineWidth }) {
    const B = Math.max(lineWidth || 1, 3) / 4;
    const H = pts.length;
    const G = new Array(H);
    const V = [];
    let Z = 0;
    let M;
    let S;
    const W = r => pts[r] || false;
    const Y = (t, e, r, n) => {
        const i = r - t, a = n - e, o = 0.5 - t, s = 0.5 - e, l = i * i + a * a, c = i * o + a * s;
        if (c > 0 && c < l) {
            const u = o * a - s * i;
            if (u * u < l) return true;
        }
        return undefined;
    };
    const X = (t, e) => {
        const r = t[0] / z, n = t[1] / O;
        let i = Math.max(0, -r, r - 1, -n, n - 1);
        if (i && M !== undefined && Y(r, n, M, S)) i = 0;
        if (i && e && Y(r, n, e[0] / z, e[1] / O)) i = 0;
        return (1 + TOLERANCE_GROWTH * i) * B;
    };
    const dist = (t, e) => Math.hypot(t[0] - e[0], t[1] - e[1]);
    const at = -z * MAX_SCREENS_AWAY, ot = z * (1 + MAX_SCREENS_AWAY), st = -O * MAX_SCREENS_AWAY, lt = O * (1 + MAX_SCREENS_AWAY);
    const ct = [[at, st, ot, st], [ot, st, ot, lt], [ot, lt, at, lt], [at, lt, at, st]];
    let J, K, Q, tt, et, rt;
    const pt = t => {
        const e = t[0], r = t[1];
        const n = e === G[Z - 1][0], i = r === G[Z - 1][1];
        if (n && i) return;
        if (Z > 1) {
            const a = e === G[Z - 2][0], o = r === G[Z - 2][1];
            if (n && (e === at || e === ot) && a) {
                if (o) Z--; else G[Z - 1] = t;
            } else if (i && (r === st || r === lt) && o) {
                if (a) Z--; else G[Z - 1] = t;
            } else {
                G[Z++] = t;
            }
        } else {
            G[Z++] = t;
        }
    };
    const dt = t => {
        if (G[Z - 1][0] !== t[0] && G[Z - 1][1] !== t[1]) pt([Q, tt]);
        pt(t);
        et = null;
        Q = tt = 0;
    };
    const nt = (t, e) => {
        const r = [];
        let n = 0;
        for (let i = 0; i < 4; i++) {
            const a = ct[i];
            let o = segmentsIntersect(t[0], t[1], e[0], e[1], a[0], a[1], a[2], a[3]);
            if (o && (!n || Math.abs(o.x - r[0][0]) > 1 || Math.abs(o.y - r[0][1]) > 1)) {
                o = [o.x, o.y];
                if (n && dist(o, t) < dist(r[0], t)) r.unshift(o); else r.push(o);
                n++;
            }
        }
        return r;
    };
    const gt = e => {
        M = e[0] / z;
        S = e[1] / O;
        J = e[0] < at ? at : e[0] > ot ? ot : 0;
        K = e[1] < st ? st : e[1] > lt ? lt : 0;
        if (J || K) {
            if (!Z) {
                G[Z++] = [J || e[0], K || e[1]];
            } else if (et) {
                const n = nt(et, e);
                if (n.length > 1) {
                    dt(n[0]);
                    G[Z++] = n[1];
                }
            } else {
                rt = nt(G[Z - 1], e)[0];
                G[Z++] = rt;
            }
            const i = G[Z - 1];
            if (J && K && (i[0] !== J || i[1] !== K)) {
                if (et) {
                    if (Q !== J && tt !== K) {
                        if (Q && tt) {
                            const a = et, o = e, s = o[0] - a[0], l = (o[1] - a[1]) / s;
                            pt((a[1] * o[0] - o[1] * a[0]) / s > 0 ? [l > 0 ? at : ot, lt] : [l > 0 ? ot : at, st]);
                        } else {
                            pt([Q || J, tt || K]);
                        }
                    } else if (Q && tt) {
                        pt([Q, tt]);
                    }
                }
                pt([J, K]);
            } else if (Q - J && tt - K) {
                pt([J || Q, K || tt]);
            }
            et = e;
            Q = J;
            tt = K;
        } else {
            if (et) dt(nt(et, e)[0]);
            G[Z++] = e;
        }
    };

    for (let r = 0; r < H; r++) {
        let i = W(r);
        if (!i) continue;
        Z = 0;
        et = null;
        gt(i);
        for (r++; r < H; r++) {
            let p = W(r);
            if (!p) {
                if (connectGaps) continue;
                break;
            }
            let yt = W(r + 1);
            const x = dist(p, i);
            if (!(x < X(p, yt) * MIN_TOLERANCE)) {
                const y = [(p[0] - i[0]) / x, (p[1] - i[1]) / x];
                let d = i;
                let _ = x;
                let b = 0, T = 0, k = 0;
                let g = false;
                let o = p;
                let m;
                for (r++; r < pts.length; r++) {
                    m = yt;
                    yt = W(r + 1);
                    if (!m) {
                        if (connectGaps) continue;
                        break;
                    }
                    const v = [m[0] - i[0], m[1] - i[1]];
                    const A = v[0] * y[1] - v[1] * y[0];
                    T = Math.min(T, A);
                    k = Math.max(k, A);
                    if (k - T > X(m, yt)) break;
                    o = m;
                    const w = v[0] * y[0] + v[1] * y[1];
                    if (w > _) {
                        _ = w;
                        p = m;
                        g = false;
                    } else if (w < b) {
                        b = w;
                        d = m;
                        g = true;
                    }
                }
                if (g) {
                    gt(p);
                    if (o !== d) gt(d);
                } else {
                    if (d !== i) gt(d);
                    if (o !== p) gt(p);
                }
                gt(o);
                if (r >= pts.length || !m) break;
                gt(m);
                i = m;
            }
        }
        if (et) pt([Q || et[0], tt || et[1]]);
        V.push(G.slice(0, Z));
    }
    return V;
}
