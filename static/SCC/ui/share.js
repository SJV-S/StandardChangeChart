import { chartState } from '../chartState.js';
import { createToast } from './toaster.js';
import { icons } from './icons.js';
import { createSharePane } from './sharePane.js';
import { openShareDialog } from './shareDialogs.js';
import { watchPublicLinks } from './publicLinkDialog.js';
import { askToUseServer } from './serverDialog.js';
import { identityFor, isInitialized, isChartOwner, mayEditChart } from '../../Server/syncClient.js';
import { getActiveIdentity } from '../../Server/init.js';
import { chartHolder, readHeld } from '../../Server/groupStore.js';
import { copyChart, deleteChart, flushPendingSave } from '../storage/chartStorage.js';
import { withoutMessages } from '../storage/messages.js';
import { serializeSilos } from '../storage/newCharts.js';
import { isOnline } from '../../Server/onlineStatus.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { DEVELOPER_MODE } from '../config.js';
import { compactChart } from '../storage/compactJson.js';
import { dropApart, getCountSeriesIds, getSeriesName } from '../series/countSeries.js';
import { saveFilePicker } from '../util/filePicker.js';
import { isEmbedMode } from '../embed/embedState.js';
import { postExportRequest } from '../embed/embedBridge.js';
import { getEngine } from '../engine/liveChart.js';
import { chartUrl, homeUrl } from '../util/pages.js';
import { formatDateISO, formatLocalDateTime } from '../util/dates.js';

/** @param {Blob} blob @returns {Promise<string>} */
function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

/** @param {string} chartName @param {'png' | 'svg' | 'csv' | 'json'} extension @returns {string} */
function exportFileName(chartName, extension) {
    const name = (chartName || 'chart').replace(/[\\/:*?"<>|\x00-\x1f]/g, '').trim().replace(/\s+/g, '_') || 'chart';
    return `${name}_${formatDateISO(new Date())}.${extension}`;
}

/**
 * @param {boolean} blackAndWhite
 * @param {'png' | 'svg'} format
 * @param {HTMLElement} anchor
 */
async function performScreenshot(blackAndWhite, format, anchor) {
    const chart = chartState;
    const engine = getEngine();
    if (!engine?.frame) {
        console.error('Screenshot: the chart engine has no frame yet');
        createToast({ message: 'The chart isn\'t drawn yet. Try again in a moment.', type: 'refusal', anchor });
        return;
    }

    const fileName = exportFileName(chart.chartName, format);
    const mimeType = format === 'svg' ? 'image/svg+xml' : 'image/png';
    try {
        const blob = format === 'svg'
            ? new Blob([engine.exportSvg({ blackAndWhite })], { type: mimeType })
            : await engine.exportPngBlob({ blackAndWhite });

        if (isEmbedMode()) {
            const content = format === 'svg' ? await blob.text() : await blobToDataUrl(blob);
            postExportRequest(format, fileName, mimeType, content);
            createToast({ message: 'Screenshot sent to host application', duration: 2000, anchor });
            return;
        }

        await saveFilePicker(blob, fileName, mimeType, 'filePathScreenshot', [
            { description: `${format.toUpperCase()} Image`, accept: { [mimeType]: [`.${format}`] } }
        ]);
    } catch (error) {
        console.error('Error taking screenshot:', error);
        createToast({ message: 'The screenshot couldn\'t be made.', type: 'error', anchor });
    }
}

/**
 * @param {boolean} blackAndWhite
 * @param {HTMLElement} anchor
 */
function chooseScreenshotFormat(blackAndWhite, anchor) {
    createToast({
        message: 'PNG or SVG?',
        buttons: [
            { label: 'PNG', onClick: () => performScreenshot(blackAndWhite, 'png', anchor), type: 'secondary' },
            { label: 'SVG', onClick: () => performScreenshot(blackAndWhite, 'svg', anchor), type: 'secondary' }
        ],
        layout: 'vertical',
        anchor,
    });
}

/** @param {MouseEvent} event */
function takeChartScreenshot(event) {
    const anchor = event.currentTarget;
    createToast({
        message: 'Colored or black-and-white?',
        buttons: [
            { label: 'Colored', onClick: () => chooseScreenshotFormat(false, anchor), type: 'secondary' },
            { label: 'Black-and-white', onClick: () => chooseScreenshotFormat(true, anchor), type: 'secondary' }
        ],
        layout: 'vertical',
        anchor,
    });
}

/** @param {MouseEvent} event */
async function exportDataToCSV(event) {
    const anchor = event.currentTarget;
    const chart = chartState;
    if (typeof chart.series === 'undefined') {
        createToast({
            message: 'No data available to export',
            type: 'refusal',
            anchor,
        });
        return;
    }

    try {
        const countIds = getCountSeriesIds(chart).filter(id => chart.series[id].some(Number.isFinite));

        // Get the length of timestamps array
        const dataLength = chart.series.xValues.length;

        if (dataLength === 0) {
            createToast({
                message: 'No data to export',
                type: 'refusal',
                anchor,
            });
            return;
        }

        // Determine which fixed columns have data
        const hasData = (arr) => arr && arr.some(val => Number.isFinite(val));
        const includeMinutes = chart.minuteChart && hasData(chart.series.timing);

        // Quote a CSV field if it contains a comma, quote, or newline (RFC 4180)
        const escapeCsvField = (field) => {
            const str = String(field);
            if (/[",\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
            return str;
        };

        // Build header row — Date is always included
        let csvContent = 'Date';
        if (includeMinutes) csvContent += ',Minutes';
        countIds.forEach(id => {
            const name = getSeriesName(chart, id);
            csvContent += `,${escapeCsvField(name)}`;
        });
        csvContent += '\n';

        // Helper function to format value (convert null/NaN to empty string)
        const formatValue = (val) => {
            if (val === undefined || val === null || Number.isNaN(val)) return '';
            return val;
        };

        // Iterate through each data point
        for (let i = 0; i < dataLength; i++) {
            // Skip rows where all data columns are empty/null
            const hasMinute = includeMinutes && Number.isFinite(chart.series.timing[i]);
            const hasCounts = countIds.some(id => Number.isFinite(chart.series[id][i]));
            if (!hasMinute && !hasCounts) continue;

            const timestamp = chart.series.xValues[i];
            const dateStr = Number.isFinite(timestamp) ? formatLocalDateTime(new Date(timestamp * 1000)) : '';

            let row = dateStr;
            if (includeMinutes) row += `,${formatValue(chart.series.timing[i])}`;
            countIds.forEach(id => {
                const val = formatValue(chart.series[id][i]);
                row += `,${val}`;
            });

            csvContent += row + '\n';
        }

        const fileName = exportFileName(chart.chartName, 'csv');
        if (isEmbedMode()) {
            postExportRequest('csv', fileName, 'text/csv;charset=utf-8;', csvContent);
            createToast({ message: 'Export sent to host application', duration: 2000, anchor });
        } else {
            await saveFilePicker(csvContent, fileName, 'text/csv;charset=utf-8;', 'filePathCsvExport', [
                { description: 'CSV', accept: { 'text/csv': ['.csv'] } }
            ]);
        }
    } catch (error) {
        console.error('Error exporting data:', error);
        createToast({
            message: 'Export failed',
            type: 'error',
            anchor,
        });
    }
}

/**
 * Why the chart can be neither shared nor published now, or null.
 * @param {object} chart
 * @param {object} identity
 * @returns {string|null}
 */
function shareRefusal(chart, identity) {
    if (!chart.id) return 'This chart isn\'t saved yet. Try again in a moment.';
    if (!isInitialized(identity)) return 'Sharing is still starting. Try again in a moment.';
    return isOnline() ? null : 'No connection. The chart can\'t be shared now.';
}

/** @param {MouseEvent} event */
async function openShare(event) {
    const anchor = event.currentTarget;
    if (!await askToUseServer('share')) return;
    const identity = await identityFor(chartState.id, getActiveIdentity());
    const refusal = shareRefusal(chartState, identity);
    if (refusal) {
        createToast({ message: refusal, type: 'refusal', anchor });
        return;
    }
    await flushPendingSave();
    await openShareDialog([{ id: chartState.id, name: chartState.chartName }], identity);
}

/** @param {MouseEvent} event */
async function exportChartStateToJSON(event) {
    const anchor = event.currentTarget;
    const chart = chartState;
    try {
        const exportObj = { ...chart, Silos: serializeSilos(chart.Silos), notes: withoutMessages(chart.notes) };
        compactChart(exportObj);
        dropApart(exportObj);
        const jsonContent = DEVELOPER_MODE
            ? JSON.stringify(exportObj, null, 2)
            : JSON.stringify(exportObj);

        const fileName = exportFileName(chart.chartName, 'json');
        if (isEmbedMode()) {
            postExportRequest('json', fileName, 'application/json;charset=utf-8;', jsonContent);
            createToast({ message: 'Export sent to host application', duration: 2000, anchor });
        } else {
            await saveFilePicker(jsonContent, fileName, 'application/json;charset=utf-8;', 'filePathChartExport', [
                { description: 'SCC Chart JSON', accept: { 'application/json': ['.json'] } }
            ]);
        }
    } catch (error) {
        console.error('Error exporting chart state:', error);
        createToast({
            message: 'Export failed',
            type: 'error',
            anchor,
        });
    }
}

/** @param {string} chartId @param {string} [name] @returns {Promise<string>} the copy's ID */
export async function keepCopy(chartId, name) {
    const { content } = await readHeld(chartHolder(chartId));
    return copyChart(content, getActiveIdentity(), name ?? `${content.chartName || 'Unnamed'} \u2013 copy`);
}

async function copyAndOpen() {
    try {
        await flushPendingSave();
        window.location.href = chartUrl(await keepCopy(chartState.id));
    } catch (error) {
        console.error('Copying the chart failed:', error);
        createToast({ message: 'The chart couldn\'t be copied.', type: 'error' });
    }
}

/** Turn a copy kept after a removal into a chart of its own. */
async function makeOwnChart() {
    try {
        const { id } = chartState;
        const copy = await keepCopy(id, chartState.chartName);
        await deleteChart(id, getActiveIdentity());
        window.location.href = chartUrl(copy);
    } catch (error) {
        console.error('Making the chart your own failed:', error);
        createToast({ message: 'The chart couldn\'t be copied.', type: 'error' });
    }
}

function initializeShareTab() {
    const cameraIconElement = document.getElementById('camera-icon');
    if (cameraIconElement) {
        cameraIconElement.innerHTML = icons.otherCamera();
    }

    const csvIconElement = document.getElementById('csv-icon');
    if (csvIconElement) {
        csvIconElement.innerHTML = icons.csvExportSvgIcon();
    }

    const shareIcon = document.getElementById('share-icon');
    if (shareIcon) {
        shareIcon.innerHTML = icons.shareLink();
    }

    const shareBtn = document.getElementById('share-btn');
    if (shareBtn) {
        shareBtn.addEventListener('click', openShare);
    }

    const screenshotBtn = document.getElementById('screenshot-btn');
    if (screenshotBtn) {
        screenshotBtn.addEventListener('click', takeChartScreenshot);
    }

    const csvExportBtn = document.getElementById('csv-export-btn');
    if (csvExportBtn) {
        csvExportBtn.addEventListener('click', exportDataToCSV);
    }

    const jsonIconElement = document.getElementById('json-icon');
    if (jsonIconElement) {
        jsonIconElement.innerHTML = icons.jsonExport();
    }

    const jsonExportBtn = document.getElementById('json-export-btn');
    if (jsonExportBtn) {
        jsonExportBtn.addEventListener('click', exportChartStateToJSON);
    }

    const top = document.getElementById('share-top');
    const bottom = document.getElementById('share-bottom');
    if (!top || !bottom || isEmbedMode()) return;
    const pane = createSharePane(top, bottom, {
        chart: () => chartState, copyChart: copyAndOpen, makeOwn: makeOwnChart, keepCopy, left: () => { window.location.href = homeUrl(); },
        showRequests: (count) => { document.getElementById('share-request-dot').hidden = !count; },
    });

    async function refresh() {
        const identity = await identityFor(chartState.id, getActiveIdentity());
        if (shareBtn) shareBtn.hidden = !isChartOwner(chartState, identity);
        if (jsonExportBtn) jsonExportBtn.hidden = !mayEditChart(chartState, identity);
        await pane.draw();
    }
    watchPublicLinks(() => identityFor(chartState.id, getActiveIdentity()));
    const show = () => refresh().catch(error => console.error('[Share] Could not show who has the chart:', error));
    eventBus.subscribe(EVENTS.STORAGE_CHART_LOADED, show);
    show();
}

export {
    initializeShareTab
};
