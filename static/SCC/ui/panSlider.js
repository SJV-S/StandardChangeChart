
import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { CHART_TYPE_CONFIG, COLORS } from '../config.js';
import { getEngine } from '../engine/liveChart.js';
import { showChartTooltip } from './chartTooltip.js';

const SLIDER_TIP = 'Slide to see future dates';

function initSlider() {
    const panSlider = document.getElementById('pan-slider');
    if (!panSlider) return;

    const config = CHART_TYPE_CONFIG[chartState.chartType];
    if (!config) return;

    panSlider.min = 0;
    panSlider.step = 1;
    panSlider.value = 0;
    setRange(panSlider, config, chartState.chartWindow);

    // Attach input handler once
    if (!panSlider.dataset.initialized) {
        panSlider.addEventListener('input', onSliderInput);

        const container = document.getElementById('pan-slider-container');
        panSlider.addEventListener('mousedown', () => container?.classList.add('active'));
        document.addEventListener('mouseup', () => container?.classList.remove('active'));

        const showTip = (e) => showChartTooltip({ markup: SLIDER_TIP, color: COLORS.BRAND, x: e.clientX, y: e.clientY });
        container.addEventListener('mouseenter', showTip);
        container.addEventListener('mousemove', showTip);
        container.addEventListener('mouseleave', () => showChartTooltip(null));

        panSlider.dataset.initialized = 'true';
    }
}

/** @param {HTMLInputElement} panSlider @param {object} config @param {number} chartWindow */
function setRange(panSlider, config, chartWindow) {
    const maxPositions = Math.max(0, (config.capacity - chartWindow) / config.snapTo);
    panSlider.max = maxPositions;
    if (parseInt(panSlider.value) > maxPositions) panSlider.value = maxPositions;
    document.getElementById('pan-slider-container')?.classList.toggle('hidden', maxPositions === 0);
}

function onSliderInput(e) {
    const engine = getEngine();
    const config = CHART_TYPE_CONFIG[chartState.chartType];
    if (!engine?.frame || !config) return;

    engine.setPan(parseInt(e.target.value) * config.snapTo);
}

function syncFromChart() {
    const panSlider = document.getElementById('pan-slider');
    if (!panSlider) return;

    const engine = getEngine();
    const config = CHART_TYPE_CONFIG[chartState.chartType];
    if (!engine?.frame || !config) return;

    const sliderPosition = Math.round(engine.frame.panStart / config.snapTo);
    panSlider.value = Math.max(0, Math.min(sliderPosition, parseInt(panSlider.max)));
}

/** @param {number} newWindow */
function onWindowChanged(newWindow) {
    const panSlider = document.getElementById('pan-slider');
    if (!panSlider) return;

    const config = CHART_TYPE_CONFIG[chartState.chartType];
    if (!config) return;

    setRange(panSlider, config, newWindow);
}

export function setupChartListener() {
    initSlider();
}

export function peekSlider() {
    const container = document.getElementById('pan-slider-container');
    if (!container || container.classList.contains('hidden')) return;
    const rect = container.getBoundingClientRect();
    const tx = rect.left + rect.width / 2;
    const ty = rect.bottom + 8;

    const tip = { markup: SLIDER_TIP, color: COLORS.BRAND, x: tx, y: ty };
    const show = () => { container.classList.add('peek'); showChartTooltip(tip); };
    const hide = () => { container.classList.remove('peek'); showChartTooltip(null); };

    show();
    setTimeout(hide, 1200);
    setTimeout(show, 1800);
    setTimeout(hide, 3000);
}

export function init() {
    eventBus.subscribe(EVENTS.DATA_CHART_REFRESH, initSlider, false);
    eventBus.subscribe(EVENTS.DATA_START_DATE_CHANGED, () => {
        const s = document.getElementById('pan-slider');
        if (s) s.value = 0;
    }, false);
    eventBus.subscribe(EVENTS.CHART_WINDOW_CHANGED, onWindowChanged, true);
    eventBus.subscribe(EVENTS.CHART_RENDERED, syncFromChart);
}
