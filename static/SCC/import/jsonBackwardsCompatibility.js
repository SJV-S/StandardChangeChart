import {
    DEFAULT_BIN_DAY, CHART_TYPE_CONFIG, SILO_BLOCK_UNITS, SILO_UNDIVIDED,
    SILO_LABEL_DEFAULT_ORIENTATION, SILO_LABEL_DEFAULT_POSITION,
    SILO_LABEL_DEFAULT_FONT_SIZE, SILO_LABEL_DEFAULT_COLOR, defaultErrorTraceConfig, defaultTimingTraceConfig,
    defaultYDecades, DEFAULT_CELERATION_ZOOM, SPREAD_DEFAULTS, TREND_LABEL_DEFAULT_POSITION
} from '../config.js';
import { isCountSeriesId, getCountSeriesIds } from '../series/countSeries.js';
import { SERIES_MARKER_STYLES } from '../config.js';
import { fillRowIds } from '../series/rowIds.js';
import { PROTOCOL_7_MARK, emptyChart, fillNoteIds, fullStateOf, mergePieces, versionCountSeries } from '../storage/pieces.js';

export const CURRENT_SCHEMA_VERSION = 34;

export class NewerSchemaError extends Error {
    /** @param {number} version */
    constructor(version) {
        super('This chart was saved by a newer version of the app. Update the app to open it.');
        this.name = 'NewerSchemaError';
        this.version = version;
    }
}

async function migrate_0_to_1(chart) {
    let modified = false;
    const traceStyles = chart.traceStyles;
    if (!traceStyles) return modified;

    const keyMapping = {};

    function convertSeries(seriesKey, configs) {
        if (!configs || typeof configs !== 'object') return;

        const oldKeys = Object.keys(configs);
        // Already migrated if keys are numeric
        if (oldKeys.length > 0 && oldKeys.every(k => /^\d+$/.test(k))) return;

        const mapping = {};
        let counter = 0;
        const newConfigs = {};

        for (const aggType of oldKeys) {
            const id = String(counter);
            mapping[aggType] = id;
            newConfigs[id] = {
                ...configs[aggType],
                onXAgg: aggType,
                acrossXAgg: null
            };
            counter++;
        }

        // Replace in-place
        for (const key of oldKeys) delete configs[key];
        Object.assign(configs, newConfigs);

        keyMapping[seriesKey] = mapping;
        modified = true;
    }

    // Fixed series
    for (const seriesKey of ['corrects', 'errors', 'timing']) {
        if (traceStyles[seriesKey]) {
            convertSeries(seriesKey, traceStyles[seriesKey]);
        }
    }

    // Misc series
    if (traceStyles.misc && typeof traceStyles.misc === 'object') {
        for (const miscId of Object.keys(traceStyles.misc)) {
            convertSeries(miscId, traceStyles.misc[miscId]);
        }
    }

    // Remap seriesVisibility keys
    if (chart.seriesVisibility && modified) {
        const oldVis = { ...chart.seriesVisibility };
        const newVis = {};

        for (const [oldKey, value] of Object.entries(oldVis)) {
            // Parse "corrects_raw" → baseKey="corrects", aggPart="raw"
            const underscoreIdx = oldKey.indexOf('_');
            if (underscoreIdx === -1) {
                // No underscore — keep as-is
                newVis[oldKey] = value;
                continue;
            }

            const baseKey = oldKey.slice(0, underscoreIdx);
            const aggPart = oldKey.slice(underscoreIdx + 1);

            const mapping = keyMapping[baseKey];
            if (mapping && mapping[aggPart] !== undefined) {
                newVis[`${baseKey}_${mapping[aggPart]}`] = value;
            } else {
                // No mapping found — keep as-is (shouldn't happen for well-formed data)
                newVis[oldKey] = value;
            }
        }

        chart.seriesVisibility = newVis;
    }

    return modified;
}

async function migrate_1_to_2(chart) {
    if (Array.isArray(chart.collaborators)) return false;
    chart.collaborators = [];
    return true;
}

async function migrate_2_to_3(chart) {
    if (!chart.CelLines || !chart.CelLines.settings) return false;
    delete chart.CelLines.settings;
    return true;
}

async function migrate_3_to_4(chart) {
    let modified = false;
    const traceStyles = chart.traceStyles;
    if (!traceStyles) return modified;

    function addDetrendToConfigs(configs) {
        if (!configs || typeof configs !== 'object') return;
        for (const aggId of Object.keys(configs)) {
            const cfg = configs[aggId];
            if (cfg && typeof cfg === 'object' && !('detrend' in cfg)) {
                cfg.detrend = null;
                modified = true;
            }
        }
    }

    // Fixed series
    for (const seriesKey of ['corrects', 'errors', 'timing']) {
        if (traceStyles[seriesKey]) {
            addDetrendToConfigs(traceStyles[seriesKey]);
        }
    }

    // Misc series (nested: misc[miscId][aggId])
    if (traceStyles.misc && typeof traceStyles.misc === 'object') {
        for (const miscId of Object.keys(traceStyles.misc)) {
            addDetrendToConfigs(traceStyles.misc[miscId]);
        }
    }

    return modified;
}

async function migrate_4_to_5(chart) {
    if (!chart.CelLines || typeof chart.CelLines !== 'object') return false;
    let modified = false;
    for (const entry of Object.values(chart.CelLines)) {
        if (entry && typeof entry === 'object' && !('aggId' in entry)) {
            entry.aggId = '0';
            modified = true;
        }
    }
    return modified;
}

async function migrate_5_to_6(chart) {
    if (!chart.seriesVisibility || typeof chart.seriesVisibility !== 'object') return false;

    const flat = chart.seriesVisibility;
    const keys = Object.keys(flat);
    if (keys.length === 0) return false;

    // Check if already nested (first value is an object, not a boolean)
    const firstVal = flat[keys[0]];
    if (firstVal !== null && typeof firstVal === 'object') return false;

    const nested = {};
    for (const [compoundKey, value] of Object.entries(flat)) {
        const idx = compoundKey.lastIndexOf('_');
        if (idx === -1) continue; // malformed — skip
        const baseKey = compoundKey.slice(0, idx);
        const aggId = compoundKey.slice(idx + 1);
        if (!nested[baseKey]) nested[baseKey] = {};
        nested[baseKey][aggId] = value;
    }

    chart.seriesVisibility = nested;
    return true;
}

async function migrate_6_to_7(chart) {
    let modified = false;

    // Add fitDefaults if missing
    if (!chart.fitDefaults) {
        chart.fitDefaults = {};
        modified = true;
    }

    // Migrate CelLines entries
    if (chart.CelLines && typeof chart.CelLines === 'object') {
        for (const entry of Object.values(chart.CelLines)) {
            if (!entry || typeof entry !== 'object') continue;
            if ('fitParams' in entry) continue; // already migrated

            const isPowerLaw = entry.fitMethod === 'Power law' && entry.powerLawParams;

            if (isPowerLaw) {
                entry.fitParams = {
                    slope: entry.powerLawParams.slope,
                    intercept: entry.powerLawParams.intercept
                };
            } else {
                entry.fitParams = {
                    slope: entry.slope,
                    intercept: entry.intercept
                };
            }

            delete entry.slope;
            delete entry.intercept;
            delete entry.powerLawParams;
            modified = true;
        }
    }

    return modified;
}

async function migrate_7_to_8(chart) {
    if (chart.chartType !== 'Daily') return false;
    if (!chart.startDate) return false;

    const d = new Date(chart.startDate);
    // Use local date components to avoid timezone-boundary issues (mirrors parseLocalDate)
    const local = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const dayOfWeek = local.getDay(); // 0=Sun, 1=Mon, ..., 6=Sat
    if (dayOfWeek === 0) return false; // already Sunday — nothing to do

    local.setDate(local.getDate() - dayOfWeek);
    chart.startDate = local.toISOString();
    return true;
}

async function migrate_8_to_9(chart) {
    if (typeof chart.chartUrl === 'string') return false;
    chart.chartUrl = 'measurementcounts.com';
    return true;
}

async function migrate_9_to_10(chart) {
    if (!chart.legend || 'customPosition' in chart.legend) return false;
    chart.legend.customPosition = null;
    return true;
}

async function migrate_10_to_11(chart) {
    if (chart.fanOffset && typeof chart.fanOffset.x === 'number' && typeof chart.fanOffset.y === 'number') return false;
    chart.fanOffset = { x: 0, y: 0 };
    return true;
}

async function migrate_11_to_12(chart) {
    if (!chart.CelLines || typeof chart.CelLines !== 'object') return false;
    let modified = false;
    for (const entry of Object.values(chart.CelLines)) {
        if (entry && typeof entry === 'object' && !('bouncePercentileLower' in entry)) {
            entry.bouncePercentileLower = 5;
            entry.bouncePercentileUpper = 95;
            modified = true;
        }
    }
    return modified;
}

async function migrate_12_to_13(chart) {
    if (!chart.CelLines || typeof chart.CelLines !== 'object') return false;
    let modified = false;
    for (const entry of Object.values(chart.CelLines)) {
        if (entry && typeof entry === 'object' && entry.bounceEnvelope === '5-95 percentile') {
            entry.bounceEnvelope = 'Percentile';
            modified = true;
        }
    }
    return modified;
}

async function migrate_13_to_14(chart) {
    let modified = false;

    function addNotesToConfigs(configs) {
        if (!configs || typeof configs !== 'object') return;
        for (const aggId of Object.keys(configs)) {
            const cfg = configs[aggId];
            if (cfg && typeof cfg === 'object' && !('notes' in cfg)) {
                cfg.notes = '';
                modified = true;
            }
        }
    }

    const traceStyles = chart.traceStyles;
    if (traceStyles) {
        for (const seriesKey of ['corrects', 'errors', 'timing']) {
            if (traceStyles[seriesKey]) addNotesToConfigs(traceStyles[seriesKey]);
        }
        if (traceStyles.misc && typeof traceStyles.misc === 'object') {
            for (const miscId of Object.keys(traceStyles.misc)) {
                addNotesToConfigs(traceStyles.misc[miscId]);
            }
        }
    }

    if (!Array.isArray(chart.notes)) {
        chart.notes = [];
        modified = true;
    }

    return modified;
}

async function migrate_14_to_15(chart) {
    if (!chart.TextNotes || typeof chart.TextNotes !== 'object') {
        chart.TextNotes = {};
        return true;
    }
    return false;
}

async function migrate_15_to_16(chart) {
    const lv = chart.lineVisibility;

    if (!lv || typeof lv !== 'object' || Array.isArray(lv)) {
        chart.lineVisibility = {
            phase: true,
            aim: true,
            change: true,
            grid: { dateLines: true, countLines: true, minorGrid: true }
        };
        return true;
    }

    let modified = false;

    for (const key of ['phase', 'aim', 'change']) {
        if (typeof lv[key] !== 'boolean') {
            lv[key] = true;
            modified = true;
        }
    }

    if (typeof lv.grid === 'boolean') {
        const wasOn = lv.grid;
        lv.grid = { dateLines: wasOn, countLines: wasOn, minorGrid: wasOn };
        modified = true;
    } else if (!lv.grid || typeof lv.grid !== 'object' || Array.isArray(lv.grid)) {
        lv.grid = { dateLines: true, countLines: true, minorGrid: true };
        modified = true;
    } else {
        for (const key of ['dateLines', 'countLines', 'minorGrid']) {
            if (typeof lv.grid[key] !== 'boolean') {
                lv.grid[key] = false;
                modified = true;
            }
        }
    }

    return modified;
}

async function migrate_16_to_17(chart) {
    if (typeof chart.creditColor === 'string' && chart.creditColor) return false;
    chart.creditColor = '#05c3de';
    return true;
}

async function migrate_17_to_18(chart) {
    if (chart.chartType !== 'Weekly') return false;
    if (Number.isInteger(chart.binDay)) return false;
    chart.binDay = DEFAULT_BIN_DAY;
    return true;
}

async function migrate_18_to_19(chart) {
    if (Array.isArray(chart.Silos)) return false;

    chart.siloMode = 'timeSlice';
    chart.siloCount = 1;
    // One silo spanning the whole capacity by derivation — it stores no width.
    chart.Silos = [{ id: 0, label: null, startDate: chart.startDate ?? null }];

    // The origin now lives on silo 0. `delete` on an absent key is a no-op, so
    // this stays idempotent on its own account as well as via the guard above.
    delete chart.startDate;

    // Every existing point and line belongs to the one silo that now exists.
    const stampPair = (collection, fieldA, fieldB) => {
        for (const entry of Object.values(collection || {})) {
            if (!entry || typeof entry !== 'object') continue;
            entry[fieldA] = 0;
            entry[fieldB] = 0;
        }
    };
    stampPair(chart.PhaseLines, 'verticalLineSiloId', 'horizontalEndSiloId');
    stampPair(chart.AimLines, 'siloId1', 'siloId2');
    stampPair(chart.CelLines, 'siloId1', 'siloId2');

    for (const entry of Object.values(chart.LineCuts || {})) {
        if (entry && typeof entry === 'object') entry.siloId = 0;
    }
    for (const entry of Object.values(chart.TextNotes || {})) {
        if (entry && typeof entry === 'object') entry.siloId = 0;
    }

    if (chart.series) {
        chart.series.siloIds = Array(chart.series.xValues?.length || 0).fill(0);
    }

    return true;
}

async function migrate_19_to_20(chart) {
    if (!Array.isArray(chart.Silos)) return false;

    let changed = false;
    for (const silo of chart.Silos) {
        if (!silo || typeof silo !== 'object') continue;
        if (silo.labelOrientation === undefined) {
            silo.labelOrientation = SILO_LABEL_DEFAULT_ORIENTATION;
            changed = true;
        }
        if (silo.labelPosition === undefined) {
            silo.labelPosition = SILO_LABEL_DEFAULT_POSITION;
            changed = true;
        }
        if (silo.labelCustomPosition === undefined) {
            silo.labelCustomPosition = null;
            changed = true;
        }
    }
    return changed;
}

async function migrate_20_to_21(chart) {
    if (!Array.isArray(chart.Silos)) return false;

    let changed = false;
    for (const silo of chart.Silos) {
        if (!silo || typeof silo !== 'object') continue;
        if (silo.labelFontSize === undefined) {
            silo.labelFontSize = SILO_LABEL_DEFAULT_FONT_SIZE;
            changed = true;
        }
        if (silo.labelColor === undefined) {
            silo.labelColor = SILO_LABEL_DEFAULT_COLOR;
            changed = true;
        }
    }
    return changed;
}

async function migrate_21_to_22(chart) {
    if (chart.siloWidthUnits !== undefined) return false;

    const cfg = CHART_TYPE_CONFIG[chart.chartType] || CHART_TYPE_CONFIG.Daily;
    const totalUnits = Math.round(cfg.capacity / cfg.unit);
    const stored = chart.siloCount;

    if (!Number.isInteger(stored) || stored <= 1) {
        chart.siloWidthUnits = SILO_UNDIVIDED;
    } else {
        // siloWindowUnits(): the window in units, blocked down, falling back to
        // the whole chart when there is no usable window.
        const raw = Math.round((chart.chartWindow || 0) / cfg.unit);
        const capped = (!Number.isFinite(raw) || raw < SILO_BLOCK_UNITS)
            ? totalUnits
            : Math.min(totalUnits, raw);
        const windowUnits = capped - (capped % SILO_BLOCK_UNITS);

        // widthForSilosInView(): the widest whole block fitting `stored` of
        // them in that window.
        const blocks = Math.floor(windowUnits / (SILO_BLOCK_UNITS * stored));
        const width = Math.max(SILO_BLOCK_UNITS, SILO_BLOCK_UNITS * blocks);

        // A length that spans the chart is the undivided chart, and only the
        // sentinel says so — the ladder stops below the capacity.
        chart.siloWidthUnits = width >= totalUnits ? SILO_UNDIVIDED : width;
    }

    delete chart.siloCount;
    return true;
}

/**
 * Incorrects and timing drew as text glyphs that ignored markerSymbol; they now use
 * the shared marker path, so each gets the symbol and size that reproduce that look.
 * @param {object} chart
 * @returns {Promise<boolean>}
 */
async function migrate_22_to_23(chart) {
    const traceStyles = chart.traceStyles;
    if (!traceStyles) return false;

    let changed = false;
    const adopt = (configs, defaults) => {
        if (!configs || typeof configs !== 'object') return;
        for (const config of Object.values(configs)) {
            if (!config || typeof config !== 'object') continue;
            if (config.markerSymbol === defaults.markerSymbol && config.markerSize === defaults.markerSize) continue;
            config.markerSymbol = defaults.markerSymbol;
            config.markerSize = defaults.markerSize;
            changed = true;
        }
    };
    adopt(traceStyles.errors, defaultErrorTraceConfig);
    adopt(traceStyles.timing, defaultTimingTraceConfig);
    return changed;
}

async function migrate_23_to_24(chart) {
    const groups = [chart.series, chart.traceStyles, chart.lineStyles?.trend];
    for (const group of groups) {
        for (const id of Object.keys(group?.misc || {})) {
            if (!isCountSeriesId(id) || Object.hasOwn(group, id)) {
                throw new Error(`Cannot migrate conflicting count series: ${id}`);
            }
        }
    }
    for (const group of groups) {
        if (!group) continue;
        const entries = Object.entries(group.misc || {}).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
        for (const [id, value] of entries) group[id] = value;
        delete group.misc;
    }
    chart.traceStyles ??= {};
    chart.lineStyles ??= {};
    chart.lineStyles.trend ??= {};
    chart.seriesVisibility ??= {};
    const trendLineSeries = new Set(Object.values(chart.CelLines || {}).map(line => line?.seriesKey));
    for (const id of getCountSeriesIds(chart)) {
        const configs = Object.values(chart.traceStyles[id] || {});
        if (!configs.length && !chart.series[id].some(Number.isFinite) && !trendLineSeries.has(id)) {
            delete chart.series[id];
            delete chart.traceStyles[id];
            delete chart.lineStyles.trend[id];
            delete chart.seriesVisibility[id];
            continue;
        }
        for (const config of configs) {
            config.connectGaps ??= id === 'corrects' || id === 'errors';
            config.highlightStyle ??= { ...(SERIES_MARKER_STYLES[id] || SERIES_MARKER_STYLES.misc) };
        }
    }
    return true;
}

async function migrate_24_to_25(chart) {
    if (Array.isArray(chart.yDecades)) return false;
    chart.yDecades = defaultYDecades(chart.minuteChart ?? true);
    return true;
}

async function migrate_25_to_26(chart) {
    if (!chart.fanOffset?.x && !chart.fanOffset?.y) return false;
    chart.fanOffset = { x: 0, y: 0 };
    return true;
}

/**
 * The FrequencyCollections chart type was removed; its charts become Daily.
 * @param {object} chart
 * @returns {Promise<boolean>}
 */
async function migrate_26_to_27(chart) {
    if (chart.chartType !== 'FrequencyCollections') return false;
    chart.chartType = 'Daily';
    return true;
}

/** Adds empty `hiddenTrendlines`, `hiddenAimLines` and `hiddenPhaseLines` maps under `lineVisibility`. */
async function migrate_27_to_28(chart) {
    const visibility = chart.lineVisibility ??= {};
    let changed = false;
    for (const map of ['hiddenTrendlines', 'hiddenAimLines', 'hiddenPhaseLines']) {
        if (visibility[map] != null) continue;
        visibility[map] = {};
        changed = true;
    }
    return changed;
}

/** Adds `celerationZoom`, the standard chart. */
async function migrate_28_to_29(chart) {
    if (chart.celerationZoom != null) return false;
    chart.celerationZoom = DEFAULT_CELERATION_ZOOM;
    return true;
}

/** Adds `legend.width: null`: the legend fits its labels until the user resizes it. */
async function migrate_29_to_30(chart) {
    if (!chart.legend || 'width' in chart.legend) return false;
    chart.legend.width = null;
    return true;
}

/** Adds `errorBars: 'none'`, `errorBarPercentiles: [25, 75]`, `errorBarCap` and `candleColors: 'redGreen'` to every trace style. */
async function migrate_30_to_31(chart) {
    let changed = false;
    for (const configs of Object.values(chart.traceStyles ?? {})) {
        for (const config of Object.values(configs ?? {})) {
            if (!config || typeof config !== 'object') continue;
            for (const [field, value] of Object.entries(SPREAD_DEFAULTS)) {
                if (field in config) continue;
                config[field] = Array.isArray(value) ? [...value] : value;
                changed = true;
            }
        }
    }
    return changed;
}

/** Adds `lineVisibility.trendLabels: true` and `style.labelPosition: 'middle'` to every trend line. */
async function migrate_31_to_32(chart) {
    let changed = false;
    const visibility = chart.lineVisibility ??= {};
    if (visibility.trendLabels == null) {
        visibility.trendLabels = true;
        changed = true;
    }
    for (const line of Object.values(chart.CelLines ?? {})) {
        if (!line?.style || line.style.labelPosition != null) continue;
        line.style.labelPosition = TREND_LABEL_DEFAULT_POSITION;
        changed = true;
    }
    return changed;
}

/** Makes every note a record with a numeric `timestamp`, so that it can hold an `id`. Text is kept. */
function repairNotes(chart) {
    if (chart.notes == null) return;
    const notes = Array.isArray(chart.notes) ? chart.notes : [chart.notes];
    chart.notes = notes.filter(note => note != null).map(note => {
        if (typeof note !== 'object' || Array.isArray(note)) {
            return { text: typeof note === 'string' ? note : JSON.stringify(note), timestamp: 0 };
        }
        if (note.timestamp != null && !Number.isFinite(note.timestamp)) {
            note.timestamp = Math.floor(Date.parse(note.timestamp) / 1000) || 0;
        }
        return note;
    });
}

/**
 * Rows get IDs (`series.ids`), notes get an `id`, and count series get versions that keep their order, so the chart can be
 * split into pieces. The chart is marked as one from protocol 7 until it has a group.
 */
async function migrate_32_to_33(chart) {
    if (chart.series?.xValues) fillRowIds(chart.series);
    repairNotes(chart);
    fillNoteIds(chart);
    versionCountSeries(chart);
    chart[PROTOCOL_7_MARK] = true;
    return true;
}

// Migrations of whole charts end here. New ones go in PIECE_MIGRATIONS.
const migrations = [
    migrate_0_to_1,
    migrate_1_to_2,
    migrate_2_to_3,
    migrate_3_to_4,
    migrate_4_to_5,
    migrate_5_to_6,
    migrate_6_to_7,
    migrate_7_to_8,
    migrate_8_to_9,
    migrate_9_to_10,
    migrate_10_to_11,
    migrate_11_to_12,
    migrate_12_to_13,
    migrate_13_to_14,
    migrate_14_to_15,
    migrate_15_to_16,
    migrate_16_to_17,
    migrate_17_to_18,
    migrate_18_to_19,
    migrate_19_to_20,
    migrate_20_to_21,
    migrate_21_to_22,
    migrate_22_to_23,
    migrate_23_to_24,
    migrate_24_to_25,
    migrate_25_to_26,
    migrate_26_to_27,
    migrate_27_to_28,
    migrate_28_to_29,
    migrate_29_to_30,
    migrate_30_to_31,
    migrate_31_to_32,
    migrate_32_to_33,
];

/**
 * Migrations since charts are synced as pieces, by the version they start from. Each gets one piece's key and value and
 * returns the pieces it becomes: `[[key, value], ...]`. The keys may depend only on the old key, two pieces never become
 * the same key, and a key without a value becomes a deletion marker, so migrating and merging give the same chart in
 * either order. A new field isn't a migration: its default is filled in when a chart is opened.
 * @type {Record<number, (key: string[], value: *) => [string[], *][]>}
 */
const PIECE_MIGRATIONS = {};

/**
 * @param {{schema: number, pieces: Array, deleted: Array}} content as an entry or a full state carries it
 * @param {Record<number, Function>} [pieceMigrations]
 * @param {number} [target]
 * @returns {{schema: number, pieces: Array, deleted: Array}} at the current schema
 */
export function migratePieces(content, pieceMigrations = PIECE_MIGRATIONS, target = CURRENT_SCHEMA_VERSION) {
    let { schema, pieces, deleted } = content;
    for (; schema < target; schema++) {
        const migrate = pieceMigrations[schema];
        if (!migrate) continue;
        const next = { pieces: [], deleted: [] };
        for (const [key, version, value] of pieces) {
            for (const [newKey, newValue] of migrate(key, value)) {
                if (newValue === undefined) next.deleted.push([newKey, version]);
                else next.pieces.push([newKey, version, newValue]);
            }
        }
        for (const [key, version] of deleted) next.deleted.push(...migrate(key, undefined).map(([newKey]) => [newKey, version]));
        ({ pieces, deleted } = next);
    }
    return { ...content, schema, pieces, deleted };
}

/**
 * @param {Record<string, Array>} unsent as a `sync` record keeps it: piece keys to their version and value as JSON
 * @param {number} schema it was written at
 * @param {Record<number, Function>} [pieceMigrations]
 * @param {number} [target]
 * @returns {Record<string, Array>}
 */
export function migrateUnsent(unsent, schema, pieceMigrations = PIECE_MIGRATIONS, target = CURRENT_SCHEMA_VERSION) {
    const entries = Object.entries(unsent).map(([key, [version, value]]) => [JSON.parse(key), version, value]);
    const { pieces, deleted } = migratePieces({
        schema,
        pieces: entries.filter(([, , value]) => value !== undefined).map(([key, version, value]) => [key, version, JSON.parse(value)]),
        deleted: entries.filter(([, , value]) => value === undefined),
    }, pieceMigrations, target);
    return Object.fromEntries([
        ...pieces.map(([key, version, value]) => [JSON.stringify(key), [version, JSON.stringify(value)]]),
        ...deleted.map(([key, version]) => [JSON.stringify(key), [version]]),
    ]);
}

/**
 * Bring a chart whose rows have IDs to the current schema, piece by piece.
 * @param {object} chart expanded, changed in place
 * @param {Record<number, Function>} [pieceMigrations]
 * @param {number} [target]
 */
export function migrateChartPieces(chart, pieceMigrations = PIECE_MIGRATIONS, target = CURRENT_SCHEMA_VERSION) {
    if (!Object.keys(pieceMigrations).some(version => version >= chart._schemaVersion && version < target)) {
        chart._schemaVersion = target;
        return;
    }
    const before = fullStateOf(chart);
    const migrated = migratePieces({ schema: chart._schemaVersion, ...before }, pieceMigrations, target);
    const rebuilt = emptyChart();
    mergePieces(rebuilt, migrated);
    for (const [key] of before.pieces) if (key.length === 1) delete chart[key[0]];
    for (const field of ['series', 'traceStyles', 'lineStyles', 'notes', 'PhaseLines', 'AimLines', 'CelLines', 'LineCuts', 'TextNotes', '_v', '_deleted']) delete chart[field];
    Object.assign(chart, rebuilt, { _schemaVersion: target });
}

/**
 * @param {object} chart
 * @returns {Promise<boolean>}
 */
export async function migrateChart(chart) {
    const startVersion = chart._schemaVersion || 0;
    if (startVersion > CURRENT_SCHEMA_VERSION) throw new NewerSchemaError(startVersion);
    if (startVersion === CURRENT_SCHEMA_VERSION) return false;
    for (const migrate of migrations.slice(startVersion)) await migrate(chart);
    chart._schemaVersion = Math.max(startVersion, migrations.length);
    if (chart._schemaVersion < CURRENT_SCHEMA_VERSION) migrateChartPieces(chart);
    return true;
}
