
import { getCelLineSettings, persistCelSetting } from './celSettingsModal.js';
import { chartState } from '../chartState.js';
import { WINDOW_UNITS } from '../config.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { formatDateInputValue, formatDateISO, parseLocalDate } from '../util/dates.js';
import { escapeHtml } from '../util/dom.js';
import { createToast } from './toaster.js';
import { BOUNCE_ENVELOPES, BAND_SHAPES, MAX_BANDS, POWER_LAW_FITS } from '../util/fit_lines.js';

const BAND_CHOICES = [[25, 75], [10, 90], [5, 95], [1, 99], [0, 100]];
const PERCENTILE_LIMITS = { lower: [0, 49], upper: [51, 100] };

/** @param {string} text @param {'lower'|'upper'} edge @param {number} fallback @returns {number} */
export function readPercentile(text, edge, fallback) {
    const value = parseInt(text);
    const [min, max] = PERCENTILE_LIMITS[edge];
    return isNaN(value) ? fallback : Math.min(Math.max(value, min), max);
}

/** @param {string} text @returns {number} */
export const readForecast = text => Math.max(0, parseInt(text) || 0);

/** @param {HTMLInputElement} input @returns {string|null|undefined} an ISO date, null when empty, undefined when unreadable */
export function readOrigin(input) {
    const text = input.value.trim();
    if (!text) return null;
    const parsed = parseLocalDate(text);
    if (!isNaN(parsed.getTime())) return formatDateISO(parsed);
    createToast({ message: `Can't read "${text}" as a date.`, type: 'refusal', anchor: input });
    return undefined;
}

/** @param {string|null|undefined} origin @returns {string} */
export const originText = origin => (origin ? formatDateInputValue(parseLocalDate(origin)) : '');

/** @returns {string} */
export function forecastUnit() {
    const wu = WINDOW_UNITS[chartState.chartType];
    return wu ? wu.name.toLowerCase() + 's' : 'days';
}

/** @param {Array<[number, number]>} bands @returns {[number, number]|undefined} */
export function nextBand(bands) {
    if (bands.length >= MAX_BANDS) return undefined;
    const taken = bands.map(pair => pair.join('-'));
    return BAND_CHOICES.find(pair => !taken.includes(pair.join('-')));
}

/** @param {[number, number]} band @param {number} index @returns {HTMLDivElement} */
export function bandRow([lower, upper], index) {
    const row = document.createElement('div');
    row.className = 'grid grid-cols-[1fr_auto_1fr_1.5rem] gap-2 items-center';
    row.dataset.band = String(index);
    row.innerHTML = `
        <div class="field-unit"><input type="number" data-edge="lower" aria-label="Lower percentile" min="0" max="49" step="1" class="field" value="${escapeHtml(lower)}"><span class="field-unit-label">%</span></div>
        <span class="text-xs text-gray-500">to</span>
        <div class="field-unit"><input type="number" data-edge="upper" aria-label="Upper percentile" min="51" max="100" step="1" class="field" value="${escapeHtml(upper)}"><span class="field-unit-label">%</span></div>
        <button type="button" data-remove-band class="text-gray-400 hover:text-red-600" title="Remove band" aria-label="Remove band">✕</button>`;
    return row;
}

function updateOriginRowVisibility() {
    const trendMethod = document.getElementById('cel-trend-method');
    const isPowerLaw = trendMethod?.value === 'Power law';
    for (const id of ['cel-power-law-origin-row', 'cel-power-law-fit-row']) {
        const row = document.getElementById(id);
        if (row) row.style.display = isPowerLaw ? '' : 'none';
    }
}

/** @param {Array<[number, number]>} extraBands */
function renderExtraBands(extraBands) {
    const list = document.getElementById('cel-extra-bands');
    if (!list) return;
    list.replaceChildren(...extraBands.map(bandRow));
    const addButton = document.getElementById('cel-add-band');
    if (addButton) addButton.style.display = extraBands.length + 1 >= MAX_BANDS ? 'none' : '';
}

/** @returns {Array<[number, number]>} */
function readExtraBands() {
    const { extraBands } = getCelLineSettings();
    const read = (row, edge, fallback) => readPercentile(row.querySelector(`[data-edge="${edge}"]`).value, edge, fallback);
    return [...document.querySelectorAll('#cel-extra-bands [data-band]')]
        .map((row, i) => [read(row, 'lower', extraBands[i][0]), read(row, 'upper', extraBands[i][1])]);
}

/** @param {Array<[number, number]>} extraBands */
async function saveExtraBands(extraBands) {
    await persistCelSetting('extraBands', extraBands);
    renderExtraBands(extraBands);
}

function updateBouncePercentileRowVisibility() {
    const bounceEnvelope = document.getElementById('cel-bounce-envelope');
    const percentileRow = document.getElementById('cel-bounce-percentile-row');
    if (!bounceEnvelope || !percentileRow) return;
    percentileRow.style.display = bounceEnvelope.value === BOUNCE_ENVELOPES.PERCENTILE_5_95 ? '' : 'none';
}

function syncOriginInput() {
    const originInput = document.getElementById('cel-power-law-origin');
    if (!originInput) return;
    originInput.value = originText(chartState.fitDefaults?.['Power law']?.origin);
}

function syncForecastUnit() {
    const unit = document.getElementById('cel-forecast-unit');
    if (unit) unit.textContent = forecastUnit();
}

function syncLabelFormat() {
    const labelFormat = document.getElementById('cel-label-format');
    if (labelFormat) labelFormat.value = getCelLineSettings().labelFormat;
}

function syncFromChart() {
    syncForecastUnit();
    if (document.activeElement?.id !== 'cel-power-law-origin') syncOriginInput();
}

/** @param {string|null} origin */
function saveOrigin(origin) {
    if (origin === (chartState.fitDefaults?.['Power law']?.origin ?? null)) return;
    chartState.fitDefaults ??= {};
    if (origin) chartState.fitDefaults['Power law'] = { origin };
    else delete chartState.fitDefaults['Power law'];
    eventBus.emit(EVENTS.LINE_CEL_SETTINGS_CHANGED);
}

function syncControls() {
    const settings = getCelLineSettings();

    const trendMethod = document.getElementById('cel-trend-method');
    const levelMethod = document.getElementById('cel-level-method');
    const bounceEnvelope = document.getElementById('cel-bounce-envelope');
    const bouncePercentileLower = document.getElementById('cel-bounce-percentile-lower');
    const bouncePercentileUpper = document.getElementById('cel-bounce-percentile-upper');
    const forecastInput = document.getElementById('cel-forecast');

    if (trendMethod) trendMethod.value = settings.trendFitMethod;
    if (levelMethod) levelMethod.value = settings.levelFitMethod;
    if (bounceEnvelope) bounceEnvelope.value = settings.bounceEnvelope;
    if (bouncePercentileLower) bouncePercentileLower.value = settings.bouncePercentileLower;
    if (bouncePercentileUpper) bouncePercentileUpper.value = settings.bouncePercentileUpper;
    if (forecastInput) forecastInput.value = settings.forecast;
    const powerLawFit = document.getElementById('cel-power-law-fit');
    if (powerLawFit) powerLawFit.value = settings.powerLawFit;
    const bandShape = document.getElementById('cel-band-shape');
    if (bandShape) bandShape.value = settings.bandShape;
    const bandShading = document.getElementById('cel-band-shading');
    if (bandShading) bandShading.value = settings.bandShading;
    renderExtraBands(settings.extraBands);

    syncLabelFormat();
    syncForecastUnit();
    syncOriginInput();
    updateOriginRowVisibility();
    updateBouncePercentileRowVisibility();
}

export function initTrendTab() {
    // Sync controls whenever the trend tab is opened
    eventBus.subscribe(EVENTS.NAV_TAB_SWITCH, ({ tab }) => {
        if (tab === 'trend') syncControls();
    }, true);
    for (const event of [EVENTS.STORAGE_CHART_LOADED, EVENTS.UNDO_PERFORMED, EVENTS.REDO_PERFORMED, EVENTS.CHART_TYPE_CHANGED]) {
        eventBus.subscribe(event, syncFromChart);
    }
    eventBus.subscribe(EVENTS.LINE_CEL_SETTINGS_CHANGED, syncLabelFormat);

    const trendMethod = document.getElementById('cel-trend-method');
    if (trendMethod) {
        trendMethod.addEventListener('change', async (e) => {
            await persistCelSetting('trendFitMethod', e.target.value);
            e.target.blur();
            updateOriginRowVisibility();
        });
    }

    const levelMethod = document.getElementById('cel-level-method');
    if (levelMethod) {
        levelMethod.addEventListener('change', async (e) => {
            await persistCelSetting('levelFitMethod', e.target.value);
            e.target.blur();
        });
    }

    const bounceEnvelope = document.getElementById('cel-bounce-envelope');
    if (bounceEnvelope) {
        bounceEnvelope.addEventListener('change', async (e) => {
            await persistCelSetting('bounceEnvelope', e.target.value);
            e.target.blur();
            updateBouncePercentileRowVisibility();
        });
    }

    const bouncePercentileLower = document.getElementById('cel-bounce-percentile-lower');
    const bouncePercentileUpper = document.getElementById('cel-bounce-percentile-upper');
    if (bouncePercentileLower && bouncePercentileUpper) {
        const handlePercentileChange = async (e) => {
            const settings = getCelLineSettings();
            const lower = readPercentile(bouncePercentileLower.value, 'lower', settings.bouncePercentileLower);
            const upper = readPercentile(bouncePercentileUpper.value, 'upper', settings.bouncePercentileUpper);
            bouncePercentileLower.value = lower;
            bouncePercentileUpper.value = upper;
            await persistCelSetting('bouncePercentileLower', lower);
            await persistCelSetting('bouncePercentileUpper', upper);
            e.target.blur();
        };
        bouncePercentileLower.addEventListener('change', handlePercentileChange);
        bouncePercentileUpper.addEventListener('change', handlePercentileChange);
    }

    const choice = (id, key, allowed) => document.getElementById(id)?.addEventListener('change', async (e) => {
        if (!allowed.includes(e.target.value)) return;
        await persistCelSetting(key, e.target.value);
        e.target.blur();
    });
    choice('cel-power-law-fit', 'powerLawFit', POWER_LAW_FITS);
    choice('cel-band-shape', 'bandShape', Object.values(BAND_SHAPES));
    choice('cel-band-shading', 'bandShading', ['lines', 'shaded']);

    const extraBandList = document.getElementById('cel-extra-bands');
    extraBandList?.addEventListener('change', (e) => {
        const extraBands = readExtraBands();
        const index = Number(e.target.closest('[data-band]').dataset.band);
        e.target.value = extraBands[index][e.target.dataset.edge === 'lower' ? 0 : 1];
        persistCelSetting('extraBands', extraBands);
    });
    extraBandList?.addEventListener('click', (e) => {
        const remove = e.target.closest('[data-remove-band]');
        if (!remove) return;
        const index = Number(remove.closest('[data-band]').dataset.band);
        saveExtraBands(readExtraBands().filter((_, i) => i !== index));
    });
    document.getElementById('cel-add-band')?.addEventListener('click', () => {
        const settings = getCelLineSettings();
        const next = nextBand([[settings.bouncePercentileLower, settings.bouncePercentileUpper], ...settings.extraBands]);
        if (next) saveExtraBands([...settings.extraBands, next]);
    });

    const forecastInput = document.getElementById('cel-forecast');
    if (forecastInput) {
        forecastInput.addEventListener('change', async (e) => {
            const value = readForecast(e.target.value);
            e.target.value = value;
            await persistCelSetting('forecast', value);
            e.target.blur();
        });
    }

    const labelFormat = document.getElementById('cel-label-format');
    if (labelFormat) {
        labelFormat.addEventListener('change', async (e) => {
            await persistCelSetting('labelFormat', e.target.value);
            e.target.blur();
            eventBus.emit(EVENTS.LINE_CEL_SETTINGS_CHANGED, { save: false });
        });
    }

    const originInput = document.getElementById('cel-power-law-origin');
    if (originInput) {
        originInput.addEventListener('change', (e) => {
            const origin = readOrigin(e.target);
            if (origin !== undefined) saveOrigin(origin);
            syncOriginInput();
            e.target.blur();
        });
        originInput.addEventListener('blur', syncOriginInput);
    }

    // Initial sync
    syncControls();
}
