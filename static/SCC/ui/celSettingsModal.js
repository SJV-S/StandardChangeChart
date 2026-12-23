
import { getUserPreferences, setUserPreference } from '../../Server/init.js';
import { BAND_SHAPES, MAX_BANDS, POWER_LAW_FITS } from '../util/fit_lines.js';

const CEL_DEFAULTS = {
    trendFitMethod: 'Theil-Sen',
    levelFitMethod: 'Median',
    bounceEnvelope: 'Percentile',
    bouncePercentileLower: 5,
    bouncePercentileUpper: 95,
    forecast: 0,
    labelFormat: 'celeration',
    extraBands: [],
    bandShape: BAND_SHAPES.FIXED,
    bandShading: 'lines',
    powerLawFit: 'Theil-Sen'
};

/** @param {*} pair @returns {boolean} */
export function isBandPair(pair) {
    return Array.isArray(pair) && pair.length === 2 && pair.every(Number.isInteger) && pair[0] >= 0 && pair[1] <= 100 && pair[0] < pair[1];
}

export function getCelLineSettings() {
    const stored = getUserPreferences().celLineSettings || {};
    const storedBounce = stored.bounceEnvelope === '5-95 percentile' ? 'Percentile' : stored.bounceEnvelope;
    const bounceEnvelope = (storedBounce && storedBounce !== 'None')
        ? storedBounce
        : CEL_DEFAULTS.bounceEnvelope;
    return {
        trendFitMethod: stored.trendFitMethod ?? stored.fitMethod ?? CEL_DEFAULTS.trendFitMethod,
        levelFitMethod: stored.levelFitMethod ?? CEL_DEFAULTS.levelFitMethod,
        bounceEnvelope,
        bouncePercentileLower: stored.bouncePercentileLower ?? CEL_DEFAULTS.bouncePercentileLower,
        bouncePercentileUpper: stored.bouncePercentileUpper ?? CEL_DEFAULTS.bouncePercentileUpper,
        forecast: stored.forecast ?? CEL_DEFAULTS.forecast,
        labelFormat: stored.labelFormat ?? CEL_DEFAULTS.labelFormat,
        extraBands: Array.isArray(stored.extraBands) ? stored.extraBands.filter(isBandPair).slice(0, MAX_BANDS - 1) : CEL_DEFAULTS.extraBands,
        bandShape: Object.values(BAND_SHAPES).includes(stored.bandShape) ? stored.bandShape : CEL_DEFAULTS.bandShape,
        bandShading: stored.bandShading === 'shaded' ? 'shaded' : CEL_DEFAULTS.bandShading,
        powerLawFit: POWER_LAW_FITS.includes(stored.powerLawFit) ? stored.powerLawFit : CEL_DEFAULTS.powerLawFit
    };
}

export async function persistCelSetting(key, value) {
    const current = getUserPreferences().celLineSettings || {};
    current[key] = value;
    await setUserPreference('celLineSettings', current);
}
