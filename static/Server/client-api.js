import { sha256, signText } from './crypto.js';
import { serverUrl } from '../SCC/util/pages.js';
import { isSyncEnabled, migrateOnServer } from './init.js';

export const PROTOCOL_VERSION = '8';

/** The user has turned the server off, so nothing was sent. */
export class ServerOff extends Error {}

/**
 * @param {string} method
 * @param {string} url
 * @param {string} bodyText
 * @param {object} identity
 * @returns {Promise<object>}
 */
async function signatureHeaders(method, url, bodyText, identity) {
    const timestamp = Math.floor(Date.now() / 1000);
    const { pathname, search } = new URL(serverUrl(url), location.origin);
    const message = `${method}\n${pathname}${search}\n${timestamp}\n${await sha256(bodyText)}`;
    return {
        'X-Timestamp': String(timestamp),
        'X-Signature': await signText(identity, message),
    };
}

/**
 * @param {string} url
 * @param {object} [options]
 * @param {string} [options.method='GET']
 * @param {object} [options.body]
 * @param {object} [options.identity]
 * @param {AbortSignal} [options.signal]
 * @param {string} [options.cache]
 * @param {boolean} [options.isAsked] the user asked for this one request, also with the server off
 * @returns {Promise<Response>}
 */
export async function api(url, { method = 'GET', body, identity, signal, cache, isAsked = false } = {}) {
    if (!isAsked && !isSyncEnabled()) throw new ServerOff('the server is turned off in App Settings');
    const options = { method };

    const headers = { 'X-TC2-Version': PROTOCOL_VERSION };
    const bodyText = body !== undefined ? JSON.stringify(body) : '';
    if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        options.body = bodyText;
    }
    if (identity) {
        await migrateOnServer(identity);
        Object.assign(headers, await signatureHeaders(method, url, bodyText, identity));
        headers['X-TC2-Sub-Key'] = identity.primary ? '0' : '1';
        headers['X-TC2-Key'] = identity.publicKey;
    }
    options.headers = headers;

    if (signal) options.signal = signal;
    if (cache) options.cache = cache;

    return fetch(serverUrl(url), options);
}
