
import { createToast } from '../ui/toaster.js';
import { icons, applySvgCursor, restoreCursor } from '../ui/icons.js';
import { chartState } from '../chartState.js';
import { TIMING, LINE_DEFAULTS, CHART_TYPE_CONFIG, WINDOW_UNITS, TREND_LABEL_DEFAULT_POSITION } from '../config.js';
import { xPositionToDate, formatDateISO, dateToXPosition, dateColumnsBefore, adjustDateByChartUnit, parseLocalDate, snapToChartBoundary } from '../util/dates.js';
import { fit, fitBands, firstCrossing, BAND_SHAPES, BOUNCE_ENVELOPES, FIT_METHODS, countsZeros, MIN_NONZERO_POINTS, TOO_MANY_ZEROS, tooManyZerosMessage, calculateBounceBounds, calculateBounceBoundsFromResiduals, calculateBounceLines, formatCelerationLabel, formatDoublingTimeLabel, formatLevelLabel, formatPowerLawLabel, isLevelFit, evaluatePowerLaw, parseOriginToUtc, xPosToDaysSinceOrigin } from '../util/fit_lines.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { getFirstConfig, getAggLabel, rowLabel } from '../series/traceStyles.js';
import { getCountSeriesIds, getSeriesName } from '../series/countSeries.js';
import { combineOf } from '../series/calculatedSeries.js';
import { currentTraces, isSeriesRevealed, isDataRender } from '../engine/liveChart.js';
import { bandsOf, celCurves } from '../engine/lines.js';
import { getChartDiv } from '../util/dom.js';
import { startAreaDrag } from './areaDrag.js';
import { getCelLineSettings } from '../ui/celSettingsModal.js';
import { removeLine, lineRow, rowText, handleVisibilityClick } from './allLines.js';
import { resolveSilo, siloIdForX, siloIdOf, groupBySilo, siloDisplayName, getSiloCount, isLineOnChart, linesOnChart } from '../util/silos.js';
import { showCelLineEditor } from '../ui/celLineEditor.js';
import { fitOptionsOf, buildCelRateLabel, celMethodName, listedDates } from './lineLabels.js';
import { foldIntoLatestStep } from '../storage/undoStack.js';

const MIN_TREND_ENTRIES = 5;
export const TREND_BUTTONS = '[data-action="cel-trend"], [data-action="cel-trend-bounce"], [data-action="cel-level"], [data-action="cel-level-bounce"]';
const DRAFT_STYLE = { fill: 'rgba(37, 99, 235, 0.15)', guide: 'rgba(37, 99, 235, 0.45)' };

var celLineState = {
    active: false,
    mode: 'trend',
    stopDrag: null,
    toastElement: null,
    pickerToast: null,
    /** @type {Array<{seriesKey: string, aggId: string}>} */
    selectedTargets: []
};

function activateCelLineMode(mode = 'trend') {
    celLineState.mode = mode;
    const chartDiv = getChartDiv();
    if (!chartDiv) {
        console.error('Chart div not found');
        return;
    }

    if (celLineState.active) {
        const pickerDismissed = celLineState.pickerToast && !celLineState.pickerToast.isConnected;
        deactivateCelLineMode();
        if (!pickerDismissed) return;
    }

    eventBus.emit(EVENTS.MODE_ALL_DEACTIVATE);

    const targets = getAvailableTargets();
    const refusal = notEnoughEntries(targets);
    if (refusal) {
        createToast({ message: refusal, type: 'refusal' });
        return;
    }

    celLineState.active = true;
    celLineState.selectedTargets = targets;
    if (targets.length > 1) showSeriesPicker(targets);
    else enableDragMode();
}

/** @param {Array<{seriesKey: string, aggId: string, label: string}>} targets */
function showSeriesPicker(targets) {
    const choice = (label, chosen) => ({ label, onClick: () => selectTargetsAndEnableDrag(chosen), type: 'primary' });
    celLineState.pickerToast = createToast({
        message: 'Select series',
        buttons: [
            choice('All', targets),
            ...targets.map(target => choice(target.label, [target])),
            { label: 'Cancel', onClick: deactivateCelLineMode, type: 'secondary' }
        ],
        layout: 'vertical-buttons',
    });
}

/** @param {Array<{seriesKey: string, aggId: string, label: string}>} targets */
function selectTargetsAndEnableDrag(targets) {
    celLineState.pickerToast = null;
    celLineState.selectedTargets = targets;
    enableDragMode();
}

/**
 * @param {Array<{seriesKey: string, aggId: string, label: string}>} targets
 * @returns {string|null}
 */
function notEnoughEntries(targets) {
    if (targets.length === 0) {
        const hiddenCount = getCountSeriesIds(chartState).some(id =>
            Object.values(chartState.seriesVisibility[id] || {}).includes(false));
        return hiddenCount ? 'Show a count in the legend first.' : `Needs ${MIN_TREND_ENTRIES} entries. This chart has 0.`;
    }
    const counted = targets.map(target => ({ label: target.label, entries: entriesIn(getAllDataForSeries(target.seriesKey, target.aggId)) }));
    const most = counted.reduce((best, c) => (c.entries > best.entries ? c : best));
    if (most.entries >= MIN_TREND_ENTRIES) return null;
    return counted.length === 1
        ? `Needs ${MIN_TREND_ENTRIES} entries. This chart has ${most.entries}.`
        : `Needs ${MIN_TREND_ENTRIES} entries of one count. ${most.label} has ${most.entries}.`;
}

/** @param {{y: Array<number>}} data @returns {number} */
function entriesIn(data) {
    return data.y.length;
}

/**
 * @param {string} seriesKey
 * @param {string} displayName
 * @returns {Array<{seriesKey: string, aggId: string, label: string}>}
 */
function buildAggTargets(seriesKey, displayName) {
    const configs = chartState.traceStyles[seriesKey];
    if (!configs) return [];

    const aggEntries = Object.entries(configs);
    const visibleEntries = aggEntries.filter(([aggId]) =>
        chartState.seriesVisibility[seriesKey]?.[aggId] !== false &&
        isSeriesRevealed(seriesKey, aggId)
    );

    return visibleEntries.map(([aggId, config]) => ({
        seriesKey,
        aggId,
        label: combineOf(config) ? config.seriesName : aggEntries.filter(([, c]) => !combineOf(c)).length === 1 ? displayName : `${displayName} (${getAggLabel(config)})`
    }));
}

function getAvailableTargets() {
    const targets = [];

    for (const id of getCountSeriesIds(chartState)) {
        targets.push(...buildAggTargets(id, getSeriesName(chartState, id)));
    }

    if (chartState.minuteChart) {
        const timConfig = getFirstConfig(TIMING);
        targets.push(...buildAggTargets(TIMING, timConfig?.seriesName || 'Timing'));
    }

    return targets;
}

function enableDragMode() {
    const chartDiv = getChartDiv();
    if (!chartDiv) return;

    applySvgCursor(chartDiv, icons.scatterLine, {size: 32, hotspotX: 16, hotspotY: 16});

    celLineState.stopDrag = startAreaDrag(chartDiv, { ...DRAFT_STYLE, onArea: finalizeCelLine });

    celLineState.toastElement = createToast({
        message: 'Drag across the dates',
        buttons: [
            {
                label: 'All dates',
                onClick: () => {
                    finalizeAllData();
                },
                type: 'primary'
            },
            {
                label: 'Cancel',
                onClick: () => {
                    deactivateCelLineMode();
                },
                type: 'secondary'
            }
        ],
        layout: 'vertical-buttons',
    });
}

function deactivateCelLineMode() {
    const chartDiv = getChartDiv();
    if (!chartDiv) return;

    celLineState.active = false;
    celLineState.selectedTargets = [];

    restoreCursor(chartDiv);

    celLineState.stopDrag?.();
    celLineState.stopDrag = null;
    removeToolToasts();
}

/**
 * @param {(target: {seriesKey: string, aggId: string}) => Array<FitPoints>} groupsOf
 * @returns {{built: Array<Object>, bestFound: number, errors: Set<string>}}
 */
function buildForTargets(groupsOf) {
    const built = [];
    const cuts = [];
    let bestFound = 0;
    const errors = new Set();

    // Date.now() alone collides when several lines are built in one pass.
    const baseId = Date.now();

    for (const target of celLineState.selectedTargets) {
        for (const group of groupsOf(target)) {
            const result = buildCelLineMetadata(group, target.seriesKey, target.aggId, baseId + built.length, fitOptionsForMode(celLineState.mode));
            if (result.error) {
                console.warn('Trend line not fitted:', result.error, target);
                bestFound = Math.max(bestFound, result.found || 0);
                errors.add(result.error);
                continue;
            }
            built.push(result.metadata);
            if (result.forecastCut) cuts.push(result.forecastCut);
        }
    }

    if (cuts.length) announceForecastCut(cuts.sort()[0]);
    return { built, bestFound, errors };
}

/** @param {string} iso */
function announceForecastCut(iso) {
    createToast({ message: `Forecast ends ${formatCutDate(iso)}: bands cross.`, duration: 6000 });
}

/** @param {string} iso @returns {string} */
function formatCutDate(iso) {
    return parseLocalDate(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', ...(chartState.chartType === 'Daily' || chartState.chartType === 'Weekly' ? { day: 'numeric' } : {}) });
}

function finalizeAllData() {
    if (celLineState.selectedTargets.length === 0) {
        deactivateCelLineMode();
        return;
    }

    const { built, bestFound, errors } = buildForTargets(({ seriesKey, aggId }) => {
        const data = getAllDataForSeries(seriesKey, aggId);
        return [...groupBySilo(chartState, data.x, data.x.map((_, i) => i)).values()]
            .map(group => pickPoints(data, group.y));
    });

    if (built.length === 0) {
        createToast({ message: fitRefusal(bestFound, errors, getSiloCount(chartState) > 1 ? `Needs ${MIN_TREND_ENTRIES} entries in one silo. The most in a silo is` : `Needs ${MIN_TREND_ENTRIES} entries. This chart has`), type: 'refusal' });
        return;
    }

    commitCelLines(built);
}

/** @param {{x0: number, x1: number}} area */
function finalizeCelLine({ x0, x1 }) {
    if (celLineState.selectedTargets.length === 0) {
        deactivateCelLineMode();
        return;
    }

    const { built, bestFound, errors } = buildForTargets(({ seriesKey, aggId }) =>
        [getDataInRangeForSeries(x0, x1, seriesKey, aggId)]
    );

    if (built.length === 0) {
        createToast({ message: fitRefusal(bestFound, errors, `Needs ${MIN_TREND_ENTRIES} entries. These dates have`), type: 'refusal' });
        return;
    }

    commitCelLines(built);
}

/**
 * @param {number} bestFound
 * @param {Set<string>} errors
 * @param {string} tooFew
 * @param {string} [fitMethod]
 * @returns {string}
 */
function fitRefusal(bestFound, errors, tooFew, fitMethod = fitOptionsForMode(celLineState.mode).fitMethod) {
    if (bestFound < MIN_TREND_ENTRIES) return `${tooFew} ${bestFound}.`;
    if (errors.has('too-few-nonzero')) return `Needs ${MIN_NONZERO_POINTS} entries above zero.`;
    if (errors.has(TOO_MANY_ZEROS)) return tooManyZerosMessage(fitMethod);
    return 'No trend line fits these entries.';
}

function removeToolToasts() {
    for (const key of ['toastElement', 'pickerToast']) {
        celLineState[key]?.remove();
        celLineState[key] = null;
    }
}

/**
 * @typedef {{x: Array<number>, y: Array<number>, floor: Array<number|null>}} FitPoints
 */

/**
 * @param {FitPoints} data
 * @param {Array<number>} indices
 * @returns {FitPoints}
 */
function pickPoints(data, indices) {
    return { x: indices.map(i => data.x[i]), y: indices.map(i => data.y[i]), floor: indices.map(i => data.floor[i]) };
}

/**
 * @param {string} baseKey
 * @param {string} aggId
 * @returns {FitPoints}
 */
function getAllDataForSeries(baseKey, aggId) {
    let data = { x: [], y: [], floor: [] };
    for (const trace of currentTraces()) {
        const points = trace.meta?.fitPoints;
        if (!points || trace.meta.seriesName !== baseKey || trace.meta.aggId !== aggId) continue;
        data = { x: data.x.concat(points.x), y: data.y.concat(points.y), floor: data.floor.concat(points.floor) };
    }
    return data;
}

/**
 * @param {number} x1
 * @param {number} x2
 * @param {string} baseKey
 * @param {string} aggId
 * @returns {FitPoints}
 */
function getDataInRangeForSeries(x1, x2, baseKey, aggId) {
    const all = getAllDataForSeries(baseKey, aggId);
    return pickPoints(all, all.x.flatMap((x, i) => (x >= x1 && x <= x2 ? [i] : [])));
}

/**
 * @typedef {{fitMethod: string, bounceEnvelope: string, bouncePercentileLower: number, bouncePercentileUpper: number, forecast: number, labelFormat: string, extraBands?: Array<[number, number]>, bandShape?: string, bandShading?: string, powerLawFit?: string, powerLawOrigin?: string|null}} FitOptions
 */

/**
 * @param {string} mode
 * @returns {FitOptions}
 */
function fitOptionsForMode(mode) {
    const settings = getCelLineSettings();
    const isTrend = mode === 'trend' || mode === 'trend-bounce';
    const hasBounce = mode === 'trend-bounce' || mode === 'level-bounce';
    return {
        fitMethod: isTrend ? settings.trendFitMethod : settings.levelFitMethod,
        bounceEnvelope: hasBounce ? settings.bounceEnvelope : 'None',
        bouncePercentileLower: settings.bouncePercentileLower,
        bouncePercentileUpper: settings.bouncePercentileUpper,
        forecast: settings.forecast,
        labelFormat: settings.labelFormat,
        extraBands: settings.extraBands,
        bandShape: isTrend ? settings.bandShape : BAND_SHAPES.FIXED,
        bandShading: settings.bandShading,
        powerLawFit: settings.powerLawFit,
    };
}

/**
 * @param {FitOptions} options
 * @returns {boolean}
 */
function usesBandList(options) {
    return options.bounceEnvelope === 'Percentile'
        && ((options.extraBands?.length ?? 0) > 0 || options.bandShape === BAND_SHAPES.FITTED || options.bandShading === 'shaded');
}

/**
 * @param {FitPoints} data
 * @param {string} baseKey
 * @param {string} aggId
 * @param {number} lineId
 * @param {FitOptions} options
 * @returns {{metadata: Object, forecastCut?: string}|{error: string, found: number, fitMethod?: string}}
 */
function buildCelLineMetadata(data, baseKey, aggId, lineId, options) {
    const { fitMethod, bounceEnvelope, bouncePercentileLower, bouncePercentileUpper, labelFormat } = options;
    let { forecast } = options;
    const powerLawFit = fitMethod === FIT_METHODS.POWER_LAW && options.powerLawFit === FIT_METHODS.LEAST_SQUARES ? FIT_METHODS.LEAST_SQUARES : null;
    const filteredX = [];
    const filteredLogY = [];
    const zeros = { x: [], floors: [] };
    const plDefaults = chartState.fitDefaults['Power law'];
    const fitSiloOrigin = data.x.length ? resolveSilo(chartState, siloIdForX(chartState, Math.min(...data.x)))?.startDate : null;
    const originISO = options.powerLawOrigin || plDefaults?.origin || (fitSiloOrigin ? formatDateISO(fitSiloOrigin) : null);
    const originUtc = parseOriginToUtc(originISO);
    let upToOrigin = 0;
    data.x.forEach((x, i) => {
        const y = data.y[i];
        if (fitMethod === FIT_METHODS.POWER_LAW && !(xPosToDaysSinceOrigin(chartState, x, originUtc) > 0)) {
            if (y > 0 && isFinite(y)) upToOrigin++;
            return;
        }
        if (y > 0 && isFinite(y)) {
            filteredX.push(x);
            filteredLogY.push(Math.log10(y));
        } else if (y === 0) {
            zeros.x.push(x);
            zeros.floors.push(Math.log10(data.floor[i]));
        }
    });

    const withZeros = countsZeros(fitMethod);
    const found = filteredX.length + (withZeros ? zeros.x.length : 0);
    if (found < MIN_TREND_ENTRIES) {
        if (found + upToOrigin >= MIN_TREND_ENTRIES) return { error: 'fit-failed', found: found + upToOrigin };
        return { error: 'too-few-points', found };
    }
    if (filteredX.length < MIN_NONZERO_POINTS) {
        return { error: 'too-few-nonzero', found };
    }

    const fitResult = fit(chartState, filteredX, filteredLogY, fitMethod, { originUtc, zeros, powerLawFit: powerLawFit ?? undefined });

    if (!fitResult) {
        return { error: 'fit-failed', found };
    }
    if (fitResult.error) {
        return { error: fitResult.error, found, fitMethod };
    }

    const isPowerLaw = fitResult.isPowerLaw;
    const fittedX = withZeros ? [...filteredX, ...zeros.x] : filteredX;
    const firstX = Math.min(...fittedX);
    const fitEndX = Math.max(...fittedX);
    let lastX = fitEndX + forecast;
    if (forecast > 0 && !xPositionToDate(chartState, lastX)) {
        lastX++;
        forecast = lastX - fitEndX;
    }
    const zerosLeftOut = withZeros ? 0 : zeros.x.length;

    const kind = { isPowerLaw: !!isPowerLaw, originUtc };
    const isFitted = options.bandShape === BAND_SHAPES.FITTED && !isLevelFit(fitMethod);
    const bandShape = isFitted ? BAND_SHAPES.FITTED : BAND_SHAPES.FIXED;
    let bands = null;
    let forecastCut = null;
    if (usesBandList(options)) {
        const percentiles = [[bouncePercentileLower, bouncePercentileUpper], ...(options.extraBands || [])];
        bands = fitBands(chartState, filteredX, filteredLogY, fitResult, percentiles, bandShape, kind);
        if (!bands) return { error: 'fit-failed', found };
        if (isFitted && forecast > 0) {
            const edges = bands.flatMap(band => [band.lowerFit, band.upperFit]);
            const crossing = firstCrossing(chartState, edges, fitEndX, lastX, kind);
            if (crossing !== null) {
                lastX = Math.max(fitEndX, crossing - 1);
                while (lastX > fitEndX && !xPositionToDate(chartState, lastX)) lastX--;
                forecast = lastX - fitEndX;
                forecastCut = xPositionToDate(chartState, lastX);
            }
        }
    }

    let logY1, logY2;
    if (isPowerLaw) {
        logY1 = evaluatePowerLaw(chartState, firstX, fitResult, originUtc);
        logY2 = evaluatePowerLaw(chartState, lastX, fitResult, originUtc);
    } else {
        logY1 = fitResult.slope * firstX + fitResult.intercept;
        logY2 = fitResult.slope * lastX + fitResult.intercept;
    }
    const y1_display = Math.pow(10, logY1);
    const y2_display = Math.pow(10, logY2);

    const config = CHART_TYPE_CONFIG[chartState.chartType] || CHART_TYPE_CONFIG.Daily;
    const wu = WINDOW_UNITS[chartState.chartType];
    const unitName = wu ? wu.name.toLowerCase() : 'day';

    let labelText;
    if (isPowerLaw) {
        labelText = `Power law: ${formatPowerLawLabel(fitResult.slope)}`;
    } else if (isLevelFit(fitMethod)) {
        labelText = `${fitMethod}: ${formatLevelLabel(fitResult.intercept)}`;
    } else {
        const slopeLabel = labelFormat === 'doubling'
            ? formatDoublingTimeLabel(fitResult.slope, config.unit, unitName)
            : formatCelerationLabel(fitResult.slope, config.unit);
        labelText = `${fitMethod}: ${slopeLabel}`;
    }

    let bounceBounds;
    if (isPowerLaw) {
        const predictedLogY = filteredX.map(xi => evaluatePowerLaw(chartState, xi, fitResult, originUtc));
        const residuals = filteredLogY.map((yi, i) => yi - predictedLogY[i]);
        bounceBounds = calculateBounceBoundsFromResiduals(residuals, bounceEnvelope, bouncePercentileLower, bouncePercentileUpper);
    } else {
        bounceBounds = calculateBounceBounds(filteredLogY, filteredX, fitResult.slope, fitResult.intercept, bounceEnvelope, bouncePercentileLower, bouncePercentileUpper);
    }

    let bounceUpperY1 = null, bounceUpperY2 = null;
    let bounceLowerY1 = null, bounceLowerY2 = null;

    if (bounceBounds && !isPowerLaw) {
        const bounceLines = calculateBounceLines([firstX, lastX], fitResult.slope, fitResult.intercept, bounceBounds);
        if (bounceLines) {
            bounceUpperY1 = bounceLines.upperY[0];
            bounceUpperY2 = bounceLines.upperY[1];
            bounceLowerY1 = bounceLines.lowerY[0];
            bounceLowerY2 = bounceLines.lowerY[1];
        }
    }

    const date1 = xPositionToDate(chartState, firstX);
    const date2 = xPositionToDate(chartState, lastX);
    if (!date1 || !date2) return { error: 'dead-zone', found }; // Weekly 5-per-month gap
    const date1Str = formatDateISO(date1);
    const date2Str = formatDateISO(date2);

    const fitParams = { slope: fitResult.slope, intercept: fitResult.intercept };
    if (isPowerLaw) {
        fitParams.origin = originISO;
    }

    const metadata = {
        id: lineId,
        seriesKey: baseKey,
        aggId: aggId,
        date1: date1Str,
        siloId1: siloIdForX(chartState, firstX),
        y1: y1_display,
        date2: date2Str,
        siloId2: siloIdForX(chartState, lastX),
        y2: y2_display,
        fitParams: fitParams,
        fitMethod: fitMethod,
        bounceEnvelope: bounceEnvelope,
        bouncePercentileLower: bouncePercentileLower,
        bouncePercentileUpper: bouncePercentileUpper,
        forecast: forecast,
        bounceUpperY1: bounceUpperY1,
        bounceUpperY2: bounceUpperY2,
        bounceLowerY1: bounceLowerY1,
        bounceLowerY2: bounceLowerY2,
        bounceUpperOffset: bounceBounds ? bounceBounds.upper : null,
        bounceLowerOffset: bounceBounds ? bounceBounds.lower : null,
        text: labelText,
        style: {
            color: LINE_DEFAULTS.TREND_COLOR,
            width: chartState.lineStyles.trend[baseKey]?.width ?? LINE_DEFAULTS.TREND_WIDTH,
            dash: 'solid',
            bounceColor: LINE_DEFAULTS.TREND_COLOR,
            bounceWidth: 1,
            bounceDash: 'dot',
            labelPosition: TREND_LABEL_DEFAULT_POSITION
        },
        shapeIndices: [],
        annotationIndex: null,
        ...(zerosLeftOut ? { zerosLeftOut } : {}),
        ...(powerLawFit ? { powerLawFit } : {}),
        ...(bands ? {
            bands,
            bandShape,
            bandShading: options.bandShading === 'shaded' ? 'shaded' : 'lines',
        } : {})
    };

    return forecastCut ? { metadata, forecastCut: formatDateISO(forecastCut) } : { metadata };
}

/** @param {Array<Object>} metadatas */
function saveCelLines(metadatas) {
    metadatas.forEach(metadata => {
        chartState.CelLines[metadata.id] = metadata;
    });

    const lineIds = metadatas.map(m => m.id);
    eventBus.emit(EVENTS.LINE_CEL_SAVED, {
        lineId: lineIds[0],
        lineIds,
        metadata: metadatas[0]
    });
    renderCelLineList();
}

/** @param {Array<Object>} metadatas */
function commitCelLines(metadatas) {
    const chartDiv = getChartDiv();
    if (!chartDiv || metadatas.length === 0) return;

    saveCelLines(metadatas);

    deactivateCelLineMode();
}

function renderCelLineList() {
    const listEl = document.getElementById('cel-line-list');
    if (!listEl) return;

    const lines = linesOnChart(chartState, 'CelLines').filter(l => l.id);
    listEl.innerHTML = '';

    if (lines.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'text-xs text-gray-500 py-1';
        empty.textContent = 'No lines yet';
        listEl.appendChild(empty);
        return;
    }

    const multiSilo = getSiloCount(chartState) > 1;
    lines.sort((a, b) =>
        (siloIdOf(a.siloId1) - siloIdOf(b.siloId1)) ||
        (new Date(a.date1) - new Date(b.date1))
    );

    lines.forEach(metadata => {
        if (chartState.seriesVisibility[metadata.seriesKey]?.[metadata.aggId] === false) return;

        const rate = buildCelRateLabel(chartState, metadata);
        const method = celMethodName(metadata);
        const heading = document.createElement('div');
        heading.className = 'flex items-baseline gap-1';
        heading.title = `${rate} ${method}`;
        const rateSpan = document.createElement('span');
        rateSpan.className = 'text-gray-700 font-semibold whitespace-nowrap shrink-0';
        rateSpan.textContent = rate;
        const methodSpan = document.createElement('span');
        methodSpan.className = 'text-gray-500 truncate';
        methodSpan.textContent = method;
        heading.append(rateSpan, methodSpan);

        const date = listedDates(metadata.date1);
        const row = lineRow({
            type: 'change', name: 'cel', id: metadata.id, heading,
            details: [
                rowText(rowLabel(metadata.seriesKey, metadata.aggId), 'text-gray-600'),
                rowText(multiSilo ? `${date} · ${siloDisplayName(chartState, siloIdOf(metadata.siloId1))}` : date, 'text-gray-500'),
            ],
        });
        listEl.appendChild(row);
    });
}

function updateTrendButtons() {
    const refusal = notEnoughEntries(getAvailableTargets());
    document.querySelectorAll(TREND_BUTTONS).forEach(btn => {
        btn.dataset.enabledTitle ??= btn.title;
        btn.setAttribute('aria-disabled', String(!!refusal));
        btn.title = refusal ?? btn.dataset.enabledTitle;
    });
}

function init() {
    eventBus.subscribe(EVENTS.CHART_RENDERED, updateTrendButtons);

    eventBus.subscribe(EVENTS.MODE_CEL_ACTIVATE, (data) => {
        activateCelLineMode(data?.mode || 'trend');
    }, true);

    eventBus.subscribe(EVENTS.MODE_ALL_DEACTIVATE, () => {
        if (celLineState.active) {
            deactivateCelLineMode();
        }
    });

    eventBus.subscribe(EVENTS.DATA_CHART_REFRESH, renderCelLineList);
    eventBus.subscribe(EVENTS.LINE_CEL_STYLE_CHANGED, renderCelLineList);
    eventBus.subscribe(EVENTS.LINE_CEL_SETTINGS_CHANGED, renderCelLineList);
    eventBus.subscribe(EVENTS.LINE_CEL_EDIT_REQUESTED, editCelLine, true);

    // The refit needs the traces of the new chart type, which exist only after the next data render.
    let pendingTypeChange = null;
    eventBus.subscribe(EVENTS.CHART_TYPE_CHANGED, (payload) => {
        pendingTypeChange = payload?.save === false ? null : payload?.previousType ?? null;
    }, true);
    eventBus.subscribe(EVENTS.CHART_RENDERED, (payload) => {
        if (!pendingTypeChange || !isDataRender(payload)) return;
        const previousType = pendingTypeChange;
        pendingTypeChange = null;
        refitAfterChartTypeChange(previousType);
    }, true);

    // Subscribe to series visibility changes - show/hide cel lines per series
    // Also re-render list so dimming reflects the new visibility state
    eventBus.subscribe(EVENTS.SERIES_VISIBILITY_CHANGED, renderCelLineList);

    eventBus.subscribe(EVENTS.COUNT_SERIES_REMOVING, (data) => {
        if (celLineState.selectedTargets.some(t => t.seriesKey === data.id)) deactivateCelLineMode();
    }, true);
    for (const event of [EVENTS.STORAGE_CHART_LOADED, EVENTS.UNDO_PERFORMED, EVENTS.REDO_PERFORMED]) {
        eventBus.subscribe(event, deactivateCelLineMode);
    }

    // Update the list when a line is removed
    eventBus.subscribe(EVENTS.LINE_REMOVED, (data) => {
        if (data.lineType === 'CelLines') renderCelLineList();
    }, true);

    // Sidebar list: click delegation
    const listEl = document.getElementById('cel-line-list');
    if (listEl) {
        listEl.addEventListener('click', (e) => {
            const row = e.target.closest('[data-cel-id]');
            if (!row) return;
            const id = row.dataset.celId;
            const lineName = `cel-${id}`;

            if (handleVisibilityClick(e.target, 'change', id)) return;
            if (e.target.closest('[data-action="cel-edit"]')) {
                eventBus.emit(EVENTS.UI_LINE_FLASH_REQUESTED, { lineName });
                showCelLineEditor(id);
            } else if (e.target.closest('[data-action="cel-remove"]')) {
                removeLine('CelLines', id);
            } else {
                eventBus.emit(EVENTS.UI_LINE_FLASH_REQUESTED, { lineName });
            }
        });
    }

    // Mutual exclusion: opening either <details> closes the other
    const listDetails = document.getElementById('cel-list-details');
    const advDetails = document.getElementById('cel-advanced-details');
    if (listDetails && advDetails) {
        listDetails.addEventListener('toggle', () => {
            if (listDetails.open) advDetails.open = false;
        });
        advDetails.addEventListener('toggle', () => {
            if (advDetails.open) listDetails.open = false;
        });
    }
}

/**
 * @param {{seriesKey: string, aggId?: string, from?: string, to?: string, siloId?: number, fitMethod?: string, bounceEnvelope?: string, bouncePercentileLower?: number, bouncePercentileUpper?: number, forecast?: number, extraBands?: Array<[number, number]>, bandShape?: string, bandShading?: string, powerLawFit?: string, powerLawOrigin?: string}} request
 * @returns {{metadata: Object, forecastCut?: string}|{error: string, found: number, fitMethod?: string}}
 */
export function addCelLine({ seriesKey, aggId = '0', from, to, siloId, ...overrides }) {
    const settings = getCelLineSettings();
    const options = {
        fitMethod: settings.trendFitMethod,
        bounceEnvelope: 'None',
        bouncePercentileLower: settings.bouncePercentileLower,
        bouncePercentileUpper: settings.bouncePercentileUpper,
        forecast: settings.forecast,
        labelFormat: settings.labelFormat,
        ...overrides,
    };
    const data = pointsInRange(seriesKey, aggId, from, to, siloId);
    const result = buildCelLineMetadata(data, seriesKey, aggId, Date.now(), options);
    if (result.metadata) saveCelLines([result.metadata]);
    return result;
}

/**
 * @param {string} seriesKey @param {string} aggId @param {string} [from] @param {string} [to] @param {number} [siloId]
 * @returns {FitPoints}
 */
function pointsInRange(seriesKey, aggId, from, to, siloId) {
    const all = getAllDataForSeries(seriesKey, aggId);
    const [first, last] = [from, to].map(day => day && parseLocalDate(day));
    return pickPoints(all, all.x.flatMap((x, i) => {
        const date = xPositionToDate(chartState, x);
        if ((first && date < first) || (last && date > last)) return [];
        if (siloId !== undefined && siloIdForX(chartState, x) !== siloId) return [];
        return [i];
    }));
}

/**
 * @param {Object} line
 * @returns {{from: string, to: string|undefined, siloId: number|undefined}}
 */
function fittedSpan(line) {
    const fitEnd = xPositionToDate(chartState, dateToXPosition(chartState, line.date2, resolveSilo(chartState, line.siloId2 ?? 0)) - (line.forecast ?? 0));
    const [startSilo, endSilo] = [siloIdOf(line.siloId1), siloIdOf(line.siloId2)];
    return {
        from: formatDateISO(snapToChartBoundary(chartState, line.date1)),
        to: fitEnd && !isNaN(fitEnd.getTime()) ? formatDateISO(fitEnd) : undefined,
        siloId: startSilo === endSilo ? startSilo : undefined,
    };
}

/** @param {Object} line @returns {Array<Object>|null} */
function drawnBands(line) {
    const bands = bandsOf(line);
    if (bands) return bands;
    const { x1, x2, isPowerLaw, edges } = celCurves(chartState, line);
    if (edges.length !== 2 || !(x2 > x1)) return null;
    const [upperFit, lowerFit] = edges.map(({ fit, offset, logAt }) => {
        if (isPowerLaw) return { slope: fit.slope, intercept: fit.intercept + offset };
        const slope = (logAt(x2) - logAt(x1)) / (x2 - x1);
        return { slope, intercept: logAt(x1) - slope * x1 };
    });
    const { bouncePercentileLower: lower, bouncePercentileUpper: upper } = fitOptionsOf(line);
    return [{ lower, upper, lowerFit, upperFit }];
}

/**
 * @param {Object} line
 * @param {Partial<FitOptions>} changes
 * @returns {{metadata: Object}|null} null when the change needs a new fit
 */
function changeBandsOnly(line, changes) {
    const names = Object.keys(changes);
    if (!names.length || !names.every(name => name === 'bandShading' || name === 'extraBands')) return null;
    const options = { ...fitOptionsOf(line), ...changes };
    const drawn = options.bounceEnvelope === BOUNCE_ENVELOPES.PERCENTILE_5_95 ? drawnBands(line) : null;
    if (!drawn) return null;
    const [main, ...others] = drawn;
    const extra = options.extraBands.map(([lower, upper]) => others.find(band => band.lower === lower && band.upper === upper));
    if (extra.includes(undefined)) return null;
    const metadata = { ...line };
    if (usesBandList(options)) {
        return { metadata: Object.assign(metadata, { bands: [main, ...extra], bandShape: options.bandShape, bandShading: options.bandShading }) };
    }
    if (line.bounceUpperOffset == null && line.bounceUpperY1 == null) return null;
    for (const name of ['bands', 'bandShape', 'bandShading']) delete metadata[name];
    return { metadata };
}

/**
 * @param {Object} line
 * @param {Partial<FitOptions> & {from?: string, to?: string, siloId?: number}} changes
 * @param {{from?: string, to?: string, siloId?: number}} [span]
 * @returns {{metadata: Object, forecastCut?: string}|{error: string, found?: number, fitMethod?: string}}
 */
function changedCelLine(line, changes, span = fittedSpan(line)) {
    if (!isLineOnChart(chartState, line)) return { error: 'too-few-points', found: 0 };
    const given = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
    const kept = changeBandsOnly(line, given);
    if (kept) return kept;
    const own = fitOptionsOf(line);
    if (given.siloId !== undefined) own.powerLawOrigin = null;
    const { from, to, siloId, ...options } = { ...own, ...span, ...given };
    const result = buildCelLineMetadata(pointsInRange(line.seriesKey, line.aggId, from, to, siloId), line.seriesKey, line.aggId, line.id, options);
    if (result.metadata) result.metadata.style = { ...result.metadata.style, ...line.style };
    return result;
}

/**
 * @param {number|string} id
 * @param {Partial<FitOptions> & {from?: string, to?: string, siloId?: number}} changes
 * @returns {{metadata: Object, forecastCut?: string}|{error: string, found?: number, fitMethod?: string}}
 */
export function refitCelLine(id, changes) {
    const current = chartState.CelLines[id];
    if (!current) return { error: 'no-line' };
    const result = changedCelLine(current, changes);
    if (result.metadata) saveCelLines([result.metadata]);
    return result;
}

/**
 * The editor emits LINE_CEL_STYLE_CHANGED when it closes, which saves all its changes as one undo step.
 * @param {{lineId: number|string, changes: Partial<FitOptions>, opened: Object}} request
 */
function editCelLine({ lineId, changes, opened }) {
    const line = chartState.CelLines[lineId];
    if (!line) return;
    const current = fitOptionsOf(line);
    const changed = Object.fromEntries(Object.entries(changes).filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(current[name])));
    if (!Object.keys(changed).length) return;
    const result = changedCelLine(line, changed, fittedSpan(opened));
    if (result.error) {
        const message = fitRefusal(result.found ?? 0, new Set([result.error]), `Needs ${MIN_TREND_ENTRIES} entries. These dates have`, changed.fitMethod ?? line.fitMethod);
        createToast({ message, type: 'refusal' });
        return;
    }
    chartState.CelLines[lineId] = result.metadata;
    if (result.forecastCut) announceForecastCut(result.forecastCut);
}

/**
 * @param {Object} line
 * @param {string} previousType
 * @returns {{metadata: Object}|{error: string, found?: number, fitMethod?: string}}
 */
function refitForChartType(line, previousType) {
    const forecast = line.forecast ?? 0;
    const previous = { ...chartState, chartType: previousType };
    const end = parseLocalDate(line.date2);
    const fitEnd = forecast ? dateColumnsBefore(previous, end, forecast) : end;
    const lastDay = adjustDateByChartUnit(previous, fitEnd, 1);
    lastDay.setDate(lastDay.getDate() - 1);
    const to = formatDateISO(lastDay);
    if (!forecast) return refitCelLine(line.id, { to });
    const silo = resolveSilo(chartState, line.siloId2 ?? 0);
    const newForecast = Math.max(0, Math.round(dateToXPosition(chartState, end, silo) - dateToXPosition(chartState, fitEnd, silo)));
    return refitCelLine(line.id, { to, forecast: newForecast });
}

/** @param {string} previousType */
function refitAfterChartTypeChange(previousType) {
    let removed = 0;
    let tooManyZeros = 0;
    for (const line of Object.values(chartState.CelLines)) {
        const { error } = refitForChartType(line, previousType);
        if (error) {
            removeLine('CelLines', line.id);
            removed++;
            if (error === TOO_MANY_ZEROS) tooManyZeros++;
        }
    }
    foldIntoLatestStep(chartState);
    if (removed) {
        const reason = tooManyZeros === removed ? 'too many zeros' : `fewer than ${MIN_TREND_ENTRIES} entries`;
        createToast({
            message: `Removed ${removed} trend line${removed === 1 ? '' : 's'} with ${reason} on a ${chartState.chartType} chart`,
            duration: 5000
        });
    }
}

export function isCelToolActive() {
    return celLineState.active;
}

export {
    init
};
