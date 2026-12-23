import { chartState } from '../chartState.js';
import { getEngine } from '../engine/liveChart.js';
import { dateToXPosition, nearestDatedX, xPositionToDate } from '../util/dates.js';
import { resolveSilo, siloIdForX } from '../util/silos.js';

const LABEL_END_COLUMNS = { Daily: 14, Weekly: 4, Monthly: 3, Yearly: 3 };
const HEIGHT_FRACTIONS = [0.5, 0.75, 0.25, 0.85, 0.15, 0.65, 0.35, 0.95, 0.05];
const LABEL_FONT = '12px Arial, sans-serif';
const LABEL_PAD_PX = 5;
const LABEL_GAP_PX = 4;
const MIN_ROOM_LOG = 0.4;

let measureContext = null;

/** @param {string} text @param {number} fontSize @returns {{width: number, height: number}} */
function labelSize(text, fontSize) {
    measureContext ??= document.createElement('canvas').getContext('2d');
    measureContext.font = LABEL_FONT.replace('12px', `${fontSize}px`);
    const lines = String(text || ' ').split('\n');
    const width = Math.max(...lines.map(line => measureContext.measureText(line).width));
    return { width: width + 2 * LABEL_PAD_PX, height: lines.length * fontSize * 1.3 + 2 * LABEL_PAD_PX };
}

/** @param {object} a @param {object} b */
function overlaps(a, b) {
    return a.left < b.right + LABEL_GAP_PX && b.left < a.right + LABEL_GAP_PX
        && a.top < b.bottom + LABEL_GAP_PX && b.top < a.bottom + LABEL_GAP_PX;
}

/** @param {object} a @param {object} b */
function gap(a, b) {
    const dx = Math.max(0, a.left - b.right, b.left - a.right);
    const dy = Math.max(0, a.top - b.bottom, b.top - a.bottom);
    return Math.hypot(dx, dy);
}

/** @returns {Array<{x: number, y: number}>} plotted points in svg px */
function plottedPoints(engine) {
    const { x: sx, y: sy } = engine.scales;
    return (engine.series ?? []).filter(s => s.visible && s.role !== 'timing').flatMap(s => s.x.map((x, i) => ({ x, y: s.y[i] })))
        .filter(p => typeof p.y === 'number' && p.y > 0 && Number.isFinite(p.y))
        .map(p => ({ x: sx.toPx(p.x), y: sy.toPx(p.y), value: p.y }));
}

/** @param {object} engine @param {DOMRect} box @returns {object} */
function inSvg(engine, box) {
    const svg = engine.renderer.svg.getBoundingClientRect();
    return { left: box.left - svg.left, right: box.right - svg.left, top: box.top - svg.top, bottom: box.bottom - svg.top };
}

/** @param {object} engine @param {number|string} [skipId] @returns {object[]} */
function otherLabelBoxes(engine, skipId) {
    const keys = [
        ...Object.keys(chartState.PhaseLines ?? {}).filter(id => String(id) !== String(skipId)).map(id => `phase:${id}:label`),
        ...Object.keys(chartState.AimLines ?? {}).map(id => `aim:${id}:label`),
    ];
    return keys.map(key => engine.boxOf(key)).filter(box => box && (box.width || box.height)).map(box => inSvg(engine, box));
}

/** @param {object} engine @returns {?object} */
function legendBox(engine) {
    const legend = document.getElementById('custom-legend');
    if (!legend?.offsetParent || chartState.legend?.show === false) return null;
    const box = legend.getBoundingClientRect();
    return box.width && box.height ? inSvg(engine, box) : null;
}

/** @param {Date} date @param {string} chartType @returns {Date} */
function defaultEndDate(date, chartType) {
    const end = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
    const columns = LABEL_END_COLUMNS[chartType] ?? 3;
    if (chartType === 'Daily') end.setDate(end.getDate() + columns);
    else if (chartType === 'Weekly') end.setDate(end.getDate() + columns * 7);
    else if (chartType === 'Monthly') end.setMonth(end.getMonth() + columns, 1);
    else end.setFullYear(end.getFullYear() + columns, 0, 1);
    return end;
}

/** @param {string} iso @returns {Date} */
function localDate(iso) {
    const [year, month, day] = iso.split('-').map(Number);
    return new Date(year, month - 1, day, 12);
}

/**
 * @param {{date: string, siloId?: number, text: string, fontSize?: number, side?: 'top'|'bottom', height?: number, endDate?: string, skipId?: number|string}} request
 * @returns {{direction: 'top'|'bottom', verticalLineY: number, horizontalEndDate: Date, horizontalEndSiloId: number, clear: boolean}|{error: string}}
 */
export function placePhaseLabel({ date, siloId = 0, text, fontSize = 12, side, height, endDate, skipId }) {
    const engine = getEngine();
    if (!engine?.frame) return { error: 'The chart is not drawn yet.' };
    const silo = resolveSilo(chartState, siloId);
    const x = dateToXPosition(chartState, date, silo);
    if (!Number.isFinite(x)) return { error: `${date} is not on the chart.` };
    const end = endDate ? localDate(endDate) : defaultEndDate(localDate(date), chartState.chartType);
    let endX = dateToXPosition(chartState, end, silo);
    if (!Number.isFinite(endX) || endX <= x) {
        const next = nearestDatedX(chartState, x + 1);
        endX = next > x ? next : x + 2;
    }
    const endSiloId = siloIdForX(chartState, endX);
    const horizontalEndDate = endDate ? end : xPositionToDate(chartState, endX);

    const { yRange } = engine.frame;
    const { x: sx, y: sy } = engine.scales;
    const points = plottedPoints(engine);
    const values = points.map(p => Math.log10(p.value)).filter(v => v >= yRange[0] && v <= yRange[1]);
    const low = values.length ? Math.min(...values) : yRange[0];
    const high = values.length ? Math.max(...values) : yRange[0];
    const above = yRange[1] - high;
    const below = low - yRange[0];
    if (height !== undefined) {
        const direction = side ?? (Math.log10(height) >= (low + high) / 2 ? 'top' : 'bottom');
        return { direction, verticalLineY: height, horizontalEndDate, horizontalEndSiloId: endSiloId, clear: true };
    }

    const size = labelSize(text, fontSize);
    const left = sx.toPx(endX);
    const others = otherLabelBoxes(engine, skipId);
    const legend = legendBox(engine);
    const roomier = above >= below ? 'top' : 'bottom';
    const sides = side ? [side] : [roomier, roomier === 'top' ? 'bottom' : 'top'];
    const candidates = sides.flatMap((direction, preference) => {
        const room = direction === 'top' ? [high, yRange[1]] : [yRange[0], low];
        if (side === undefined && room[1] - room[0] < MIN_ROOM_LOG) return [];
        const band = room[1] - room[0] >= MIN_ROOM_LOG ? room : yRange;
        return HEIGHT_FRACTIONS.map(fraction => {
            const logY = band[0] + (band[1] - band[0]) * fraction;
            const centre = sy.toPxLog(logY);
            const box = { left, right: left + size.width, top: centre - size.height / 2, bottom: centre + size.height / 2 };
            return {
                direction, preference, logY,
                labelHits: others.filter(other => overlaps(box, other)).length,
                hitsLegend: !!legend && overlaps(box, legend),
                hitsData: points.some(p => p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom),
                clearance: Math.min(Infinity, ...others.map(other => gap(box, other))),
                inside: box.top >= engine.frame.plot.top && box.bottom <= engine.frame.plot.top + engine.frame.plot.height,
            };
        });
    });
    if (!candidates.length) return { error: 'The data fills the chart from floor to top, so there is no room for a label: give a side and height.' };
    const ranked = candidates.slice().sort((a, b) =>
        (a.labelHits - b.labelHits) || (a.hitsData - b.hitsData) || (a.hitsLegend - b.hitsLegend) || (b.inside - a.inside)
        || (a.preference - b.preference) || (a.labelHits ? b.clearance - a.clearance : 0));
    const best = ranked[0];
    return {
        direction: best.direction,
        verticalLineY: Number((10 ** best.logY).toPrecision(4)),
        horizontalEndDate,
        horizontalEndSiloId: endSiloId,
        clear: !best.labelHits && !best.hitsData && !best.hitsLegend,
    };
}
