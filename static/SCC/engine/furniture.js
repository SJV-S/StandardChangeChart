import { COLORS, RESIZE, SILO_BLOCK_UNITS, SILO_COUNTER_DIVISOR, DISTRIBUTION_AXIS_TITLES, FONTS } from '../config.js';
import { siloIdForX } from '../util/silos.js';
import { getWeeklySiloSlots } from '../util/dates.js';
import { linePoints } from './series.js';

export const GRID_COLOR = COLORS.PRIMARY;
const GRID_WIDTH_SCALE = 2 / 3;
export const LABEL_COLOR = COLORS.FAN;
const LABEL_FONT = { family: FONTS.PRIMARY, color: LABEL_COLOR, weight: 'bold' };
const Y_LOW = 0.00069;
const Y_HIGH = 1e6;
const STANDARD_MINOR = [];
for (let d = -3; d <= 6; d++) for (const m of [1, 2, 3, 4, 6, 7, 8, 9]) STANDARD_MINOR.push(m * 10 ** d);
STANDARD_MINOR.push(5e6);
const Y_GRIDS = Object.freeze({
    1: Object.freeze({
        decades: [0.001, 0.01, 0.1, 1, 10, 100, 1000, 10000, 100000, 1000000],
        halves: [0.005, 0.05, 0.5, 5, 50, 500, 5000, 50000, 500000],
        minor: STANDARD_MINOR
    })
});
const RIGHT_TICKS = [
    [6, 1], [4, 1], [3, 1], [2, 1], [1, 2], [0.5, 1], [0.2, 1], [0.1, 2], [0.05, 1], [1 / 60, 0], [0.02, 1],
    [0.01, 2], [0.005, 1], [0.002, 1], [0.001, 2], [1 / 120, 0], [1 / 240, 0], [1 / 480, 0], [1 / 960, 0]
];
const COUNTING_TIME_LABELS = ['10" sec', '15"', '20"', '30"', "1' min", "2'", "5'", "10'", "20'", '            – 1 h',
    "50'", "100'", "200'", "500'", "1000'", '            – 2 h', '            – 4 h', '            – 8 h', '            – 16 h'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MINOR_LABEL_X = -0.004;
const MINOR_LABEL_SHIFT = -5;
const Y_TICK_STANDOFF = 7;
const Y2_TICK_STANDOFF = 10;

const groupedNumber = v => v.toLocaleString('en-US', { maximumFractionDigits: 20 });

/**
 * Plotly's 'auto' anchor: thirds of the paper for paper positions, centre for data positions.
 * @param {string} anchor
 * @param {number} fraction
 * @returns {number}
 */
export function anchorFactor(anchor, fraction = 0.5) {
    let name = anchor;
    if (!name || name === 'auto') name = fraction < 1 / 3 ? 'left' : fraction > 2 / 3 ? 'right' : 'center';
    return { center: 0, middle: 0, left: 0.5, bottom: -0.5, right: -0.5, top: 0.5 }[name];
}

/**
 * An annotation positioned by Plotly's rules: x/y are paper fractions unless xData/yData are given.
 * @param {object} frame
 * @param {object} scales
 * @param {object} a
 * @returns {object}
 */
export function annotation(frame, scales, a) {
    const { plot } = frame;
    let visible = a.visible !== false;
    let anchorX;
    let anchorY;
    let fx;
    let fy;
    if (a.xData !== undefined) {
        const fraction = scales.x.fraction(a.xData);
        if (!(fraction >= 0 && fraction <= 1)) visible = false;
        anchorX = scales.x.toPx(a.xData);
        fx = anchorFactor(a.xanchor, 0.5);
    } else {
        anchorX = plot.left + plot.width * a.x;
        fx = anchorFactor(a.xanchor, a.arrow ? 0.5 : a.x);
    }
    if (a.yLog !== undefined) {
        const fraction = (a.yLog - frame.yRange[0]) / (frame.yRange[1] - frame.yRange[0]);
        if (!(fraction >= 0 && fraction <= 1)) visible = false;
        anchorY = scales.y.toPxLog(a.yLog);
        fy = anchorFactor(a.yanchor, 0.5);
    } else {
        anchorY = plot.top + plot.height * (1 - a.y);
        fy = anchorFactor(a.yanchor, a.arrow ? 0.5 : 1 - a.y);
    }
    if (a.arrow) {
        fx = 0;
        fy = 0;
    }
    return {
        key: a.key, type: 'annotation', visible,
        anchor: { x: anchorX, y: anchorY }, factor: { x: fx, y: fy },
        shift: { x: a.xshift || 0, y: -(a.yshift || 0) },
        angle: a.angle || 0,
        rotatedOffsets: !!a.rotatedOffsets,
        markup: a.markup,
        font: {
            family: a.font?.family ?? '"Open Sans", verdana, arial, sans-serif',
            size: a.font?.size ?? 12,
            color: a.font?.color ?? '#444',
            weight: a.font?.weight ?? 'normal'
        },
        align: a.align || 'center',
        maxWidth: a.maxWidth,
        box: {
            bg: a.box?.bg ?? 'rgba(0,0,0,0)',
            border: a.box?.border ?? 'rgba(0,0,0,0)',
            borderWidth: a.box?.borderWidth ?? 1,
            pad: a.box?.pad ?? 1
        },
        meta: a.meta
    };
}

/**
 * @param {string} key
 * @param {number} x0
 * @param {number} y0
 * @param {number} x1
 * @param {number} y1
 * @param {object} style
 * @returns {object}
 */
export function line(key, x0, y0, x1, y1, style) {
    return { key, type: 'path', d: `M${x0},${y0}L${x1},${y1}`, ...style };
}

function verticalGrid(xs, low, high) {
    return xs.map(x => [[x, low], [x, high]]);
}

function horizontalGrid(ys, x0, x1) {
    return ys.map(y => [[x0, y], [x1, y]]);
}

function gridTrace(key, segments, width, visible, scales, frame) {
    const pts = segments.flatMap(seg => [...seg.map(([x, y]) => [scales.x.rel(x), scales.y.rel(y)]), false]);
    return {
        key, type: 'trace', visible,
        segments: linePoints(pts, { width: frame.plot.width, height: frame.plot.height, connectGaps: false, lineWidth: width }),
        line: { color: GRID_COLOR, width, dash: 'solid' }
    };
}

/**
 * @param {object} frame
 * @returns {{decades: number[], halves: number[], minor: number[]}}
 */
function yGrid(frame) {
    return Y_GRIDS[frame.zoom] ?? Y_GRIDS[1];
}

function range(first, last, step) {
    const out = [];
    for (let v = first; v <= last + 1e-9; v += step) out.push(v);
    return out;
}

/**
 * @param {object} frame
 * @param {object} scales
 * @param {object} state
 * @param {Array<object>} silos
 * @returns {object[]}
 */
export function gridMarks(frame, scales, state, silos) {
    const { capacity, unit, spec, chartType } = frame;
    const widthScale = frame.hs * GRID_WIDTH_SCALE;
    const g = state.lineVisibility?.grid || {};
    const [lo, hi] = [10 ** frame.yRange[0], 10 ** frame.yRange[1]];
    let minorX;
    let minorLow = Y_LOW;
    let minorHigh = Y_HIGH;
    if (chartType === 'Weekly') {
        minorX = getWeeklySiloSlots(state, silos).positions;
        minorLow = lo;
        minorHigh = hi;
    } else {
        minorX = range(0, spec.minorVerticalLast, 1);
    }
    const horizontalEnd = { Daily: 780, Weekly: 700, Monthly: 740, Yearly: 700 }[chartType];
    const { decades, halves, minor } = yGrid(frame);
    return [
        gridTrace('grid:minor-v', verticalGrid(minorX, minorLow, minorHigh), 0.5 * widthScale, g.minorGrid !== false, scales, frame),
        gridTrace('grid:major-v', verticalGrid(range(unit, capacity - unit, unit), Y_LOW, Y_HIGH), 2.5 * widthScale, g.dateLines !== false, scales, frame),
        gridTrace('grid:minor-h', horizontalGrid(minor, -500, horizontalEnd), 0.5 * widthScale, g.minorGrid !== false, scales, frame),
        gridTrace('grid:major-h', horizontalGrid(decades, -500, horizontalEnd), 1.5 * widthScale, g.countLines !== false, scales, frame),
        gridTrace('grid:sub-h', horizontalGrid(halves, -500, horizontalEnd), 1 * widthScale, g.countLines !== false, scales, frame)
    ];
}

/**
 * @param {object} frame
 * @param {object} scales
 * @param {object} state
 * @returns {object[]}
 */
export function belowShapes(frame, scales, state) {
    const { hs, capacity, yRange } = frame;
    const style = { stroke: GRID_COLOR, width: 2.5 * hs, clip: 'xy' };
    const marks = [0, capacity].map((x, i) => line(`spine:${i}`, scales.x.toPx(x), scales.y.toPx(Y_LOW), scales.x.toPx(x), scales.y.toPx(Y_HIGH), style));
    if (state.lineVisibility?.grid?.dateLines === false) {
        const [lo, hi] = [10 ** yRange[0], 10 ** yRange[1]];
        const left = frame.xRange[0] + 0.2;
        const right = frame.xRange[1] - 0.2;
        marks.push(line('spine:dynamic-left', scales.x.toPx(left), scales.y.toPx(lo), scales.x.toPx(left), scales.y.toPx(hi), style));
        marks.push(line('spine:dynamic-right', scales.x.toPx(right), scales.y.toPx(lo), scales.x.toPx(right), scales.y.toPx(hi), style));
    }
    return marks;
}

/**
 * @param {object} frame
 * @param {object} scales
 * @param {{distribution: boolean}} context
 * @returns {object[]}
 */
export function upperFurniture(frame, scales, context) {
    const { hs, plotWidth, plotHeight, capacity, spec, fonts, minute, bottomAxisPx } = frame;
    const paperX = scales.paper.x;
    const paperY = scales.paper.y;
    const tickLen = RESIZE.Y_TICK_LENGTH_PX * hs / plotWidth;
    const marks = [];
    const stroke = (width, clip) => ({ stroke: GRID_COLOR, width: width * hs, clip });

    const { decades, halves } = yGrid(frame);
    [...decades.map(v => [v, 2]), ...halves.map(v => [v, 1])].forEach(([v, w], i) => {
        marks.push(line(`tick:left:${i}`, paperX(0), scales.y.toPx(v), paperX(-tickLen), scales.y.toPx(v), stroke(w, 'y')));
    });
    if (minute) {
        RIGHT_TICKS.forEach(([v, w], i) => {
            if (!w) return;
            marks.push(line(`tick:right:${i}`, paperX(1), scales.y.toPx(v), paperX(1 + tickLen), scales.y.toPx(v), stroke(w, 'y')));
        });
    }
    const spineY = paperY(-RESIZE.BOTTOM_SPINE_OFFSET * bottomAxisPx / plotHeight);
    marks.push(line('spine:bottom', scales.x.toPx(0), spineY, scales.x.toPx(capacity), spineY, stroke(2, 'x')));
    const tickTop = paperY(-RESIZE.X_TICK_TOP * bottomAxisPx / plotHeight);
    const tickBottom = paperY(-RESIZE.X_TICK_BOTTOM * bottomAxisPx / plotHeight);
    range(0, capacity, spec.bottomTickStep).forEach(x => {
        marks.push(line(`tick:bottom:${x}`, scales.x.toPx(x), tickTop, scales.x.toPx(x), tickBottom, stroke(2, 'x')));
    });
    const topY = scales.y.toPx(10 ** frame.yDecades[1]);
    marks.push(line('spine:top', paperX(-tickLen), topY, paperX(1), topY, stroke(4, 'y')));
    const topTick = spec.topTick;
    range(0, capacity, spec.topTickStep).forEach(x => {
        let y0;
        if (topTick.plotFraction) y0 = 1 + topTick.plotFraction;
        else if (topTick.generalMultiplier) y0 = 1 + fonts.general * topTick.generalMultiplier / plotHeight;
        else {
            const m = x % 10 === 0 ? topTick.decadeMultipliers.full : topTick.decadeMultipliers.half;
            y0 = 1 + fonts.general * m / plotHeight;
        }
        const mark = line(`tick:top:${x}`, scales.x.toPx(x), paperY(y0), scales.x.toPx(x), paperY(1), stroke(2, 'x'));
        mark.visible = !context.distribution;
        marks.push(mark);
    });
    return marks;
}

function fitXTitle(text, frame) {
    const ratio = frame.layoutPlotWidth / (frame.th * frame.hs);
    if (ratio >= RESIZE.SHORT_X_TITLE_WIDTH_RATIO) return text;
    const short = text.replace(/^SUCCESSIVE /, '');
    return ratio < RESIZE.SHORTEST_X_TITLE_WIDTH_RATIO ? short.replace(/^CALENDAR /, '') : short;
}

function siloForLabelAt(state, x, silos) {
    const silo = silos[siloIdForX(state, x)];
    if (x === silo?.endX) return silos[silo.id + 1] ?? silo;
    return silo;
}

function rowText(state, kind, x, silos) {
    const silo = siloForLabelAt(state, x, silos);
    if (!silo?.startDate) return '';
    const origin = silo.startDate;
    const local = x - silo.startX;
    if (kind === 'date') {
        const date = new Date(origin);
        date.setDate(origin.getDate() + local);
        return `<u>${date.getDate()}-${MONTHS[date.getMonth()]}-${date.getFullYear()}</u>`;
    }
    if (kind === 'month') {
        const base = new Date(origin);
        base.setDate(base.getDate() + 6);
        const date = new Date(base.getFullYear(), base.getMonth() + Math.floor(local / 5), 1);
        return `${MONTHS[date.getMonth()]}<br>${date.getFullYear().toString().slice(-2)}`;
    }
    const date = new Date(origin);
    date.setFullYear(origin.getFullYear() + (kind === 'year' ? local : Math.floor(local / 12)));
    return date.getFullYear().toString();
}

/**
 * @param {object} state
 * @param {Array<object>} silos
 * @param {string} chartType
 * @returns {{values: number[], texts: string[]}}
 */
export function xTicks(state, silos, chartType) {
    if (chartType === 'Weekly') {
        const { positions, ticktext } = getWeeklySiloSlots(state, silos);
        return { values: positions, texts: ticktext };
    }
    const values = [];
    const texts = [];
    silos.forEach((silo, index) => {
        if (!silo) return;
        const interval = SILO_BLOCK_UNITS * silo.unit;
        for (let local = index === 0 ? 0 : interval; local <= silo.widthX; local += interval) {
            const opensNext = local === silo.widthX && silos[index + 1];
            values.push(silo.startX + local);
            texts.push(opensNext ? '0' : String(local));
        }
    });
    return { values, texts };
}

/**
 * Tick labels, titles, rows and the other template text.
 * @param {object} frame
 * @param {object} scales
 * @param {object} state
 * @param {Array<object>} silos
 * @param {{distribution: boolean}} context
 * @returns {{axis: object[], labels: object[]}}
 */
export function textFurniture(frame, scales, state, silos, context) {
    const { fonts, minute, spec, config, plotWidth, plotHeight, shifts, yRange, xRange, th, hs, narrow, chartType } = frame;
    const axis = [];
    const labels = [];
    const font = size => ({ ...LABEL_FONT, size });
    const inLog = l => l >= yRange[0] - 1e-9 && l <= yRange[1] + 1e-9;

    const { decades, halves } = yGrid(frame);
    decades.forEach((v, i) => {
        const l = Math.log10(v);
        if (!inLog(l)) return;
        axis.push({ key: `ylabel:${i}`, type: 'tickLabel', axis: 'y', pos: scales.y.toPxLog(l), text: groupedNumber(v), font: font(fonts.tick), standoff: Y_TICK_STANDOFF });
    });
    if (minute) {
        RIGHT_TICKS.forEach(([v], i) => {
            const l = Math.log10(v);
            if (!inLog(l)) return;
            axis.push({ key: `y2label:${i}`, type: 'tickLabel', axis: 'y2', pos: scales.y.toPxLog(l), text: COUNTING_TIME_LABELS[i], font: font(fonts.general), standoff: Y2_TICK_STANDOFF });
        });
    }
    const ticks = xTicks(state, silos, chartType);
    ticks.values.forEach((x, i) => {
        if (!ticks.texts[i] || x < xRange[0] - 1e-9 || x > xRange[1] + 1e-9) return;
        axis.push({ key: `xlabel:${x}`, type: 'tickLabel', axis: 'x', pos: scales.x.toPx(x), text: ticks.texts[i], font: font(fonts.tick), standoff: fonts.xTickStandoff });
    });

    const yTitleText = context.distribution ? DISTRIBUTION_AXIS_TITLES.y : (minute ? 'COUNT PER MINUTE' : spec.titles.y);
    if (!minute) {
        axis.push({ key: 'title:y', type: 'axisTitle', text: yTitleText, font: font(fonts.yTitle) });
    }

    if (minute) {
        labels.push(annotation(frame, scales, {
            key: 'counting-times', markup: 'COUNTING TIMES', x: 1 + th * frame.plotScale * config.countingTimesXOffsetMultiplier / plotWidth, y: 0.95,
            angle: -90, font: font(fonts.countingTimes),
            visible: plotHeight / th >= RESIZE.COUNTING_TIMES_MIN_HEIGHT_RATIO
        }));
    }

    halves.forEach((v, i) => {
        labels.push(annotation(frame, scales, {
            key: `ylabel:minor:${i}`, markup: groupedNumber(v), x: MINOR_LABEL_X, yLog: Math.log10(v),
            xanchor: 'right', yanchor: 'middle', xshift: MINOR_LABEL_SHIFT, align: 'right', font: font(fonts.general)
        }));
    });

    const topSettings = config.annotations.top_x_title;
    const bottomSettings = config.annotations.bottom_x_title;
    labels.push(annotation(frame, scales, {
        key: 'title:bottom', markup: context.distribution ? DISTRIBUTION_AXIS_TITLES.bottomX : fitXTitle(spec.titles.bottom, frame),
        x: 0.5, y: -(fonts.title * bottomSettings.offsetMultiplier - shifts.bottomTitle) / plotHeight, font: font(fonts.title)
    }));
    if (!narrow) {
        labels.push(annotation(frame, scales, {
            key: 'title:top', markup: context.distribution ? '' : fitXTitle(spec.titles.top, frame),
            x: 0.5, y: 1 + (fonts.title * topSettings.offsetMultiplier - shifts.top) / plotHeight, font: font(fonts.title)
        }));
    }

    const rowY = name => 1 + fonts.general * config.annotations[name].offsetMultiplier / plotHeight;
    const rowFont = name => font(fonts.general * (config.annotations[name].fontScale ?? 1));
    const counter = spec.counterRow;
    const divisor = SILO_COUNTER_DIVISOR[chartType];
    for (let k = 0; k < counter.count; k++) {
        const x = counter.first + k * counter.step;
        const silo = siloForLabelAt(state, x, silos);
        labels.push(annotation(frame, scales, {
            key: `row:counter:${k}`, markup: silo ? String(Math.round((x - silo.startX) / divisor)) : '',
            xData: x, y: rowY(counter.name), font: rowFont(counter.name),
            visible: !context.distribution && !(counter.singleSiloOnly && silos.length > 1)
        }));
    }
    const dateRow = spec.dateRow;
    const datePrefix = config.annotations[dateRow.name] ? dateRow.name : null;
    for (let k = 0; k < dateRow.count; k++) {
        const x = dateRow.first + k * dateRow.step;
        labels.push(annotation(frame, scales, {
            key: `row:date:${k}`, markup: rowText(state, dateRow.kind, x, silos),
            xData: x, y: rowY(datePrefix), font: rowFont(datePrefix),
            visible: !context.distribution
        }));
    }

    if (minute) {
        labels.push(annotation(frame, scales, {
            key: 'title:y', markup: yTitleText,
            x: -(th * hs * config.yAxisTitleXOffsetMultiplier / plotWidth), y: config.yAxisTitlePositionMinute,
            xanchor: 'center', yanchor: 'middle', angle: -90, font: font(fonts.yTitle)
        }));
    }
    return { axis, labels };
}
