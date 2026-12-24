
import { getCountSeriesIds, createCountSeries, MAX_COUNT_SERIES, isCountSeriesId, appendObservations, removeObservation } from '../series/countSeries.js';
import { MISSING } from '../config.js';
import { isMissing } from '../util/format.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { alignStartDate, createDate, dateToXPosition, timestampDates } from '../util/dates.js';
import { getActiveSiloId, isXInSilo, resolveSilo, setSiloStartDate, siloIdOf } from '../util/silos.js';

const SAMPLE_SIZE = 20;

const DATE_THRESHOLD = 0.7;

const NUMERIC_THRESHOLD = 0.7;

export const MAX_VALUE_COLUMNS = 30;

export class ImportProblem extends Error {}

const SAMPLE_VALUE_COUNT = 5;
const UNREAD_CHARS = 30;

const DATE_NAME_HINTS = ['date', 'day', 'timestamp'];

// 15.01.2024, 1/15/24, 15-01-2024 10:30
const NUMERIC_DATE = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([ap])m)?)?$/i;
// 01/2024
const MONTH_AND_YEAR = /^(\d{1,2})\/(\d{4})$/;
const DAY_MONTH_NAME = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/;
const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ISO_DAY = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/;
const NUMBER_TEXT = /^([+-]?)([\d.,]*\d[\d.,]*)(e[+-]?\d+)?$/i;
// 1,234 or 1.234: thousands in one country, three decimals in another
const GROUPED_ONCE = /^[1-9]\d{0,2}[.,]\d{3}$/;
const GROUPED = /^\d{1,3}([.,])\d{3}(?:\1\d{3})*$/;

/** @typedef {{decimalComma: boolean, dayFirst: boolean, notes: string[]}} Reading how a file writes its numbers and dates */

const STRING_DATE_PATTERNS = [
    // ISO: 2024-01-15, 2024-01-15T00:00:00.000Z
    /^\d{4}-\d{1,2}-\d{1,2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/,
    NUMERIC_DATE,
    // DD-Mon-YYYY: 15-Jul-2024
    /^\d{1,2}-[A-Za-z]{3,}-\d{2,4}$/,
    // Mon DD, YYYY: Jul 15, 2024 or July 15 2024
    /^[A-Za-z]{3,}\s+\d{1,2},?\s+\d{2,4}$/,
    // Mon YYYY: Jul 2024, January 2024
    /^[A-Za-z]{3,}\s+\d{4}$/,
    // Mon-YYYY: Jul-2024
    /^[A-Za-z]{3,}-\d{4}$/,
    // YYYY-MM: 2024-01
    /^\d{4}-\d{1,2}$/,
    MONTH_AND_YEAR,
];

/**
 * SheetJS turns 12,5 in a CSV file into 125 and 15.01.2024 into nothing, so such cells keep their text.
 * @param {Uint8Array} data
 * @param {boolean} isCsv
 * @returns {{sheet: object, grid: Array<Array>}}
 */
export function readGrid(data, isCsv) {
    const read = (options) => {
        const workbook = XLSX.read(data, { type: 'array', codepage: 65001, cellDates: true, ...options });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        if (!sheet) throw new ImportProblem('This file has no sheets.');
        return { sheet, grid: XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', blankrows: false }) };
    };
    const { sheet, grid } = read({});
    if (!isCsv) return { sheet, grid };
    const texts = read({ raw: true }).grid;
    return { sheet, grid: grid.map((cells, row) => cells.map((value, i) => {
        const text = String(texts[row]?.[i] ?? '').trim();
        return isReadHere(text) ? text : value;
    })) };
}

/** @param {string} text @returns {boolean} */
function isReadHere(text) {
    return ISO_DAY.test(text) || DAY_MONTH_NAME.test(text) || NUMERIC_DATE.test(text) || MONTH_AND_YEAR.test(text) || (/[.,]/.test(text) && isNumberText(text));
}

/** @param {string} text @returns {string} */
const withoutSpaces = text => text.trim().replace(/(\d)[\s'’](?=\d{3}(?!\d))/g, '$1');

/** @param {string} text @returns {boolean} */
const isNumberText = text => !Number.isNaN(readNumber(text, false));

/**
 * @param {string} digits
 * @param {boolean} decimalComma
 * @returns {string} the character before the decimals, or '' when there are none
 */
function decimalMark(digits, decimalComma) {
    const [comma, dot] = [digits.lastIndexOf(','), digits.lastIndexOf('.')];
    if (comma >= 0 && dot >= 0) return comma > dot ? ',' : '.';
    const mark = comma >= 0 ? ',' : '.';
    if (digits.split(mark).length !== 2) return '';
    return GROUPED_ONCE.test(digits) && (mark === ',') !== decimalComma ? '' : mark;
}

/** @param {string} text @param {boolean} decimalComma @returns {number} NaN when it isn't one */
function readNumber(text, decimalComma) {
    const [, sign, digits, exponent = ''] = withoutSpaces(text).match(NUMBER_TEXT) ?? [];
    if (!digits) return NaN;
    const mark = decimalMark(digits, decimalComma);
    const at = mark ? digits.lastIndexOf(mark) : digits.length;
    const whole = digits.slice(0, at);
    if (/[.,]/.test(whole) && !GROUPED.test(whole)) return NaN;
    return Number(`${sign}${whole.replace(/[.,]/g, '') || 0}.${digits.slice(at + 1) || 0}${exponent}`);
}

/** @returns {boolean} whether dates in the browser's language start with the day */
function isDayFirstHere() {
    const parts = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(new Date());
    return parts.findIndex(({ type }) => type === 'day') < parts.findIndex(({ type }) => type === 'month');
}

/**
 * @param {object[]} rows
 * @param {{date: string, timing?: string|null, counts?: object}} columnMap
 * @returns {Reading}
 */
function readingOf(rows, columnMap) {
    const textsIn = columns => rows.flatMap(row => columns.map(column => row[column]).filter(value => typeof value === 'string').map(value => value.trim()));
    const notes = [];

    const numbers = textsIn([columnMap.timing, ...Object.values(columnMap.counts ?? {})].filter(Boolean)).map(withoutSpaces).filter(text => /[.,]/.test(text) && isNumberText(text));
    const certain = numbers.map(text => text.replace(/^[+-]/, '')).filter(digits => !GROUPED_ONCE.test(digits));
    const marks = new Set(certain.map(digits => decimalMark(digits, false)));
    const decimalComma = marks.has(',') && !marks.has('.');
    const unsure = numbers.find(text => /^[1-9]\d{0,2},\d{3}$/.test(text));
    if (unsure && !marks.has(',') && !marks.has('.')) notes.push(`"${unsure}" is read as ${readNumber(unsure, false)}.`);

    const dates = textsIn([columnMap.date]).map(text => text.match(NUMERIC_DATE)).filter(Boolean);
    const isDayFirst = dates.some(([, first]) => first > 12);
    const isMonthFirst = dates.some(([, , , second]) => second > 12);
    const dayFirst = isDayFirst === isMonthFirst ? isDayFirstHere() : isDayFirst;
    const guessed = isDayFirst === isMonthFirst && dates.find(([, first, mark, second]) => mark !== '.' && first <= 12 && second <= 12 && first !== second);
    if (guessed) {
        const day = new Date(parseDate(guessed[0], dayFirst) * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
        notes.push(`"${guessed[0]}" is read as ${day}.`);
    }
    return { decimalComma, dayFirst, notes };
}

/**
 * @param {File} file
 * @returns {Promise<{columns: {key: string, label: string, named: boolean}[], rows: object[], hasHeaderRow: boolean}>}
 * @throws {Error}
 */
async function readSpreadsheet(file) {
    if (!file) {
        throw new Error('No file provided');
    }

    eventBus.emit(EVENTS.DATA_IMPORT_STARTED, { filename: file.name });

    try {
        const result = await new Promise((resolve, reject) => {
            const reader = new FileReader();

            reader.onload = (e) => {
                try {
                    if (typeof XLSX === 'undefined') {
                        throw new Error('XLSX library not loaded');
                    }

                    const data = new Uint8Array(e.target.result);
                    const { sheet, grid } = readGrid(data, /\.csv$/i.test(file.name));

                    const hasHeaderRow = grid.length > 0 && !looksLikeDataRow(grid[0]);
                    const body = hasHeaderRow ? grid.slice(1) : grid;
                    if (body.length === 0) {
                        throw new ImportProblem('This file has no rows of data.');
                    }

                    // header: 1 arrays start at the sheet's first used column, which need not be A
                    const firstColumn = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']).s.c : 0;
                    const width = grid.reduce((max, cells) => Math.max(max, cells.length), 0);

                    const columns = [];
                    for (let i = 0; i < width; i++) {
                        const header = hasHeaderRow ? formatCell(grid[0][i]) : '';
                        if (header === '' && body.every(cells => formatCell(cells[i]) === '')) continue;
                        const key = XLSX.utils.encode_col(firstColumn + i);
                        columns.push({ key, index: i, label: header || `Column ${key}`, named: header !== '' });
                    }

                    const rows = body.map(cells =>
                        Object.fromEntries(columns.map(column => [column.key, cells[column.index] ?? '']))
                    );

                    resolve({ columns, rows, hasHeaderRow });
                } catch (err) {
                    reject(err);
                }
            };

            reader.onerror = () => reject(new Error('Failed to read file'));
            reader.readAsArrayBuffer(file);
        });

        eventBus.emit(EVENTS.DATA_IMPORT_FILE_PARSED, {
            columns: result.columns.map(column => column.label),
            rowCount: result.rows.length
        });

        return result;
    } catch (err) {
        eventBus.emit(EVENTS.DATA_IMPORT_FAILED, {
            error: err.message,
            stage: 'read'
        });
        throw err;
    }
}

/**
 * @param {*} value
 * @returns {string}
 */
function formatCell(value) {
    if (value instanceof Date) return isNaN(value.getTime()) ? '' : value.toLocaleDateString();
    return String(value ?? '').trim();
}

/**
 * @param {*} value
 * @returns {boolean}
 */
function isDataValue(value) {
    if (value instanceof Date || typeof value === 'number') return true;
    const trimmed = String(value).trim();
    return trimmed === '' || isNumberText(trimmed) || isDateString(trimmed);
}

/**
 * @param {Array} cells
 * @returns {boolean}
 */
function looksLikeDataRow(cells) {
    const filled = cells.filter(value => value != null && String(value).trim() !== '');
    return filled.length > 0 && filled.every(isDataValue);
}

/**
 * @param {{label: string}} column
 * @returns {boolean}
 */
function hasDateName(column) {
    const label = column.label.toLowerCase();
    return DATE_NAME_HINTS.some(hint => label.includes(hint));
}

/**
 * @param {{key: string, label: string, named: boolean}[]} columns
 * @param {object[]} rows
 * @returns {{dateColumns: object[], valueColumns: object[], droppedValueColumns: number, unreadColumns: {label: string, mostly: 'date'|'numeric', unread: string}[]}}
 */
function analyseColumns(columns, rows) {
    const dateCandidates = [];
    const valueColumns = [];
    const unreadColumns = [];

    for (const column of columns) {
        const sample = rows.filter(row => formatCell(row[column.key]) !== '').slice(0, SAMPLE_SIZE);
        const { type, confidence, mostly, unread } = classifyColumn(sample, column.key);
        if (type === 'date') dateCandidates.push({ column, confidence });
        else if (type === 'numeric') valueColumns.push(column);
        else if (mostly) unreadColumns.push({ label: column.label, mostly, unread });
    }

    dateCandidates.sort((a, b) => b.confidence - a.confidence || hasDateName(b.column) - hasDateName(a.column));

    return {
        dateColumns: dateCandidates.map(d => d.column),
        valueColumns: valueColumns.slice(0, MAX_VALUE_COLUMNS),
        droppedValueColumns: Math.max(0, valueColumns.length - MAX_VALUE_COLUMNS),
        unreadColumns
    };
}

/**
 * @param {object[]} rows
 * @param {string} key
 * @returns {string[]}
 */
export function sampleValues(rows, key) {
    const samples = [];
    for (const row of rows) {
        const text = formatCell(row[key]);
        if (text !== '') samples.push(text);
        if (samples.length === SAMPLE_VALUE_COUNT) break;
    }
    return samples;
}

/**
 * @param {Date} value
 * @returns {boolean}
 */
function isCalendarDate(value) {
    if (isNaN(value.getTime())) return false;
    // SheetJS reads time-only cells as Dates on Excel's day zero (1899-12-30/31)
    const onExcelDayZero = value.getFullYear() === 1899 && value.getMonth() === 11 && value.getDate() >= 30;
    return !onExcelDayZero;
}

/**
 * @param {*} value
 * @returns {boolean}
 */
function isYearValue(value) {
    const num = typeof value === 'number' ? value
        : (typeof value === 'string' && /^\d{4}$/.test(value.trim())) ? +value.trim()
        : null;
    return num !== null && Number.isInteger(num) && num >= 1000 && num <= 2200;
}

/**
 * @param {object[]} sample
 * @param {string} col
 * @returns {{type: 'date'|'numeric'|'other', confidence: number, mostly?: 'date'|'numeric', unread?: string}}
 */
function classifyColumn(sample, col) {
    let dateCount = 0;
    let numericCount = 0;
    let yearCount = 0;
    let total = 0;
    let notDate = null;
    let notNumber = null;

    for (const row of sample) {
        const value = row[col];

        if (value == null || value === '') continue;
        total++;

        if (isYearValue(value)) yearCount++;

        if (value instanceof Date) {
            if (isCalendarDate(value)) dateCount++;
            else notDate ??= formatCell(value);
            notNumber ??= formatCell(value);
            continue;
        }

        if (typeof value === 'number') {
            numericCount++;
            notDate ??= formatCell(value);
            continue;
        }

        if (typeof value === 'string') {
            const trimmed = value.trim();

            if (isNumberText(trimmed)) {
                numericCount++;
                notDate ??= trimmed;
                continue;
            }

            if (isDateString(trimmed)) {
                dateCount++;
                notNumber ??= trimmed;
                continue;
            }
        }
        notDate ??= formatCell(value);
        notNumber ??= formatCell(value);
    }

    if (total === 0) return { type: 'other', confidence: 0 };

    const yearRatio = yearCount / total;
    if (yearRatio >= DATE_THRESHOLD) return { type: 'date', confidence: yearRatio };

    const dateRatio = dateCount / total;
    const numericRatio = numericCount / total;

    if (dateRatio >= DATE_THRESHOLD) return { type: 'date', confidence: dateRatio };
    if (numericRatio >= NUMERIC_THRESHOLD) return { type: 'numeric', confidence: numericRatio };
    if (dateRatio >= 0.5) return { type: 'other', confidence: 0, mostly: 'date', unread: notDate };
    if (numericRatio >= 0.5) return { type: 'other', confidence: 0, mostly: 'numeric', unread: notNumber };
    return { type: 'other', confidence: 0 };
}

/**
 * @param {string} str
 * @returns {boolean}
 */
function isDateString(str) {
    return STRING_DATE_PATTERNS.some(pattern => pattern.test(str));
}

/**
 * @param {object[]} rows
 * @param {object} columnMap
 * @param {number} firstRowNumber
 * @returns {{valid: object[], invalid: object[], partial: object[], errors: string[], notes: string[]}}
 */
export function cleanImportData(rows, columnMap, firstRowNumber = 2) {
    const valid = [];
    const invalid = [];
    const partial = [];
    const errors = [];

    if (!columnMap.date) {
        errors.push('Pick the column with the dates.');
        return { valid, invalid, partial, errors, notes: [] };
    }
    const reading = readingOf(rows, columnMap);

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const rowNum = i + firstRowNumber;

        try {
            const cleaned = cleanRow(row, columnMap, reading);

            if (cleaned.error) {
                invalid.push({ row: rowNum, data: row, error: cleaned.error });
            } else {
                valid.push(cleaned.data);
                if (cleaned.cellProblems.length > 0) partial.push({ row: rowNum, problems: cleaned.cellProblems });
            }
        } catch (err) {
            console.warn(`[Import] Row ${rowNum} could not be read:`, err);
            invalid.push({ row: rowNum, data: row, error: 'couldn\'t be read' });
        }
    }

    if (valid.length === 0) {
        errors.push(invalid.length > 0
            ? `No rows could be imported. Row ${invalid[0].row}: ${invalid[0].error}.`
            : 'This file has no rows of data.');
    }

    return { valid: atNoonWithoutTimes(valid), invalid, partial, errors, notes: reading.notes };
}

/** @param {Date} date */
const startOfDay = date => createDate(date.getFullYear(), date.getMonth(), date.getDate());

/**
 * Days without a time go at noon, so that they stay the same day in other time zones.
 * @param {object[]} rows
 * @returns {object[]}
 */
function atNoonWithoutTimes(rows) {
    const dates = rows.map(row => new Date(row.timestamp * 1000));
    if (dates.some(date => +date !== +startOfDay(date))) return rows;
    return rows.map((row, i) => ({ ...row, timestamp: Math.floor(dates[i].setHours(12) / 1000) }));
}

/**
 * @param {object} row
 * @param {object} columnMap
 * @param {Reading} reading
 * @returns {{data: object, error: string|null}}
 */
function cleanRow(row, columnMap, { decimalComma, dayFirst }) {
    const dateValue = row[columnMap.date];
    if (isBlank(dateValue)) {
        return { data: null, error: 'no date' };
    }
    const timestamp = parseDate(dateValue, dayFirst);
    if (timestamp === null) {
        return { data: null, error: `"${formatCell(dateValue)}" isn't a date` };
    }

    const countCells = Object.entries(columnMap.counts || {}).map(([id, column]) => [id, row[column]]);
    const counts = Object.fromEntries(countCells.map(([id, value]) => [id, cleanNumeric(value, decimalComma)]));
    if (!Object.values(counts).some(value => !isMissing(value))) {
        const unreadable = countCells.map(([, value]) => value).find(value => !isBlank(value));
        return { data: null, error: unreadable === undefined ? 'no counts' : numberProblem(unreadable) };
    }

    const cellProblems = countCells
        .filter(([id, value]) => !isBlank(value) && isMissing(counts[id]))
        .map(([id, value]) => ({ id, error: numberProblem(value) }));

    if (!columnMap.timing) {
        return { data: { timestamp, counts, timing: 1 }, cellProblems, error: null };
    }
    const timingValue = row[columnMap.timing];
    const timing = cleanNumeric(timingValue, decimalComma);
    if (isBlank(timingValue)) {
        return { data: null, error: 'no minutes' };
    }
    if (isMissing(timing)) {
        return { data: null, error: `"${formatCell(timingValue)}" isn't a number of minutes` };
    }
    if (timing === 0) {
        return { data: null, error: 'minutes are 0' };
    }

    return {
        data: { timestamp, counts, timing },
        cellProblems,
        error: null
    };
}

/**
 * @param {*} value
 * @returns {boolean}
 */
function isBlank(value) {
    return formatCell(value) === '';
}

/**
 * @param {*} value
 * @returns {string}
 */
function numberProblem(value) {
    const text = formatCell(value);
    return parseFloat(text) < 0 ? `"${text}" is below zero` : `"${text}" isn't a number`;
}

/**
 * @param {*} value
 * @param {boolean} dayFirst for 05/01/2024; dates with dots always start with the day
 * @returns {number|null}
 */
function parseDate(value, dayFirst) {
  if (value == null || value === '') return null;

  if (value instanceof Date) {
    if (!isCalendarDate(value)) return null;
    if (value.getFullYear() > 2200) return null;
    return Math.floor(value.getTime() / 1000);
  }

  if (isYearValue(value)) {
    const year = typeof value === 'number' ? value : +String(value).trim();
    return Math.floor(new Date(year, 0, 1).getTime() / 1000);
  }

  if (typeof value === 'number') {
    const date = excelSerialToDate(value);
    if (!date || isNaN(date.getTime())) return null;
    if (date.getFullYear() > 2200) return null;
    return Math.floor(date.getTime() / 1000);
  }

  let str = String(value).trim();

  str = str.replace(/^\d{1,2}:\d{2}(:\d{2})?\s+/, '');

  const parts = datePartsOf(str, dayFirst);
  if (parts) return timestampOf(parts);

  const date = new Date(str);

  if (isNaN(date.getTime())) return null;

  if (date.getFullYear() > 2200) return null;

  return Math.floor(date.getTime() / 1000);
}

/**
 * @param {string} text
 * @param {boolean} dayFirst
 * @returns {number[]|null} year, month, day, and hours, minutes, seconds when it has them
 */
function datePartsOf(text, dayFirst) {
    const iso = text.match(ISO_DAY);
    if (iso) return [+iso[1], +iso[2], +(iso[3] ?? 1)];
    const monthly = text.match(MONTH_AND_YEAR);
    if (monthly) return [+monthly[2], +monthly[1], 1];
    const named = text.match(DAY_MONTH_NAME);
    const namedMonth = MONTH_NAMES.indexOf(named?.[2].toLowerCase()) + 1;
    if (namedMonth) return [+named[3], namedMonth, +named[1]];
    const numeric = text.match(NUMERIC_DATE);
    if (!numeric) return null;
    const [, first, mark, second, yearText, hours = 0, minutes = 0, seconds = 0, half] = numeric;
    const startsWithDay = first > 12 || (second <= 12 && (mark === '.' || dayFirst));
    const [day, month] = startsWithDay ? [+first, +second] : [+second, +first];
    const year = yearText.length === 2 ? +yearText + (yearText < 50 ? 2000 : 1900) : +yearText;
    const hour = half ? hours % 12 + (half.toLowerCase() === 'p' ? 12 : 0) : +hours;
    return [year, month, day, hour, +minutes, +seconds];
}

/** @param {number[]} parts @returns {number|null} null when there is no such day */
function timestampOf([year, month, day, ...time]) {
    if (year > 2200) return null;
    const date = createDate(year, month - 1, day);
    if (date.getMonth() !== month - 1 || date.getDate() !== day) return null;
    if (time.length) date.setHours(...time);
    return Math.floor(date.getTime() / 1000);
}

/**
 * @param {number} serial
 * @returns {Date}
 */
function excelSerialToDate(serial) {
    return new Date(1970, 0, 1 + Math.floor(serial - 25569));
}

/**
 * @param {*} value
 * @param {boolean} decimalComma
 * @returns {number|null}
 */
function cleanNumeric(value, decimalComma) {
    if (value == null || value === '') {
        return MISSING;
    }

    const num = typeof value === 'number'
        ? value
        : readNumber(String(value).replace(/\s*%\s*$/, ''), decimalComma);

    if (isNaN(num) || num < 0) {
        return MISSING;
    }

    return num;
}

/**
 * @param {object} chart
 * @param {object[]} cleanedRows
 * @param {object} options
 * @returns {{success: boolean, count: number, message: string}}
 */
export function importToChartState(chart, cleanedRows, options = { replace: false }) {
    if (!cleanedRows || cleanedRows.length === 0) {
        eventBus.emit(EVENTS.DATA_IMPORT_FAILED, {
            error: 'No data to import',
            stage: 'import'
        });
        return { success: false, count: 0, message: 'This file has no rows of data.' };
    }

    try {
        const sortedRows = [...cleanedRows].sort((a, b) => a.timestamp - b.timestamp);

        const countIds = new Set();
        for (const row of sortedRows) {
            Object.keys(row.counts || {}).forEach(id => countIds.add(id));
        }
        const existingIds = getCountSeriesIds(chart);
        const newIds = [...countIds].filter(id => !existingIds.includes(id));
        if (existingIds.length + newIds.length > MAX_COUNT_SERIES) throw new ImportProblem(`A chart holds at most ${MAX_COUNT_SERIES} counts. Pick fewer columns.`);
        for (const id of newIds) {
            if (!isCountSeriesId(id) || Object.hasOwn(chart.series, id) || !options.create?.[id]) throw new Error(`Invalid import target: ${id}`);
        }
        for (const id of newIds) createCountSeries(chart, { ...options.create[id], id });

        const importSiloId = getActiveSiloId(chart);

        const siloHadData = (chart.series.siloIds || [])
            .slice(0, chart.series.xValues.length)
            .some(id => siloIdOf(id) === importSiloId);

        if (options.replace) {
            for (let i = chart.series.xValues.length - 1; i >= 0; i--) {
                if (siloIdOf(chart.series.siloIds?.[i]) === importSiloId) removeObservation(chart, i);
            }
        }

        appendObservations(chart, sortedRows.map(row => ({ xValue: row.timestamp, siloId: importSiloId, timing: row.timing, counts: row.counts || {} })));

        chart.hasTimestamps = true;

        const dates = timestampDates(chart, sortedRows.map(row => row.timestamp));
        const isShown = date => {
            const silo = resolveSilo(chart, importSiloId);
            return !!silo && isXInSilo(dateToXPosition(chart, date, silo), silo);
        };
        if (!siloHadData || (options.replace && !dates.every(isShown))) {
            setSiloStartDate(chart, importSiloId, alignStartDate(chart, dates[0]));
        }

        return {
            success: true,
            count: sortedRows.length,
            message: `Imported ${sortedRows.length} entries`
        };
    } catch (err) {
        eventBus.emit(EVENTS.DATA_IMPORT_FAILED, {
            error: err.message,
            stage: 'import'
        });
        return { success: false, count: 0, message: err instanceof ImportProblem ? err.message : 'The data couldn\'t be added to the chart.' };
    }
}

/**
 * @param {{columns: object[], dateColumns: object[], valueColumns: object[], droppedValueColumns: number, unreadColumns: object[]}} prepared
 * @returns {string[]}
 */
export function leftOutNotes({ columns, dateColumns, valueColumns, droppedValueColumns, unreadColumns }) {
    const withoutValues = columns.length - dateColumns.length - valueColumns.length - droppedValueColumns - unreadColumns.length;
    return [
        ...unreadColumns.map(({ label, mostly, unread }) => `"${label}" can't be used: too many of its cells can't be read as ${mostly === 'date' ? 'a date' : 'a number'}, such as "${unread.length > UNREAD_CHARS ? `${unread.slice(0, UNREAD_CHARS)}…` : unread}".`),
        ...(withoutValues > 0 ? [`${withoutValues} ${withoutValues === 1 ? 'column' : 'columns'} left out: too few dates or numbers in ${withoutValues === 1 ? 'it' : 'them'}.`] : []),
    ];
}

/**
 * @param {File} file
 * @returns {Promise<{columns: object[], rows: object[], hasHeaderRow: boolean, firstRowNumber: number, dateColumns: object[], valueColumns: object[], droppedValueColumns: number, unreadColumns: object[]}>}
 */
export async function prepareImport(file) {
    const { columns, rows, hasHeaderRow } = await readSpreadsheet(file);

    return {
        columns,
        rows,
        hasHeaderRow,
        firstRowNumber: hasHeaderRow ? 2 : 1,
        ...analyseColumns(columns, rows)
    };
}
