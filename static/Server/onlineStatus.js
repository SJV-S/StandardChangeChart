// Online/Offline status indicator
// Pings /api/health to detect server reachability

import { TIMING_MS, APP_VERSION } from '../SCC/config.js';
import { eventBus, EVENTS } from '../SCC/eventBus.js';
import { api } from './client-api.js';
import { isSyncEnabled, SERVER_USE } from './init.js';
import { connectedUserIds, isAnySocketLive } from './identitySocket.js';

let _serverReachable = true;    // optimistic until first ping

const HEALTH_URL = '/api/health';
const _jsVersion = APP_VERSION;

export function isOnline() {
    return isSyncEnabled() && _serverReachable;
}

/** @returns {{ text: string, reachable: boolean }} */
export function getStatusText() {
    const prefix = _jsVersion ? `v${_jsVersion} · ` : '';
    if (!isSyncEnabled()) return { text: `${prefix}not using our server`, reachable: true };
    return {
        text: `${prefix}${_serverReachable ? 'using our server' : 'offline'}`,
        reachable: _serverReachable,
    };
}

let pinging = null;

/** @returns {Promise<void>} once it is known whether the server can be reached */
export function checkServer() {
    if (!isSyncEnabled()) return Promise.resolve();
    pinging ??= pingServer().finally(() => { pinging = null; });
    return pinging;
}

async function pingServer() {
    if (!navigator.onLine) {
        setReachable(false);
        return;
    }

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), TIMING_MS.HEALTH_PING_TIMEOUT);

        const response = await api(HEALTH_URL, {
            cache: 'no-store',
            signal: controller.signal,
        });

        clearTimeout(timeoutId);
        setReachable(response.ok);
    } catch {
        setReachable(false);
    }
}

function setReachable(reachable) {
    const changed = _serverReachable !== reachable;
    _serverReachable = reachable;
    if (changed) {
        console.log(`[Status] ${reachable ? 'Server reachable' : 'Server unreachable'}`);
        if (reachable) {
            eventBus.emit(EVENTS.SYNC_SERVER_RECONNECTED);
        }
    }
}

function needsPing() {
    if (!isSyncEnabled()) return false;
    if (!_serverReachable) return true;
    if (isAnySocketLive()) return false;
    // A socket that dropped in a hidden tab may leave changes unsent, so that tab has to notice the server's return.
    return document.visibilityState === 'visible' || connectedUserIds().length > 0;
}

checkServer();
setInterval(() => { if (needsPing()) checkServer(); }, TIMING_MS.HEALTH_PING_INTERVAL);

eventBus.subscribe(EVENTS.SYNC_READY, checkServer);
eventBus.subscribe(EVENTS.USER_PREFERENCE_CHANGED, ({ key }) => {
    if (key !== SERVER_USE || !isSyncEnabled()) return;
    // Finding the server then counts as a reconnection, on which pages bring everything up to date.
    _serverReachable = false;
    checkServer();
}, true);

window.addEventListener('offline', () => {
    console.log('[Status] Browser reports offline');
    setReachable(false);
});

window.addEventListener('online', () => {
    console.log('[Status] Browser reports online — verifying');
    checkServer();
});

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
        checkServer();
    }
});
