
import { chartState } from '../chartState.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { ensureSiloOrigins } from '../util/dates.js';
import { isDataRender } from '../engine/liveChart.js';
import { entryPositions } from '../engine/series.js';
import { icons } from './icons.js';
import { createToast } from './toaster.js';
import {
    SILO_MODE_TIME_SLICE, SILO_MODE_DISTRIBUTION, SILO_PERIOD_LABELS,
    SILO_UNDIVIDED, WINDOW_UNITS
} from '../config.js';
import {
    getSiloCount, getLegalSiloWidths, getSiloWidthUnits,
    siloDisplayName,
    setSiloWidthUnits, chartGeometry, isDistributionMode,
    getActiveSiloId, setActiveSiloId, findSiloRecord
} from '../util/silos.js';

const HIDDEN_ENTRIES_TOAST_MS = 8000;
let hiddenEntriesToast = null;

/** @param {string|0} message in place of the one before, or none */
function tellAboutHidden(message) {
    hiddenEntriesToast?.remove();
    hiddenEntriesToast = message ? createToast({ message, duration: HIDDEN_ENTRIES_TOAST_MS }) : null;
}

/**
 * @param {Array<number|null>} previousPositions from `entryPositions`
 * @param {string} way
 * @returns {number} how many entries are hidden now that weren't
 */
function tellHowToShowAgain(previousPositions, way) {
    const positions = entryPositions(chartState);
    const count = previousPositions.filter((x, i) => x !== null && positions[i] === null).length;
    const [entries, them] = count === 1 ? ['1 entry is', 'it'] : [`${count} entries are`, 'them'];
    tellAboutHidden(count && `${entries} now hidden. ${way} to see ${them}.`);
    return count;
}

/**
 * @param {number} widthUnits
 * @returns {number}
 */
function setAllocation(widthUnits) {
    const previousLength = currentSiloLength();
    const previousPositions = entryPositions(chartState);
    if (!setSiloWidthUnits(chartState, widthUnits)) {
        renderSiloControls();   // reject silently, but re-sync the dropdown
        return 0;
    }

    ensureSiloOrigins(chartState);

    const active = getActiveSiloId(chartState);

    eventBus.emit(EVENTS.SILO_ALLOCATION_CHANGED, { siloWidthUnits: widthUnits, siloId: active });
    eventBus.emit(EVENTS.SILO_ACTIVE_CHANGED, { siloId: active });
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);

    return tellHowToShowAgain(previousPositions, getLegalSiloWidths(chartState.chartType).includes(previousLength)
        ? `Set Silo Length back to ${siloLengthLabel(previousLength)}`
        : 'Undo');
}

/**
 * @param {number} siloId
 * @param {string} value
 */
function renameSilo(siloId, value) {
    const record = findSiloRecord(chartState, siloId);
    if (!record) return;
    const name = value.trim();
    record.label = name || null;
    eventBus.emit(EVENTS.SILO_LABEL_CHANGED, { siloId, label: record.label });
}

/** @param {boolean} distribution */
function setSiloMode(distribution) {
    const mode = distribution ? SILO_MODE_DISTRIBUTION : SILO_MODE_TIME_SLICE;
    if (chartState.siloMode === mode) return;

    chartState.siloMode = mode;

    eventBus.emit(EVENTS.SILO_MODE_CHANGED, { siloMode: mode });

    // Expensive, and deferred to the next task so the paint above lands first.
    setTimeout(() => eventBus.emit(EVENTS.DATA_CHART_REFRESH), 0);
}

/**
 * @param {number} widthUnits
 * @param {string} chartType
 * @param {boolean} distribution
 * @returns {string}
 */
function siloLength(widthUnits, chartType, distribution) {
    const { unit } = chartGeometry(chartType);

    if (distribution) {
        const counts = widthUnits * unit - 1;
        return `${counts} ${counts === 1 ? 'count' : 'counts'}`;
    }

    const period = SILO_PERIOD_LABELS[chartType];
    if (period) {
        const n = widthUnits / period.units;
        return `${n} ${n === 1 ? period.singular : period.plural}`;
    }

    // No named period (the hidden experimental types), so count x-axis units.
    const n = widthUnits * unit;
    const noun = (WINDOW_UNITS[chartType]?.name || 'Unit').toLowerCase();
    return `${n} ${n === 1 ? noun : noun + 's'}`;
}

/** @returns {number} */
function currentSiloLength() {
    return getSiloCount(chartState) > 1 ? getSiloWidthUnits(chartState) : SILO_UNDIVIDED;
}

/**
 * @param {number} widthUnits
 * @returns {string}
 */
function siloLengthLabel(widthUnits) {
    return widthUnits === SILO_UNDIVIDED ? 'No silos' : siloLength(widthUnits, chartState.chartType, isDistributionMode(chartState));
}

function renderSiloControls() {
    const distribution = isDistributionMode(chartState);

    // --- Settings tab: the allocation dropdown ---
    const select = document.getElementById('silo-length-select');
    if (select) {
        const currentWidth = currentSiloLength();
        const legalWidths = getLegalSiloWidths(chartState.chartType);
        const ladder = legalWidths.includes(currentWidth)
            ? legalWidths
            : [...legalWidths, currentWidth].sort((a, b) => a - b);

        const wanted = ladder.map(w => `${w}:${siloLengthLabel(w)}`).join(',');
        if (select.dataset.ladder !== wanted) {
            select.innerHTML = '';
            for (const w of ladder) {
                const option = document.createElement('option');
                option.value = String(w);
                option.textContent = siloLengthLabel(w);
                select.appendChild(option);
            }
            select.dataset.ladder = wanted;
        }
        select.value = String(currentWidth);
    }

    // --- The distribution mode, in its two places ---
    const modeToggle = document.getElementById('silo-mode-toggle');
    if (modeToggle) modeToggle.checked = distribution;

    const modeBtn = document.getElementById('toggle-distribution');
    if (modeBtn) {
        // Same on/off vocabulary as the rest of the toolbar: lit when the thing
        // it names is on, muted when it is off.
        modeBtn.classList.toggle('line-hidden', !distribution);
        modeBtn.title = distribution ? 'Show data as a run' : 'Show data as a distribution';
    }

    const row = document.getElementById('active-silo-row');
    const siloSelect = document.getElementById('active-silo-select');
    if (row && siloSelect) {
        const total = getSiloCount(chartState);
        row.style.display = total > 1 ? '' : 'none';
        if (total > 1) {
            const names = [];
            for (let id = 0; id < total; id++) names.push(siloDisplayName(chartState, id));
            const wanted = names.join('\u0000');
            if (siloSelect.dataset.names !== wanted) {
                siloSelect.innerHTML = '';
                names.forEach((name, id) => {
                    const option = document.createElement('option');
                    option.value = String(id);
                    option.textContent = name.replace(/\s+/g, ' ').trim();
                    siloSelect.appendChild(option);
                });
                siloSelect.dataset.names = wanted;
            }
            siloSelect.value = String(getActiveSiloId(chartState));
        }
    }
}

const REMINDER_MS = 2000;
const REMINDER_IDLE_MS = 60000;

let lastEntryActionAt = 0;
let reminderTimer = null;

/** @param {boolean} force */
function flashActiveSilo(force) {
    const now = Date.now();
    const due = force || (now - lastEntryActionAt) > REMINDER_IDLE_MS;
    lastEntryActionAt = now;

    if (!due || getSiloCount(chartState) <= 1) return;

    const select = document.getElementById('active-silo-select');
    if (!select) return;

    clearTimeout(reminderTimer);
    select.classList.add('silo-reminder');
    reminderTimer = setTimeout(() => select.classList.remove('silo-reminder'), REMINDER_MS);
}

/**
 * @param {string} message
 * @param {(siloId: number) => string} [detailFor]
 * @returns {Promise<number|null>}
 */
function chooseSilo(message, detailFor) {
    const total = getSiloCount(chartState);

    // An undivided chart has nothing to choose between. Callers can therefore
    // ask unconditionally and get pre-silo behaviour for free.
    if (total <= 1) return Promise.resolve(0);

    // ui/siloLabels.js owns the captions and subscribes to this.
    const highlight = (siloId) => eventBus.emit(EVENTS.SILO_LABEL_HIGHLIGHT, { siloId });

    return new Promise((resolve) => {
        let settled = false;
        const settle = (siloId) => {
            if (settled) return;
            settled = true;
            highlight(null);
            resolve(siloId);
        };

        const ids = [];
        for (let id = 0; id < total; id++) ids.push(id);

        const toast = createToast({
            message,
            layout: 'vertical-buttons',
            // No `duration`: a question does not time out.
            buttons: ids.map(id => {
                const name = siloDisplayName(chartState, id).replace(/\s+/g, ' ').trim();
                const detail = detailFor ? detailFor(id) : '';
                return { label: detail ? `${name} — ${detail}` : name };
            })
        });

        const inheritedRemove = toast.remove.bind(toast);
        toast.remove = () => {
            inheritedRemove();
            setTimeout(() => settle(null), 0);
        };

        const container = toast.lastElementChild;
        const btns = container ? Array.from(container.querySelectorAll('button')) : [];

        if (btns.length === ids.length) {
            btns.forEach((btn, i) => {
                btn.addEventListener('click', () => settle(ids[i]));
                btn.addEventListener('mouseenter', () => highlight(ids[i]));
                btn.addEventListener('mouseleave', () => highlight(null));
            });

            // Twenty silos is a reachable allocation, and twenty buttons is
            // taller than the viewport.
            container.style.maxHeight = '40vh';
            container.style.overflowY = 'auto';
        } else {
            // The toaster's structure is not what this expects. Abandon rather
            // than guess which button means which silo.
            toast.remove();
        }
    });
}

/**
 * @param {number} siloId
 * @param {{ pickedInDropdown?: boolean }} [options]
 */
function adoptSilo(siloId, { pickedInDropdown = false } = {}) {
    if (setActiveSiloId(chartState, siloId)) {
        eventBus.emit(EVENTS.SILO_ACTIVE_CHANGED, { siloId, pickedInDropdown });
    }
    eventBus.emit(EVENTS.SILO_ADOPTED, { siloId });
}

let wired = false;

export function init() {
    if (!wired) {
        wired = true;
        wireSiloControls();
    }
    renderSiloControls();
}

function wireSiloControls() {
    // The option's value is the silo LENGTH in units, the same quantity its
    // label spells out in weeks, months, years or counts.
    document.getElementById('silo-length-select')?.addEventListener('change', (e) => {
        setAllocation(parseInt(e.target.value, 10));
        e.target.blur();
    });

    document.getElementById('silo-mode-toggle')?.addEventListener('change', (e) => {
        setSiloMode(e.target.checked);
    });

    document.getElementById('active-silo-select')?.addEventListener('change', (e) => {
        adoptSilo(parseInt(e.target.value, 10), { pickedInDropdown: true });
        e.target.blur();
    });

    const modeBtn = document.getElementById('toggle-distribution');
    if (modeBtn) {
        modeBtn.innerHTML = icons.chartBar(20);
        modeBtn.addEventListener('click', () => setSiloMode(!isDistributionMode(chartState)));
    }

    eventBus.subscribe(EVENTS.SILO_ALLOCATION_CHANGED, renderSiloControls);
    eventBus.subscribe(EVENTS.SILO_ACTIVE_CHANGED, renderSiloControls);
    eventBus.subscribe(EVENTS.SILO_MODE_CHANGED, renderSiloControls);
    // The dropdown names the active silo, so a rename from the chart's own label
    // editor has to reach it.
    eventBus.subscribe(EVENTS.SILO_LABEL_CHANGED, renderSiloControls);
    eventBus.subscribe(EVENTS.UNDO_PERFORMED, () => hiddenEntriesToast?.remove());

    eventBus.subscribe(EVENTS.DATA_ENTRY_SUBMITTED, () => flashActiveSilo(false));
    eventBus.subscribe(EVENTS.COUNTER_ENTRY_DATE_CHANGED, () => flashActiveSilo(false));
    eventBus.subscribe(EVENTS.SILO_ACTIVE_CHANGED, ({ pickedInDropdown }) => {
        if (pickedInDropdown) lastEntryActionAt = Date.now();
        else flashActiveSilo(true);
    }, true);
    // A loaded chart brings its own allocation; a type switch can change which
    // counts are legal at all.
    eventBus.subscribe(EVENTS.STORAGE_CHART_LOADED, renderSiloControls);
    eventBus.subscribe(EVENTS.CHART_TYPE_CHANGED, renderSiloControls);
    // Entering data into a silo is what gives it an origin, so the readout's
    // "no start date yet" note has to clear once that happens.
    eventBus.subscribe(EVENTS.CHART_RENDERED, (payload) => {
        if (isDataRender(payload)) renderSiloControls();
    }, true);
}

export { tellAboutHidden, tellHowToShowAgain, renderSiloControls, renameSilo, chooseSilo, adoptSilo, setAllocation, setSiloMode, siloLength };
