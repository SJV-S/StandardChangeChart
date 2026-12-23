import { api } from './client-api.js';
import { noteServerTime } from './serverClock.js';
import { CONTEXTS, parseObject, signValue, joinProof } from './groupFormats.js';

const MAX_GROUPS_PER_FETCH = 100;
// The server cuts an answer at 8 MB; no chart comes near this many.
const MAX_PARTS = 8;
const MAX_ITEMS_PER_PUSH = 100;
const MAX_PUSH_BYTES = 10 * 1024 * 1024;

export const CLOCKS_DIFFER = 'clocks differ';

export class RequestFailed extends Error {
    /** @param {number} status 0 when the server couldn't be reached @param {string} [error] */
    constructor(status, error) {
        super(`the server answered ${status}${error ? `: ${error}` : ''}`);
        this.status = status;
        this.reason = error;
    }
}

/**
 * @param {string} path
 * @param {object} identity
 * @param {object} [body]
 * @returns {Promise<object>}
 */
async function call(path, identity, body) {
    const response = await api(path, body === undefined ? { identity } : { method: 'POST', identity, body })
        .catch((err) => { throw new RequestFailed(0, err.message); });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) throw new RequestFailed(response.status, answer.error);
    if (!await noteServerTime(answer.now)) throw new RequestFailed(0, CLOCKS_DIFFER);
    return answer;
}

/** @param {object} identity @returns {Promise<{epoch: string, groups: {group: string, gv: number, last: number, answers: number}[], contact_requests?: object[]}>} */
export const fetchIndex = identity => call('/api/groups', identity);

/**
 * Ask for what is new in some groups, in as many requests as it takes.
 * @param {Map<string, object>} wanted group IDs to what this browser has: `{gv, last, answers}`, `{}` to start over
 * @param {object} identity
 * @param {(answer: object, epoch: string) => Promise<object|null>} apply gets a group that starts over, or a team's states, whole,
 *     whatever the number of answers; for any other that was cut short it returns what to ask next
 * @returns {Promise<Set<string>>} the groups the server had anything on
 */
export async function fetchGroups(wanted, identity, apply) {
    const queue = new Map(wanted);
    const answered = new Set();
    const begun = new Map();
    while (queue.size) {
        const asked = new Map([...queue].slice(0, MAX_GROUPS_PER_FETCH));
        for (const group of asked.keys()) queue.delete(group);
        const { epoch, groups, postponed = [] } = await call('/api/groups/fetch', identity, { groups: Object.fromEntries(asked) });
        for (const group of postponed) queue.set(group, asked.get(group));
        for (const part of groups) {
            if (!isAnswer(part)) {
                console.warn('[Sync] The server sent something unreadable about a group');
                continue;
            }
            const answer = joinParts(begun.get(part.group), part);
            answered.add(answer.group);
            const rest = answer.more && restOf(answer, wanted.get(answer.group));
            if (rest && answer.parts < MAX_PARTS) {
                begun.set(answer.group, answer);
                queue.set(answer.group, rest);
                continue;
            }
            begun.delete(answer.group);
            if (rest) {
                console.warn(`[Sync] ${answer.group} is too large to read`);
                continue;
            }
            const next = await apply(answer, epoch);
            if (answer.more && next) queue.set(answer.group, next);
        }
    }
    return answered;
}

const LISTS = ['entries', 'states', 'ended', 'accepts', 'requests'];
const isObject = value => value !== null && typeof value === 'object';

/** @param {*} part @returns {boolean} */
const isAnswer = part => isObject(part) && typeof part.group === 'string'
    && LISTS.every(field => part[field] === undefined || (Array.isArray(part[field]) && part[field].every(isObject)));

/** @param {object|undefined} before the parts of an answer that came already @param {object} part @returns {object} */
function joinParts(before, part) {
    const join = field => (part[field] ? { [field]: [...(before?.[field] ?? []), ...part[field]] } : {});
    return { ...part, ...join('entries'), ...join('states'), parts: (before?.parts ?? 0) + 1 };
}

/** @param {object} answer @param {object} asked @returns {object|null} how to ask for the rest of what only counts whole */
function restOf({ start, entries, states }, asked) {
    if (start) return { last: entries.at(-1).id, starting: true };
    return states ? { ...asked, gv: parseObject(states.at(-1).state.text).gv } : null;
}

/**
 * @param {object[]} items
 * @param {object} identity
 * @returns {Promise<{results: object[], epoch: string}>} one result per item, in their order
 */
export async function pushItems(items, identity) {
    const results = [];
    let epoch;
    let batch = [];
    let bytes = 0;
    const send = async () => {
        if (!batch.length) return;
        const answer = await call('/api/groups/push', identity, { items: batch });
        results.push(...answer.results);
        epoch = answer.epoch;
        batch = [];
        bytes = 0;
    };
    for (const item of items) {
        const size = JSON.stringify(item).length;
        if (batch.length === MAX_ITEMS_PER_PUSH || bytes + size > MAX_PUSH_BYTES) await send();
        batch.push(item);
        bytes += size;
    }
    await send();
    return { results, epoch };
}

/**
 * @param {string} group
 * @param {string} link
 * @param {string} secret
 * @param {string} sealedName
 * @param {object} identity
 * @returns {Promise<{status: string}>}
 */
export async function askToJoin(group, link, secret, sealedName, identity) {
    const request = await signValue(CONTEXTS.join, { group, link, npub: identity.publicKey, name: sealedName }, identity);
    return call(`/api/groups/${group}/join`, identity, { request, proof: await joinProof(secret, request.text) });
}

const reported = new Set();

/** Each reason is reported once per group, so that many bad entries don't become as many requests. @param {string} group @param {string} reason @param {object} identity */
export function reportProblem(group, reason, identity) {
    if (reported.has(`${group} ${reason}`)) return;
    reported.add(`${group} ${reason}`);
    console.warn(`[Sync] ${group}: ${reason}`);
    api('/api/sync/verify-fail', { method: 'POST', identity, body: { group, reason } }).catch(() => {});
}
