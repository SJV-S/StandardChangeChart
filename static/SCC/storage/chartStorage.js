
import { openChartsDb, CHARTS, SYNC } from '../../Server/chartsDb.js';
import { eventBus, EVENTS, EVENT_CATEGORIES } from '../eventBus.js';
import { chartState, createChartState, perChartMap, setActiveChart } from '../chartState.js';
import {
    CHART_TYPE_CONFIG, SILO_LABEL_DEFAULT_ORIENTATION, SILO_LABEL_DEFAULT_POSITION,
    SILO_LABEL_DEFAULT_FONT_SIZE, SILO_LABEL_DEFAULT_COLOR, defaultYDecades
} from '../config.js';
import { alignStartDate, deserializeDate, ensureSiloStartDates, ensureSiloOrigins } from '../util/dates.js';
import { clampCredits } from '../util/format.js';
import { labelsOfCharts } from './labelStorage.js';
import { CURRENT_SCHEMA_VERSION, migrateChart, NewerSchemaError } from '../import/jsonBackwardsCompatibility.js';
import { compactChart, expandChart } from './compactJson.js';
import { isUsableCombine } from '../series/calculatedSeries.js';
import { putNewChart, putOwnChart, serializeSilos } from './newCharts.js';
import {
    baseAfterSave, baseOf, changesSince, HEADER_FIELDS, isFromProtocol7, piecesOf, receivedSince, writeOwnChanges, writePieces
} from './pieces.js';
import { newMessages, withoutMessages } from './messages.js';
import { normalisedDimensions } from '../engine/frame.js';
import { isEmbedMode } from '../embed/embedState.js';
import { flush, identityHolding, isChartOwner, isInitialized, mayEditChart, PRIVATE_PUSH_DELAY_MS, scheduleFlush, sendMessagesSoon, startSyncWatch } from '../../Server/syncClient.js';
import { contactsOf } from '../../Server/contacts.js';
import { noteChartChanged } from '../../Server/galleries.js';
import { changeHeld, chartHolder, hasChart, newRecord, noteUnsent, readHeld, teamsOf } from '../../Server/groupStore.js';
import { stateOf, teamsGivingAccess } from '../../Server/groupStream.js';
import { removeOrLeaveChart, removeOrLeaveHere } from '../../Server/sharing.js';
import { isProtocol7Record, removeProtocol7Chart } from '../../Server/protocol7.js';
import { loadServerClock, serverNow } from '../../Server/serverClock.js';
import { isSyncEnabled, getActivePublicKey, getPrimaryIdentity, getSubIdentities, getActiveIdentity } from '../../Server/init.js';
import * as undoStack from './undoStack.js';

const STORE_NAME = CHARTS;
const UNSTAMPED_FIELDS = new Set(['id', 'lastModified', '_createdAt', '_sections']);
const HOUR_MS = 60 * 60 * 1000;
// Drawing the chart writes these without an event, so a difference in them is not an edit.
const PIECES_DRAWING_WRITES = new Set(['["containerHeight"]', '["fanVisible"]']);

export class MissingChartError extends Error {
    constructor() {
        super('This chart isn\'t on this device any more.');
        this.name = 'MissingChartError';
    }
}

let db = null;
let saveTimeout = null;
/** @type {Map<object, {identity: object, sync: boolean}>} */
const pendingSaves = new Map();
/** @type {Map<object, {identity: object, sync: boolean}>} */
const failedSaves = new Map();
let isFailing = false;
let lastSave = Promise.resolve();
const SAVE_DEBOUNCE_MS = 300;

/** @type {WeakMap<object, import('./pieces.js').Base>} what each open chart was last loaded, saved or received as */
const bases = perChartMap();

/**
 * @param {Array|undefined} silos
 * @returns {Array}
 */
export function deserializeSilos(silos) {
    return (silos || []).map(silo => ({ ...silo, startDate: deserializeDate(silo?.startDate) }));
}

function serializeChart(id, state) {
    const serialized = { ...state };
    serialized.id = id;
    serialized.Silos = serializeSilos(state.Silos);
    serialized.lastModified = Math.floor(Date.now() / 1000);
    serialized._createdAt = state._createdAt || serialized.lastModified;
    compactChart(serialized);
    return serialized;
}

/**
 * Record, per top-level field, when it last changed, so a chart still on protocol 7 can be merged field by field.
 * @param {object} data
 * @param {object} previous
 */
function stampSections(data, previous) {
    const now = Math.floor(Date.now() / 1000);
    const times = { ...previous._sections };
    for (const key of new Set([...Object.keys(data), ...Object.keys(previous)])) {
        if (!UNSTAMPED_FIELDS.has(key) && JSON.stringify(data[key]) !== JSON.stringify(previous[key])) times[key] = now;
    }
    data._sections = times;
}

/**
 * Save what the page changed into the stored chart, and note it to send.
 * @param {object} state
 * @returns {Promise<object|null>} the chart's `sync` record, or null while it is on protocol 7
 * @throws {MissingChartError}
 */
async function putChanges(state) {
    const base = bases.get(state);
    const page = piecesOf(state);
    const tx = db.transaction([CHARTS, SYNC], 'readwrite');
    const charts = tx.objectStore(CHARTS);
    const syncStore = tx.objectStore(SYNC);
    const [stored, held] = await Promise.all([charts.get(state.id), syncStore.get(state.id)]);
    if (!stored) throw new MissingChartError();
    if (stored._schemaVersion > CURRENT_SCHEMA_VERSION) throw new NewerSchemaError(stored._schemaVersion);
    const record = held ?? (isFromProtocol7(stored) ? null : newRecord({ id: state.id, identityKey: stored.publicKey }));
    let written = new Map();
    if (isFromProtocol7(stored)) {
        const data = serializeChart(state.id, state);
        Object.assign(data, { _v: stored._v, tags: stored.tags });
        stampSections(data, stored);
        charts.put(data);
        if (record) syncStore.put({ ...record, dirty: true });
    } else {
        const changes = changesSince(base?.pieces ?? new Map(), page);
        if (changes.size) {
            expandChart(stored);
            const now = serverNow();
            const lastMs = record.lastMs > now + HOUR_MS ? Math.floor(now) : record.lastMs;
            const result = writeOwnChanges(stored, changes, { now, lastMs });
            ({ written } = result);
            stored.lastModified = Math.floor(Date.now() / 1000);
            compactChart(stored);
            charts.put(stored);
            syncStore.put({ ...record, lastMs: result.lastMs, unsent: noteUnsent(record, written) });
        }
    }
    await tx.done;
    bases.set(state, baseAfterSave(base, page, written));
    return record;
}

/**
 * @param {object} data
 * @returns {object}
 */
function deserializeChart(data) {
    const { _v, _deleted, ...fields } = data;
    const state = { ...createChartState(), ...fields };
    reviveDates(state);
    return state;
}

/** Dates are text wherever a chart is stored or sent. @param {object} state */
export function reviveDates(state) {
    state.Silos = deserializeSilos(state.Silos);
    for (const cut of Object.values(state.LineCuts || {})) {
        if (cut.date && !(cut.date instanceof Date)) cut.date = new Date(cut.date);
    }
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isTextOrAbsent = value => value === undefined || value === null || typeof value === 'string';
const SETTINGS = [
    'legend', 'fanOffset', 'credits', 'seriesVisibility', 'fitDefaults', 'lineVisibility', 'lineVisibility.grid', 'lineVisibility.hiddenTrendlines',
    'lineVisibility.hiddenAimLines', 'lineVisibility.hiddenPhaseLines', 'lineStyles', 'lineStyles.phase', 'lineStyles.aim', 'lineStyles.trend',
];
const isDrawableLine = line => isRecord(line) && isRecord(line.style) && isTextOrAbsent(line.text);
const isUsableRow = row => isRecord(row) && isTextOrAbsent(row.onXAgg) && isTextOrAbsent(row.seriesName)
    && (row.acrossXAgg === undefined || row.acrossXAgg === null || (isRecord(row.acrossXAgg) && typeof row.acrossXAgg.fn === 'string'))
    && (row.combine === undefined || isUsableCombine(row.combine));

/**
 * Leave out what the page can't draw, which someone else's client may have written. The stored chart keeps it.
 * @param {object} state
 */
function leaveOutUnusable(state) {
    const usable = (record, test) => Object.fromEntries(Object.entries(isRecord(record) ? record : {}).filter(([, value]) => test(value)));
    const defaults = createChartState();
    const at = (root, path) => path.reduce((value, name) => value?.[name], root);
    for (const setting of SETTINGS) {
        const path = setting.split('.');
        if (!isRecord(at(state, path))) at(state, path.slice(0, -1))[path.at(-1)] = at(defaults, path);
    }
    for (const collection of ['PhaseLines', 'TextNotes']) state[collection] = usable(state[collection], isDrawableLine);
    state.AimLines = usable(state.AimLines, line => isDrawableLine(line) && [line.y1, line.y2].every(y => typeof (y ?? 0) === 'number'));
    state.CelLines = usable(state.CelLines, line => isDrawableLine(line) && isRecord(line.fitParams) && (line.fitMethod !== 'Power law' || typeof line.fitParams.slope === 'number'));
    state.LineCuts = usable(state.LineCuts, isRecord);
    for (const [id, rows] of Object.entries(state.traceStyles)) state.traceStyles[id] = usable(rows, isUsableRow);
    state.notes = (state.notes ?? []).filter(note => isRecord(note) && isTextOrAbsent(note.text));
}

/** @param {object} state */
function normaliseChart(state) {
    leaveOutUnusable(state);
    state.chartCapacity = (CHART_TYPE_CONFIG[state.chartType] || CHART_TYPE_CONFIG.Daily).capacity;
    const { chartWindow, yDecades } = normalisedDimensions(state);
    state.chartWindow = chartWindow;
    state.yDecades = yDecades;
    ensureSiloStartDates(state);
    ensureSiloOrigins(state);
}

/**
 * @param {object} data
 * @returns {Promise<boolean>}
 */
async function upgradeRecord(data) {
    expandChart(data);
    const migrated = await migrateChart(data);
    return clampCredits(data) || migrated;
}

/**
 * @param {object} data
 * @returns {object}
 */
function chartFromData(data) {
    const state = deserializeChart(data);
    normaliseChart(state);
    return state;
}

/**
 * @param {object} record
 * @returns {Promise<object>}
 */
export async function chartFromRecord(record) {
    const data = structuredClone(record);
    await upgradeRecord(data);
    return chartFromData(data);
}

export async function initStorage() {
    if (db) return true;

    try {
        db = await openChartsDb();
        await loadServerClock();

        subscribeToEvents();
        return true;
    } catch (error) {
        console.error('[Storage] Init failed:', error);
        eventBus.emit(EVENTS.STORAGE_ERROR, { operation: 'init', error });
        return false;
    }
}

/**
 * @param {object} state
 * @param {{identity: object, sync: boolean}} options to try again with when it fails
 * @returns {Promise<object|null>} the chart's `sync` record
 */
async function saveChart(state, options) {
    if (!db) {
        if (!isEmbedMode()) {
            console.warn('[Storage] Database not initialized');
        }
        return null;
    }

    try {
        const record = await putChanges(state);
        failedSaves.delete(state);
        isFailing = false;
        return record;
    } catch (error) {
        console.error('[Storage] Save failed:', error);
        if (!(error instanceof MissingChartError)) failedSaves.set(state, options);
        const repeated = isFailing;
        isFailing = true;
        eventBus.emit(EVENTS.STORAGE_ERROR, { operation: 'save', error, repeated });
        return null;
    }
}

/**
 * One at a time: each save builds on the base the one before it left.
 * @param {object} state
 * @param {{identity: object, sync: boolean}} options
 * @returns {Promise<object|null>}
 */
function saveInOrder(state, options) {
    lastSave = lastSave.then(() => (state.id ? saveChart(state, options) : null));
    return lastSave;
}

/**
 * Bring a stored chart, and its changes not sent yet, to the current schema before the page uses it.
 * @param {string} id
 * @returns {Promise<object|null>} the chart, expanded
 */
async function upgradeStored(id) {
    const data = await db.get(CHARTS, id);
    if (!data) return null;
    if (!isFromProtocol7(data)) {
        const { content } = await changeHeld(chartHolder(id), ({ record, content: chart }) => {
            clampCredits(chart);
            return { record: record ?? newRecord({ id, identityKey: chart.publicKey }), content: chart };
        });
        return content;
    }
    if (await upgradeRecord(data)) {
        const stored = { ...data };
        compactChart(stored);
        await db.put(CHARTS, stored);
    }
    return data;
}

/** @returns {Promise<{last: Promise}>} what `hasNewEdits` compares with */
async function finishSaves() {
    await flushPendingSave();
    const last = lastSave;
    await last;
    return { last };
}

/**
 * What is read from storage must hold every edit made so far, or showing it would undo those made meanwhile.
 * @param {{last: Promise}} saves from `finishSaves`, before the read
 * @returns {boolean}
 */
function hasNewEdits({ last }) {
    eventBus.emit(EVENTS.STORAGE_SAVE_REQUESTED);
    return pendingSaves.has(chartState) || lastSave !== last;
}

/**
 * @param {string} id
 * @returns {Promise<object|null>}
 */
export async function loadChart(id) {
    if (!db) {
        console.warn('[Storage] Database not initialized');
        return null;
    }

    try {
        const isReload = chartState.id === id;
        let data;
        let saves;
        do {
            if (isReload) saves = await finishSaves();
            data = await upgradeStored(id);
        } while (isReload && data && hasNewEdits(saves));

        if (!data) {
            console.warn(`[Storage] Chart not found: ${id}`);
            return null;
        }

        const state = chartFromData(data);
        state.id = id;
        setActiveChart(state);
        bases.set(state, { ...baseOf(data), pieces: piecesOf(state) });
        undoStack.reset(state);

        eventBus.emit(EVENTS.STORAGE_CHART_LOADED, { id, name: state.chartName });
        return state;
    } catch (error) {
        console.error('[Storage] Load failed:', error);
        if (error instanceof NewerSchemaError) sessionStorage.setItem('scc-share-error', error.message);
        eventBus.emit(EVENTS.STORAGE_ERROR, { operation: 'load', error });
        return null;
    }
}

/**
 * After sync changed the stored copy of the open chart: take it into `chartState`, and load it afresh when it was replaced.
 * @param {string} id
 * @param {boolean} [replaced]
 * @returns {Promise<boolean>} false when the chart is gone
 */
export async function followStored(id, replaced = false) {
    if (replaced) await flushPendingSave();
    if (!replaced && await takeReceived(id)) {
        eventBus.emit(EVENTS.STORAGE_CHART_LOADED, { id: chartState.id, name: chartState.chartName });
        return true;
    }
    return !!await loadChart(id);
}

/**
 * Show on the open page what sync wrote into its stored chart.
 * @param {string} id
 * @returns {Promise<boolean>} false when the chart is gone or was replaced, so it has to be loaded again
 */
export async function takeReceived(id) {
    let content;
    let saves;
    do {
        saves = await finishSaves();
        ({ content } = await readHeld(chartHolder(id)));
    } while (hasNewEdits(saves));
    const state = chartState;
    const base = bases.get(state);
    if (!content || state.id !== id || !base || isFromProtocol7(state) || isFromProtocol7(content)) return false;
    const changes = receivedSince(content, base);
    const unsaved = [...changesSince(base.pieces, piecesOf(state)).keys()].filter(key => !changes.has(key) && !PIECES_DRAWING_WRITES.has(key));
    writePieces(state, changes, content._v);
    for (const field of [...HEADER_FIELDS, 'lastModified']) state[field] = content[field];
    reviveDates(state);
    normaliseChart(state);
    undoStack.receive(state, changes, content._v);
    const pieces = piecesOf(state);
    for (const key of unsaved) {
        if (base.pieces.has(key)) pieces.set(key, base.pieces.get(key));
        else pieces.delete(key);
    }
    bases.set(state, baseOf(content, pieces));
    return true;
}

/**
 * @param {object|null} identity
 * @returns {Promise<Array>}
 */
export async function listCharts(identity) {
    if (!db) {
        console.warn('[Storage] Database not initialized');
        return [];
    }

    try {
        const [all, records, teams, contacts] = await Promise.all([
            db.getAll(STORE_NAME), db.getAll(SYNC), identity ? teamsOf(identity) : new Map(), identity ? contactsOf(identity) : new Map(),
        ]);
        const recordOf = new Map(records.map(record => [record.id, record]));
        const itemOf = (chart) => {
            try {
                return listItem(chart, recordOf.get(chart.id), identity, teams, contacts);
            } catch (error) {
                console.error(`[Storage] Chart ${chart.id} can't be listed:`, error);
                return null;
            }
        };
        return all.map(itemOf).filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt);
    } catch (error) {
        console.error('[Storage] List failed:', error);
        eventBus.emit(EVENTS.STORAGE_ERROR, { operation: 'list', error });
        return [];
    }
}

/**
 * What the chart list shows of a chart, or null when it isn't this identity's.
 * @param {object} chart
 * @param {object|undefined} record
 * @param {object|null} identity
 * @param {Map<string, object>} teams
 * @param {Map<string, import('../../Server/contacts.js').Contact>} contacts
 * @returns {object|null}
 */
function listItem(chart, record, identity, teams, contacts) {
    const me = identity?.publicKey ?? null;
    if (me && !hasChart(chart, record, me, teams)) return null;
    const state = record && !isProtocol7Record(record) ? stateOf(record) : null;
    const owned = isChartOwner(chart, identity);
    const [throughTeam] = state && me && !owned && !state.members[me] ? teamsGivingAccess(state, me, teams) : [];
    // Others may have written any of this, and one chart must not keep the list from showing the rest.
    const textOf = value => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');
    const nameOf = npub => contacts.get(npub)?.label || textOf(chart.memberNames?.[npub]);
    const teamName = id => teams.get(id)?.name || textOf(chart.teamNames?.[id]);
    return {
        id: chart.id,
        chartName: textOf(chart.chartName),
        chartType: textOf(chart.chartType),
        minuteChart: chart.minuteChart,
        binDay: chart.binDay,
        lastEntry: chart.hasTimestamps && Array.isArray(chart.series?.xValues) ? chart.series.xValues.reduce((last, x) => (x > last ? x : last), 0) || null : null,
        updatedAt: chart.lastModified,
        createdAt: chart._createdAt,
        credits: [0, 1].map(line => textOf(chart.credits?.[line])),
        tags: Array.isArray(chart.tags) ? chart.tags.filter(tag => typeof tag === 'string') : [],
        shared: chart.shared || false,
        acceptingEdits: mayEditChart(chart, identity),
        owned,
        isOwner: !!(chart.shared && me && chart.publicKey === me),
        owner: chart.publicKey,
        ownerName: contacts.get(chart.publicKey)?.label || textOf(chart.ownerName),
        members: Object.entries(state?.members ?? {}).map(([npub, { role: memberRole }]) => ({ npub, name: nameOf(npub), role: memberRole })),
        teams: Object.entries(state?.teams ?? {}).map(([id, team]) => ({ id, name: teamName(id), role: team.role })),
        throughTeam: throughTeam ? teamName(throughTeam) || 'a team' : null,
        requests: record?.requests?.length ?? 0,
        newMessages: chart.shared && mayEditChart(chart, identity) ? newMessages(chart.notes, record, me).length : 0,
        ended: record?.ended ?? null,
        stopped: record?.stopped ?? null,
        waitsForOwner: !owned && isFromProtocol7(chart),
        moved: !!record?.moved,
        mode: record?.mode ?? (chart.acceptingEdits ? 'edit' : 'view'),
    };
}

/**
 * @returns {Promise<string[]>}
 */
export async function listChartIds() {
    return db ? db.getAllKeys(STORE_NAME) : [];
}

/**
 * @returns {Promise<Array<object>>}
 */
export async function getChartRecords() {
    return db ? db.getAll(STORE_NAME) : [];
}

/**
 * @param {string} id
 * @returns {Promise<object|undefined>}
 */
export async function getChartRecord(id) {
    return db ? db.get(STORE_NAME, id) : undefined;
}

/**
 * Remove the local copy and tell the server: the owner deletes it for everyone, anyone else leaves.
 * @param {string} id
 * @param {Object} identity
 * @returns {Promise<boolean>}
 */
export async function deleteChart(id, identity) {
    return removeStored(id, identity, removeOrLeaveChart);
}

/**
 * @param {string} id
 * @param {Object} identity
 * @param {(id: string, identity: Object) => Promise<void>} remove
 * @returns {Promise<boolean>}
 */
async function removeStored(id, identity, remove) {
    if (!db) {
        console.warn('[Storage] Database not initialized');
        return false;
    }

    try {
        const record = await db.get(SYNC, id);
        if (chartState.id === id) chartState.id = null;
        if (isProtocol7Record(record)) await removeProtocol7Chart(id, identity);
        else await remove(id, identity);

        eventBus.emit(EVENTS.STORAGE_CHART_DELETED, { id });
        return true;
    } catch (error) {
        console.error('[Storage] Delete failed:', error);
        eventBus.emit(EVENTS.STORAGE_ERROR, { operation: 'delete', error });
        return false;
    }
}

/**
 * Like `deleteChart` for each, but the server is told of all of them together, after this returns.
 * @param {string[]} ids
 * @param {Object} identity
 */
export async function deleteCharts(ids, identity) {
    for (const id of ids) await removeStored(id, identity, removeOrLeaveHere);
    flush(identity).catch(err => console.warn('[Sync] Will retry:', err));
}

/**
 * @param {string} name
 * @param {string} chartType
 * @param {boolean} minuteChart
 * @param {string[]} [tags]
 * @returns {Promise<string|null>}
 */
export async function createChart(name, chartType, minuteChart, tags = []) {
    if (!db) {
        console.warn('[Storage] Database not initialized');
        return null;
    }

    if (!name || !name.trim()) {
        console.warn('[Storage] Chart name required');
        return null;
    }

    const chartId = crypto.randomUUID();
    const now = Math.floor(Date.now() / 1000);

    // In-memory cache first, fall back to a direct IndexedDB read if it isn't
    // populated yet (e.g. this runs before initServerSync() has completed)
    let publicKey = getActivePublicKey();
    if (!publicKey) {
        const primary = await getPrimaryIdentity();
        publicKey = primary?.nostrPublicKey || null;
    }
    if (!publicKey) {
        console.error('[Storage] No public key available — cannot create chart');
        return null;
    }

    const capacity = CHART_TYPE_CONFIG[chartType]?.capacity || 280;
    const state = Object.assign(createChartState(), {
        chartType,
        minuteChart,
        chartName: name.trim(),
        publicKey,
        tags,
        hasTimestamps: false,
        chartCapacity: capacity,
        chartWindow: capacity / 2,
        yDecades: defaultYDecades(minuteChart),
        _createdAt: now
    });
    const startDate = alignStartDate(state, new Date());
    if (chartType !== 'MinuteXUnit' && chartType !== 'Intraday') {
        startDate.setHours(0, 0, 0, 0);
    }
    state.Silos = [{
        id: 0,
        label: null,
        startDate,
        labelOrientation: SILO_LABEL_DEFAULT_ORIENTATION,
        labelPosition: SILO_LABEL_DEFAULT_POSITION,
        labelCustomPosition: null,
        labelFontSize: SILO_LABEL_DEFAULT_FONT_SIZE,
        labelColor: SILO_LABEL_DEFAULT_COLOR
    }];
    const data = serializeChart(chartId, state);

    try {
        expandChart(data);
        await putNewChart(data, publicKey);
        return chartId;
    } catch (error) {
        console.error('[Storage] Create failed:', error);
        eventBus.emit(EVENTS.STORAGE_ERROR, { operation: 'create', error });
        return null;
    }
}

/**
 * @param {object} chartData
 * @param {object} identity
 * @returns {Promise<string|null>}
 */
export async function importChart(chartData, identity) {
    if (!db) {
        console.warn('[Storage] Database not initialized');
        return null;
    }

    if (!chartData || typeof chartData !== 'object') {
        console.warn('[Storage] Invalid chart data');
        return null;
    }

    try {
        return await putOwnChart(chartData, identity);
    } catch (error) {
        console.error('[Storage] Import failed:', error);
        eventBus.emit(EVENTS.STORAGE_ERROR, { operation: 'import', error });
        return null;
    }
}

/** The same chart as a new one of its own, such as a copy or what someone removed from it kept. */
export async function copyChart(chart, identity, chartName = chart.chartName) {
    const own = (await Promise.all([getPrimaryIdentity(), getSubIdentities()])).flat().filter(Boolean);
    const owned = own.some(({ nostrPublicKey }) => isChartOwner(chart, { publicKey: nostrPublicKey }));
    const tags = owned ? chart.tags : (await labelsOfCharts([{ id: chart.id, owned, tags: chart.tags }])).get(chart.id);
    const id = await importChart({ ...chart, chartName, tags, notes: withoutMessages(chart.notes) }, identity);
    if (!id) throw new Error('The copy could not be stored');
    return id;
}

/**
 * @param {object} state
 * @param {Object} identity
 * @param {boolean} [sync=true]
 * @param {boolean} [immediate=false]
 */
export async function saveAndSync(state, identity, sync = true, immediate = false) {
    if (!state.id) return;
    const record = await saveInOrder(state, { identity, sync });
    if (record) eventBus.emit(EVENTS.STORAGE_CHART_SAVED);
    if (record && identity) noteChartChanged(identity, state.id).catch(err => console.warn('[Galleries]', err));
    if (!sync || !isInitialized(identity) || !record) return;
    const sender = await identityHolding(record, identity);
    if (immediate) await flush(sender);
    else if (state.shared) {
        // First, or the flush takes the messages along when it is due.
        sendMessagesSoon(sender);
        scheduleFlush(sender, 0);
    }
    else if (isSyncEnabled()) scheduleFlush(sender, PRIVATE_PUSH_DELAY_MS);
    startSyncWatch(identity);
}

/**
 * @param {object} state
 * @param {Object} identity
 * @param {boolean} sync
 */
function debouncedSaveToIndexedDB(state, identity, sync) {
    if (saveTimeout) {
        clearTimeout(saveTimeout);
        pendingSaves.set(state, { identity, sync: sync || !!pendingSaves.get(state)?.sync });
    } else {
        saveAndSync(state, identity, sync);
    }
    saveTimeout = setTimeout(savePending, SAVE_DEBOUNCE_MS);
}

/** @returns {Promise<*>} */
function savePending() {
    saveTimeout = null;
    // A reload of the chart replaced this object; saving it would overwrite the record the reload brought in.
    const replaced = state => state !== chartState && state.id === chartState.id;
    const saves = [...pendingSaves].filter(([state]) => !replaced(state))
        .map(([state, { identity, sync }]) => saveAndSync(state, identity, sync));
    pendingSaves.clear();
    return Promise.all([...saves, lastSave]);
}

/** @returns {Promise<void>} */
export async function flushPendingSave() {
    eventBus.emit(EVENTS.STORAGE_SAVE_REQUESTED);
    clearTimeout(saveTimeout);
    for (const [state, options] of failedSaves) if (!pendingSaves.has(state)) pendingSaves.set(state, options);
    failedSaves.clear();
    await savePending();
}

/**
 * @param {object} state
 * @param {boolean} sync
 */
function onMutation(state, sync) {
    const identity = getActiveIdentity();
    if (!mayEditChart(state, identity)) return;
    if (!state.id) {
        console.warn('[Storage] No chart ID - chart should be created before mutations');
        return;
    }
    debouncedSaveToIndexedDB(state, identity, sync);
}

function flushActiveIdentity() {
    flush(getActiveIdentity()).catch(err => console.warn('[Storage] Flush failed:', err));
}

function subscribeToEvents() {
    // data?.save comes from the emit payload — emitters pass { save: false } to suppress persistence
    eventBus.subscribeToCategory(EVENT_CATEGORIES.STATE_MUTATING, ({ data }) => {
        if (data?.save !== false) onMutation(chartState, true);
    }, true);

    // PRESENTATION events (visibility toggles): always save locally, only sync for shared charts
    eventBus.subscribeToCategory(EVENT_CATEGORIES.PRESENTATION, ({ data }) => {
        if (data?.save !== false) onMutation(chartState, chartState.shared);
    }, true);

    eventBus.subscribe(EVENTS.SYNC_READY, flushActiveIdentity);
    eventBus.subscribe(EVENTS.SYNC_SERVER_RECONNECTED, flushActiveIdentity);
    window.addEventListener('online', flushActiveIdentity);

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            flushPendingSave().then(flushActiveIdentity);
        }
    });
}
