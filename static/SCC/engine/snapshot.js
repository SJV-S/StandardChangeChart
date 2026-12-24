import { THUMBNAIL_DEFAULT_HEIGHT } from '../config.js';
import { ChartEngine } from './chartEngine.js';

function offscreenHost() {
    const holder = document.createElement('div');
    holder.style.cssText = 'position:absolute;left:-20000px;top:0;';
    const host = document.createElement('div');
    host.style.position = 'relative';
    const legend = document.createElement('div');
    legend.id = 'custom-legend';
    legend.style.display = 'none';
    host.appendChild(legend);
    holder.appendChild(host);
    document.body.appendChild(holder);
    return { holder, host, legend };
}

/**
 * @param {string} markup
 * @param {{left: number, top: number, width: number, height: number}} plot
 * @returns {string}
 */
function cropToPlot(markup, { left, top, width, height }) {
    const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
    svg.setAttribute('viewBox', `${left} ${top} ${width} ${height}`);
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    return new XMLSerializer().serializeToString(svg);
}

/** @param {string} markup @param {{width: number, height: number}} frame @returns {string} that scales to any size */
function scalable(markup, { width, height }) {
    const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    return new XMLSerializer().serializeToString(svg);
}

/**
 * SVG of a chart, drawn at the chart's saved height: its plot area, or with `whole` all of it, credit lines included.
 * @param {object} state from chartFromRecord
 * @param {{whole?: boolean, toLatest?: boolean}} [options] `toLatest` also shows data later than the chart's window
 * @returns {string}
 */
export function renderChartSvg(state, { whole = false, toLatest = false } = {}) {
    const { holder, host, legend } = offscreenHost();
    const engine = new ChartEngine({ state, host, legend });
    try {
        engine.renderAt(state.containerHeight || THUMBNAIL_DEFAULT_HEIGHT);
        if (toLatest) engine.widenToLatest();
        return whole ? scalable(engine.exportSvg(), engine.frame) : cropToPlot(engine.exportSvg(), engine.frame.plot);
    } finally {
        engine.destroy();
        holder.remove();
    }
}
