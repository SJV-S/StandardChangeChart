
import { initializeChart, setupEventListeners, syncMenuControlsFromState } from './main.js';
import { offerToShowHiddenEntries } from './series/dataEntry.js';
import { initStorage, loadChart, flushPendingSave, followStored, copyChart, getChartRecord, MissingChartError } from './storage/chartStorage.js';
import { refreshUncoveredVisuals } from './storage/undoStack.js';
import { identityFor, mayEditChart, refreshAll, refreshChart, startSyncWatch } from '../Server/syncClient.js';
import { initServerSync, isSyncEnabled, getActiveIdentity, getUserPreferences, setUserPreference } from '../Server/init.js';
import { switchTab, isTabAvailable } from './navigation.js';
import { showNotices } from './ui/sharingInbox.js';
import { eventBus, EVENTS } from './eventBus.js';
import { chartState } from './chartState.js';
import { applyAdvancedVisibility } from './ui/advancedVisibility.js';
import { restoreAdvancedToggles } from './ui/advancedToggles.js';
import { homeUrl, currentChartId } from './util/pages.js';
import { createToast } from './ui/toaster.js';
import { NewerSchemaError } from './import/jsonBackwardsCompatibility.js';

const chartId = currentChartId();
const OLD_LINK = 'This link is from an older version of the app. Ask the owner for a new one.';
const NOT_HERE = 'This chart isn\'t on this device.';

/** Show the chart as it is in `chartState` now, everywhere on the page. */
function redraw() {
    syncMenuControlsFromState();
    refreshUncoveredVisuals();
    eventBus.emit(EVENTS.DATA_CHART_REFRESH);
}

/** @param {{operation: string, error: Error, repeated?: boolean}} failure */
function onStorageError({ operation, error, repeated }) {
    if (operation !== 'save' || repeated) return;
    createToast(error instanceof NewerSchemaError ? {
        message: 'The app was updated in another tab, so changes on this page can\'t be saved any more.',
        buttons: [{ label: 'Update this page', type: 'primary', onClick: () => window.location.reload() }],
    } : {
        message: error instanceof MissingChartError
            ? 'This chart was removed from this device, so changes on this page can\'t be saved. Export the chart to keep them.'
            : 'Changes can\'t be saved on this device now. Export the chart to keep them.',
        type: 'error',
    });
}

/**
 * @param {{chartId: string, replaced?: boolean}} update `replaced` when the stored chart is no longer the one the page has
 */
async function onChartUpdated({ chartId: updatedId, replaced }) {
    if (updatedId !== chartId) return;
    if (await followStored(chartId, replaced)) redraw();
}

async function init() {
    if (!chartId) {
        window.location.replace(homeUrl());
        return;
    }
    const isStorageOpen = await initStorage();
    await initServerSync();
    let identity = await identityFor(chartId, getActiveIdentity());
    applyAdvancedVisibility();

    if (!await loadChart(chartId)) {
        if (window.location.hash.length > 1) sessionStorage.setItem('scc-share-error', OLD_LINK);
        else if (isStorageOpen && !await getChartRecord(chartId)) sessionStorage.setItem('scc-share-error', NOT_HERE);
        window.location.href = homeUrl();
        return;
    }

    setupEventListeners();
    let isDrawn = false;
    eventBus.subscribe(EVENTS.CHART_RENDERED, () => {
        if (isDrawn) return;
        isDrawn = true;
        if (mayEditChart(chartState, identity)) offerToShowHiddenEntries();
    });
    initializeChart();
    restoreAdvancedToggles();
    const { lastMenuTab } = getUserPreferences();
    switchTab([lastMenuTab, 'data', 'share'].find(isTabAvailable));
    const menu = document.getElementById('counter-overlay');
    menu.classList.remove('menu-loading');
    requestAnimationFrame(() => menu.classList.add('visible'));
    eventBus.subscribe(EVENTS.NAV_TAB_SWITCH, ({ tab }) => {
        if (mayEditChart(chartState, identity)) setUserPreference('lastMenuTab', tab);
    }, true);

    eventBus.subscribe(EVENTS.STORAGE_ERROR, onStorageError, true);

    let updating = Promise.resolve();
    eventBus.subscribe(EVENTS.SYNC_CHART_UPDATED, (update) => {
        updating = updating.then(() => onChartUpdated(update)).then(() => {
            if (update.chartId === chartId && mayEditChart(chartState, identity)) offerToShowHiddenEntries();
        }).catch(err => console.error('[Sync] Could not show what arrived:', err));
    }, true);

    eventBus.subscribe(EVENTS.CHART_FIELDS_REPLACED, () => {
        eventBus.emit(EVENTS.STORAGE_CHART_LOADED, { id: chartState.id, name: chartState.chartName });
        redraw();
    }, true);

    eventBus.subscribe(EVENTS.SYNC_CHART_REMOVED, ({ chartId: removedId }) => {
        // `deleteChart` clears the ID first, so a chart this page removes itself doesn't match.
        if (removedId === chartState.id) window.location.href = homeUrl();
    }, true);

    eventBus.subscribe(EVENTS.IDENTITY_KEYS_MIGRATED, async ({ oldUserId }) => {
        if (identity?.userId !== oldUserId) return;
        await flushPendingSave();
        identity = await identityFor(chartId, getActiveIdentity());
        if (!await loadChart(chartId)) return;
        redraw();
        followServer();
    }, true);

    const tell = () => showNotices(identity, {
        chartId, onChange: async () => {}, keepCopy: kept => copyChart(kept, identity, `${kept.chartName || 'Unnamed'} \u2013 copy`),
    }).catch(err => console.error('[Sync] Could not show a notice:', err));
    eventBus.subscribe(EVENTS.SYNC_GROUPS_CHANGED, (change) => { if (!change?.chartId || change.chartId === chartId) tell(); }, true);

    async function followServer() {
        if (!isSyncEnabled()) return;
        startSyncWatch(identity);
        try {
            await refreshChart(chartId, identity);
            await refreshAll(identity);
        } catch (err) {
            console.warn('[Sync] Refresh failed:', err);
        }
    }
    eventBus.subscribe(EVENTS.SYNC_SERVER_RECONNECTED, followServer);
    tell();
    followServer();
}

init();
