import {
    toHex, fromHex, decodeB64, sha256, sha256Bytes, encrypt, decrypt, wrapKey, unwrapKey, signText, verifyText, secp256k1SharedSecret
} from './crypto.js';
import { encryptCompressed, decryptCompressed } from './compress.js';

// The formats here are fixed: Docs/marmot-state-sync.md, Formats. scc.py and test_group_formats.py must match them.

/** What a sealed entry may unpack to, so that a small one can't fill the memory. */
export const MAX_UNPACKED_BYTES = 32 * 1024 * 1024;

export const CONTEXTS = Object.freeze({
    state: 'scc-group-state',
    keys: 'scc-group-keys',
    sealed: 'scc-group-sealed',
    leave: 'scc-group-leave',
    accept: 'scc-group-accept',
    join: 'scc-group-join',
    contact: 'scc-contact-request',
});

/** @typedef {{text: string, sig: string}} Signed */
/** @typedef {{text: string, data: string, sig: string}} Sealed */

const utf8 = text => new TextEncoder().encode(text);

/** @param {number} byteLength @returns {string} */
function randomHex(byteLength) {
    return toHex(crypto.getRandomValues(new Uint8Array(byteLength)));
}

/**
 * @param {string} context
 * @param {object} value
 * @param {object} identity
 * @returns {Promise<Signed>}
 */
export async function signValue(context, value, identity) {
    const text = JSON.stringify(value);
    return { text, sig: await signText(identity, `${context}\n${text}`) };
}

/**
 * @param {string} context
 * @param {Signed} signed
 * @param {string} publicKey
 * @returns {Promise<object|null>} what was signed, or null when the signature or the text is bad
 */
export async function readSigned(context, signed, publicKey) {
    if (typeof signed?.text !== 'string' || !await verifyText(`${context}\n${signed.text}`, signed.sig, publicKey)) return null;
    return parseObject(signed.text);
}

/** @param {string} text @returns {object|null} */
export function parseObject(text) {
    try {
        const value = JSON.parse(text);
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
    } catch {
        return null;
    }
}

/**
 * @param {Uint8Array} secret
 * @param {string} salt
 * @param {string} info
 * @param {number} byteLength
 * @returns {Promise<Uint8Array>}
 */
async function derive(secret, salt, info, byteLength) {
    const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: utf8(salt), info: utf8(info) }, key, byteLength * 8
    ));
}

/** @param {string[]} parts @returns {Promise<string>} */
const groupId = async (...parts) => (await sha256(['scc-group-id', ...parts].join('\n'))).slice(0, 32);

/** @param {string} owner @param {string} chartUuid @returns {Promise<string>} */
export const chartGroupId = (owner, chartUuid) => groupId('chart', owner, chartUuid);

/** @param {string} owner @returns {Promise<string>} */
export const contactsGroupId = owner => groupId('contacts', owner);

/** @param {string} creator @param {string} nonce from the team's first state @returns {Promise<string>} */
export const teamGroupId = (creator, nonce) => groupId('team', creator, nonce);

/** @returns {string} */
export const newNonce = () => randomHex(16);

/** @returns {string} */
export const newLinkId = () => randomHex(8);

/** @returns {string} */
export const newTeamLinkSecret = () => randomHex(16);

/** @returns {string} */
export const newGroupKey = () => randomHex(32);

/** @param {object} identity @param {string} group @param {string} link @returns {Promise<string>} */
export async function chartLinkSecret(identity, group, link) {
    return toHex(await derive(fromHex(identity.privateKey), '', `scc-link-secret\n${group}\n${link}`, 16));
}

/** @param {string} group @param {string} keyHex @returns {Promise<string>} */
export async function groupKeyId(group, keyHex) {
    return (await sha256(`scc-key-id\n${group}\n${keyHex}`)).slice(0, 32);
}

const importKey = (bytes, algorithm, usages) => crypto.subtle.importKey('raw', bytes, algorithm, true, usages);
const importGcmKey = bytes => importKey(bytes, 'AES-GCM', ['encrypt', 'decrypt']);

async function wrappingKey(secret, group, info) {
    return importKey(await derive(secret, group, info, 32), 'AES-KW', ['wrapKey', 'unwrapKey']);
}

async function wrapHex(keyHex, secret, group, info) {
    return wrapKey(await importGcmKey(fromHex(keyHex)), await wrappingKey(secret, group, info));
}

async function unwrapHex(wrapped, secret, group, info) {
    const key = await unwrapKey(wrapped, await wrappingKey(secret, group, info));
    return toHex(new Uint8Array(await crypto.subtle.exportKey('raw', key)));
}

const shared = (identity, publicKey) => secp256k1SharedSecret(identity.privateKey, publicKey);

/** @param {string} keyHex @param {object} identity the signer @param {string} member @param {string} group @returns {Promise<string>} */
export const wrapForMember = (keyHex, identity, member, group) => wrapHex(keyHex, shared(identity, member), group, 'scc-key-wrap');

/** @param {string} wrapped @param {object} identity @param {string} signer @param {string} group @returns {Promise<string>} */
export const unwrapFromSigner = (wrapped, identity, signer, group) => unwrapHex(wrapped, shared(identity, signer), group, 'scc-key-wrap');

/** @param {string} keyHex @param {string} teamKeyHex @param {string} group the chart's @returns {Promise<string>} */
export const wrapForTeam = (keyHex, teamKeyHex, group) => wrapHex(keyHex, fromHex(teamKeyHex), group, 'scc-team-wrap');

/** @param {string} wrapped @param {string} teamKeyHex @param {string} group the chart's @returns {Promise<string>} */
export const unwrapFromTeam = (wrapped, teamKeyHex, group) => unwrapHex(wrapped, fromHex(teamKeyHex), group, 'scc-team-wrap');

/** @param {string} olderHex @param {string} teamKeyHex the current one @param {string} team @returns {Promise<string>} */
export const wrapOlderKey = (olderHex, teamKeyHex, team) => wrapHex(olderHex, fromHex(teamKeyHex), team, 'scc-older-key');

/** @param {string} wrapped @param {string} teamKeyHex the current one @param {string} team @returns {Promise<string>} */
export const unwrapOlderKey = (wrapped, teamKeyHex, team) => unwrapHex(wrapped, fromHex(teamKeyHex), team, 'scc-older-key');

/**
 * @param {object} head
 * @param {object|string} content
 * @param {string} keyHex
 * @param {object} identity
 * @returns {Promise<Sealed>}
 */
export async function seal(head, content, keyHex, identity) {
    const text = JSON.stringify(head);
    const data = await encryptCompressed(await importGcmKey(fromHex(keyHex)), content, `${CONTEXTS.sealed}\n${text}`);
    return { text, data, sig: await signText(identity, await sealedText(text, data)) };
}

/** @param {Sealed} sealed @returns {Promise<string>} how a state names the full state that comes with it */
export const sealedHash = async ({ text, data }) => sha256(await sealedText(text, data));

async function sealedText(text, data) {
    return `${CONTEXTS.sealed}\n${text}\n${await sha256Bytes(decodeB64(data))}`;
}

/**
 * @param {Sealed} sealed
 * @param {string} author
 * @returns {Promise<object|null>} the head, or null when the signature is bad
 */
export async function readHead(sealed, author) {
    if (typeof sealed?.text !== 'string' || typeof sealed.data !== 'string') return null;
    if (!await verifyText(await sealedText(sealed.text, sealed.data), sealed.sig, author)) return null;
    return parseObject(sealed.text);
}

/**
 * Decrypt a sealed entry whose head `readHead` accepted.
 * @param {Sealed} sealed
 * @param {string} keyHex
 * @param {{left: number}} [allowance] the bytes that this and later entries may unpack to together
 * @returns {Promise<object>}
 */
export async function openSealed(sealed, keyHex, allowance = { left: Infinity }) {
    return decryptCompressed(await importGcmKey(fromHex(keyHex)), sealed.data, `${CONTEXTS.sealed}\n${sealed.text}`,
        Math.min(MAX_UNPACKED_BYTES, allowance.left), (count) => { allowance.left -= count; });
}

async function nameKey(secret, group) {
    return importGcmKey(await derive(secret, group, 'scc-name', 32));
}

/** @param {*} name @returns {string} */
export function cleanName(name) {
    return String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 50);
}

/** @param {string} name @param {object} identity @param {string} reader @param {string} group @returns {Promise<string>} */
export async function encryptNameFor(name, identity, reader, group) {
    return encrypt(await nameKey(shared(identity, reader), group), name);
}

/** @param {string} encrypted @param {object} identity @param {string} writer @param {string} group @returns {Promise<string>} */
export async function decryptNameFrom(encrypted, identity, writer, group) {
    return decrypt(await nameKey(shared(identity, writer), group), encrypted, false);
}

/** @param {string} name @param {string} linkSecret @param {string} team @returns {Promise<string>} */
export async function encryptNameForTeam(name, linkSecret, team) {
    return encrypt(await nameKey(fromHex(linkSecret), team), name);
}

/** @param {string} encrypted @param {string} linkSecret @param {string} team @returns {Promise<string>} */
export async function decryptNameForTeam(encrypted, linkSecret, team) {
    return decrypt(await nameKey(fromHex(linkSecret), team), encrypted, false);
}

/** @param {string} linkSecret @param {string} text the join request's @returns {Promise<string>} */
export async function joinProof(linkSecret, text) {
    const key = await crypto.subtle.importKey('raw', fromHex(linkSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, utf8(`${CONTEXTS.join}\n${text}`))));
}

/** @typedef {{kind: 'chart', owner: string, secret: string}|{kind: 'team', gv: number, hash: string, secret: string}} LinkFragment */

/** @param {LinkFragment} link @returns {string} what follows the # of a join link */
export function linkFragment(link) {
    return link.kind === 'chart' ? `c.${link.owner}.${link.secret}` : `t.${link.gv}.${link.hash}.${link.secret}`;
}

/** @param {string} fragment @returns {LinkFragment|null} */
export function readLinkFragment(fragment) {
    const chart = /^c\.([0-9a-f]{64})\.([0-9a-f]{32})$/.exec(fragment);
    if (chart) return { kind: 'chart', owner: chart[1], secret: chart[2] };
    const team = /^t\.([1-9]\d{0,8})\.([0-9a-f]{64})\.([0-9a-f]{32})$/.exec(fragment);
    return team ? { kind: 'team', gv: Number(team[1]), hash: team[2], secret: team[3] } : null;
}
