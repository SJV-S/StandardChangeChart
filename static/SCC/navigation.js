// navigation.js
// Handles tab switching, menu events, and keyboard navigation

import { chartState } from './chartState.js';
import { updateDateDisplay, formatDateInputValue } from './util/dates.js';
import { resolveActiveSilo, isDistributionMode } from './util/silos.js';
import { removeAllToasts } from './ui/toaster.js';
import { eventBus, EVENTS } from './eventBus.js';
import { RANGE_DIRECTION } from './config.js';
import { canUndo, canRedo, performUndo, performRedo } from './storage/undoStack.js';
import { isEmbedMode } from './embed/embedState.js';
import { getActiveIdentity } from '../Server/init.js';
import { mayEditOpenChart } from './util/chartAccess.js';
import { takesTypedText } from './util/dom.js';
import { homeUrl } from './util/pages.js';
import { flushPendingSave } from './storage/chartStorage.js';
import { mayChat } from './ui/chatPane.js';

function showCounter() {
    removeAllToasts();

    const otherDateInput = document.getElementById('other-date');
    const activeOrigin = resolveActiveSilo(chartState)?.startDate;
    if (otherDateInput && activeOrigin) {
        otherDateInput.value = formatDateInputValue(activeOrigin);
        updateDateDisplay(activeOrigin);
    }

    eventBus.emit(EVENTS.COUNTER_SHOW);
}

function hideCounter() {
    eventBus.emit(EVENTS.COUNTER_HIDE);
}

/** @param {string} tabName */
function switchTab(tabName) {
    if (!isTabAvailable(tabName)) return;

    document.querySelectorAll('.chart-menu-tab-pane').forEach(content => {
        content.classList.remove('active');
    });

    document.querySelectorAll('.chart-menu-tabs .chart-menu-tab-btn').forEach(button => {
        button.classList.remove('active');
        button.removeAttribute('aria-current');
    });

    const activeContent = document.getElementById(tabName + '-content');
    if (activeContent) {
        activeContent.classList.add('active');
    }

    const activeButton = document.querySelector(`[data-tab="${tabName}"]`);
    if (activeButton) {
        activeButton.classList.add('active');
        activeButton.setAttribute('aria-current', 'page');
    }

    eventBus.emit(EVENTS.NAV_TAB_SWITCH, { tab: tabName });
}

const TABS_WITHOUT_DISTRIBUTION = new Set(['trend', 'events', 'goals']);

/**
 * @param {string} tabName
 * @returns {boolean}
 */
function isTabAvailable(tabName) {
    if (!mayEditOpenChart()) return tabName === 'share';
    if (tabName === 'chat') return mayChat();
    return !TABS_WITHOUT_DISTRIBUTION.has(tabName) || !isDistributionMode(chartState);
}

function syncTabAvailability() {
    const mayEdit = mayEditOpenChart();
    document.body.classList.toggle('view-only', !mayEdit);
    const buttons = [...document.querySelectorAll('.chart-menu-tabs [data-tab]')];
    for (const button of buttons) {
        // An embedding page decides itself which of the other tabs to show.
        if (isEmbedMode() && button.dataset.tab !== 'chat' && !TABS_WITHOUT_DISTRIBUTION.has(button.dataset.tab)) continue;
        button.style.display = isTabAvailable(button.dataset.tab) ? '' : 'none';
    }
    if (buttons.some(button => button.classList.contains('active') && !isTabAvailable(button.dataset.tab))) switchTab(mayEdit ? 'data' : 'share');

    document.querySelectorAll('.chart-menu-tabs .chart-menu-group').forEach(group => {
        const hasAvailableTab = [...group.querySelectorAll('[data-tab]')]
            .some(button => isTabAvailable(button.dataset.tab));
        group.style.display = hasAvailableTab ? '' : 'none';
        // With a single tab left, its group needs no name.
        group.querySelector('.chart-menu-group-label').style.display = mayEdit ? '' : 'none';
    });

    const editEntriesButton = document.querySelector('.data-subtabs [data-subtab="previous"]');
    if (editEntriesButton) {
        const editEntriesAvailable = !isDistributionMode(chartState);
        editEntriesButton.style.display = editEntriesAvailable ? '' : 'none';
        if (!editEntriesAvailable && editEntriesButton.classList.contains('active')) switchDataSubtab('new');
    }
}

/** @param {string} subtab */
function switchDataSubtab(subtab) {
    document.querySelectorAll('.data-subtabs .chart-menu-tab-btn').forEach(btn => {
        btn.classList.remove('active');
    });

    document.querySelectorAll('.data-subpane').forEach(pane => {
        pane.classList.remove('active');
    });

    const activeBtn = document.querySelector(`[data-subtab="${subtab}"]`);
    if (activeBtn) {
        activeBtn.classList.add('active');
    }

    const activePane = document.getElementById(`${subtab}-subpane`);
    if (activePane) {
        activePane.classList.add('active');
    }

    eventBus.emit(EVENTS.NAV_DATA_SUBTAB_SWITCH, { subtab });
}

function phaseTextTop() {
    hideCounter();
    eventBus.emit(EVENTS.MODE_PHASE_ACTIVATE, { direction: 'top' });
}

function phaseTextBottom() {
    hideCounter();
    eventBus.emit(EVENTS.MODE_PHASE_ACTIVATE, { direction: 'bottom' });
}

function aimDiagonal() {
    hideCounter();
    eventBus.emit(EVENTS.MODE_AIM_ACTIVATE, { direction: 'diagonal' });
}

function aimHorizontal() {
    hideCounter();
    eventBus.emit(EVENTS.MODE_AIM_ACTIVATE, { direction: 'horizontal' });
}

function aimRange() {
    hideCounter();
    eventBus.emit(EVENTS.MODE_AIM_ACTIVATE, { direction: RANGE_DIRECTION });
}

function phaseRange() {
    hideCounter();
    eventBus.emit(EVENTS.MODE_PHASE_ACTIVATE, { direction: RANGE_DIRECTION });
}

function initUndoRedo() {
    const container = document.getElementById('undo-redo-container');
    const undoBtn = document.getElementById('undo-btn');
    const redoBtn = document.getElementById('redo-btn');
    if (!container || !undoBtn || !redoBtn) return;

    function refreshButtons() {
        container.style.display = mayEditOpenChart() ? '' : 'none';
        undoBtn.disabled = !canUndo(chartState);
        redoBtn.disabled = !canRedo(chartState);
    }

    undoBtn.addEventListener('click', () => performUndo(chartState, getActiveIdentity()));
    redoBtn.addEventListener('click', () => performRedo(chartState, getActiveIdentity()));

    eventBus.subscribe(EVENTS.UNDO_STACK_CHANGED, refreshButtons);
    eventBus.subscribe(EVENTS.STORAGE_CHART_LOADED, refreshButtons);

    document.addEventListener('keydown', (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey || takesTypedText(e.target)) return;

        if (e.key === 'z' || e.key === 'Z') {
            e.preventDefault();
            performUndo(chartState, getActiveIdentity());
        } else if (e.key === 'y' || e.key === 'Y') {
            e.preventDefault();
            performRedo(chartState, getActiveIdentity());
        }
    });

    refreshButtons();
}

function initKeyboardNavigation() {
    document.addEventListener('keydown', function(e) {
        if (!e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || takesTypedText(e.target)) return;

        // Shift+F to toggle fullscreen
        if (e.key === 'F') {
            e.preventDefault();
            eventBus.emit(EVENTS.FULLSCREEN_TOGGLE);
        }

        if (e.key === 'H') {
            if (isEmbedMode()) return;
            e.preventDefault();
            goHome();
        }

        // Shift+[letter] — open side panel to a specific tab
        const TAB_SHORTCUTS = { D: 'data', E: 'events', T: 'trend', G: 'goals', S: 'series', C: 'chart', R: 'share' };
        const tabKey = TAB_SHORTCUTS[e.key];
        if (tabKey) {
            e.preventDefault();
            showCounter();
            switchTab(tabKey);
        }
    });
}

async function goHome() {
    await flushPendingSave();
    window.location.href = homeUrl();
}

function init() {
    document.getElementById('home-link')?.addEventListener('click', (e) => {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        goHome();
    });

    eventBus.subscribe(EVENTS.DATA_ENTRY_SUBMITTED, () => {
        hideCounter();
    });

    eventBus.subscribe(EVENTS.NAV_TAB_REQUESTED, ({ tab }) => {
        showCounter();
        switchTab(tab);
    }, true);

    eventBus.subscribe(EVENTS.UI_ENTRY_EDIT_REQUESTED, () => {
        showCounter();
        switchTab('data');
        switchDataSubtab('previous');
    }, true);

    eventBus.subscribe(EVENTS.SILO_MODE_CHANGED, syncTabAvailability);
    eventBus.subscribe(EVENTS.STORAGE_CHART_LOADED, syncTabAvailability);

    syncTabAvailability();
}

export {
    hideCounter,
    switchTab,
    isTabAvailable,
    switchDataSubtab,
    phaseTextTop,
    phaseTextBottom,
    aimDiagonal,
    aimHorizontal,
    aimRange,
    phaseRange,
    initKeyboardNavigation,
    initUndoRedo,
    init
};
