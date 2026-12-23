import { EVENTS } from '../eventBus.js';
import { isRange } from '../engine/lines.js';
import { createLineEditor, buildLabelSection } from './lineEditorFactory.js';
import { buildRangeSection } from './rangeSection.js';

const editor = createLineEditor({
    id: 'phase-line-editor-overlay',
    stateKey: 'PhaseLines',
    styleChangedEvent: EVENTS.LINE_PHASE_STYLE_CHANGED,
    getTitle: metadata => (isRange(metadata) ? 'Edit Date Range' : 'Edit Event Marker'),
    buildLead: buildRangeSection('PhaseLines'),
    buildSections: buildLabelSection('PhaseLines')
});

/** @param {number|string} lineId @param {{focusLabel?: boolean}} [options] */
export function showPhaseLineEditor(lineId, options) {
    editor.show(lineId, options);
}
