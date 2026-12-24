
import { openDB } from '../lib/idb.js';
import {
    generateNostrPrivateKey, nostrPublicKey, deriveNostrPrivateKey, publicKeyFromPrivate,
    isNostrKey, sha256, signText, signTextP256, verifyText
} from './crypto.js';
import { eventBus, EVENTS } from '../SCC/eventBus.js';
import { openChartsDb, CHARTS, SYNC } from './chartsDb.js';
import { onPhonePage, onWelcomePage, apiUrl } from '../SCC/util/pages.js';
import { PROTOCOL_VERSION } from './client-api.js';

const DB_NAME    = 'SCC_Identity';
const DB_VERSION = 5;
const STORE_IDENTITIES = 'identities';
const STORE_META       = 'meta';

/** The name of an account that the app made by itself. */
export const UNNAMED = 'Unnamed';

/** The preference behind "Use our server". */
export const SERVER_USE = 'syncAllChartsToServer';

const DEFAULT_PREFERENCES = {
    [SERVER_USE]: false,
    backupRemindersEnabled: true,
    backupReminderInterval: 2,
    backupReminderUnit: 'weeks',
    lastBackupTimestamp: 0,
    lastBackupSavedTimestamp: 0,
    lastBackupFailedTimestamp: 0,
    advancedSettingsOn: false,
    advancedTogglesOpen: {},
    lastMenuTab: 'data'
};

let initialized = false;
let userPreferences = null;
let activeIdentity = null;

const SWITCH_LOCK = 'scc-identity-switch';
const identityChannel = globalThis.BroadcastChannel ? new BroadcastChannel('scc-identity') : null;
const preferencesChannel = globalThis.BroadcastChannel ? new BroadcastChannel('scc-preferences') : null;
/** @type {?Promise<Map<string, string>>} */
let legacyKeyMap = null;
/** @type {Map<string, Promise<void>>} */
const serverMigrations = new Map();

export const migrationText = (oldKey, nostrKey) => `scc-identity-migration-v1\n${oldKey}\n${nostrKey}`;

/** @param {{migrations?: object[]}} answer @returns {Promise<Map<string, string>|null>} keys from before Nostr to the keys they became */
export async function migrationLinks(answer) {
    const links = new Map();
    for (const { old_key: oldKey, nostr_key: nostrKey, old_sig: oldSig, nostr_sig: nostrSig } of answer.migrations ?? []) {
        if (!isNostrKey(nostrKey) || typeof oldKey !== 'string' || isNostrKey(oldKey)) return null;
        const text = migrationText(oldKey, nostrKey);
        if (!await verifyText(text, oldSig, oldKey) || !await verifyText(text, nostrSig, nostrKey)) return null;
        links.set(oldKey, nostrKey);
    }
    return links;
}

function _upgradeDb(db) {
    if (!db.objectStoreNames.contains(STORE_IDENTITIES)) {
        db.createObjectStore(STORE_IDENTITIES, { keyPath: 'userId' });
    }
    if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
    }
}

export function openIdentityDb() {
    return openDB(DB_NAME, DB_VERSION, { upgrade: _upgradeDb });
}

async function _generateIdentityKeys() {
    const nostrPrivateKey = generateNostrPrivateKey();
    const publicKey = nostrPublicKey(nostrPrivateKey);
    return { userId: await sha256(publicKey), nostrPrivateKey, nostrPublicKey: publicKey };
}

async function legacyKeysFrom({ signingPrivateKey, signingPublicKey, ecdhPrivateKey }, serverMigrated) {
    return {
        signingPublicKey: signingPrivateKey ? await publicKeyFromPrivate(signingPrivateKey, 'ecdsa') : signingPublicKey,
        ecdhPrivateKey:   ecdhPrivateKey || null,
        ecdhPublicKey:    ecdhPrivateKey ? await publicKeyFromPrivate(ecdhPrivateKey, 'ecdh') : null,
        ...(signingPrivateKey && !serverMigrated ? { signingPrivateKey } : {}),
    };
}

/**
 * @param {object} payload
 * @returns {Promise<{userId: string, nostrPrivateKey: string, nostrPublicKey: string, legacyKeys?: object, serverMigrated?: boolean}>}
 */
export async function identityKeysFromPayload(payload) {
    let nostrPrivateKey = payload.nostrPrivateKey;
    let legacySource = payload.legacyKeys;
    let serverMigrated = payload.serverMigrated === true;
    if (!nostrPrivateKey) {
        if (!payload.signingPrivateKey) throw new Error('This identity has no private key');
        nostrPrivateKey = await deriveNostrPrivateKey(payload.signingPrivateKey);
        legacySource = payload;
        serverMigrated = false;
    }
    const publicKey = nostrPublicKey(nostrPrivateKey);
    const keys = { userId: await sha256(publicKey), nostrPrivateKey, nostrPublicKey: publicKey };
    if (!legacySource) return keys;
    serverMigrated ||= !legacySource.signingPrivateKey;
    return { ...keys, legacyKeys: await legacyKeysFrom(legacySource, serverMigrated), serverMigrated };
}

/**
 * @param {object} rec
 * @returns {{nostrPrivateKey: string, legacyKeys: ?object, serverMigrated: boolean}}
 */
export function exportableKeys(rec) {
    return { nostrPrivateKey: rec.nostrPrivateKey, legacyKeys: rec.legacyKeys ?? null, serverMigrated: rec.serverMigrated ?? true };
}

/**
 * @param {object} keys
 * @param {string} displayName
 * @param {string} useCase
 * @param {{primary: boolean, active: boolean, shared?: boolean, createdAt?: number}} flags
 * @returns {object}
 */
export function identityRecord(keys, displayName, useCase, { primary, active, shared = false, createdAt }) {
    return {
        ...keys,
        displayName: displayName || UNNAMED,
        useCase:     useCase     || 'Both',
        createdAt:   createdAt   || Math.floor(Date.now() / 1000),
        primary,
        active,
        shared,
    };
}

function publicView(rec) {
    const { nostrPrivateKey, legacyKeys, ...safe } = rec;
    return { ...safe, avatarKey: rec.nostrPublicKey };
}

/**
 * @param {object} chart
 * @param {Map<string, string>} keyMap
 * @returns {boolean}
 */
function replaceKeys(chart, keyMap) {
    let changed = false;
    if (keyMap.has(chart.publicKey)) {
        chart.publicKey = keyMap.get(chart.publicKey);
        changed = true;
    }
    if (Array.isArray(chart.collaborators) && chart.collaborators.some(c => keyMap.has(c.publicKey))) {
        const byKey = new Map();
        for (const c of chart.collaborators) {
            const key = keyMap.get(c.publicKey) ?? c.publicKey;
            byKey.set(key, { ...byKey.get(key), ...c, publicKey: key });
        }
        chart.collaborators = [...byKey.values()];
        changed = true;
    }
    return changed;
}

function localKeyMap() {
    legacyKeyMap ??= openIdentityDb()
        .then(db => db.getAll(STORE_IDENTITIES))
        .then(all => new Map(all.filter(r => r.legacyKeys && r.nostrPublicKey)
            .map(r => [r.legacyKeys.signingPublicKey, r.nostrPublicKey])));
    return legacyKeyMap;
}

// Await this before opening the transaction that writes the chart: awaiting another database inside it commits it.
/**
 * @param {object} chart
 * @returns {Promise<object>}
 */
export async function withCurrentKeys(chart) {
    replaceKeys(chart, await localKeyMap());
    return chart;
}

/**
 * @param {?string} key
 * @returns {Promise<?string>}
 */
export async function currentKeyOf(key) {
    return (await localKeyMap()).get(key) ?? key;
}

async function replaceKeyInCharts(oldKey, newKey) {
    const keyMap = new Map([[oldKey, newKey]]);
    const db = await openChartsDb();
    const tx = db.transaction([CHARTS, SYNC], 'readwrite');
    const charts = tx.objectStore(CHARTS);
    const syncStore = tx.objectStore(SYNC);
    for (const chart of await charts.getAll()) {
        if (replaceKeys(chart, keyMap)) charts.put(chart);
    }
    for (const rec of await syncStore.getAll()) {
        if (rec.owner !== oldKey && rec.identityKey !== oldKey) continue;
        syncStore.put({
            ...rec,
            owner: rec.owner === oldKey ? newKey : rec.owner,
            identityKey: rec.identityKey === oldKey ? newKey : rec.identityKey,
        });
    }
    await tx.done;
}

async function switchUnderLock() {
    const db = await openIdentityDb();
    const switched = [];
    for (const rec of await db.getAll(STORE_IDENTITIES)) {
        let next;
        if (rec.nostrPrivateKey) {
            if (!rec.legacyKeys || rec.chartKeysSwitched) continue;
            next = rec;
        } else if (rec.signingPrivateKey) {
            const { signingPrivateKey, signingPublicKey, ecdhPrivateKey, ecdhPublicKey, ...rest } = rec;
            next = { ...rest, ...await identityKeysFromPayload(rec) };
        } else {
            continue;
        }
        await replaceKeyInCharts(next.legacyKeys.signingPublicKey, next.nostrPublicKey);
        const tx = db.transaction(STORE_IDENTITIES, 'readwrite');
        if (next.userId !== rec.userId) {
            tx.store.delete(rec.userId);
            tx.store.put({ ...next, chartKeysSwitched: true });
        } else {
            tx.store.put({ ...(await tx.store.get(rec.userId) ?? next), chartKeysSwitched: true });
        }
        await tx.done;
        if (next.userId !== rec.userId) {
            switched.push({ oldKey: next.legacyKeys.signingPublicKey, newKey: next.nostrPublicKey, oldUserId: rec.userId, newUserId: next.userId });
        }
    }
    legacyKeyMap = null;
    for (const change of switched) {
        identityChannel?.postMessage(change);
        await onKeysMigrated(change);
    }
}

/**
 * @returns {Promise<void>}
 */
export function switchLegacyIdentities() {
    return navigator.locks ? navigator.locks.request(SWITCH_LOCK, switchUnderLock) : switchUnderLock();
}

async function onKeysMigrated(change) {
    legacyKeyMap = null;
    if (activeIdentity?.userId === change.oldUserId) activeIdentity = await getIdentityKeyMaterial(change.newUserId);
    eventBus.emit(EVENTS.IDENTITY_KEYS_MIGRATED, change);
}

identityChannel?.addEventListener('message', (event) => {
    onKeysMigrated(event.data).catch(err => console.warn('[Identity] Could not follow a key switch:', err));
});

async function postServerMigration(identity) {
    if (!isSyncEnabled()) throw new Error('the server is turned off');
    const oldKey = identity.legacyKeys.signingPublicKey;
    const text = migrationText(oldKey, identity.publicKey);
    const response = await fetch(apiUrl('/api/identity/migrate'), {
        method: 'POST',
        headers: { 'X-TC2-Version': PROTOCOL_VERSION, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            old_key: oldKey,
            nostr_key: identity.publicKey,
            old_sig: await signTextP256(text, identity.legacySigningPrivateKey),
            nostr_sig: await signText(identity, text),
        }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.migrated_to !== identity.publicKey) {
        throw new Error(`Identity migration refused (${response.status}): ${result.error || 'unexpected answer'}`);
    }
    const db = await openIdentityDb();
    const tx = db.transaction(STORE_IDENTITIES, 'readwrite');
    const rec = await tx.store.get(identity.userId);
    if (rec?.legacyKeys) {
        const { signingPrivateKey, ...legacyKeys } = rec.legacyKeys;
        tx.store.put({ ...rec, legacyKeys, serverMigrated: true });
    }
    await tx.done;
    for (const material of new Set([identity, activeIdentity?.userId === identity.userId ? activeIdentity : null])) {
        if (!material) continue;
        material.serverMigrated = true;
        material.legacySigningPrivateKey = null;
    }
}

/**
 * @param {object} identity
 * @returns {Promise<void>}
 */
export function migrateOnServer(identity) {
    if (identity.serverMigrated) return Promise.resolve();
    let pending = serverMigrations.get(identity.userId);
    if (!pending) {
        pending = postServerMigration(identity).finally(() => serverMigrations.delete(identity.userId));
        serverMigrations.set(identity.userId, pending);
    }
    return pending;
}

export async function initServerSync() {
    if (initialized) return;

    await switchLegacyIdentities();
    const db = await openIdentityDb();

    const all = await db.getAll(STORE_IDENTITIES);
    let active = all.find(r => r.active);
    if (!active && all.length > 0) {
        active = all.find(r => r.primary) || all[0];
        if (active) {
            active.active = true;
            await db.put(STORE_IDENTITIES, active);
        }
    }
    const identityExisted = !!active;

    if (!active) {
        if (onWelcomePage() || onPhonePage()) return;
        active = identityRecord(await _generateIdentityKeys(), UNNAMED, 'Both', { primary: true, active: true });

        const chosen = await db.get(STORE_META, 'user_preferences');
        const tx = db.transaction([STORE_IDENTITIES, STORE_META], 'readwrite');
        tx.objectStore(STORE_IDENTITIES).put(active);
        tx.objectStore(STORE_META).put({ ...DEFAULT_PREFERENCES, ...chosen }, 'user_preferences');
        await tx.done;
    }

    // Accounts without stored preferences are from before the server was off by default.
    userPreferences = await db.get(STORE_META, 'user_preferences') || { ...DEFAULT_PREFERENCES, [SERVER_USE]: true };
    await applyBackupReminderDefault(db);

    await setActiveIdentity(active.userId);
    initialized = true;
    console.log('[Server] Sync initialized');
    eventBus.emit(EVENTS.SYNC_READY);

    if (identityExisted && !onWelcomePage()) {
        requestPersistentStorage();
    }
}

async function applyBackupReminderDefault(db) {
    if (userPreferences.backupReminderDefaultApplied) return;
    const update = { backupReminderDefaultApplied: true };
    const untouched = !userPreferences.backupRemindersEnabled
        && (userPreferences.backupReminderInterval ?? 1) === 1
        && (userPreferences.backupReminderUnit ?? 'weeks') === 'weeks';
    if (untouched) {
        update.backupRemindersEnabled = DEFAULT_PREFERENCES.backupRemindersEnabled;
        update.backupReminderInterval = DEFAULT_PREFERENCES.backupReminderInterval;
        update.backupReminderUnit     = DEFAULT_PREFERENCES.backupReminderUnit;
    }
    const enabled = update.backupRemindersEnabled ?? userPreferences.backupRemindersEnabled;
    if (enabled && !userPreferences.lastBackupTimestamp) {
        update.lastBackupTimestamp = Math.floor(Date.now() / 1000);
    }
    userPreferences = { ...userPreferences, ...update };
    await db.put(STORE_META, userPreferences, 'user_preferences');
}

async function requestPersistentStorage() {
    if (!navigator.storage?.persist || !globalThis.document) return;
    try {
        if (await navigator.storage.persisted()) return;
    } catch {
        return;
    }

    const requestOnInteraction = async () => {
        document.removeEventListener('pointerdown', requestOnInteraction, true);
        document.removeEventListener('keydown', requestOnInteraction, true);
        try {
            const granted = await navigator.storage.persist();
            console.log(`[Storage] Persistent storage ${granted ? 'granted' : 'not granted'}`);
        } catch (e) {
            console.warn('[Storage] Persistent storage request failed:', e);
        }
    };
    // Firefox shows a permission prompt; tie it to a user gesture, not page load.
    document.addEventListener('pointerdown', requestOnInteraction, true);
    document.addEventListener('keydown', requestOnInteraction, true);
}

export async function createSubIdentity(displayName, useCase) {
    const db       = await openIdentityDb();
    const keys     = await _generateIdentityKeys();
    const identity = identityRecord(keys, displayName, useCase, { primary: false, active: false });
    await db.put(STORE_IDENTITIES, identity);
    return identity;
}

export async function createPrimaryIdentity(displayName, useCase) {
    const db       = await openIdentityDb();
    const keys     = await _generateIdentityKeys();
    const identity = identityRecord(keys, displayName, useCase, { primary: true, active: true });
    const chosen = await db.get(STORE_META, 'user_preferences');
    const tx = db.transaction([STORE_IDENTITIES, STORE_META], 'readwrite');
    for (const rec of await tx.objectStore(STORE_IDENTITIES).getAll()) tx.objectStore(STORE_IDENTITIES).put({ ...rec, primary: false, active: false });
    tx.objectStore(STORE_IDENTITIES).put(identity);
    tx.objectStore(STORE_META).put({ ...DEFAULT_PREFERENCES, ...chosen }, 'user_preferences');
    await tx.done;
    return identity;
}

export async function setPrimaryIdentity(userId) {
    const db = await openIdentityDb();
    const promoted = await db.get(STORE_IDENTITIES, userId);
    if (!promoted) throw new Error(`[Sync] Identity ${userId} not found`);

    const all = await db.getAll(STORE_IDENTITIES);
    const tx = db.transaction(STORE_IDENTITIES, 'readwrite');
    for (const rec of all) {
        if (rec.userId === userId) continue;
        if (rec.primary) tx.objectStore(STORE_IDENTITIES).put({ ...rec, primary: false });
    }
    tx.objectStore(STORE_IDENTITIES).put({ ...promoted, primary: true });
    await tx.done;

    await setActiveIdentity(userId);
}

export async function getPrimaryIdentity() {
    const db = await openIdentityDb();
    const all = await db.getAll(STORE_IDENTITIES);
    const rec = all.find(r => r.primary);
    return rec ? publicView(rec) : null;
}

export async function getPrimaryIdentityRaw() {
    const db = await openIdentityDb();
    const all = await db.getAll(STORE_IDENTITIES);
    return all.find(r => r.primary) || null;
}

export async function getSubIdentities() {
    const db = await openIdentityDb();
    const all = await db.getAll(STORE_IDENTITIES);
    return all.filter(r => !r.primary).map(publicView);
}

export async function deleteSubIdentity(userId) {
    const db = await openIdentityDb();
    const rec = await db.get(STORE_IDENTITIES, userId);
    if (!rec) return;
    if (rec.primary) throw new Error('Cannot delete the primary identity');

    if (activeIdentity?.userId === userId) {
        const all = await db.getAll(STORE_IDENTITIES);
        const primary = all.find(r => r.primary);
        if (primary) await setActiveIdentity(primary.userId);
    }

    await db.delete(STORE_IDENTITIES, userId);
    legacyKeyMap = null;
}

export async function getIdentityRaw(userId) {
    const db = await openIdentityDb();
    return await db.get(STORE_IDENTITIES, userId) || null;
}

/** @param {object} identity @returns {Promise<string>} */
export async function currentNameOf(identity) {
    // `identity` has the name from when this tab, or the extension's worker, started.
    return (await getIdentityRaw(identity.userId) ?? identity).displayName ?? '';
}

export async function getIdentityKeyMaterial(userId) {
    const db = await openIdentityDb();
    const rec = await db.get(STORE_IDENTITIES, userId);
    if (!rec) throw new Error(`Identity ${userId} not found`);
    if (!rec.nostrPrivateKey) throw new Error(`Identity ${userId} has not switched to its Nostr key yet`);
    const serverMigrated = !rec.legacyKeys || rec.serverMigrated === true;
    return {
        userId: rec.userId,
        publicKey: rec.nostrPublicKey,
        privateKey: rec.nostrPrivateKey,
        legacyKeys: rec.legacyKeys
            ? { signingPublicKey: rec.legacyKeys.signingPublicKey, ecdhPrivateKey: rec.legacyKeys.ecdhPrivateKey, ecdhPublicKey: rec.legacyKeys.ecdhPublicKey }
            : null,
        legacySigningPrivateKey: serverMigrated ? null : rec.legacyKeys.signingPrivateKey,
        serverMigrated,
        avatarKey: rec.nostrPublicKey,
        displayName: rec.displayName,
        primary: rec.primary,
    };
}

export async function hasLocalIdentityForPayload(payload) {
    const { userId } = await identityKeysFromPayload(payload);
    const db = await openIdentityDb();
    return !!(await db.get(STORE_IDENTITIES, userId));
}

export async function importSharedSubIdentity(payload) {
    const keys = await identityKeysFromPayload(payload);
    const db = await openIdentityDb();
    const existing = await db.get(STORE_IDENTITIES, keys.userId);
    const record = identityRecord(keys, payload.displayName, payload.useCase,
        { primary: false, active: false, shared: true, createdAt: existing?.createdAt });
    await db.put(STORE_IDENTITIES, record);
    await switchLegacyIdentities();
    return record;
}

export function getActivePublicKey()  { return activeIdentity?.publicKey ?? null; }
export function isSyncEnabled()       { return userPreferences?.[SERVER_USE] ?? false; }
export function getUserPreferences()  { return { ...DEFAULT_PREFERENCES, ...userPreferences }; }

/** For pages that open before there may be an account. */
export async function loadUserPreferences() {
    userPreferences ??= await (await openIdentityDb()).get(STORE_META, 'user_preferences') ?? null;
}

export async function setUserPreference(key, value) {
    if (!userPreferences) userPreferences = { ...DEFAULT_PREFERENCES };
    userPreferences[key] = value;
    const db = await openIdentityDb();
    const tx = db.transaction(STORE_META, 'readwrite');
    const stored = await tx.store.get('user_preferences') ?? { ...DEFAULT_PREFERENCES };
    await tx.store.put({ ...stored, [key]: value }, 'user_preferences');
    await tx.done;
    userPreferences = { ...stored, ...userPreferences };
    eventBus.emit(EVENTS.USER_PREFERENCE_CHANGED, { key });
    preferencesChannel?.postMessage({ key, value });
}

preferencesChannel?.addEventListener('message', ({ data: { key, value } }) => {
    if (userPreferences) userPreferences[key] = value;
    eventBus.emit(EVENTS.USER_PREFERENCE_CHANGED, { key });
});

export async function getDisplayName() {
    if (activeIdentity) return activeIdentity.displayName || null;
    const db  = await openIdentityDb();
    const all = await db.getAll(STORE_IDENTITIES);
    return all.find(r => r.primary)?.displayName || null;
}

/** @param {string} userId @param {string} name */
export async function setDisplayName(userId, name) {
    const val = name ? name.slice(0, 50) : null;
    const tx = (await openIdentityDb()).transaction(STORE_IDENTITIES, 'readwrite');
    const rec = await tx.store.get(userId);
    if (rec) tx.store.put({ ...rec, displayName: val });
    await tx.done;
    if (activeIdentity?.userId === userId) activeIdentity.displayName = val;
}

export function getDisplayNameCached() { return activeIdentity?.displayName ?? null; }

export function resetSync() {
    initialized = false;
    activeIdentity = null;
    legacyKeyMap = null;
}

export function getActiveIdentity() {
    return activeIdentity;
}

export async function setActiveIdentity(userId) {
    const db = await openIdentityDb();
    const rec = await db.get(STORE_IDENTITIES, userId);
    if (!rec) throw new Error(`Identity ${userId} not found`);

    const all = await db.getAll(STORE_IDENTITIES);
    const tx = db.transaction(STORE_IDENTITIES, 'readwrite');
    for (const other of all) {
        if (other.userId === userId) continue;
        if (other.active) tx.objectStore(STORE_IDENTITIES).put({ ...other, active: false });
    }
    tx.objectStore(STORE_IDENTITIES).put({ ...rec, active: true });
    await tx.done;

    activeIdentity = await getIdentityKeyMaterial(userId);
    eventBus.emit(EVENTS.ACTIVE_IDENTITY_CHANGED, { userId: activeIdentity.userId });
    return activeIdentity;
}
