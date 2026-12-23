import { getUserPreferences, setUserPreference } from '../../Server/init.js';

const ADVANCED_TOGGLE_IDS = {
    series: 'series-advanced-details',
    aim: 'aim-advanced-details',
    phase: 'phase-advanced-details',
    cel: 'cel-advanced-details',
    grid: 'grid-advanced-details'
};

export function restoreAdvancedToggles() {
    const saved = getUserPreferences().advancedTogglesOpen;
    for (const [key, id] of Object.entries(ADVANCED_TOGGLE_IDS)) {
        const details = document.getElementById(id);
        if (!details) continue;
        details.open = saved[key] ?? false;
        details.addEventListener('toggle', () => {
            setUserPreference('advancedTogglesOpen', {
                ...getUserPreferences().advancedTogglesOpen,
                [key]: details.open
            });
        });
    }
}
