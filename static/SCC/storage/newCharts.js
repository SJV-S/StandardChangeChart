import { openChartsDb, CHARTS, SYNC } from '../../Server/chartsDb.js';
import { newRecord } from '../../Server/groupStore.js';
import { migrateChart } from '../import/jsonBackwardsCompatibility.js';
import { fillRowIds } from '../series/rowIds.js';
import { serializeDate } from '../util/dates.js';
import { clampCredits } from '../util/format.js';
import { compactChart, expandChart } from './compactJson.js';
import { fillNoteIds, startWithoutHistory } from './pieces.js';

/**
 * @param {Array|undefined} silos
 * @returns {Array}
 */
export function serializeSilos(silos) {
    return (silos || []).map(silo => ({ ...silo, startDate: serializeDate(silo?.startDate) }));
}

/**
 * Store a chart this device just made, with a `sync` record of its own.
 * @param {object} data
 * @param {string} publicKey
 * @param {string} [replaces] the chart it takes the place of, which goes in the same transaction
 */
export async function putNewChart(data, publicKey, replaces) {
    fillRowIds(data.series);
    fillNoteIds(data);
    startWithoutHistory(data);
    compactChart(data);
    const tx = (await openChartsDb()).transaction([CHARTS, SYNC], 'readwrite');
    const [charts, records] = [CHARTS, SYNC].map(name => tx.objectStore(name));
    charts.put(data);
    records.put(newRecord({ id: data.id, identityKey: publicKey }));
    if (replaces) for (const store of [charts, records]) store.delete(replaces);
    await tx.done;
}

/**
 * Store a chart as a new one of an identity's own, which nobody else has.
 * @param {object} chart
 * @param {object} identity
 * @param {{lastModified?: number, replaces?: string}} [options]
 * @returns {Promise<string>} its ID
 */
export async function putOwnChart(chart, identity, { lastModified = Math.floor(Date.now() / 1000), replaces } = {}) {
    const data = {
        ...structuredClone(chart),
        id: crypto.randomUUID(),
        chartKey: null,
        shared: false,
        acceptingEdits: false,
        publicKey: identity.publicKey,
        ownerName: identity.displayName || null,
        lastModified,
        _createdAt: chart._createdAt || Math.floor(Date.now() / 1000)
    };

    expandChart(data);
    await migrateChart(data);
    data.Silos = serializeSilos(data.Silos);
    clampCredits(data);

    await putNewChart(data, identity.publicKey, replaces);
    return data.id;
}
