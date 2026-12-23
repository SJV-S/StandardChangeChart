import { chartState } from '../chartState.js';
import { isRange } from '../engine/lines.js';
import { clampDateToSilo, dateToXPosition, formatDateISO, parseLocalDate } from '../util/dates.js';
import { formatTypedNumber, parseTypedNumber } from '../util/format.js';
import { resolveSilo } from '../util/silos.js';

const ENDS = {
    AimLines: [{ date: 'date1', silo: 'siloId1', value: 'y1' }, { date: 'date2', silo: 'siloId2', value: 'y2' }],
    PhaseLines: [{ date: 'verticalLineDate', silo: 'verticalLineSiloId' }, { date: 'horizontalEndDate', silo: 'horizontalEndSiloId' }],
};

/** @param {object} line @param {string[]} a @param {string[]} b */
function swap(line, a, b) {
    a.forEach((field, i) => { [line[field], line[b[i]]] = [line[b[i]], line[field]]; });
}

/** @param {object} line @param {object[]} ends */
function putInOrder(line, [first, last]) {
    if (first.value && line[first.value] > line[last.value]) swap(line, [first.value], [last.value]);
    const x = end => dateToXPosition(chartState, line[end.date], resolveSilo(chartState, line[end.silo] ?? 0));
    if (x(first) > x(last)) swap(line, [first.date, first.silo], [last.date, last.silo]);
}

/** @param {string} text @param {number} siloId @returns {{date: Date, onChart: boolean}|null} */
function readDate(text, siloId) {
    const date = text ? parseLocalDate(text) : null;
    const silo = resolveSilo(chartState, siloId);
    if (!date || isNaN(date.getTime()) || !silo) return null;
    const x = dateToXPosition(chartState, date, silo);
    if (x >= silo.startX && x <= silo.endX) return { date, onChart: true };
    const nearest = clampDateToSilo(chartState, date, silo);
    return nearest && { date: nearest.date, onChart: false };
}

/**
 * @param {string} labelText
 * @param {string} type
 * @returns {{label: HTMLLabelElement, input: HTMLInputElement}}
 */
function labelledInput(labelText, type) {
    const label = document.createElement('label');
    label.className = 'block text-sm text-gray-500';
    const input = document.createElement('input');
    input.type = type;
    input.className = 'field w-full mt-1';
    label.append(labelText, input);
    return { label, input };
}

/** @param {HTMLElement[]} children */
function pair(children) {
    const row = document.createElement('div');
    row.className = 'grid grid-cols-2 gap-2 mb-3';
    row.append(...children);
    return row;
}

/** @param {'AimLines'|'PhaseLines'} stateKey */
export function buildRangeSection(stateKey) {
    const ends = ENDS[stateKey];

    return function build({ getActiveLineId }) {
        const activeLine = () => chartState[stateKey][getActiveLineId()];
        const container = document.createElement('div');
        const shown = [];

        if (ends[0].value) {
            container.append(pair(['Lowest', 'Highest'].map((name, i) => {
                const field = ends[i].value;
                const { label, input } = labelledInput(name, 'text');
                input.inputMode = 'decimal';
                input.addEventListener('input', () => {
                    const line = activeLine();
                    const value = parseTypedNumber(input.value);
                    if (line && value > 0) line[field] = value;
                });
                const show = line => { input.value = formatTypedNumber(line[field]); };
                input.addEventListener('change', () => { if (activeLine()) show(activeLine()); });
                shown.push(show);
                return label;
            })));
        }

        container.append(pair(['From', 'To'].map((name, i) => {
            const { date: field, silo } = ends[i];
            const { label, input } = labelledInput(name, 'date');
            const show = line => { input.value = formatDateISO(parseLocalDate(line[field])); };
            input.addEventListener('input', () => {
                const line = activeLine();
                const typed = line && readDate(input.value, line[silo] ?? 0);
                if (typed?.onChart) line[field] = typed.date;
            });
            input.addEventListener('blur', () => {
                const line = activeLine();
                if (!line) return;
                const typed = readDate(input.value, line[silo] ?? 0);
                if (typed) line[field] = typed.date;
                show(line);
            });
            shown.push(show);
            return label;
        })));

        return {
            elements: [container],
            onShow(line) {
                container.hidden = !isRange(line);
                if (container.hidden) return;
                putInOrder(line, ends);
                for (const show of shown) show(line);
            }
        };
    };
}
