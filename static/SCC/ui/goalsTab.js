
import { getLineDefaults } from './lineSettingsModal.js';
import { getUserPreferences, setUserPreference } from '../../Server/init.js';
import { eventBus, EVENTS } from '../eventBus.js';

async function persistAimDefaults() {
    const colorInput = document.getElementById('aim-color');
    const widthInput = document.getElementById('aim-width');
    const dashSelect = document.getElementById('aim-dash');
    const fontColorInput = document.getElementById('aim-font-color');
    const fontSizeInput = document.getElementById('aim-font-size');

    if (!colorInput) return;

    const current = getUserPreferences().lineStyleDefaults || {};
    current['aim'] = {
        color: colorInput.value,
        width: parseFloat(widthInput.value),
        dash: dashSelect.value,
        fontColor: fontColorInput.value,
        fontSize: parseInt(fontSizeInput.value)
    };
    await setUserPreference('lineStyleDefaults', current);
}

function syncControls() {
    const defaults = getLineDefaults('aim');
    const colorInput = document.getElementById('aim-color');
    const widthInput = document.getElementById('aim-width');
    const dashSelect = document.getElementById('aim-dash');
    const fontColorInput = document.getElementById('aim-font-color');
    const fontSizeInput = document.getElementById('aim-font-size');

    if (!colorInput) return;
    colorInput.value = defaults.color;
    widthInput.value = defaults.width;
    dashSelect.value = defaults.dash;
    fontColorInput.value = defaults.fontColor;
    fontSizeInput.value = defaults.fontSize;
}

export function initGoalsTab() {
    eventBus.subscribe(EVENTS.NAV_TAB_SWITCH, ({ tab }) => {
        if (tab === 'goals') syncControls();
    }, true);

    const colorInput = document.getElementById('aim-color');
    if (colorInput) colorInput.addEventListener('input', persistAimDefaults);

    const widthInput = document.getElementById('aim-width');
    if (widthInput) {
        widthInput.addEventListener('change', async (e) => {
            const value = parseFloat(e.target.value) || 2;
            e.target.value = Math.max(0.5, Math.min(8, value));
            e.target.blur();
            await persistAimDefaults();
        });
    }

    const dashSelect = document.getElementById('aim-dash');
    if (dashSelect) {
        dashSelect.addEventListener('change', async (e) => {
            e.target.blur();
            await persistAimDefaults();
        });
    }

    const fontColorInput = document.getElementById('aim-font-color');
    if (fontColorInput) fontColorInput.addEventListener('input', persistAimDefaults);

    const fontSizeInput = document.getElementById('aim-font-size');
    if (fontSizeInput) {
        fontSizeInput.addEventListener('change', async (e) => {
            const value = parseInt(e.target.value) || 12;
            e.target.value = Math.max(6, Math.min(24, value));
            e.target.blur();
            await persistAimDefaults();
        });
    }

    // Initial sync
    syncControls();
}
