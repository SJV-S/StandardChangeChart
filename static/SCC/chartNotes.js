
import { chartState } from './chartState.js';
import { eventBus, EVENTS } from './eventBus.js';

/**
 * @param {string} text
 * @param {string} author
 * @returns {{id: number, text: string, author: string, timestamp: number}}
 */
export function addChartNote(text, author) {
    const entry = {
        id: Date.now(),
        text,
        author,
        timestamp: Math.floor(Date.now() / 1000)
    };
    chartState.notes.push(entry);
    eventBus.emit(EVENTS.CHART_NOTES_CHANGED);
    return entry;
}
