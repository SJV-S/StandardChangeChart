import { npubOf, publicKeyOfNpub, sha256 } from '../../Server/crypto.js';
import { cleanName } from '../../Server/groupFormats.js';
import { linkOrigin, phoneUrl, secretLinkUrl, syncLinkIdFromPath } from './pages.js';

// What the QR codes and links between people and devices hold. Everything private follows the #, so the server never sees it.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET = /^[0-9a-f]{64}$/;

/**
 * `contact` is someone's public code, `account` brings accounts to the device that opens it, and `computer` asks a phone for its accounts.
 * @typedef {{kind: 'contact', npub: string, name: string}|{kind: 'account'|'computer', linkId: string, secret: string}} Code
 */

/** @param {string} publicKey @param {string} name @returns {string} */
export function contactCode(publicKey, name) {
    return `${linkOrigin()}/#${new URLSearchParams({ contact: npubOf(publicKey), name: cleanName(name) })}`;
}

/** @param {string} linkId @param {string} secret @returns {string} */
export function computerCode(linkId, secret) {
    return secretLinkUrl(phoneUrl(), `computer=${linkId}.${secret}`);
}

/** @param {string} text as it was scanned, pasted or opened @returns {Code|null} */
export function readCode(text) {
    const typed = String(text ?? '').trim();
    const npub = publicKeyOfNpub(typed);
    if (npub) return { kind: 'contact', npub, name: '' };
    let url;
    try {
        url = new URL(typed);
    } catch {
        return null;
    }
    const fragment = url.hash.slice(1);
    const parts = new URLSearchParams(fragment);
    if (parts.has('contact')) {
        const key = publicKeyOfNpub(parts.get('contact'));
        return key && { kind: 'contact', npub: key, name: cleanName(parts.get('name')) };
    }
    if (parts.has('computer')) return oneTime('computer', ...parts.get('computer').split('.'));
    return oneTime('account', syncLinkIdFromPath(url.pathname), fragment);
}

/** @returns {Code|null} */
function oneTime(kind, linkId, secret) {
    return UUID.test(linkId ?? '') && SECRET.test(secret ?? '') ? { kind, linkId, secret } : null;
}

/** @param {string} secret @returns {Promise<string>} four digits that both devices show, so that the wrong one is noticed */
export async function checkNumber(secret) {
    const digits = String(parseInt((await sha256(secret)).slice(0, 8), 16) % 10000).padStart(4, '0');
    return `${digits.slice(0, 2)} ${digits.slice(2)}`;
}
