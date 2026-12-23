import { MISSING, SKIP, TIMING } from '../config.js';
import {
    MAX_COUNT_SERIES, NAMES_OBJECTS_HAVE, apartOf, dropApart, getCountSeriesIds, hideCountSeries, isCountSeriesId, rowKeyAt, setApart, showCountSeries
} from '../series/countSeries.js';
import { ROW_ID, randomCharacters, rowIdAt } from '../series/rowIds.js';

export const PROTOCOL_7_MARK = '_protocol7';

const VERSION_RANDOM_LENGTH = 8;
const VERSION_RANDOM = /^(?:[0-9A-Za-z]{8})?$/;

// What a piece may hold is fixed, and the same in sccpieces.py: Docs/marmot-state-sync.md, Formats.
const MAX_DEPTH = 32;
const MAX_KEY_LENGTH = 1024;
const MAX_VALUE_LENGTH = 256 * 1024;
const TYPE_OF_FIELD = {
    chartName: 'string', chartUrl: 'string', creditColor: 'string', ownerName: 'string', chartType: 'string', siloMode: 'string',
    containerHeight: 'number', _createdAt: 'number', chartCapacity: 'number', chartWindow: 'number', celerationZoom: 'number',
    siloWidthUnits: 'number', binDay: 'number',
    tags: 'list', yDecades: 'list', Silos: 'list',
    legend: 'object', fitDefaults: 'object', lineVisibility: 'object', seriesVisibility: 'object', fanOffset: 'object', credits: 'object',
};
const FLAGS = new Set(['minuteChart', 'hasTimestamps', 'fanVisible', 'placeZerosBelowFloor']);

const LINE_COLLECTIONS = ['PhaseLines', 'AimLines', 'CelLines', 'LineCuts', 'TextNotes'];
const FRAME_FIELDS = {
    chart: ['chartType', 'chartCapacity', 'chartWindow'],
    zoom: ['celerationZoom', 'yDecades'],
    silos: ['siloMode', 'siloWidthUnits', 'binDay', 'Silos'],
};
const NAME_FIELDS = { member: 'memberNames', team: 'teamNames' };
export const HEADER_FIELDS = ['chartKey', 'publicKey', 'shared', 'acceptingEdits'];

const FIELDS_OF_OTHER_PIECES = new Set([
    'series', 'traceStyles', 'lineStyles', 'notes', ...LINE_COLLECTIONS,
    ...Object.values(FRAME_FIELDS).flat(), ...Object.values(NAME_FIELDS),
]);
const FIELDS_OUTSIDE_PIECES = new Set([
    'id', 'lastModified', '_schemaVersion', '_v', '_deleted', '_sections', PROTOCOL_7_MARK, 'collaborators', ...HEADER_FIELDS,
]);
const UNSAFE_NAMES = new Set(NAMES_OBJECTS_HAVE);

/** @typedef {[number, string]} Version */
/** @typedef {{pieces: Map<string, string>, versions: Record<string, Version>, deleted: Record<string, Version>}} Base */
/** @typedef {Map<string, string|null>} Changes piece keys to their values as JSON, null for a deleted piece */
/** @typedef {{read: (content: object) => Map<string, string>, write: (content: object, changes: Changes) => void, accepts: (key: *, value: *) => boolean}} Kind */

/** @type {Version} */
export const NO_VERSION = Object.freeze([0, '']);

/**
 * @param {Version} a
 * @param {Version} b
 * @returns {boolean}
 */
export function isNewer(a, b) {
    return a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1];
}

const NOT_ASCII = /[\u007f-\uffff]/g;

/** @param {*} value text, a number, true, false or null @returns {string} */
const asciiJson = value => JSON.stringify(value).replace(NOT_ASCII, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** @param {*} value @returns {string} its JSON with sorted keys and only ASCII: the same text wherever it is made */
function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join()}]`;
    if (value === null || typeof value !== 'object') return asciiJson(value);
    return `{${Object.keys(value).sort().map(key => `${asciiJson(key)}:${canonicalJson(value[key])}`).join()}}`;
}

/** @param {string} json as JSON.stringify gives it @param {number} most @returns {boolean} whether its canonical form is at most that long */
function isWithin(json, most) {
    return json.length * 6 <= most || json.length + 5 * (json.match(NOT_ASCII)?.length ?? 0) <= most;
}

/**
 * Whether every client reads the same from a value: nothing nested too deep, no number JSON can't hold, no key that means something to JavaScript.
 * @param {*} value
 * @param {number} [levels]
 * @returns {boolean}
 */
export function isPlain(value, levels = MAX_DEPTH) {
    if (typeof value === 'number') return Number.isFinite(value);
    if (value === null || typeof value !== 'object') return true;
    return levels > 0 && !Object.hasOwn(value, '__proto__') && Object.values(value).every(part => isPlain(part, levels - 1));
}

/**
 * Whether one write of a piece replaces another. Two rows that were given the same key have the same version, so the
 * greater value decides, on every device.
 * @param {Version} version
 * @param {string|undefined} value as JSON, undefined for a marker
 * @param {Version} heldVersion
 * @param {string|undefined} heldValue
 * @returns {boolean}
 */
function replaces(version, value, heldVersion, heldValue) {
    if (isNewer(version, heldVersion)) return true;
    if (isNewer(heldVersion, version) || value === undefined || value === heldValue) return false;
    if (heldValue === undefined) return true;
    return canonicalJson(JSON.parse(value)) > canonicalJson(JSON.parse(heldValue));
}

/** @param {*} value @returns {boolean} whether a row may have it as a count or time */
const isObserved = value => value === MISSING || value === SKIP || typeof value === 'number';

/** @param {*} value as an old chart may hold it @returns {number|string|null} */
function observed(value) {
    if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
    return isObserved(value) && !Number.isNaN(value) ? value : MISSING;
}

/** @param {string} field @param {*} value @returns {*} the value in the type the field has, or undefined: old charts hold a few in another one */
function fitted(field, value) {
    if (fitsField(field, value)) return value;
    const type = TYPE_OF_FIELD[field];
    if (type === 'string' && typeof value !== 'object') return String(value);
    if (type === 'number' && typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
    return type === 'object' && Array.isArray(value) ? { ...value } : undefined;
}

/** @param {object} chart @param {string[]} fields @returns {object|undefined} */
function fieldsOf(chart, fields) {
    const present = fields.map(field => [field, fitted(field, chart[field])]).filter(([, value]) => value !== undefined);
    return present.length ? Object.fromEntries(present) : undefined;
}

/** @param {object} chart */
export function fillNoteIds(chart) {
    (chart.notes ?? []).forEach((note, i) => { note.id ??= (note.timestamp ?? 0) * 1000 + i; });
}

/** @param {object} chart @returns {boolean} whether it comes from protocol 7 and has no group yet */
export function isFromProtocol7(chart) {
    return !!chart[PROTOCOL_7_MARK] || chart.series?.ids === undefined;
}

/** @returns {object} a chart without any piece, to merge a full state into */
export function emptyChart() {
    return { series: { xValues: [], siloIds: [], timing: [], ids: '' } };
}

/** @param {object} counts @returns {object} */
const inOrder = counts => Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));

/** @param {object} chart @returns {Set<string>} */
function styledSeriesIds(chart) {
    return new Set([...Object.keys(chart.traceStyles || {}), ...Object.keys(chart.lineStyles?.trend || {})]);
}

/**
 * Every piece of an expanded chart whose rows have IDs.
 * @param {object} chart
 * @returns {Map<string, string>}
 */
export function piecesOf(chart) {
    const pieces = new Map();
    const put = (key, value) => {
        const text = JSON.stringify(value);
        if (text !== undefined) pieces.set(JSON.stringify(key), text);
    };

    const apart = apartOf(chart);
    const seriesIds = getCountSeriesIds(chart);
    for (const id of [...seriesIds, ...apart.series]) put(['series', id], true);
    // Counts go in order of their series, so that a row's text doesn't depend on which of them are shown.
    seriesIds.sort();
    const { xValues = [], siloIds = [], timing = [], ids = '' } = chart.series || {};
    xValues.forEach((x, i) => {
        let counts = {};
        for (const id of seriesIds) {
            const value = observed(chart.series[id][i]);
            if (value !== MISSING) counts[id] = value;
        }
        const key = `${x}:${rowIdAt(ids, i)}`;
        if (Object.hasOwn(apart.counts, key)) counts = inOrder({ ...apart.counts[key], ...counts });
        put(['row', key], [x, isSilo(siloIds[i]) ? siloIds[i] : 0, observed(timing[i]), counts]);
    });

    for (const id of styledSeriesIds(chart)) {
        const parts = Object.entries({ styles: chart.traceStyles?.[id], trend: chart.lineStyles?.trend?.[id] }).filter(([, part]) => isRecord(part));
        if (parts.length) put(['style', id], Object.fromEntries(parts));
    }
    if (chart.lineStyles) {
        const { trend, ...rest } = chart.lineStyles;
        put(['lineStyles'], rest);
    }
    for (const collection of LINE_COLLECTIONS) {
        for (const [id, line] of Object.entries(chart[collection] || {})) put(['line', collection, id], line);
    }
    for (const note of chart.notes || []) put(['note', String(note.id)], note);
    for (const [part, fields] of Object.entries(FRAME_FIELDS)) put(['frame', part], fieldsOf(chart, fields));
    for (const [kind, field] of Object.entries(NAME_FIELDS)) {
        for (const [id, name] of Object.entries(chart[field] || {})) put([kind, id], name);
    }
    for (const [field, value] of Object.entries(chart)) {
        if (!FIELDS_OF_OTHER_PIECES.has(field) && !FIELDS_OUTSIDE_PIECES.has(field)) put([field], fitted(field, value));
    }
    return pieces;
}

/** @param {*} value @returns {boolean} */
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isSilo = value => Number.isSafeInteger(value) && value >= 0;
/** Whether it is an object with some of these fields and no others. @param {*} value @param {string[]} fields @param {(value: *, field: string) => boolean} test */
const isMadeOf = (value, fields, test) => isRecord(value) && Object.keys(value).length > 0 && Object.entries(value).every(([field, part]) => fields.includes(field) && test(part, field));

/** @param {string} field @param {*} value @returns {boolean} whether a chart can have it there; a field this version doesn't know holds anything */
function fitsField(field, value) {
    const type = Object.hasOwn(TYPE_OF_FIELD, field) ? TYPE_OF_FIELD[field] : null;
    return type === null || value === null || value === undefined || (Array.isArray(value) ? 'list' : typeof value) === type;
}

/**
 * Whether a piece from elsewhere may be written into a chart.
 * @param {string[]} key
 * @param {*} value undefined for a deletion
 * @returns {boolean}
 */
export function isWritablePiece(key, value) {
    if (key.some(part => UNSAFE_NAMES.has(part))) return false;
    const [kind, id] = key;
    const deletion = value === undefined;
    if (key.length === 1) {
        return kind === 'lineStyles' ? deletion || (isRecord(value) && value.trend === undefined)
            : kind !== '' && !FIELDS_OF_OTHER_PIECES.has(kind) && !FIELDS_OUTSIDE_PIECES.has(kind) && fitsField(kind, value);
    }
    if (key.length === 3) {
        return kind === 'line' && LINE_COLLECTIONS.includes(id) && key[2] !== '' && (deletion || isRecord(value));
    }
    if (key.length !== 2 || id === '') return false;
    switch (kind) {
        case 'series': return isCountSeriesId(id) && (deletion || value === true);
        case 'style': return (id === TIMING || isCountSeriesId(id)) && (deletion || isMadeOf(value, ['styles', 'trend'], isRecord));
        case 'note': return deletion || (isRecord(value) && ['string', 'number'].includes(typeof value.id) && String(value.id) === id);
        case 'frame': return Object.hasOwn(FRAME_FIELDS, id) && !deletion && isMadeOf(value, FRAME_FIELDS[id], (part, field) => fitsField(field, part));
        case 'member': case 'team': return deletion || typeof value === 'string';
        case 'row': {
            const [x, rowId] = splitRowKey(id);
            if (!id.includes(':') || !ROW_ID.test(rowId) || String(Number(x)) !== x || !Number.isFinite(Number(x))) return false;
            return deletion || (Array.isArray(value) && value.length === 4 && value[0] === Number(x) && isSilo(value[1]) && isObserved(value[2])
                && isRecord(value[3]) && Object.entries(value[3]).every(([series, count]) => isCountSeriesId(series) && isObserved(count)));
        }
        default: return false;
    }
}

/** @param {string[]} key @returns {boolean} whether this version of the app has a use for a chart's field */
export const isKnownPiece = key => key.length > 1 || key[0] === 'lineStyles' || Object.hasOwn(TYPE_OF_FIELD, key[0]) || FLAGS.has(key[0]);

/** @param {string[]} key @returns {boolean} whether it names someone, which only a chart's owner does */
export const isNamePiece = key => Array.isArray(key) && ((key.length === 1 && key[0] === 'ownerName') || (key.length === 2 && Object.hasOwn(NAME_FIELDS, key[0])));

/** @param {string} rowKey @returns {[string, string]} */
function splitRowKey(rowKey) {
    const at = rowKey.lastIndexOf(':');
    return [rowKey.slice(0, at), rowKey.slice(at + 1)];
}

/**
 * @param {object} chart expanded
 * @param {Map<string, Array|null>} rowChanges row keys to their new values, null to remove one
 */
function writeRows(chart, rowChanges) {
    const { series } = chart;
    const seriesIds = getCountSeriesIds(chart);
    const shown = new Set(seriesIds);
    const apart = apartOf(chart);
    const rows = new Map();
    series.xValues.forEach((x, i) => {
        const id = rowIdAt(series.ids || '', i);
        rows.set(rowKeyAt(series, i), { x, id, siloId: series.siloIds[i], timing: series.timing[i], values: seriesIds.map(s => series[s][i]) });
    });
    for (const [key, value] of rowChanges) {
        delete apart.counts[key];
        if (value === null) {
            rows.delete(key);
            continue;
        }
        const [x, siloId, timing, counts] = value;
        const others = Object.entries(counts).filter(([s, count]) => !shown.has(s) && count !== MISSING);
        if (others.length) apart.counts[key] = Object.fromEntries(others);
        rows.set(key, { x, id: splitRowKey(key)[1], siloId, timing, values: seriesIds.map(s => counts[s] ?? MISSING) });
    }
    setApart(chart, apart);
    const ordered = [...rows.values()].sort((a, b) => a.x - b.x || (a.id < b.id ? -1 : 1));
    series.xValues = ordered.map(row => row.x);
    series.siloIds = ordered.map(row => row.siloId);
    series.timing = ordered.map(row => row.timing);
    series.ids = ordered.map(row => row.id).join('');
    seriesIds.forEach((s, column) => { series[s] = ordered.map(row => row.values[column]); });
}

/**
 * Show the first MAX_COUNT_SERIES count series, in the order they were added, which the versions of their pieces record.
 * @param {object} chart
 * @param {Set<string>} live every count series it has
 * @param {Record<string, Version>} versions
 */
function arrangeCountSeries(chart, live, versions) {
    const versionOf = id => versions[JSON.stringify(['series', id])] ?? NO_VERSION;
    const all = [...live].sort((a, b) =>
        isNewer(versionOf(a), versionOf(b)) ? 1 : isNewer(versionOf(b), versionOf(a)) ? -1 : a < b ? -1 : 1);
    const ids = all.slice(0, MAX_COUNT_SERIES);
    const shown = new Set(ids);
    for (const id of getCountSeriesIds(chart)) if (!shown.has(id)) hideCountSeries(chart, id);
    for (const id of ids) if (!Array.isArray(chart.series[id])) showCountSeries(chart, id);
    setApart(chart, { series: all.slice(MAX_COUNT_SERIES), counts: apartOf(chart).counts });
    const columns = ids.map(id => [id, chart.series[id]]);
    for (const id of ids) delete chart.series[id];
    for (const [id, column] of columns) chart.series[id] = column;
}

/**
 * @param {object} chart expanded, changed in place
 * @param {Changes} changes
 * @param {Record<string, Version>} [versions] the stored chart's, when `chart` is a page's, which has none
 */
export function writePieces(chart, changes, versions = chart._v ?? {}) {
    const rows = new Map();
    const live = new Set([...getCountSeriesIds(chart), ...apartOf(chart).series]);
    let seriesChanged = false;
    for (const [text, valueText] of changes) {
        const key = JSON.parse(text);
        const value = valueText === null ? undefined : JSON.parse(valueText);
        const [kind, id] = key;
        if (kind === 'row' && key.length === 2) {
            rows.set(id, value ?? null);
        } else if (kind === 'series' && key.length === 2) {
            if (value === undefined) live.delete(id);
            else live.add(id);
            seriesChanged = true;
        } else if (kind === 'style' && key.length === 2) {
            chart.traceStyles ??= {};
            chart.lineStyles ??= {};
            chart.lineStyles.trend ??= {};
            setOrDelete(chart.traceStyles, id, value?.styles);
            setOrDelete(chart.lineStyles.trend, id, value?.trend);
        } else if (kind === 'line' && key.length === 3) {
            setOrDelete(chart[id] ??= {}, key[2], value);
        } else if (kind === 'note' && key.length === 2) {
            const others = (chart.notes || []).filter(note => String(note.id) !== id);
            chart.notes = (value === undefined ? others : [...others, value])
                .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0) || Number(a.id) - Number(b.id));
        } else if (kind === 'frame' && key.length === 2) {
            for (const field of FRAME_FIELDS[id]) setOrDelete(chart, field, value?.[field]);
        } else if (key.length === 2) {
            setOrDelete(chart[NAME_FIELDS[kind]] ??= {}, id, value);
        } else if (kind === 'lineStyles') {
            const trend = chart.lineStyles?.trend;
            chart.lineStyles = { ...value, ...(trend ? { trend } : {}) };
        } else {
            setOrDelete(chart, kind, value);
        }
    }
    if (seriesChanged) arrangeCountSeries(chart, live, versions);
    if (rows.size) writeRows(chart, rows);
}

/** @param {object} target @param {string} name @param {*} value */
function setOrDelete(target, name, value) {
    if (value === undefined) delete target[name];
    else target[name] = value;
}

/** @type {Kind} */
export const CHART_PIECES = { read: piecesOf, write: writePieces, accepts: isWritablePiece };

/**
 * Pieces kept as they are in `content.pieces`, for groups that carry no chart.
 * @param {(key: *, value: *) => boolean} accepts
 * @returns {Kind}
 */
export function listedPieces(accepts) {
    return {
        read: content => new Map(Object.entries(content.pieces).map(([key, value]) => [key, JSON.stringify(value)])),
        write: (content, changes) => {
            for (const [key, value] of changes) setOrDelete(content.pieces, key, value === null ? undefined : JSON.parse(value));
        },
        accepts,
    };
}

/**
 * The version of a piece or marker, or null when there is neither.
 * @param {object} content
 * @param {Map<string, string>} pieces the content's
 * @param {string} key
 * @returns {Version|null}
 */
function versionIn(content, pieces, key) {
    return content._deleted?.[key] ?? content._v?.[key] ?? (pieces.has(key) ? NO_VERSION : null);
}

/**
 * @param {object} content
 * @param {string} key
 * @param {Version} version
 * @param {boolean} deleted
 */
function setVersion(content, key, version, deleted) {
    delete content._v?.[key];
    delete content._deleted?.[key];
    if (deleted) (content._deleted ??= {})[key] = version;
    else if (version[0]) (content._v ??= {})[key] = version;
}

/**
 * @param {*} version as it travels: [ms, random], or 0 for a row that has none
 * @returns {Version|null}
 */
function readVersion(version) {
    if (version === 0) return NO_VERSION;
    const valid = Array.isArray(version) && version.length === 2 && Number.isSafeInteger(version[0]) && version[0] > 0
        && typeof version[1] === 'string' && VERSION_RANDOM.test(version[1]);
    return valid ? version : null;
}

/** @param {Kind} kind @param {*} key @param {*} value undefined for a deletion @returns {boolean} whether other clients take it */
function isAcceptable(kind, key, value) {
    return Array.isArray(key) && key.length > 0 && key.every(part => typeof part === 'string') && isPlain(value) && kind.accepts(key, value)
        && isWithin(JSON.stringify(key), MAX_KEY_LENGTH) && (value === undefined || isWithin(JSON.stringify(value), MAX_VALUE_LENGTH));
}

/**
 * Keep the newer of each piece and marker. Merging in any order, any number of times, gives the same content.
 * @param {object} content a chart (expanded) or a list of pieces, changed in place
 * @param {{pieces?: Array, deleted?: Array}} incoming
 * @param {Kind} [kind]
 * @returns {Changes} what changed
 */
export function mergePieces(content, { pieces: incoming = [], deleted = [] }, kind = CHART_PIECES) {
    const pieces = kind.read(content);
    const changes = new Map();
    const consider = (key, travelled, value) => {
        const version = readVersion(travelled);
        if (!version || !isAcceptable(kind, key, value)) return;
        const text = JSON.stringify(key);
        const valueText = value === undefined ? undefined : JSON.stringify(value);
        const own = versionIn(content, pieces, text);
        if (own && !replaces(version, valueText, own, pieces.get(text))) return;
        setVersion(content, text, version, value === undefined);
        if (value === undefined) pieces.delete(text);
        else pieces.set(text, valueText);
        changes.set(text, valueText ?? null);
    };
    for (const [key, version, value] of incoming) {
        if (value !== undefined) consider(key, version, value);
    }
    for (const [key, version] of deleted) consider(key, version, undefined);
    kind.write(content, changes);
    return changes;
}

/** @param {object} content @returns {(count: [string, *]) => boolean} whether a row's count belongs to a series that was deleted */
const isOfDeletedSeries = content => ([id]) => !!content._deleted?.[JSON.stringify(['series', id])];

/**
 * Every piece and marker, as a full state carries them. What others wouldn't take stays here: it would cost them the rest of it too.
 * Counts of deleted series stay here as well: people who join later shouldn't see them. Of two rows at one version, the one with
 * fewer counts wins (`replaces`), so everyone who reads this lets go of them.
 * @param {object} content
 * @param {Kind} [kind]
 * @returns {{pieces: Array, deleted: Array}}
 */
export function fullStateOf(content, kind = CHART_PIECES) {
    const pieces = [...kind.read(content)].map(([key, value]) => [JSON.parse(key), content._v?.[key] ?? 0, JSON.parse(value)]).filter(([key, , value]) => isAcceptable(kind, key, value));
    const isGone = isOfDeletedSeries(content);
    for (const [key, , value] of pieces) {
        if (key[0] === 'row' && Object.entries(value[3]).some(isGone)) value[3] = Object.fromEntries(Object.entries(value[3]).filter(count => !isGone(count)));
    }
    return { pieces, deleted: Object.entries(content._deleted || {}).map(([key, version]) => [JSON.parse(key), version]) };
}

/**
 * Pieces with their versions, as an entry carries them.
 * @param {Map<string, [Version, string]|[Version]>} written
 * @param {Kind} [kind]
 * @returns {{pieces: Array, deleted: Array}}
 */
export function travelling(written, kind) {
    const pieces = [];
    const deleted = [];
    for (const [key, [version, value]] of written) {
        if (value === undefined) deleted.push([JSON.parse(key), version]);
        else pieces.push([JSON.parse(key), version[0] ? version : 0, JSON.parse(value)]);
    }
    return { pieces: kind ? pieces.filter(([key, , value]) => isAcceptable(kind, key, value)) : pieces, deleted };
}

/**
 * The pieces and markers of `content` that `other` lacks or holds at a lower version.
 * @param {object} content
 * @param {object} other
 * @param {Kind} [kind]
 * @returns {Map<string, [Version, string]|[Version]>}
 */
export function newerThan(content, other, kind = CHART_PIECES) {
    const others = kind.read(other);
    const newer = new Map();
    const compare = (key, version, ...value) => {
        const held = versionIn(other, others, key);
        if (!held || replaces(version, value[0], held, others.get(key))) newer.set(key, held?.[0] ? [version, value[0], held[0]] : [version, ...value]);
    };
    for (const [key, value] of kind.read(content)) compare(key, content._v?.[key] ?? NO_VERSION, value);
    for (const [key, version] of Object.entries(content._deleted || {})) compare(key, version);
    return newer;
}

/**
 * What a page changed since `base`.
 * @param {Map<string, string>} base
 * @param {Map<string, string>} page
 * @returns {Changes}
 */
export function changesSince(base, page) {
    const changes = new Map();
    for (const [key, value] of page) {
        const before = base.get(key);
        if (before === value) continue;
        // A row whose counts differ only for series the page doesn't have isn't an edit of the row.
        if (before !== undefined && key.startsWith('["row",') && withoutMissingSeries(before, page) === withoutMissingSeries(value, page)) continue;
        changes.set(key, value);
    }
    for (const key of base.keys()) {
        if (!page.has(key)) changes.set(key, null);
    }
    return changes;
}

/** @param {string} rowText @param {Map<string, string>} page @returns {string} */
function withoutMissingSeries(rowText, page) {
    const [x, siloId, timing, counts] = JSON.parse(rowText);
    const kept = Object.entries(counts).filter(([id]) => page.has(JSON.stringify(['series', id])));
    return JSON.stringify([x, siloId, timing, Object.fromEntries(kept)]);
}

/**
 * A row goes out without the counts of deleted series. A series that comes back brings the rows with counts of it: others may lack them.
 * @param {object} content
 * @param {Changes} changes
 * @param {Map<string, string>} pieces the content's
 * @returns {Changes}
 */
function withRowsOfReturned(content, changes, pieces) {
    const isGone = isOfDeletedSeries(content);
    const returned = new Set([...changes].filter(([key, value]) => value !== null && key.startsWith('["series",') && content._deleted?.[key]).map(([key]) => JSON.parse(key)[1]));
    const complete = new Map(changes);
    if (returned.size) {
        for (const [key, value] of pieces) {
            if (key.startsWith('["row",') && !changes.has(key) && Object.keys(JSON.parse(value)[3]).some(id => returned.has(id))) complete.set(key, value);
        }
    }
    for (const [key, value] of complete) {
        if (value === null || !key.startsWith('["row",')) continue;
        const [x, siloId, timing, counts] = JSON.parse(value);
        const kept = Object.entries(counts).filter(count => returned.has(count[0]) || !isGone(count));
        if (kept.length < Object.keys(counts).length) complete.set(key, JSON.stringify([x, siloId, timing, Object.fromEntries(kept)]));
    }
    return complete;
}

/**
 * Write this device's own changes and give them versions.
 * @param {object} content changed in place
 * @param {Changes} changes
 * @param {{now: number, lastMs?: number}} clock `now` in ms of server time, `lastMs` the last one given in this content
 * @param {Kind} [kind]
 * @returns {{written: Map<string, [Version, string?, number?]>, lastMs: number}} each with its version, value, and the ms of the version it replaces
 */
export function writeOwnChanges(content, changes, { now, lastMs = 0 }, kind = CHART_PIECES) {
    const pieces = kind.read(content);
    const held = key => versionIn(content, pieces, key);
    changes = withRowsOfReturned(content, changes, pieces);
    const highest = [...changes.keys()].reduce((ms, key) => Math.max(ms, held(key)?.[0] ?? 0), 0);
    let ms = Math.max(Math.floor(now), lastMs + 1, highest + 1);
    let given = lastMs;
    const random = randomCharacters(VERSION_RANDOM_LENGTH);
    const written = new Map();
    for (const [key, value] of changes) {
        if (value === null && !pieces.has(key)) continue;
        if (value !== null && !held(key) && key.startsWith('["row",')) {
            written.set(key, [NO_VERSION, value]);
            continue;
        }
        const version = [ms, random];
        given = ms;
        // Count series are ordered by version, so ones added together need versions that differ.
        if (key.startsWith('["series",')) ms++;
        // The version it replaces goes along: it can't be sent with a lower one.
        const over = held(key)?.[0];
        setVersion(content, key, version, value === null);
        written.set(key, over ? [version, value ?? undefined, over] : value === null ? [version] : [version, value]);
    }
    kind.write(content, new Map([...written].map(([key, [, value]]) => [key, value ?? null])));
    return { written, lastMs: given };
}

/**
 * Versions that keep a chart's count series in the order it has them now.
 * @param {object} chart
 */
export function versionCountSeries(chart) {
    getCountSeriesIds(chart).forEach((id, i) => setVersion(chart, JSON.stringify(['series', id]), [i + 1, ''], false));
}

/**
 * @param {object} chart expanded
 * @returns {Base}
 */
export function baseOf(chart, pieces = piecesOf(chart)) {
    return { pieces, versions: { ...chart._v }, deleted: { ...chart._deleted } };
}

/**
 * A page's base once its changes are saved.
 * @param {Base|undefined} base
 * @param {Map<string, string>} page
 * @param {Map<string, Array>} written what `writeOwnChanges` gave
 * @returns {Base}
 */
export function baseAfterSave(base, page, written) {
    const versions = { ...base?.versions };
    const deleted = { ...base?.deleted };
    const pieces = new Map(page);
    for (const [key, [version, value]] of written) {
        delete versions[key];
        delete deleted[key];
        if (value === undefined) deleted[key] = version;
        else if (version[0]) versions[key] = version;
        if (value !== undefined && page.has(key)) pieces.set(key, value);
    }
    return { pieces, versions, deleted };
}

/**
 * What a stored chart has that is newer than a page's base.
 * @param {object} stored expanded
 * @param {Base} base
 * @returns {Changes}
 */
export function receivedSince(stored, base) {
    const changes = new Map();
    const before = key => base.deleted[key] ?? base.versions[key] ?? (base.pieces.has(key) ? NO_VERSION : null);
    for (const [key, value] of piecesOf(stored)) {
        const known = before(key);
        const version = stored._v?.[key] ?? NO_VERSION;
        const otherRow = key.startsWith('["row",') && !version[0] && value !== base.pieces.get(key);
        if (!known || isNewer(version, known) || otherRow) changes.set(key, value);
    }
    for (const [key, version] of Object.entries(stored._deleted || {})) {
        if (isNewer(version, before(key) ?? NO_VERSION) && base.pieces.has(key)) changes.set(key, null);
    }
    return changes;
}

/**
 * Drop what a chart made from another must not carry over.
 * @param {object} chart
 */
export function startWithoutHistory(chart) {
    for (const field of ['_v', '_deleted', '_sections', PROTOCOL_7_MARK, 'collaborators', ...Object.values(NAME_FIELDS)]) delete chart[field];
    dropApart(chart);
    versionCountSeries(chart);
}
