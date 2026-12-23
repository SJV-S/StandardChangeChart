import { secp256k1, schnorr, bech32 } from '../lib/noble-secp256k1-2.5.0.js';

export const toHex = bytes => Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
export const fromHex = hex => new Uint8Array(hex.match(/.{1,2}/g).map(byte => parseInt(byte, 16)));
const utf8 = text => new TextEncoder().encode(text);

// Base64 helpers — single implementation for all usages
function encodeB64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
}

export function decodeB64(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
}

export async function sha256(input) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    return toHex(new Uint8Array(hash));
}

/**
 * @param {Uint8Array} bytes
 * @returns {Promise<string>}
 */
export async function sha256Bytes(bytes) {
    return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

function gcmParams(iv, aad) {
    return aad == null ? { name: 'AES-GCM', iv } : { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad) };
}

export async function encrypt(key, data, aad = null) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const payload = data instanceof Uint8Array
        ? data
        : new TextEncoder().encode(typeof data === 'string' ? data : JSON.stringify(data));
    const ciphertext = await crypto.subtle.encrypt(gcmParams(iv, aad), key, payload);
    const combined = new Uint8Array(12 + ciphertext.byteLength);
    combined.set(iv);
    combined.set(new Uint8Array(ciphertext), 12);
    return encodeB64(combined);
}

export async function decrypt(key, encoded, parseJson = true, aad = null) {
    const combined = decodeB64(encoded);
    const plaintext = await crypto.subtle.decrypt(gcmParams(combined.slice(0, 12), aad), key, combined.slice(12));
    if (parseJson === 'raw') return new Uint8Array(plaintext);
    const text = new TextDecoder().decode(plaintext);
    return parseJson ? JSON.parse(text) : text;
}

export async function wrapKey(chartKey, wrappingKey) {
    const wrapped = await crypto.subtle.wrapKey('raw', chartKey, wrappingKey, 'AES-KW');
    return encodeB64(new Uint8Array(wrapped));
}

export async function unwrapKey(wrappedB64, unwrappingKey) {
    return crypto.subtle.unwrapKey(
        'raw', decodeB64(wrappedB64), unwrappingKey, 'AES-KW',
        { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']
    );
}

const NOSTR_KEY = /^[0-9a-f]{64}$/;
const NOSTR_DERIVATION_INFO = 'scc-nostr-key-v1';

/**
 * @param {*} key
 * @returns {boolean}
 */
export function isNostrKey(key) {
    return typeof key === 'string' && NOSTR_KEY.test(key);
}

/** @returns {string} */
export function generateNostrPrivateKey() {
    for (;;) {
        const candidate = crypto.getRandomValues(new Uint8Array(32));
        if (secp256k1.utils.isValidSecretKey(candidate)) return toHex(candidate);
    }
}

/**
 * @param {string} privateKeyHex
 * @returns {string}
 */
export function nostrPublicKey(privateKeyHex) {
    return toHex(schnorr.getPublicKey(fromHex(privateKeyHex)));
}

/**
 * @param {string} publicKeyHex
 * @returns {string}
 */
export function npubOf(publicKeyHex) {
    return bech32.encode('npub', bech32.toWords(fromHex(publicKeyHex)));
}

/**
 * @param {string} text an npub, or the same key as 64 hex characters
 * @returns {string|null} the key in hex, or null when it isn't one
 */
export function publicKeyOfNpub(text) {
    if (isNostrKey(text)) return text;
    try {
        const { prefix, words } = bech32.decode(text.trim().toLowerCase());
        const key = toHex(bech32.fromWords(words));
        schnorr.utils.lift_x(BigInt(`0x${key}`));
        return prefix === 'npub' && isNostrKey(key) ? key : null;
    } catch {
        return null;
    }
}

/**
 * @param {string} signingPrivateKeyB64
 * @returns {Promise<string>}
 */
export async function deriveNostrPrivateKey(signingPrivateKeyB64) {
    const signingKey = await crypto.subtle.importKey('pkcs8', decodeB64(signingPrivateKeyB64), ECDSA_PARAMS, true, ['sign']);
    const { d } = await crypto.subtle.exportKey('jwk', signingKey);
    const scalar = decodeB64(d.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(d.length / 4) * 4, '='));
    const ikm = await crypto.subtle.importKey('raw', scalar, 'HKDF', false, ['deriveBits']);
    for (let attempt = 0; ; attempt++) {
        const info = attempt === 0 ? NOSTR_DERIVATION_INFO : `${NOSTR_DERIVATION_INFO}:${attempt}`;
        const bits = new Uint8Array(await crypto.subtle.deriveBits(
            { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: utf8(info) }, ikm, 256
        ));
        if (secp256k1.utils.isValidSecretKey(bits)) return toHex(bits);
    }
}

/**
 * @param {{privateKey: string}} identity
 * @param {Uint8Array} bytes
 * @returns {Promise<string>}
 */
export async function signBytes(identity, bytes) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return encodeB64(schnorr.sign(digest, fromHex(identity.privateKey)));
}

/**
 * @param {{privateKey: string}} identity
 * @param {string} text
 * @returns {Promise<string>}
 */
export async function signText(identity, text) {
    return signBytes(identity, utf8(text));
}

/**
 * @param {Uint8Array} bytes
 * @param {string} signatureB64
 * @param {string} publicKey
 * @returns {Promise<boolean>}
 */
export async function verifyBytes(bytes, signatureB64, publicKey) {
    if (!signatureB64 || !publicKey) return false;
    try {
        if (isNostrKey(publicKey)) {
            const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
            return schnorr.verify(decodeB64(signatureB64), digest, fromHex(publicKey));
        }
        const key = await crypto.subtle.importKey('spki', decodeB64(publicKey), ECDSA_PARAMS, true, ['verify']);
        return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, decodeB64(signatureB64), bytes);
    } catch {
        return false;
    }
}

/**
 * @param {string} text
 * @param {string} signatureB64
 * @param {string} publicKey
 * @returns {Promise<boolean>}
 */
export async function verifyText(text, signatureB64, publicKey) {
    return verifyBytes(utf8(text), signatureB64, publicKey);
}

/**
 * @param {string} text
 * @param {string} signingPrivateKeyB64
 * @returns {Promise<string>}
 */
export async function signTextP256(text, signingPrivateKeyB64) {
    const key = await crypto.subtle.importKey('pkcs8', decodeB64(signingPrivateKeyB64), ECDSA_PARAMS, false, ['sign']);
    return encodeB64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(text))));
}

const ECDSA_PARAMS = { name: 'ECDSA', namedCurve: 'P-256' };
const ECDH_PARAMS = { name: 'ECDH', namedCurve: 'P-256' };

/**
 * @param {string} privateKeyB64
 * @param {'ecdsa'|'ecdh'} kind
 * @returns {Promise<string>}
 */
export async function publicKeyFromPrivate(privateKeyB64, kind) {
    const isEcdsa = kind === 'ecdsa';
    const params = isEcdsa ? ECDSA_PARAMS : ECDH_PARAMS;
    const privateKey = await crypto.subtle.importKey(
        'pkcs8', decodeB64(privateKeyB64), params, true, isEcdsa ? ['sign'] : ['deriveBits']
    );
    const jwk = await crypto.subtle.exportKey('jwk', privateKey);
    const publicKey = await crypto.subtle.importKey(
        'jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, params, true, isEcdsa ? ['verify'] : []
    );
    return encodeB64(new Uint8Array(await crypto.subtle.exportKey('spki', publicKey)));
}

async function chartWrappingKey(sharedSecret, chartUuid) {
    const hkdfKey = await crypto.subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: new TextEncoder().encode(chartUuid),
            info: new TextEncoder().encode('tc2-chart-key')
        },
        hkdfKey,
        { name: 'AES-KW', length: 256 },
        false,
        ['wrapKey', 'unwrapKey']
    );
}

/**
 * @param {string} privateKeyHex
 * @param {string} publicKeyHex
 * @returns {Uint8Array}
 */
export function secp256k1SharedSecret(privateKeyHex, publicKeyHex) {
    return secp256k1.getSharedSecret(fromHex(privateKeyHex), fromHex('02' + publicKeyHex)).slice(1);
}

async function p256SharedSecret(privateKeyB64, publicKeyB64) {
    const privateKey = await crypto.subtle.importKey('pkcs8', decodeB64(privateKeyB64), ECDH_PARAMS, false, ['deriveBits']);
    const publicKey = await crypto.subtle.importKey('spki', decodeB64(publicKeyB64), ECDH_PARAMS, false, []);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256));
}

/**
 * @param {CryptoKey} chartKey
 * @param {string} privateKeyHex
 * @param {string} publicKeyHex
 * @param {string} chartUuid
 * @returns {Promise<string>}
 */
export async function nostrWrapKey(chartKey, privateKeyHex, publicKeyHex, chartUuid) {
    const wrappingKey = await chartWrappingKey(secp256k1SharedSecret(privateKeyHex, publicKeyHex), chartUuid);
    return encodeB64(new Uint8Array(await crypto.subtle.wrapKey('raw', chartKey, wrappingKey, 'AES-KW')));
}

async function unwrapWith(wrappedB64, sharedSecret, chartUuid) {
    const unwrappingKey = await chartWrappingKey(sharedSecret, chartUuid);
    return crypto.subtle.unwrapKey(
        'raw', decodeB64(wrappedB64), unwrappingKey, 'AES-KW',
        { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']
    );
}

/**
 * @param {string} wrappedB64
 * @param {string} privateKeyHex
 * @param {string} publicKeyHex
 * @param {string} chartUuid
 * @returns {Promise<CryptoKey>}
 */
export async function nostrUnwrapKey(wrappedB64, privateKeyHex, publicKeyHex, chartUuid) {
    return unwrapWith(wrappedB64, secp256k1SharedSecret(privateKeyHex, publicKeyHex), chartUuid);
}

/**
 * @param {string} wrappedB64
 * @param {string} ecdhPrivateKeyB64
 * @param {string} ecdhPublicKeyB64
 * @param {string} chartUuid
 * @returns {Promise<CryptoKey>}
 */
export async function legacyUnwrapKey(wrappedB64, ecdhPrivateKeyB64, ecdhPublicKeyB64, chartUuid) {
    return unwrapWith(wrappedB64, await p256SharedSecret(ecdhPrivateKeyB64, ecdhPublicKeyB64), chartUuid);
}

export async function deriveLinkKey(linkSecret, linkId, purpose) {
    const keyMaterial = await crypto.subtle.importKey('raw', fromHex(linkSecret), 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
        {
            name: 'HKDF',
            hash: 'SHA-256',
            salt: new TextEncoder().encode(linkId),
            info: new TextEncoder().encode(`tc2-secret-link:${purpose}`)
        },
        keyMaterial,
        { name: 'AES-GCM', length: 256 },
        true,
        ['encrypt', 'decrypt']
    );
}
