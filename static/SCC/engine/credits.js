import { COLORS, FONTS, RESIZE } from '../config.js';
import { toPlotlyText } from '../util/format.js';
import { annotation } from './furniture.js';

const CHART_NAME = 'Standard Change™ Chart';
const URL_MARGIN_TOP = 25;
const URL_GAP_ABOVE_PLOT = 12;
const CREDIT_EDGE_GAP = 4;
export const HOVER_TINT = 'rgba(5, 195, 222, 0.1)';

/**
 * @param {object} state
 * @param {object} frame
 * @param {object} scales
 * @param {{creditHover?: boolean}} [view]
 * @returns {object[]}
 */
export function creditMarks(state, frame, scales, view = {}) {
    if (frame.narrow) return [];
    const { config, shifts, fonts, th, hs } = frame;
    const plotHeight = frame.layoutPlotHeight;
    const base = th * hs;
    const centre = frame.plot.left + frame.plot.width / 2;
    const maxWidth = 2 * (Math.min(centre, frame.width - centre) - CREDIT_EDGE_GAP);
    const rows = [config.creditRow0Y, config.creditRow0Y - config.creditRowSpacing];
    return rows.map((rowY, index) => annotation(frame, scales, {
        key: `credit:${index}`, markup: toPlotlyText(state.credits?.[index] || '') || ' ',
        x: 0.5, y: -(base * rowY - shifts.credits) / plotHeight, xanchor: 'center', yanchor: 'middle', maxWidth,
        font: { family: FONTS.PRIMARY, size: fonts.credit, color: state.creditColor || COLORS.CREDIT_TEXT, weight: 'bold' },
        box: view.creditHover ? { bg: HOVER_TINT, pad: 3 } : { bg: 'rgba(0,0,0,0)', pad: 1 }
    }));
}

/**
 * @param {object} state
 * @param {object} frame
 * @param {object} scales
 * @param {{distribution: boolean}} context
 * @param {{urlHover?: boolean}} [view]
 * @returns {object}
 */
export function urlMark(state, frame, scales, context, view = {}) {
    const { margin, hs, fonts, th } = frame;
    const plotHeight = frame.layoutPlotHeight;
    const plotWidth = frame.layoutPlotWidth;
    const position = context.distribution
        ? { y: 1 + URL_GAP_ABOVE_PLOT * hs / plotHeight, yanchor: 'bottom' }
        : { y: 1 + (margin.t - URL_MARGIN_TOP) * hs / plotHeight, yanchor: 'top' };
    return annotation(frame, scales, {
        key: 'url', markup: `<b>${CHART_NAME}</b><br>${toPlotlyText(state.chartUrl || '')}`,
        x: 1, xanchor: 'right', align: 'right', ...position,
        font: { family: FONTS.PRIMARY, size: fonts.credit, color: COLORS.FAN },
        box: view.urlHover ? { bg: HOVER_TINT } : undefined,
        visible: plotWidth / (th * hs) >= RESIZE.URL_MIN_WIDTH_RATIO
    });
}
