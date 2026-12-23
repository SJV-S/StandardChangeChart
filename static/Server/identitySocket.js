import { serverOrigin } from '../SCC/util/pages.js';
import { signText } from './crypto.js';
import { isSyncEnabled, migrateOnServer } from './init.js';

/** @type {Map<string, object>} */
const connections = new Map();
const MIGRATION_RETRY_MS = 30000;

async function buildJoinPayload(identity) {
    const timestamp = Math.floor(Date.now() / 1000);
    const message = `join-identity:${identity.userId}:${timestamp}`;
    const signature = await signText(identity, message);
    return { user_id: identity.userId, signature, timestamp };
}

/**
 * @param {object} identity
 * @param {(groups: {group: string, gv: number, last: number, answers: number}[]) => void} callback
 * @param {(reconnected: boolean) => void} [onConnect]
 * @param {() => void} [onContactRequests]
 */
export function connectIdentity(identity, callback, onConnect, onContactRequests) {
    disconnectIdentity(identity);
    if (!isSyncEnabled()) return;

    const socket = io(serverOrigin(), {
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 30000,
        // One connection per identity, so the server never sees two identities on one connection.
        forceNew: true,
    });
    connections.set(identity.userId, socket);

    let connectedBefore = false;
    socket.on('connect', async () => {
        try {
            await migrateOnServer(identity);
        } catch (err) {
            console.warn('[WS] Identity not migrated yet, retrying shortly:', err.message);
            setTimeout(() => socket.connected && socket.disconnect().connect(), MIGRATION_RETRY_MS);
            return;
        }
        console.log('[WS] Connected, joining identity room');
        socket.emit('join_identity', await buildJoinPayload(identity));
        onConnect?.(connectedBefore);
        connectedBefore = true;
    });

    socket.on('groups_updated', ({ groups }) => callback(groups));
    socket.on('contact_requests_updated', () => onContactRequests?.());

    socket.on('disconnect', (reason) => {
        console.log('[WS] Identity socket disconnected:', reason);
    });

    socket.on('connect_error', (err) => {
        console.warn('[WS] Identity connection error:', err.message);
    });

    if (connections.size === 1) globalThis.document?.addEventListener('visibilitychange', onVisibilityChange);
}

function onVisibilityChange() {
    if (document.visibilityState !== 'visible') return;
    for (const socket of connections.values()) {
        if (socket.connected) continue;
        console.log('[WS] Tab visible, identity socket disconnected — reconnecting');
        socket.connect();
    }
}

/** @param {{userId: string}} identity */
export function disconnectIdentity(identity) {
    const socket = connections.get(identity.userId);
    if (!socket) return;
    socket.emit('leave_identity', { user_id: identity.userId });
    socket.disconnect();
    connections.delete(identity.userId);
    if (connections.size === 0) globalThis.document?.removeEventListener('visibilitychange', onVisibilityChange);
}

/**
 * @param {{userId: string}} identity
 * @returns {boolean}
 */
export function hasIdentitySocket(identity) {
    return connections.has(identity.userId);
}

/** @returns {string[]} */
export function connectedUserIds() {
    return [...connections.keys()];
}

/** @returns {boolean} */
export function isAnySocketLive() {
    return [...connections.values()].some(socket => socket.connected);
}
