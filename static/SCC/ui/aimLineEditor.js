import { EVENTS } from '../eventBus.js';
import { isRange } from '../engine/lines.js';
import { createLineEditor, buildLabelSection } from './lineEditorFactory.js';
import { buildRangeSection } from './rangeSection.js';

const editor = createLineEditor({
    id: 'aim-line-editor-overlay',
    stateKey: 'AimLines',
    styleChangedEvent: EVENTS.LINE_AIM_STYLE_CHANGED,
    getTitle: metadata => (isRange(metadata) ? 'Edit Range Goal' : 'Edit Count Marker'),
    buildLead: buildRangeSection('AimLines'),
    buildSections: buildLabelSection('AimLines')
});

/** @param {number|string} lineId @param {{focusLabel?: boolean}} [options] */
export function showAimLineEditor(lineId, options) {
    editor.show(lineId, options);
}
