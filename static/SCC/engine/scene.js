import { resolveSilos, isDistributionMode } from '../util/silos.js';
import { buildScales } from './frame.js';
import { gridMarks, belowShapes, upperFurniture, textFurniture } from './furniture.js';
import { seriesMarks, siloBoundaryMark } from './series.js';
import { phaseMarks, aimMarks, celMarks, noteMarks } from './lines.js';
import { fanMarks } from './fan.js';
import { creditMarks, urlMark } from './credits.js';

const FLASH_STROKE = 'rgba(210, 40, 40, 0.55)';
const FLASH_FORECAST_STROKE = 'rgba(235, 140, 20, 0.6)';
const FLASH_LABEL_BG = 'rgba(255, 150, 150, 0.65)';
const FLASH_LABEL_BORDER = 'rgba(200, 40, 40, 0.8)';
const FLASH_BAND = 'rgb(210, 40, 40)';
const SERIES_HALO = 'rgba(210, 40, 40, 0.25)';

const highlighted = (key, prefix, kind) =>
    key === prefix || (kind === 'flash' && key.startsWith(`${prefix}:`));

export function applyHighlights(marks, highlights) {
    if (!highlights?.size) return marks;
    return marks.map(mark => {
        for (const [prefix, kind] of highlights) {
            if (!highlighted(mark.highlightKey ?? mark.key, prefix, kind)) continue;
            if (mark.band) return { ...mark, fill: FLASH_BAND };
            if (mark.type === 'path') return { ...mark, stroke: mark.forecast ? FLASH_FORECAST_STROKE : FLASH_STROKE, width: Math.max(mark.width * 2, 5) };
            if (mark.type === 'annotation') return { ...mark, box: { ...mark.box, bg: FLASH_LABEL_BG, border: FLASH_LABEL_BORDER } };
            if (mark.type === 'trace') return { ...mark, halo: SERIES_HALO };
        }
        return mark;
    });
}

/**
 * @param {object} state
 * @param {object} frame
 * @param {Array<object>} series
 * @param {object} [view]
 * @param {Function} [rateLabel] (state, trend line) => its rate text; without it trend lines have no rate labels
 * @returns {object}
 */
export function buildScene(state, frame, series, view = {}, rateLabel = null) {
    const scales = buildScales(frame);
    const silos = resolveSilos(state);
    const context = { distribution: isDistributionMode(state) };
    const overlays = view.overlays || new Map();
    const overlayMarks = layer => [...overlays].flatMap(([key, marks]) =>
        (typeof marks === 'function' ? marks(frame, scales) : marks).map((m, i) => ({ ...m, key: m.key || `${key}:${i}` })))
        .filter(m => (m.layer || 'upper') === layer);

    const text = textFurniture(frame, scales, state, silos, context);
    const fan = fanMarks(state, frame, scales, { hovered: view.fanHover });
    const phase = phaseMarks(state, frame, scales);
    const aim = aimMarks(state, frame, scales);
    const cel = celMarks(state, frame, scales, rateLabel);
    const boundary = siloBoundaryMark(silos, frame, scales);

    const layers = {
        below: [...phase.bands, ...aim.bands, ...cel.bands, ...belowShapes(frame, scales, state), ...overlayMarks('below')],
        marks: [
            ...gridMarks(frame, scales, state, silos),
            ...(boundary ? [boundary] : []),
            ...(series ? seriesMarks(series, frame, scales) : []),
            ...overlayMarks('marks')
        ],
        axis: text.axis,
        upper: [
            ...upperFurniture(frame, scales, context),
            ...(fan?.shapes || []),
            ...phase.shapes, ...aim.shapes, ...cel.shapes,
            ...overlayMarks('upper')
        ],
        labels: [
            ...text.labels,
            ...(fan?.labels || []),
            ...creditMarks(state, frame, scales, { creditHover: view.creditHover }),
            urlMark(state, frame, scales, context, { urlHover: view.urlHover }),
            ...phase.labels, ...aim.labels, ...cel.labels, ...noteMarks(state, frame, scales),
            ...overlayMarks('labels')
        ]
    };
    const base = Object.fromEntries(Object.entries(layers).map(([name, marks]) => [name, [...marks]]));
    for (const name of Object.keys(layers)) layers[name] = applyHighlights(layers[name], view.highlights);

    return { width: frame.width, height: frame.height, plot: frame.plot, frame, scales, silos, context, base, layers };
}

/**
 * The marks whose look depends on the fan, credit and URL hover flags.
 * @param {object} state
 * @param {object} frame
 * @param {object} scales
 * @param {object} context
 * @param {object} view
 * @returns {object[]}
 */
export function hoverMarks(state, frame, scales, context, view) {
    const fan = fanMarks(state, frame, scales, { hovered: view.fanHover });
    return [
        ...(fan?.shapes || []), ...(fan?.labels || []),
        ...creditMarks(state, frame, scales, { creditHover: view.creditHover }),
        urlMark(state, frame, scales, context, { urlHover: view.urlHover })
    ];
}
