import { flush, isInitialized, refreshAll as refreshGroups } from './groupSync.js';
import { recordsOf } from './groupStore.js';
import { switchCharts } from './protocol7.js';
import { connectedUserIds, connectIdentity, disconnectIdentity } from './identitySocket.js';
import { isSyncEnabled, SERVER_USE } from './init.js';
import { isFromProtocol7 } from '../SCC/storage/pieces.js';
import { eventBus, EVENTS } from '../SCC/eventBus.js';

export { flush, identityFor, identityHolding, isInitialized, PRIVATE_PUSH_DELAY_MS, refreshChart, renameIdentity, scheduleFlush } from './groupSync.js';

// Socket news is gathered for this long, so that a busy team costs one request and not one per entry.
const GATHER_NEWS_MS = 2000;

/** @param {object} chart @param {object} identity @returns {boolean} */
export function isChartOwner(chart, identity) {
    // Charts nobody shares always belong to the local user; publicKey tells owner and members apart.
    if (!chart.shared || !chart.publicKey) return true;
    return identity != null && chart.publicKey === identity.publicKey;
}

/** @param {object} chart @param {object} identity @returns {boolean} */
export function mayEditChart(chart, identity) {
    return isChartOwner(chart, identity) || (chart.acceptingEdits && !isFromProtocol7(chart));
}

const refreshing = new Map();

/**
 * Bring everything this identity has up to date with the server.
 * @param {object} identity
 * @returns {Promise<void>}
 */
export function refreshAll(identity) {
    if (!isInitialized(identity) || !isSyncEnabled()) return Promise.resolve();
    if (!refreshing.has(identity.userId)) {
        refreshing.set(identity.userId, refreshGroups(identity, () => switchCharts(identity)).finally(() => refreshing.delete(identity.userId)));
    }
    return refreshing.get(identity.userId);
}

/**
 * Fetch what changes in an identity's groups, as the server announces it.
 * @param {object} identity
 * @param {(reconnected: boolean) => void} onConnect
 */
export function followGroups(identity, onConnect) {
    const news = new Map();
    let hasContactRequests = false;
    let timer = null;
    const takeSoon = () => {
        timer ??= setTimeout(() => {
            timer = null;
            const [gathered, asked] = [[...news.values()], hasContactRequests];
            news.clear();
            hasContactRequests = false;
            takeNews(gathered, asked, identity).catch(err => console.warn('[Sync] Refresh failed:', err));
        }, GATHER_NEWS_MS);
    };
    connectIdentity(identity, (groups) => {
        for (const group of groups) news.set(group.group, group);
        takeSoon();
    }, onConnect, () => {
        hasContactRequests = true;
        takeSoon();
    });
}

let watched = null;

/**
 * Follow the groups of the identity this page shows, and no other's.
 * @param {object} identity
 */
export function startSyncWatch(identity) {
    if (!isSyncEnabled() || watched?.userId === identity.userId) return;
    stopSyncWatch();
    watched = identity;
    followGroups(identity, (reconnected) => {
        if (reconnected) refreshAll(identity).catch(err => console.warn('[Sync] Refresh failed:', err));
    });
}

/** Fetch only when something other than this browser's own last push changed. */
async function takeNews(news, hasContactRequests, identity) {
    await flush(identity).catch(err => console.warn('[Sync] Flush failed:', err));
    const held = new Map((await recordsOf(identity)).filter(r => !r.ended).map(r => [r.group, r]));
    const behind = news.filter(({ group, last, answers }) => !(last <= held.get(group)?.position && answers === held.get(group).answers));
    if (behind.length || hasContactRequests) await refreshAll(identity);
}

export function stopSyncWatch() {
    if (watched) disconnectIdentity(watched);
    watched = null;
}

eventBus.subscribe(EVENTS.ACTIVE_IDENTITY_CHANGED, stopSyncWatch);
eventBus.subscribe(EVENTS.USER_PREFERENCE_CHANGED, ({ key }) => {
    if (key !== SERVER_USE || isSyncEnabled()) return;
    stopSyncWatch();
    for (const userId of connectedUserIds()) disconnectIdentity({ userId });
}, true);
