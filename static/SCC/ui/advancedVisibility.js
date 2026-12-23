/** @param {boolean|null} [overrideShow] */
import { getUserPreferences } from '../../Server/init.js';

export function applyAdvancedVisibility(overrideShow = null) {
    const show = overrideShow ?? (getUserPreferences().advancedSettingsOn ?? false);
    document.querySelectorAll('.advanced-section').forEach(el => {
        el.style.display = show ? '' : 'none';
    });
    document.querySelectorAll('.cel-basic-cat').forEach(el => {
        el.style.display = show ? 'none' : '';
    });
    document.body.classList.toggle('advanced-mode', show);
}
