
import { getLineDefaults } from './lineSettingsModal.js';
import { getUserPreferences, setUserPreference } from '../../Server/init.js';
import { eventBus, EVENTS } from '../eventBus.js';

async function persistPhaseDefaults() {
    const colorInput = document.getElementById('phase-color');
    const widthInput = document.getElementById('phase-width');
    const dashSelect = document.getElementById('phase-dash');
    const fontColorInput = document.getElementById('phase-font-color');
    const fontSizeInput = document.getElementById('phase-font-size');

    if (!colorInput) return;

    const current = getUserPreferences().lineStyleDefaults || {};
    current['phase'] = {
        color: colorInput.value,
        width: parseFloat(widthInput.value),
        dash: dashSelect.value,
        fontColor: fontColorInput.value,
        fontSize: parseInt(fontSizeInput.value)
    };
    await setUserPreference('lineStyleDefaults', current);
}

function syncControls() {
    const defaults = getLineDefaults('phase');
    const colorInput = document.getElementById('phase-color');
    const widthInput = document.getElementById('phase-width');
    const dashSelect = document.getElementById('phase-dash');
    const fontColorInput = document.getElementById('phase-font-color');
    const fontSizeInput = document.getElementById('phase-font-size');

    if (!colorInput) return;
    colorInput.value = defaults.color;
    widthInput.value = defaults.width;
    dashSelect.value = defaults.dash;
    fontColorInput.value = defaults.fontColor;
    fontSizeInput.value = defaults.fontSize;
}

export function initEventsTab() {
    eventBus.subscribe(EVENTS.NAV_TAB_SWITCH, ({ tab }) => {
        if (tab === 'events') syncControls();
    }, true);

    const colorInput = document.getElementById('phase-color');
    if (colorInput) colorInput.addEventListener('input', persistPhaseDefaults);

    const widthInput = document.getElementById('phase-width');
    if (widthInput) {
        widthInput.addEventListener('change', async (e) => {
            const value = parseFloat(e.target.value) || 2;
            e.target.value = Math.max(0.5, Math.min(8, value));
            e.target.blur();
            await persistPhaseDefaults();
        });
    }

    const dashSelect = document.getElementById('phase-dash');
    if (dashSelect) {
        dashSelect.addEventListener('change', async (e) => {
            e.target.blur();
            await persistPhaseDefaults();
        });
    }

    const fontColorInput = document.getElementById('phase-font-color');
    if (fontColorInput) fontColorInput.addEventListener('input', persistPhaseDefaults);

    const fontSizeInput = document.getElementById('phase-font-size');
    if (fontSizeInput) {
        fontSizeInput.addEventListener('change', async (e) => {
            const value = parseInt(e.target.value) || 12;
            e.target.value = Math.max(6, Math.min(24, value));
            e.target.blur();
            await persistPhaseDefaults();
        });
    }

    // Initial sync
    syncControls();
}
