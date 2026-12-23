
import { chartState } from '../chartState.js';
import { COLORS } from '../config.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { getActiveSiloId } from '../util/silos.js';

/**
 * @param {Date|string} date
 * @param {number} y
 * @param {string} text
 * @param {Object} [style]
 * @param {number} [siloId]
 * @returns {Object}
 */
export function addTextNote(date, y, text, style = {}, siloId = getActiveSiloId(chartState)) {
    const metadata = {
        id: Date.now(),
        date,
        siloId,
        y,
        text,
        style: {
            color: COLORS.PHASE_LINE,
            fontSize: 12,
            bgcolor: 'rgba(255, 255, 255, 0.8)',
            bordercolor: COLORS.PHASE_LINE,
            ...style
        }
    };
    chartState.TextNotes[metadata.id] = metadata;
    eventBus.emit(EVENTS.NOTE_SAVED, { lineId: metadata.id });
    return metadata;
}
