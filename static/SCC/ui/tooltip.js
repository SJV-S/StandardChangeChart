
import { TIMING_MS } from '../config.js';

let tooltipEnabled = false;

/**
 * @param {string} message
 * @param {number} duration
 */
function showMenuTooltip(message, duration = TIMING_MS.TOOLTIP_DISPLAY) {
    if (!tooltipEnabled) {
        return;
    }

    const hintElement = document.getElementById('menu-hint');
    const hintText = document.getElementById('menu-hint-text');

    if (!hintElement || !hintText) {
        console.warn('Menu tooltip elements not found');
        return;
    }

    hintText.textContent = message;
    hintElement.style.display = 'flex';

    setTimeout(() => {
        hintElement.style.opacity = '1';
    }, TIMING_MS.TOOLTIP_FADE_IN);

    // Fade out and hide after duration
    setTimeout(() => {
        hintElement.style.opacity = '0';
        setTimeout(() => {
            hintElement.style.display = 'none';
        }, TIMING_MS.TOOLTIP_FADE_DURATION);
    }, duration);
}

function showInitialMenuHint() {
    showMenuTooltip('Press spacebar for menu', TIMING_MS.TOOLTIP_DISPLAY);
}

export {
    showInitialMenuHint
};
