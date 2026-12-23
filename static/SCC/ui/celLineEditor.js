
import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { TREND_LABEL_POSITIONS, TREND_LABEL_DEFAULT_POSITION } from '../config.js';
import { createLineEditor, buildBounceSection } from './lineEditorFactory.js';
import { bandRow, forecastUnit, nextBand, originText, readForecast, readOrigin, readPercentile } from './trendTab.js';
import { buildCelHoverLabel, fitOptionsOf } from '../lines/lineLabels.js';
import { BOUNCE_ENVELOPES, FIT_METHODS, isLevelFit } from '../util/fit_lines.js';
import { mayEditOpenChart } from '../util/chartAccess.js';

function buildLabelPositionSection({ getActiveStyle }) {
    const row = document.createElement('div');
    row.className = 'mb-4';
    const label = document.createElement('label');
    label.className = 'block text-sm text-gray-500 mb-1';
    label.textContent = 'Rate label';
    const select = document.createElement('select');
    select.className = 'select w-full';
    for (const [value, text] of Object.entries(TREND_LABEL_POSITIONS)) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = text;
        select.appendChild(option);
    }
    select.addEventListener('change', (e) => {
        const style = getActiveStyle();
        if (style) style.labelPosition = e.target.value;
        e.target.blur();
    });
    row.appendChild(label);
    row.appendChild(select);
    return {
        elements: [row],
        onShow(metadata, style) {
            select.value = style.labelPosition ?? TREND_LABEL_DEFAULT_POSITION;
        }
    };
}

/**
 * @param {string} id a control of the Trend tab
 * @returns {{row: HTMLElement, control: HTMLInputElement|HTMLSelectElement}}
 */
function rowLike(id) {
    const row = document.getElementById(id).closest('div:not(.field-unit)').cloneNode(true);
    const control = row.querySelector('select, input');
    const label = row.querySelector('label');
    row.style.display = '';
    row.className = 'mb-3';
    for (const element of [row, ...row.querySelectorAll('[id]')]) element.removeAttribute('id');
    control.id = `line-${id}`;
    label.htmlFor = control.id;
    label.className = 'block text-sm text-gray-500 mb-1';
    return { row, control };
}

function buildFitSection({ getActiveLineId, getOpened, refresh }) {
    const activeLine = () => chartState.CelLines[getActiveLineId()];
    const change = changes => {
        if (!activeLine()) return;
        eventBus.emit(EVENTS.LINE_CEL_EDIT_REQUESTED, { lineId: getActiveLineId(), changes, opened: getOpened() });
        refresh();
    };
    const row = (id, name, read = control => control.value) => {
        const built = rowLike(id);
        built.control.addEventListener('change', () => {
            const value = read(built.control);
            if (value === undefined) refresh();
            else change({ [name]: value });
            built.control.blur();
        });
        return built;
    };

    const section = dividerClass => {
        const element = document.createElement('div');
        const divider = document.createElement('div');
        divider.className = `border-t border-gray-200 my-4 ${dividerClass}`;
        element.append(divider);
        return element;
    };
    const fitRows = section('');
    const bandRows = section('md:hidden');
    const trendMethod = row('cel-trend-method', 'fitMethod');
    const levelMethod = row('cel-level-method', 'fitMethod');
    const powerLawFit = row('cel-power-law-fit', 'powerLawFit');
    const origin = row('cel-power-law-origin', 'powerLawOrigin', readOrigin);
    const forecast = row('cel-forecast', 'forecast', control => readForecast(control.value));
    const envelope = row('cel-bounce-envelope', 'bounceEnvelope');
    const bandShape = row('cel-band-shape', 'bandShape');
    const bandShading = row('cel-band-shading', 'bandShading');
    envelope.control.prepend(new Option(BOUNCE_ENVELOPES.NONE, BOUNCE_ENVELOPES.NONE));

    const bandsRow = document.createElement('div');
    bandsRow.className = 'mb-3';
    const bandsLabel = document.createElement('div');
    bandsLabel.className = 'block text-sm text-gray-500 mb-1';
    bandsLabel.textContent = 'Bands';
    const bandList = document.createElement('div');
    bandList.className = 'space-y-2';
    const addBand = document.createElement('button');
    addBand.type = 'button';
    addBand.className = 'text-xs text-brand hover:underline mt-2';
    addBand.textContent = '+ Add band';
    bandsRow.append(bandsLabel, bandList, addBand);

    const bandPairs = () => {
        const { bouncePercentileLower, bouncePercentileUpper, extraBands } = fitOptionsOf(activeLine());
        return [[bouncePercentileLower, bouncePercentileUpper], ...extraBands];
    };
    const changeBands = ([[bouncePercentileLower, bouncePercentileUpper], ...extraBands]) => change({ bouncePercentileLower, bouncePercentileUpper, extraBands });
    bandList.addEventListener('change', ({ target }) => {
        if (!activeLine()) return;
        const bands = bandPairs();
        const band = bands[Number(target.closest('[data-band]').dataset.band)];
        const side = target.dataset.edge === 'lower' ? 0 : 1;
        band[side] = readPercentile(target.value, target.dataset.edge, band[side]);
        changeBands(bands);
    });
    bandList.addEventListener('click', ({ target }) => {
        const remove = target.closest('[data-remove-band]');
        if (!remove) return;
        const index = Number(remove.closest('[data-band]').dataset.band);
        changeBands(bandPairs().filter((_, i) => i !== index));
    });
    addBand.addEventListener('click', () => {
        const bands = bandPairs();
        const next = nextBand(bands);
        if (next) changeBands([...bands, next]);
    });

    fitRows.append(...[trendMethod, levelMethod, powerLawFit, origin, forecast].map(built => built.row));
    bandRows.append(envelope.row, bandsRow, bandShape.row, bandShading.row);

    return {
        elements: [fitRows],
        aside: [bandRows],
        onShow(metadata) {
            const options = fitOptionsOf(metadata);
            const isLevel = isLevelFit(options.fitMethod);
            const isPowerLaw = options.fitMethod === FIT_METHODS.POWER_LAW;
            const hasBands = options.bounceEnvelope === BOUNCE_ENVELOPES.PERCENTILE_5_95;
            fitRows.hidden = bandRows.hidden = !isAdvancedOn();
            trendMethod.row.hidden = isLevel;
            levelMethod.row.hidden = !isLevel;
            powerLawFit.row.hidden = origin.row.hidden = !isPowerLaw;
            bandsRow.hidden = bandShading.row.hidden = !hasBands;
            bandShape.row.hidden = !hasBands || isLevel;

            for (const method of [trendMethod, levelMethod]) method.control.value = options.fitMethod;
            powerLawFit.control.value = options.powerLawFit;
            origin.control.value = originText(options.powerLawOrigin);
            forecast.control.value = options.forecast;
            forecast.row.querySelector('.field-unit-label').textContent = forecastUnit();
            envelope.control.value = options.bounceEnvelope;
            bandShape.control.value = options.bandShape;
            bandShading.control.value = options.bandShading;
            const bands = [[options.bouncePercentileLower, options.bouncePercentileUpper], ...options.extraBands];
            bandList.replaceChildren(...bands.map(bandRow));
            if (bands.length === 1) bandList.querySelector('[data-remove-band]').remove();
            addBand.hidden = !nextBand(bands);
        }
    };
}

const isAdvancedOn = () => document.body.classList.contains('advanced-mode');

const buildBounce = buildBounceSection();

const editor = createLineEditor({
    id: 'cel-line-editor-overlay',
    stateKey: 'CelLines',
    styleChangedEvent: EVENTS.LINE_CEL_STYLE_CHANGED,
    getTitle: (metadata) => `Edit: ${buildCelHoverLabel(chartState, metadata).split('<br>')[0]}`,
    sideBySide: isAdvancedOn,
    buildSections: (context) => {
        const [labelPosition, fit, bounce] = [buildLabelPositionSection(context), buildFitSection(context), buildBounce(context)];
        const sections = [labelPosition, fit, bounce];
        return {
            elements: [...labelPosition.elements, ...fit.elements],
            aside: [...fit.aside, ...bounce.elements],
            onShow(metadata, style) {
                for (const section of sections) section.onShow(metadata, style);
            }
        };
    }
});

export function showCelLineEditor(lineId) {
    if (mayEditOpenChart()) editor.show(lineId);
}
