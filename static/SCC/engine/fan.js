import { COLORS, celerationPeriodLabel, defaultYDecades, yAxisRange } from '../config.js';
import { annotation } from './furniture.js';
import { angleOf } from './frame.js';
import { isDistributionMode } from '../util/silos.js';

const CEL_VALUES = [16, 4, 2, 1.4, 1, 1 / 1.4, 1 / 2, 1 / 4, 1 / 16];
const LABELS = ['×16', '×4', '×2', '×1.4', '×1', '÷1.4', '÷2', '÷4', '÷16'];
const HIT_PAD = 0.03;
const HEADER_TEXT_PAD = 0.05;
const PERIOD_TEXT_PAD = 0.04;
export const FAN_HIGHLIGHT = COLORS.FAN_HIGHLIGHT;

/**
 * @param {object} state
 * @param {object} frame
 * @returns {boolean}
 */
export function fanShown(state, frame) {
    return !frame.narrow && !!state.fanVisible && frame.fanFits && !isDistributionMode(state);
}

/**
 * The fan's marks in paper coordinates of the frame; present (hidden) even when the fan is off, as today.
 * @param {object} state
 * @param {object} frame
 * @param {object} scales
 * @param {{hovered?: boolean}} [view]
 * @returns {{shapes: object[], labels: object[]}|null}
 */
export function fanMarks(state, frame, scales, view = {}) {
    if (frame.narrow) return null;
    const { config, minute, hs, th, xRange, yRange, textPlot, celerationPeriod: period, zoom } = frame;
    const plotWidth = frame.layoutPlotWidth;
    const plotHeight = frame.layoutPlotHeight;
    const xMin = xRange[0];
    const xMax = xMin + frame.chartWindow + 2 * 0.2;
    const [yMinLog, yMaxLog] = yRange;
    const base = th * hs;
    const pxPerUnit = plotWidth / (xMax - xMin);
    const offsetPx = base * (minute ? config.fanXOffsetMultiplierMinute : config.fanXOffsetMultiplier);
    const xMid = minute ? xMin - offsetPx / pxPerUnit : xMax + offsetPx / pxPerUnit;
    const [defMin, defMax] = yAxisRange(defaultYDecades(minute));
    const anchor = (Math.log10(minute ? config.fanYPositionMinute : config.fanYPosition) - defMin) / (defMax - defMin);
    const yMid = 10 ** (yMinLog + anchor * (yMaxLog - yMinLog));
    const length = textPlot * hs * config.fanLineLengthMultiplier * (xMax - xMin) / plotWidth;
    const toPaper = (x, y) => ({ x: (x - xMin) / (xMax - xMin), y: (Math.log10(y) - yMinLog) / (yMaxLog - yMinLog) });
    const offset = state.fanOffset || { x: 0, y: 0 };
    const ox = (offset.x || 0) * hs / plotWidth;
    const oy = (offset.y || 0) * hs / plotHeight;
    const visible = fanShown(state, frame);
    const px = (p) => ({ x: scales.paper.x(p.x + ox), y: scales.paper.y(p.y + oy) });

    const shapes = [];
    const labels = [];
    const labelSize = base * config.fanLabelSizeMultiplier;
    const headerSize = base * config.fanHeaderSizeMultiplier;
    CEL_VALUES.forEach((cel, i) => {
        const angle = angleOf(frame, cel, period);
        const dx = length * Math.cos(angle);
        const p0 = toPaper(xMid, yMid);
        const p1 = toPaper(xMid + dx, yMid * 10 ** (Math.log10(cel) * dx / period));
        const visual = Math.atan2((p1.y - p0.y) * plotHeight, (p1.x - p0.x) * plotWidth) * 180 / Math.PI;
        const a = px(p0);
        const b = px(p1);
        shapes.push({ key: `fan:line:${i}`, type: 'path', d: `M${a.x},${a.y}L${b.x},${b.y}`, stroke: COLORS.FAN, width: 1.25 * hs, clip: null, visible, group: 'fan' });
        const textDx = dx * (1.1 + 0.05 * LABELS[i].length);
        const t = toPaper(xMid + textDx, yMid * 10 ** (Math.log10(cel) * textDx / period));
        labels.push(annotation(frame, scales, {
            key: `fan:label:${i}`, markup: `<b>${LABELS[i]}</b>`, x: t.x + ox, y: t.y + oy, arrow: true, angle: -visual,
            font: { size: labelSize, color: COLORS.FAN, weight: 'bold' }, visible
        }));
        labels[labels.length - 1].group = 'fan';
    });
    const textOffset = 15 ** (1 / zoom);
    const header = toPaper(xMid + length / 2, yMid * textOffset);
    const periodText = toPaper(xMid + length / 2, yMid / textOffset);
    labels.push(annotation(frame, scales, {
        key: 'fan:header', markup: '<b>Standard<br>change</b>', x: header.x + ox, y: header.y + oy,
        xanchor: 'center', yanchor: 'bottom', font: { size: headerSize, color: COLORS.FAN }, visible
    }));
    labels.push(annotation(frame, scales, {
        key: 'fan:period', markup: `<b>${celerationPeriodLabel(frame.chartType, zoom)}</b>`, x: periodText.x + ox, y: periodText.y + oy,
        xanchor: 'center', yanchor: 'top', font: { size: headerSize, color: COLORS.FAN }, visible
    }));
    labels.slice(-2).forEach(l => { l.group = 'fan'; });
    const start = toPaper(xMid, yMid);
    const end = toPaper(xMid + length * 1.3, yMid);
    const r0 = px({ x: start.x - HIT_PAD, y: periodText.y - HIT_PAD - PERIOD_TEXT_PAD });
    const r1 = px({ x: end.x + HIT_PAD, y: header.y + HIT_PAD + HEADER_TEXT_PAD });
    shapes.push({
        key: 'fan:hitarea', type: 'path', clip: null, visible, group: 'fan',
        d: `M${r0.x},${r0.y}H${r1.x}V${r1.y}H${r0.x}Z`,
        stroke: null, width: 0, fill: view.hovered ? FAN_HIGHLIGHT : 'rgba(0,0,0,0)'
    });
    return { shapes, labels };
}
