
import { isNativeFormat, readNativeChart } from './nativeImport.js';
import { importChart } from '../storage/chartStorage.js';
import { CURRENT_SCHEMA_VERSION, NewerSchemaError } from './jsonBackwardsCompatibility.js';

export const NOT_A_CHART = 'This isn\'t a chart file. Use a chart saved from SCC.';
const DAMAGED = 'This chart file is damaged, so it can\'t be imported.';
const NOT_SAVED = 'The chart couldn\'t be saved on this device.';

/**
 * @param {object} json
 * @param {string} fileName
 * @param {object} identity
 * @returns {Promise<{success: boolean, chartId?: string, chartName?: string, warnings?: string[], error?: string}>}
 */
export async function importChartFromJson(json, fileName, identity) {
    if (isNativeFormat(json)) {
        if ((json._schemaVersion || 0) > CURRENT_SCHEMA_VERSION) return { success: false, error: new NewerSchemaError(json._schemaVersion).message };
        const chart = await readNativeChart(json).catch((error) => { console.warn('[Import] Unreadable chart file:', error); });
        if (!chart) return { success: false, error: DAMAGED };
        const chartId = await importChart(chart, identity);
        if (!chartId) return { success: false, error: NOT_SAVED };
        return { success: true, chartId, chartName: json.chartName || 'Unnamed', warnings: [] };
    }

    return { success: false, error: NOT_A_CHART };
}
