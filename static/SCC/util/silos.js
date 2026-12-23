
import { perChartMap } from '../chartState.js';
import {
    CHART_TYPE_CONFIG, SILO_BLOCK_UNITS, SILO_UNDIVIDED, SILO_MODE_DISTRIBUTION,
    SILO_LABEL_HORIZONTAL, SILO_LABEL_VERTICAL, SILO_LABEL_POSITIONS,
    SILO_LABEL_DEFAULT_ORIENTATION, SILO_LABEL_DEFAULT_POSITION,
    SILO_LABEL_DEFAULT_FONT_SIZE, SILO_LABEL_MIN_FONT_SIZE,
    SILO_LABEL_MAX_FONT_SIZE, SILO_LABEL_DEFAULT_COLOR,
    SILO_UNNAMED_PREFIX, DEFAULT_BIN_DAY
} from '../config.js';

/**
 * @param {object} state
 * @returns {boolean}
 */
function isDistributionMode(state) {
    return state.siloMode === SILO_MODE_DISTRIBUTION;
}

/**
 * @param {string} chartType
 * @returns {{unit: number, capacity: number, totalUnits: number}}
 */
function chartGeometry(chartType) {
    const cfg = CHART_TYPE_CONFIG[chartType] || CHART_TYPE_CONFIG.Daily;
    const unit = cfg.unit;
    const capacity = cfg.capacity;
    const totalUnits = Math.round(capacity / unit);
    return { unit, capacity, totalUnits };
}

/**
 * @param {object} state
 * @returns {number}
 */
function siloWindowUnits(state) {
    const { unit, totalUnits } = chartGeometry(state.chartType);
    const raw = Math.round((state.chartWindow || 0) / unit);
    if (!Number.isFinite(raw) || raw < 1) return totalUnits;
    return Math.min(totalUnits, raw);
}

/**
 * @param {string} chartType
 * @returns {number[]}
 */
let ladderCache = { key: null, widths: null };

function getLegalSiloWidths(chartType) {
    if (ladderCache.key === chartType) return ladderCache.widths;

    const { totalUnits } = chartGeometry(chartType);
    const widths = [SILO_UNDIVIDED];
    const step = CHART_TYPE_CONFIG[chartType]?.siloWidthStepUnits ?? SILO_BLOCK_UNITS;
    const maxWidth = CHART_TYPE_CONFIG[chartType]?.maxSiloWidthUnits ?? totalUnits - 1;
    const minWidth = CHART_TYPE_CONFIG[chartType]?.minSiloWidthUnits ?? step;
    for (let w = minWidth; w <= maxWidth; w += step) {
        widths.push(w);
    }
    ladderCache = { key: chartType, widths: Object.freeze(widths) };
    return ladderCache.widths;
}

/**
 * @param {number} widthUnits
 * @param {string} chartType
 * @returns {boolean}
 */
function isLegalSiloWidth(widthUnits, chartType) {
    return Number.isInteger(widthUnits) && getLegalSiloWidths(chartType).includes(widthUnits);
}

/**
 * @param {object} state
 * @returns {number}
 */
function getSiloWidthUnits(state) {
    const { totalUnits } = chartGeometry(state.chartType);
    const stored = state.siloWidthUnits;
    if (!Number.isInteger(stored) || stored < SILO_BLOCK_UNITS) return totalUnits;
    const clamped = Math.min(totalUnits, stored);
    return clamped - (clamped % SILO_BLOCK_UNITS);
}

/**
 * @param {object} state
 * @returns {number}
 */
function getSilosInView(state) {
    return Math.floor(siloWindowUnits(state) / getSiloWidthUnits(state));
}

/**
 * @param {object} state
 * @returns {number}
 */
function getSiloCount(state) {
    const { totalUnits } = chartGeometry(state.chartType);
    return Math.max(1, Math.ceil(totalUnits / getSiloWidthUnits(state)));
}

/**
 * @param {object} state
 * @param {*} siloId
 * @returns {boolean}
 */
function hasSilo(state, siloId) {
    return Number.isInteger(siloId) && siloId >= 0 && siloId < getSiloCount(state);
}

// An event is where its date is; its label may end in the next silo.
const LINE_SILO_FIELDS = Object.freeze(['siloId', 'siloId1', 'siloId2', 'verticalLineSiloId']);

/**
 * @param {object} state
 * @param {object} line
 * @returns {boolean}
 */
function isLineOnChart(state, line) {
    return LINE_SILO_FIELDS.every(field => hasSilo(state, line[field] ?? 0));
}

/**
 * @param {object} state
 * @param {'PhaseLines'|'AimLines'|'CelLines'|'TextNotes'} collection
 * @returns {object[]}
 */
function linesOnChart(state, collection) {
    return Object.values(state[collection] || {}).filter(line => isLineOnChart(state, line));
}

/**
 * @param {object} state
 * @param {number} siloId
 * @returns {Object|null}
 */
function findSiloRecord(state, siloId) {
    if (!Array.isArray(state.Silos)) return null;
    return state.Silos.find(s => s && s.id === siloId) || null;
}

/**
 * @param {object} state
 * @param {number} siloId
 * @returns {string}
 */
function siloDisplayName(state, siloId) {
    const label = findSiloRecord(state, siloId)?.label;
    return (typeof label === 'string' && label.trim())
        ? label.trim()
        : siloFallbackName(siloId);
}

/**
 * @param {number} siloId
 * @returns {string}
 */
function siloFallbackName(siloId) {
    return `${SILO_UNNAMED_PREFIX} ${siloId + 1}`;
}

/**
 * @param {*} value
 * @returns {number}
 */
function siloIdOf(value) {
    return Number.isInteger(value) ? value : 0;
}

/**
 * @param {object} state
 * @param {number} length
 */
function ensureSiloRecords(state, length) {
    if (!Array.isArray(state.Silos)) state.Silos = [];
    for (let i = 0; i < length; i++) {
        if (!state.Silos[i]) {
            state.Silos[i] = {
                id: i,
                label: null,
                startDate: null,
                labelOrientation: SILO_LABEL_DEFAULT_ORIENTATION,
                labelPosition: SILO_LABEL_DEFAULT_POSITION,
                labelCustomPosition: null,
                labelFontSize: SILO_LABEL_DEFAULT_FONT_SIZE,
                labelColor: SILO_LABEL_DEFAULT_COLOR
            };
        } else if (state.Silos[i].id === undefined) {
            state.Silos[i].id = i;
        }
    }
}

/**
 * @param {*} value
 * @returns {number}
 */
function clampLabelFontSize(value) {
    const size = Number(value);
    if (!Number.isFinite(size)) return SILO_LABEL_DEFAULT_FONT_SIZE;
    return Math.round(Math.max(SILO_LABEL_MIN_FONT_SIZE, Math.min(SILO_LABEL_MAX_FONT_SIZE, size)));
}

/**
 * @param {object} state
 * @param {number} siloId
 * @returns {{orientation: string, position: string, custom: {xFrac: number, yFrac: number}|null, fontSize: number, color: string}}
 */
function siloLabelLayout(state, siloId) {
    const record = findSiloRecord(state, siloId);
    const orientation = record?.labelOrientation === SILO_LABEL_HORIZONTAL
        ? SILO_LABEL_HORIZONTAL
        : SILO_LABEL_VERTICAL;
    const position = SILO_LABEL_POSITIONS.includes(record?.labelPosition)
        ? record.labelPosition
        : SILO_LABEL_DEFAULT_POSITION;
    const custom = record?.labelCustomPosition;
    return {
        orientation,
        position,
        custom: (custom && Number.isFinite(custom.xFrac) && Number.isFinite(custom.yFrac))
            ? { xFrac: custom.xFrac, yFrac: custom.yFrac }
            : null,
        fontSize: clampLabelFontSize(record?.labelFontSize),
        color: (typeof record?.labelColor === 'string' && record.labelColor)
            ? record.labelColor
            : SILO_LABEL_DEFAULT_COLOR
    };
}

/**
 * @param {object} state
 * @param {number} siloId
 * @param {Object} layout
 * @param {string} [layout.orientation]
 * @param {string} [layout.position]
 * @param {{xFrac: number, yFrac: number}|null} [layout.custom]
 * @param {number} [layout.fontSize]
 * @param {string} [layout.color]
 */
function setSiloLabelLayout(state, siloId, { orientation, position, custom, fontSize, color } = {}) {
    const record = findSiloRecord(state, siloId);
    if (!record) return;

    if (orientation === SILO_LABEL_HORIZONTAL || orientation === SILO_LABEL_VERTICAL) {
        record.labelOrientation = orientation;
    }
    if (SILO_LABEL_POSITIONS.includes(position)) {
        record.labelPosition = position;
        record.labelCustomPosition = null;
    }
    if (custom !== undefined && position === undefined) {
        record.labelCustomPosition = custom;
    }
    if (fontSize !== undefined) {
        record.labelFontSize = clampLabelFontSize(fontSize);
    }
    if (typeof color === 'string' && color) {
        record.labelColor = color;
    }
}

/**
 * @param {number} year
 * @param {number} month
 * @param {number} day
 * @returns {Date}
 */
function localDate(year, month, day) {
    const d = new Date(year, month, day);
    if (year >= 0 && year <= 99) d.setFullYear(year);
    return d;
}

/**
 * @param {object} state
 * @param {Date|string|null|undefined} value
 * @returns {Date|null}
 */
function canonicalSiloOrigin(state, value) {
    if (!value) return null;
    const raw = new Date(value);
    if (Number.isNaN(raw.getTime())) return null;

    const type = (state.chartType || 'Daily').toLowerCase();
    if (type === 'minutexunit' || type === 'intraday') return raw;

    // An origin saved in another timezone lands hours off local midnight.
    const day = localDate(raw.getFullYear(), raw.getMonth(), raw.getDate() + (raw.getHours() >= 12 ? 1 : 0));
    const year = day.getFullYear();

    switch (type) {
        case 'monthly':
            return localDate(year, 0, 1);
        case 'yearly':
            return localDate(year - (((year % 10) + 10) % 10), 0, 1);
        case 'weekly': {
            const represented = localDate(year, day.getMonth(), day.getDate() + 6);
            const first = localDate(represented.getFullYear(), represented.getMonth(), 1);
            const binDay = state.binDay ?? DEFAULT_BIN_DAY;
            return localDate(first.getFullYear(), first.getMonth(), 1 - ((first.getDay() - binDay + 7) % 7));
        }
        case 'daily':
        default:
            return localDate(year, day.getMonth(), day.getDate() - day.getDay());
    }
}

/**
 * @param {object} state
 * @param {number} siloId
 * @returns {{id, startDate, unit, widthUnits, startUnit, startX, widthX, endX}|null}
 */
function resolveSilo(state, siloId) {
    if (!hasSilo(state, siloId)) return null;

    const { unit, totalUnits } = chartGeometry(state.chartType);
    const standardWidth = getSiloWidthUnits(state);
    const startUnit = siloId * standardWidth;

    const widthUnits = Math.min(standardWidth, totalUnits - startUnit);
    const startX = startUnit * unit;
    const widthX = widthUnits * unit;

    return {
        id: siloId,
        startDate: canonicalSiloOrigin(state, findSiloRecord(state, siloId)?.startDate),
        unit,
        widthUnits,
        startUnit,
        startX,
        widthX,
        endX: startX + widthX
    };
}

/**
 * @param {object} state
 * @returns {Array<Object>}
 */
function resolveSilos(state) {
    const silos = [];
    const count = getSiloCount(state);
    for (let i = 0; i < count; i++) silos.push(resolveSilo(state, i));
    return silos;
}

/**
 * @param {object} state
 * @param {number} x
 * @returns {number}
 */
function siloIdForX(state, x) {
    const { unit } = chartGeometry(state.chartType);
    // Every silo but the last has the standard width, and the clamp below is
    // what catches an x landing in the short one.
    const widthX = getSiloWidthUnits(state) * unit;
    if (!Number.isFinite(x) || x <= 0) return 0;
    return Math.min(getSiloCount(state) - 1, Math.ceil(x / widthX) - 1);
}

/**
 * @param {object} state
 * @param {Array<number>} xArr
 * @param {Array<*>} yArr
 * @returns {Map<number, {x: Array<number>, y: Array<*>}>}
 */
function groupBySilo(state, xArr, yArr) {
    const groups = new Map();
    if (!Array.isArray(xArr) || !Array.isArray(yArr)) return groups;

    for (let i = 0; i < xArr.length; i++) {
        const siloId = siloIdForX(state, xArr[i]);
        let group = groups.get(siloId);
        if (!group) {
            group = { x: [], y: [] };
            groups.set(siloId, group);
        }
        group.x.push(xArr[i]);
        group.y.push(yArr[i]);
    }

    // Ascending silo order, so concatenating the groups restores x order.
    return new Map([...groups.entries()].sort((a, b) => a[0] - b[0]));
}

/**
 * @param {number} x
 * @param {Object} silo
 * @returns {boolean}
 */
function isXInSilo(x, silo) {
    if (!Number.isFinite(x) || !silo) return false;
    return x > silo.startX && x < silo.endX;
}

/**
 * @param {Object} silo
 * @returns {{firstX: number, lastX: number}|null}
 */
function siloUsableRange(silo) {
    if (!silo) return null;
    return { firstX: silo.startX + 1, lastX: silo.endX - 1 };
}

/**
 * @param {object} state
 * @param {number} widthUnits
 * @returns {boolean}
 */
function setSiloWidthUnits(state, widthUnits) {
    if (!isLegalSiloWidth(widthUnits, state.chartType)) return false;
    const before = getSiloWidthUnits(state);
    state.siloWidthUnits = widthUnits;
    ensureSiloRecords(state, getSiloCount(state));
    return getSiloWidthUnits(state) !== before;
}

/**
 * @param {object} state
 * @param {number} siloId
 * @param {Date|null} date
 */
function setSiloStartDate(state, siloId, date) {
    ensureSiloRecords(state, siloId + 1);
    const record = findSiloRecord(state, siloId);
    if (record) record.startDate = date;
}

/**
 * @param {object} state
 * @returns {boolean}
 */
function hasAnySiloStartDate(state) {
    return Array.isArray(state.Silos) && state.Silos.some(s => !!s?.startDate);
}

const activeSiloIds = perChartMap();

/**
 * @param {object} state
 * @returns {number}
 */
function getActiveSiloId(state) {
    const siloId = activeSiloIds.get(state) ?? 0;
    return siloId < getSiloCount(state) ? siloId : 0;
}

/**
 * @param {object} state
 * @returns {Object|null}
 */
function resolveActiveSilo(state) {
    return resolveSilo(state, getActiveSiloId(state));
}

/**
 * @param {object} state
 * @param {number} siloId
 * @returns {boolean}
 */
function setActiveSiloId(state, siloId) {
    if (!hasSilo(state, siloId)) return false;
    if ((activeSiloIds.get(state) ?? 0) === siloId) return false;
    activeSiloIds.set(state, siloId);
    return true;
}

export {
    isDistributionMode,
    chartGeometry,
    getLegalSiloWidths,
    siloWindowUnits,
    getSilosInView,
    getSiloWidthUnits,
    getSiloCount,
    isLineOnChart,
    linesOnChart,
    findSiloRecord,
    siloDisplayName,
    siloFallbackName,
    siloIdOf,
    ensureSiloRecords,
    siloLabelLayout,
    setSiloLabelLayout,
    resolveSilo,
    resolveSilos,
    siloIdForX,
    groupBySilo,
    isXInSilo,
    siloUsableRange,
    setSiloWidthUnits,
    setSiloStartDate,
    hasAnySiloStartDate,
    getActiveSiloId,
    resolveActiveSilo,
    setActiveSiloId
};
