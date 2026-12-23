
import { deriveLinkKey, encrypt, decrypt, signBytes, decodeB64 } from './crypto.js';
import { api } from './client-api.js';

function randomHex(byteLength) {
    const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
    return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function _mintRequest(linkId, purpose, ttlSeconds, identity, encryptedBlobB64) {
    const signature = await signBytes(identity, decodeB64(encryptedBlobB64));

    const body = {
        link_id: linkId,
        purpose,
        ttl_seconds: ttlSeconds,
        user_id: identity.userId,
        public_key: identity.publicKey,
        signature,
        encrypted_blob: encryptedBlobB64,
    };

    const res = await api('/api/secret-link', { method: 'POST', identity, body });
    if (res.status === 409) throw new Error('Link ID collision — try again');
    if (res.status === 429) throw new Error('Too many secret links created. Please wait a minute.');
    if (!res.ok) throw new Error(`Server error: ${res.status}`);
}

/** @returns {{linkId: string, linkSecret: string}} */
export const newSecretLink = () => ({ linkId: crypto.randomUUID(), linkSecret: randomHex(32) });

/**
 * @param {object} payload
 * @param {string} purpose
 * @param {object} identity
 * @param {{ttlSeconds?: number, link?: {linkId: string, linkSecret: string}}} [options] `link` when the other device chose it
 * @returns {Promise<{linkId: string, linkSecret: string}>}
 */
export async function createSecretLink(payload, purpose, identity, { ttlSeconds = 900, link = newSecretLink() } = {}) {
    const { linkId, linkSecret } = link;
    const key = await deriveLinkKey(linkSecret, linkId, purpose);
    const encryptedBlobB64 = await encrypt(key, payload);

    await _mintRequest(linkId, purpose, ttlSeconds, identity, encryptedBlobB64);
    return { linkId, linkSecret };
}

const LOOK_AGAIN_MS = 4000;

/**
 * Wait until another device has filled a link this one chose.
 * @param {{linkId: string, linkSecret: string}} link
 * @param {string} purpose
 * @param {AbortSignal} signal
 * @returns {Promise<object|null>} what it holds, or null once `signal` has fired
 */
export async function awaitSecretLink({ linkId, linkSecret }, purpose, signal) {
    const key = await deriveLinkKey(linkSecret, linkId, purpose);
    while (!signal.aborted) {
        const answer = await api(`/api/secret-link/${linkId}`, { signal }).catch(() => null);
        const body = answer?.ok ? await answer.json() : null;
        if (body?.filled) return decrypt(key, body.encrypted_blob);
        await new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS));
    }
    return null;
}

/** @param {string} linkId @param {string} linkSecret @param {string} purpose @param {{isAsked?: boolean}} [options] as in `api` */
export async function redeemSecretLink(linkId, linkSecret, purpose, { isAsked } = {}) {
    const res = await api(`/api/secret-link/${encodeURIComponent(linkId)}`, { isAsked });
    if (res.status === 404) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || 'Link not found or already used');
    }
    if (!res.ok) throw new Error(`Server error: ${res.status}`);

    const body = await res.json();
    const key = await deriveLinkKey(linkSecret, linkId, purpose);
    return decrypt(key, body.encrypted_blob);
}
