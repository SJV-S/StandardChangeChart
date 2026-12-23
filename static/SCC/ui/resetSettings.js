
import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { CHART_TYPE_CONFIG, defaultYDecades } from '../config.js';
import { toggleLegend } from './customLegend.js';

export function initResetSettings() {
    document.getElementById('reset-settings-btn')?.addEventListener('click', applyDefaults);
}

function applyDefaults() {
    const config = CHART_TYPE_CONFIG[chartState.chartType];

    const defaultWindow = config.capacity / 2;
    eventBus.emit(EVENTS.CHART_WINDOW_CHANGED, defaultWindow);
    eventBus.emit(EVENTS.Y_DECADES_CHANGED, defaultYDecades(chartState.minuteChart, chartState.celerationZoom));

    chartState.containerHeight = null;
    eventBus.emit(EVENTS.CHART_HEIGHT_CHANGED, null);

    chartState.lineVisibility.grid.dateLines = false;
    chartState.lineVisibility.grid.countLines = false;
    chartState.lineVisibility.grid.minorGrid = false;
    eventBus.emit(EVENTS.CHART_GRID_VISIBILITY_CHANGED, { visible: false });

    const fanToggle = document.getElementById('fan-toggle');
    if (fanToggle) fanToggle.checked = true;
    eventBus.emit(EVENTS.FAN_VISIBILITY_CHANGED, { visible: true });

    chartState.placeZerosBelowFloor = true;
    const zerosToggle = document.getElementById('place-zeros-below-floor-toggle');
    if (zerosToggle) zerosToggle.checked = true;
    eventBus.emit(EVENTS.CHART_ZEROS_CHANGED, { enabled: true });
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);

    toggleLegend(true);
    chartState.legend.position = 'top-right';
    chartState.legend.customPosition = null;
    chartState.legend.width = null;
    eventBus.emit(EVENTS.UI_LEGEND_RENDER);
}
