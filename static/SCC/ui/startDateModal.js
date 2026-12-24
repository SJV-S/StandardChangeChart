
import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import {
    getSundaysInMonth,
    formatYearDisplay,
    parseYearInput,
    internalToUserDate,
    userToInternalDate,
    getBinDay,
    changeBinDay,
    alignStartDate,
    dateToXPosition,
    timestampDates
} from '../util/dates.js';
import {
    resolveActiveSilo, resolveSilo, getActiveSiloId,
    getSiloCount, siloDisplayName, siloIdOf, isXInSilo
} from '../util/silos.js';
import { BIN_DAY_NAMES } from '../config.js';
import { entryPositions } from '../engine/series.js';
import { chooseSilo, adoptSilo, tellAboutHidden, tellHowToShowAgain } from './siloControls.js';
import { setupModalClose, createModalHeader } from './modalHelpers.js';

// Current values stored here for easy access
let currentValues = {
    sunday: 1,
    month: 1,
    year: 2025,
    decade: 2020,
    day: 1,
    hour: 0,
    availableSundays: []
};

// Modal elements
let modalOverlay = null;
let modalContent = null;

function updateDisplay(id, value) {
    const el = document.getElementById(id);
    if (el) {
        el.dataset.value = value;

        let displayValue = value;
        if (id === 'modal-start-year') {
            displayValue = formatYearDisplay(value);
        } else if (id === 'modal-start-hour') {
            displayValue = `${String(value).padStart(2, '0')}:00`;
        }

        if (el.tagName === 'INPUT') {
            el.value = displayValue;
        } else {
            el.textContent = displayValue;
        }
    }
}

function updateSundayControl() {
    currentValues.availableSundays = getSundaysInMonth(currentValues.year, currentValues.month);

    if (!currentValues.availableSundays.includes(currentValues.sunday)) {
        currentValues.sunday = currentValues.availableSundays[0] || 1;
    }

    updateDisplay('modal-start-sunday', currentValues.sunday);
}

function adjustSunday(delta) {
    const sundays = currentValues.availableSundays;
    if (sundays.length === 0) return;

    const currentIndex = sundays.indexOf(currentValues.sunday);
    let newIndex = currentIndex + delta;

    if (newIndex < 0) newIndex = sundays.length - 1;
    if (newIndex >= sundays.length) newIndex = 0;

    currentValues.sunday = sundays[newIndex];
    updateDisplay('modal-start-sunday', currentValues.sunday);
}

function adjustMonth(delta) {
    let newMonth = currentValues.month + delta;

    if (newMonth < 1) {
        newMonth = 12;
        currentValues.year--;
        if (currentValues.year === 0) currentValues.year = -1;
        updateDisplay('modal-start-year', currentValues.year);
    } else if (newMonth > 12) {
        newMonth = 1;
        currentValues.year++;
        if (currentValues.year === 0) currentValues.year = 1;
        updateDisplay('modal-start-year', currentValues.year);
    }

    currentValues.month = newMonth;
    updateDisplay('modal-start-month', currentValues.month);

    if (chartState.chartType.toLowerCase() === 'daily') {
        updateSundayControl();
    }
}

function adjustYear(delta) {
    let newYear = currentValues.year + delta;

    if (newYear === 0) newYear = delta > 0 ? 1 : -1;
    if (newYear < -9999) newYear = -9999;
    if (newYear > 9999) newYear = 9999;

    currentValues.year = newYear;
    updateDisplay('modal-start-year', currentValues.year);

    if (chartState.chartType.toLowerCase() === 'daily') {
        updateSundayControl();
    }
}

function adjustDecade(delta) {
    let newDecade = currentValues.decade + (delta * 10);

    if (newDecade < 1600) newDecade = 1600;
    if (newDecade > 2300) newDecade = 2300;

    currentValues.decade = newDecade;
    updateDisplay('modal-start-decade', currentValues.decade);
}

function adjustDay(delta) {
    const d = new Date(currentValues.year, currentValues.month - 1, currentValues.day);
    d.setDate(d.getDate() + delta);

    currentValues.year = d.getFullYear();
    currentValues.month = d.getMonth() + 1;
    currentValues.day = d.getDate();

    updateDisplay('modal-start-day', currentValues.day);
    updateDisplay('modal-start-month', currentValues.month);
    updateDisplay('modal-start-year', currentValues.year);
}

function adjustHour(delta) {
    let newHour = currentValues.hour + delta;

    if (newHour < 0) newHour = 23;
    if (newHour > 23) newHour = 0;

    currentValues.hour = newHour;
    updateDisplay('modal-start-hour', currentValues.hour);
}

/**
 * @param {number} siloId
 * @returns {string}
 */
const formatSiloStart = siloId => formatStart(resolveSilo(chartState, siloId)?.startDate);

/**
 * @param {Date|null|undefined} origin
 * @returns {string}
 */
function formatStart(origin) {
    if (!origin) return '—';

    const v = internalToUserDate(origin, chartState.chartType);
    const type = chartState.chartType.toLowerCase();
    if (type === 'daily') {
        return new Date(v.year, v.month - 1, v.sunday).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    } else if (type === 'weekly') {
        return new Date(v.year, v.month - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    } else if (type === 'monthly') {
        return String(v.year);
    } else if (type === 'yearly') {
        return `${v.decade}s`;
    } else if (type === 'minutexunit') {
        const dateLabel = new Date(v.year, v.month - 1, v.day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        return `${dateLabel} ${String(v.hour).padStart(2, '0')}:00`;
    } else if (type === 'intraday') {
        return new Date(v.year, v.month - 1, v.day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    }
    return '—';
}

function updateStartDateBtn() {
    const value = document.getElementById('start-date-value');
    if (!value) return;
    value.textContent = formatSiloStart(getActiveSiloId(chartState));
}

function handleSave() {
    const siloId = getActiveSiloId(chartState);
    const newDate = userToInternalDate(chartState, currentValues);
    const oldDate = resolveSilo(chartState, siloId)?.startDate;
    const startDateChanged = !oldDate || newDate.getTime() !== oldDate.getTime();

    if (startDateChanged) {
        moveStartDate(newDate, siloId);
        updateStartDateBtn();
    }
}

/**
 * @param {Date} date
 * @param {number} siloId
 * @returns {number} how many entries are hidden now that weren't
 */
export function moveStartDate(date, siloId) {
    const previousPositions = entryPositions(chartState);
    const way = resolveSilo(chartState, siloId)?.startDate ? `Set Start Date back to ${formatSiloStart(siloId)}` : 'Undo';
    eventBus.emit(EVENTS.DATA_START_DATE_CHANGED, { date, siloId });
    return tellHowToShowAgain(previousPositions, way);
}

/**
 * @param {number} count how many entries were just imported, the last ones of the chart
 * @param {number} siloId the silo they are in
 */
export function tellWhatIsNotShown(count, siloId) {
    const { xValues, siloIds } = chartState.series;
    const positions = entryPositions(chartState);
    const hidden = positions.slice(positions.length - count).filter(x => x === null).length;
    if (!hidden) return;

    const silo = resolveSilo(chartState, siloId);
    const dates = timestampDates(chartState, xValues.filter((_, i) => siloIdOf(siloIds[i]) === siloId));
    const startDate = alignStartDate(chartState, dates.reduce((first, date) => (date < first ? date : first)));
    const fits = dates.every(date => isXInSilo(dateToXPosition(chartState, date, { ...silo, startDate }), silo));
    const [entries, them] = hidden === 1 ? ['1 imported entry is', 'it'] : [`${hidden} imported entries are`, 'them'];
    tellAboutHidden(fits
        ? `${entries} outside the chart. Set Start Date to ${formatStart(startDate)} to see ${them}.`
        : `${entries} outside the chart, because not all entries fit on it at once. Change Start Date to see another part.`);
}

function handleYearInput(e) {
    let newYear = parseYearInput(e.target.value);

    if (newYear === null) return;

    if (newYear === 0) newYear = 1;
    if (newYear < -9999) newYear = -9999;
    if (newYear > 9999) newYear = 9999;

    currentValues.year = newYear;
    e.target.value = formatYearDisplay(newYear);

    if (chartState.chartType.toLowerCase() === 'daily') {
        updateSundayControl();
    }
}

function handleDecadeInput(e) {
    let newDecade = parseInt(e.target.value);

    if (isNaN(newDecade)) return;

    newDecade = Math.round(newDecade / 10) * 10;

    if (newDecade < 1600) newDecade = 1600;
    if (newDecade > 2300) newDecade = 2300;

    currentValues.decade = newDecade;
    e.target.value = newDecade;
}

function setInputValues() {
    const origin = resolveActiveSilo(chartState)?.startDate;
    if (!origin) return;
    const values = internalToUserDate(origin, chartState.chartType);
    const chartType = chartState.chartType.toLowerCase();

    // Set start date values
    if (chartType === 'daily') {
        currentValues.month = values.month;
        currentValues.year = values.year;
        currentValues.sunday = values.sunday;

        updateDisplay('modal-start-month', currentValues.month);
        updateDisplay('modal-start-year', currentValues.year);
        updateSundayControl();
    } else if (chartType === 'weekly') {
        currentValues.month = values.month;
        currentValues.year = values.year;

        updateDisplay('modal-start-month', currentValues.month);
        updateDisplay('modal-start-year', currentValues.year);
    } else if (chartType === 'monthly') {
        currentValues.year = values.year;
        updateDisplay('modal-start-year', currentValues.year);
    } else if (chartType === 'yearly') {
        currentValues.decade = values.decade;
        updateDisplay('modal-start-decade', currentValues.decade);
    } else if (chartType === 'minutexunit' || chartType === 'intraday') {
        currentValues.year = values.year;
        currentValues.month = values.month;
        currentValues.day = values.day;
        currentValues.hour = values.hour;

        updateDisplay('modal-start-year', currentValues.year);
        updateDisplay('modal-start-month', currentValues.month);
        updateDisplay('modal-start-day', currentValues.day);
        updateDisplay('modal-start-hour', currentValues.hour);
    }
}

function createArrowSVG(direction) {
    const path = direction === 'left'
        ? 'M12 4L6 10L12 16'
        : 'M8 4L14 10L8 16';

    return `<svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="${path}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`;
}

function createSpinboxRow(id, labelText) {
    const row = document.createElement('div');
    row.className = 'contents';
    row.id = `${id}-row`;
    row.style.display = 'none';

    const label = document.createElement('span');
    label.className = 'text-sm text-gray-600';
    label.textContent = labelText;

    const leftBtn = document.createElement('button');
    leftBtn.type = 'button';
    leftBtn.className = 'btn btn-secondary w-10 px-0';
    leftBtn.innerHTML = createArrowSVG('left');
    leftBtn.dataset.action = `${id}-dec`;

    // Value display
    const isInput = id === 'modal-start-year' || id === 'modal-start-decade';
    let valueEl;

    if (isInput) {
        valueEl = document.createElement('input');
        valueEl.type = 'text';
        valueEl.id = id;
        valueEl.className = 'field w-full';
        if (id === 'modal-start-decade') {
            valueEl.inputMode = 'numeric';
        }
    } else {
        valueEl = document.createElement('div');
        valueEl.id = id;
        valueEl.className = 'field w-full flex items-center';
    }
    valueEl.dataset.value = '';

    const rightBtn = document.createElement('button');
    rightBtn.type = 'button';
    rightBtn.className = 'btn btn-secondary w-10 px-0';
    rightBtn.innerHTML = createArrowSVG('right');
    rightBtn.dataset.action = `${id}-inc`;

    row.appendChild(label);
    row.appendChild(leftBtn);
    row.appendChild(valueEl);
    row.appendChild(rightBtn);

    return row;
}

function createModal() {
    modalOverlay = document.createElement('div');
    modalOverlay.id = 'start-date-modal-overlay';
    modalOverlay.className = 'fixed inset-0 bg-black/50 z-[9999] flex items-center justify-center';
    modalOverlay.style.display = 'none';

    modalContent = document.createElement('div');
    modalContent.className = 'modal-shell w-auto min-w-[300px] max-w-[90vw]';

    const { header, title } = createModalHeader('', hideModal);
    title.id = 'start-date-modal-title';

    const startDateContainer = document.createElement('div');
    startDateContainer.className = 'grid grid-cols-[auto_auto_6rem_auto] items-center gap-x-2 gap-y-3';

    const sundayRow = createSpinboxRow('modal-start-sunday', 'Sunday');
    const monthRow = createSpinboxRow('modal-start-month', 'Month');
    const yearRow = createSpinboxRow('modal-start-year', 'Year');
    const decadeRow = createSpinboxRow('modal-start-decade', 'Decade');
    const dayRow = createSpinboxRow('modal-start-day', 'Day');
    const hourRow = createSpinboxRow('modal-start-hour', 'Hour');

    startDateContainer.appendChild(sundayRow);
    startDateContainer.appendChild(monthRow);
    startDateContainer.appendChild(yearRow);
    startDateContainer.appendChild(decadeRow);
    startDateContainer.appendChild(dayRow);
    startDateContainer.appendChild(hourRow);

    const buttonContainer = document.createElement('div');
    buttonContainer.className = 'modal-footer';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-secondary';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', hideModal);

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn btn-primary';
    saveBtn.textContent = 'Save';
    saveBtn.addEventListener('click', () => {
        hideModal();
        setTimeout(handleSave, 0);
    });

    buttonContainer.appendChild(cancelBtn);
    buttonContainer.appendChild(saveBtn);

    modalContent.appendChild(header);
    modalContent.appendChild(startDateContainer);
    modalContent.appendChild(buttonContainer);
    modalOverlay.appendChild(modalContent);

    setupModalClose(modalOverlay, hideModal);

    document.body.appendChild(modalOverlay);
}

function setupModalEventListeners() {
    modalContent.addEventListener('click', (e) => {
        const action = e.target.closest('[data-action]')?.dataset.action;
        if (!action) return;

        switch (action) {
            case 'modal-start-sunday-dec':
                adjustSunday(-1);
                break;
            case 'modal-start-sunday-inc':
                adjustSunday(1);
                break;
            case 'modal-start-month-dec':
                adjustMonth(-1);
                break;
            case 'modal-start-month-inc':
                adjustMonth(1);
                break;
            case 'modal-start-year-dec':
                adjustYear(-1);
                break;
            case 'modal-start-year-inc':
                adjustYear(1);
                break;
            case 'modal-start-decade-dec':
                adjustDecade(-1);
                break;
            case 'modal-start-decade-inc':
                adjustDecade(1);
                break;
            case 'modal-start-day-dec':
                adjustDay(-1);
                break;
            case 'modal-start-day-inc':
                adjustDay(1);
                break;
            case 'modal-start-hour-dec':
                adjustHour(-1);
                break;
            case 'modal-start-hour-inc':
                adjustHour(1);
                break;
        }
    });

    const yearInput = document.getElementById('modal-start-year');
    if (yearInput) {
        yearInput.addEventListener('change', handleYearInput);
    }

    const decadeInput = document.getElementById('modal-start-decade');
    if (decadeInput) {
        decadeInput.addEventListener('change', handleDecadeInput);
    }
}

function updateRowVisibility() {
    const chartType = chartState.chartType.toLowerCase();

    const sundayRow = document.getElementById('modal-start-sunday-row');
    const monthRow = document.getElementById('modal-start-month-row');
    const yearRow = document.getElementById('modal-start-year-row');
    const decadeRow = document.getElementById('modal-start-decade-row');
    const dayRow = document.getElementById('modal-start-day-row');
    const hourRow = document.getElementById('modal-start-hour-row');

    [sundayRow, monthRow, yearRow, decadeRow, dayRow, hourRow].forEach(row => {
        if (row) row.style.display = 'none';
    });

    switch (chartType) {
        case 'daily':
            if (sundayRow) sundayRow.style.display = 'contents';
            if (monthRow) monthRow.style.display = 'contents';
            if (yearRow) yearRow.style.display = 'contents';
            break;
        case 'weekly':
            if (monthRow) monthRow.style.display = 'contents';
            if (yearRow) yearRow.style.display = 'contents';
            break;
        case 'monthly':
            if (yearRow) yearRow.style.display = 'contents';
            break;
        case 'yearly':
            if (decadeRow) decadeRow.style.display = 'contents';
            break;
        case 'minutexunit':
            if (yearRow) yearRow.style.display = 'contents';
            if (monthRow) monthRow.style.display = 'contents';
            if (dayRow) dayRow.style.display = 'contents';
            if (hourRow) hourRow.style.display = 'contents';
            break;
        case 'intraday':
            // Always starts at midnight - no hour control
            if (yearRow) yearRow.style.display = 'contents';
            if (monthRow) monthRow.style.display = 'contents';
            if (dayRow) dayRow.style.display = 'contents';
            break;
    }
}

function updateModalTitle() {
    const title = document.getElementById('start-date-modal-title');
    if (!title) return;

    if (getSiloCount(chartState) <= 1) {
        title.textContent = 'Start Date';
        return;
    }
    const name = siloDisplayName(chartState, getActiveSiloId(chartState)).replace(/\s+/g, ' ').trim();
    title.textContent = 'Change start date for';
    title.appendChild(document.createElement('br'));
    const nameEl = document.createElement('span');
    nameEl.textContent = name;
    title.appendChild(nameEl);
}

async function openStartDateModal() {
    const siloId = await chooseSilo('Choose which silo to change the start date', formatSiloStart);
    if (siloId === null) return;   // abandoned — the modal never opens

    adoptSilo(siloId);
    showStartDateModal();
}

function showStartDateModal() {
    if (!modalOverlay) {
        createModal();
        setupModalEventListeners();
    }

    // Update visibility and values
    updateModalTitle();
    updateRowVisibility();
    setInputValues();

    modalOverlay.style.display = 'flex';
}

export function hideModal() {
    if (modalOverlay) {
        modalOverlay.style.display = 'none';
    }
}

export function initStartDateModal() {
    const btn = document.getElementById('start-date-btn');
    if (btn) {
        btn.removeEventListener('click', openStartDateModal);
        btn.addEventListener('click', openStartDateModal);
    }
    updateStartDateBtn();
    eventBus.subscribe(EVENTS.DATA_START_DATE_CHANGED, updateStartDateBtn);
    eventBus.subscribe(EVENTS.DATA_IMPORT_COMPLETED, updateStartDateBtn);
    // The control targets whichever silo is active, so its label follows the
    // selection — and a decrement can move the selection on its own.
    eventBus.subscribe(EVENTS.SILO_ACTIVE_CHANGED, updateStartDateBtn);
    eventBus.subscribe(EVENTS.SILO_ALLOCATION_CHANGED, updateStartDateBtn);
    eventBus.subscribe(EVENTS.STORAGE_CHART_LOADED, updateStartDateBtn);
    eventBus.subscribe(EVENTS.CHART_TYPE_CHANGED, updateStartDateBtn);
    eventBus.subscribe(EVENTS.UNDO_PERFORMED, updateStartDateBtn);
    eventBus.subscribe(EVENTS.REDO_PERFORMED, updateStartDateBtn);
}

/**
 * @param {number} newBinDay
 * @returns {number} how many entries are hidden now that weren't
 */
export function setBinDay(newBinDay) {
    const previousBinDay = getBinDay(chartState);
    if (!Number.isInteger(newBinDay) || newBinDay < 0 || newBinDay > 6 || newBinDay === previousBinDay) return 0;

    const previousPositions = entryPositions(chartState);
    changeBinDay(chartState, newBinDay);
    eventBus.emit(EVENTS.DATA_BIN_DAY_CHANGED, { binDay: newBinDay });

    const siloId = getActiveSiloId(chartState);
    const date = resolveSilo(chartState, siloId)?.startDate;
    if (date) eventBus.emit(EVENTS.DATA_START_DATE_CHANGED, { date, siloId });
    else eventBus.emit(EVENTS.DATA_CHART_REFRESH);
    return tellHowToShowAgain(previousPositions, `Set Week Starts On back to ${BIN_DAY_NAMES[previousBinDay]}`);
}

function handleBinDayChange(e) {
    setBinDay(parseInt(e.target.value, 10));
}

export function syncBinDayControl() {
    const section = document.getElementById('bin-day-section');
    if (section) {
        section.style.display = chartState.chartType === 'Weekly' ? '' : 'none';
    }

    const select = document.getElementById('bin-day-select');
    if (select) select.value = String(getBinDay(chartState));
}

export function initBinDayControl() {
    const select = document.getElementById('bin-day-select');
    if (select) {
        select.removeEventListener('change', handleBinDayChange);
        select.addEventListener('change', handleBinDayChange);
    }
    syncBinDayControl();
}
