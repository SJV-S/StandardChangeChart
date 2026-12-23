import { awaitSecretLink, createSecretLink, newSecretLink, redeemSecretLink } from './secretLink.js';
import {
    exportableKeys, getIdentityKeyMaterial, getPrimaryIdentityRaw, identityKeysFromPayload, identityRecord, openIdentityDb, SERVER_USE, setUserPreference, UNNAMED
} from './init.js';
import { keepKnownStates, MAX_KNOWN_STATES, statesToKnow } from './groupStore.js';
import { CHARTS, CONTACTS, openChartsDb, SYNC, TEAMS } from './chartsDb.js';
import { syncLinkUrl, secretLinkUrl } from '../SCC/util/pages.js';

// Moving all of the user's accounts between their own devices. The charts and contacts follow by sync.

const TO_DEVICE = 'account-link';
const FROM_PHONE = 'accounts-from-phone';
const TTL_SECONDS = 900;
// The server takes 32 KB, of which encryption adds 28 bytes.
const MAX_PAYLOAD_BYTES = 32 * 1024 - 28;

/** @typedef {{nostrPrivateKey: string, legacyKeys: ?object, serverMigrated: boolean, displayName: string, useCase?: string, shared?: boolean, states?: object}} Account */
/** @typedef {Account & {others?: Account[]}} Accounts the main account, with the others in it */

/** @param {number} mostStates @returns {Promise<Accounts>} */
async function accountsHere(mostStates) {
    const all = await (await openIdentityDb()).getAll('identities');
    const [main, ...others] = await Promise.all(all.sort((a, b) => Number(b.primary) - Number(a.primary)).map(async rec => ({
        ...exportableKeys(rec), displayName: rec.displayName, useCase: rec.useCase, shared: !!rec.shared,
        states: await statesToKnow(await getIdentityKeyMaterial(rec.userId), mostStates),
    })));
    return { ...main, others };
}

/** @param {string} purpose @param {{linkId: string, linkSecret: string}} [link] */
async function sendAccounts(purpose, link) {
    const primary = await getPrimaryIdentityRaw();
    if (!primary) throw new Error('No primary identity to share');
    let most = MAX_KNOWN_STATES;
    let payload = await accountsHere(most);
    while (most && new TextEncoder().encode(JSON.stringify(payload)).length > MAX_PAYLOAD_BYTES) {
        most = Math.floor(most / 2);
        payload = await accountsHere(most);
    }
    return createSecretLink(payload, purpose, await getIdentityKeyMaterial(primary.userId), { ttlSeconds: TTL_SECONDS, link });
}

/** @returns {Promise<{url: string, linkId: string}>} a link that brings every account here to the device that opens it, once */
export async function createAccountLink() {
    const { linkId, linkSecret } = await sendAccounts(TO_DEVICE);
    return { url: secretLinkUrl(syncLinkUrl(linkId), linkSecret), linkId };
}

/**
 * @param {string} linkId
 * @param {string} linkSecret
 * @returns {Promise<Accounts>} also with the server off: a new device has nowhere to turn it on yet
 */
export async function redeemAccountLink(linkId, linkSecret) {
    return redeemSecretLink(linkId, linkSecret, TO_DEVICE, { isAsked: true });
}

/** What a computer shows a phone to get its accounts. @returns {{linkId: string, linkSecret: string}} */
export const askPhoneForAccounts = newSecretLink;

/** @param {{linkId: string, linkSecret: string}} link from `askPhoneForAccounts` @param {AbortSignal} signal @returns {Promise<Accounts|null>} */
export const awaitAccounts = (link, signal) => awaitSecretLink(link, FROM_PHONE, signal);

/** @param {{linkId: string, linkSecret: string}} link */
export const giveAccounts = link => sendAccounts(FROM_PHONE, link);

/** @returns {Promise<boolean>} whether the only account here is one the app made by itself and nobody has used */
export async function hasNoAccountYet() {
    const all = await (await openIdentityDb()).getAll('identities');
    return !all.length || (all.length === 1 && await isUnused(all[0]));
}

/** @param {object} rec an identity's record @returns {Promise<boolean>} */
async function isUnused({ displayName, nostrPublicKey: key }) {
    if (displayName !== UNNAMED) return false;
    const db = await openChartsDb();
    const [charts, records, contacts, teams] = await Promise.all([db.getAll(CHARTS), db.getAll(SYNC), db.get(CONTACTS, key), db.getAll(TEAMS)]);
    return !contacts && !charts.some(c => c.publicKey === key) && ![...records, ...teams].some(r => r.identityKey === key);
}

/**
 * Put another device's accounts next to the ones here, its main one in use. Only an account nobody has used goes away.
 * @param {Accounts} accounts
 */
export async function takeAccounts({ others = [], ...main }) {
    const db = await openIdentityDb();
    const here = await db.getAll('identities');
    const unused = new Set((await Promise.all(here.map(async rec => (await isUnused(rec) ? rec.userId : null)))).filter(Boolean));
    const taken = await Promise.all([main, ...others].map(async (account, i) => {
        const keys = await identityKeysFromPayload(account);
        const createdAt = here.find(rec => rec.userId === keys.userId)?.createdAt;
        return identityRecord(keys, account.displayName, account.useCase, { primary: i === 0, active: i === 0, shared: !!account.shared, createdAt });
    }));
    const tx = db.transaction('identities', 'readwrite');
    for (const rec of here) {
        if (unused.has(rec.userId)) tx.store.delete(rec.userId);
        else tx.store.put({ ...rec, primary: false, active: false });
    }
    for (const rec of taken) tx.store.put(rec);
    await tx.done;
    for (const [i, { states }] of [main, ...others].entries()) if (states) await keepKnownStates(taken[i].nostrPublicKey, states);
    await setUserPreference(SERVER_USE, true);
}
