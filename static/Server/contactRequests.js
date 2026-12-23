import { META, openChartsDb } from './chartsDb.js';
import { addContacts, contactsOf } from './contacts.js';
import { isNostrKey } from './crypto.js';
import { cleanName, contactsGroupId, CONTEXTS, decryptNameFrom, encryptNameFor, readSigned, signValue } from './groupFormats.js';
import { pushItems } from './groupNetwork.js';
import { currentNameOf, UNNAMED } from './init.js';
import { loadServerClock, serverNow } from './serverClock.js';
import { eventBus, EVENTS } from '../SCC/eventBus.js';

// Telling people that this user added them, and what others sent: Docs/marmot-state-sync.md, Contacts.

/** @typedef {{npub: string, name: string, at: number, sig: string}} ContactRequest `name` is what they call themselves */
/** @typedef {{received: Record<string, ContactRequest>, answered: Record<string, number>, toSend: Record<string, number>}} Requests by public key */

const requestsKey = identity => `contactRequests:${identity.publicKey}`;
const asRequests = stored => ({ received: {}, answered: {}, toSend: {}, ...stored });

/** @param {object} identity @returns {Promise<Requests>} */
const requestsOf = async identity => asRequests(await (await openChartsDb()).get(META, requestsKey(identity)));

/** @param {object} identity @param {(requests: Requests) => void} change */
async function changeRequests(identity, change) {
    const tx = (await openChartsDb()).transaction([META], 'readwrite');
    const requests = asRequests(await tx.objectStore(META).get(requestsKey(identity)));
    change(requests);
    tx.objectStore(META).put(requests, requestsKey(identity));
    await tx.done;
}

/**
 * People who added this identity and aren't in its contacts, waiting for an answer.
 * @param {object} identity
 * @returns {Promise<ContactRequest[]>}
 */
export async function contactRequestsOf(identity) {
    const contacts = await contactsOf(identity);
    return Object.values((await requestsOf(identity)).received).filter(({ npub }) => !contacts.has(npub));
}

/**
 * Add someone whose code the user has, and let them know. The request goes out with the next flush.
 * @param {import('./contacts.js').Contact} person
 * @param {object} identity
 * @returns {Promise<boolean>} whether they are asked: not when they added this identity first
 */
export async function addByCode(person, identity) {
    const { npub } = person;
    const addedFirst = (await contactRequestsOf(identity)).find(request => request.npub === npub);
    await addContacts([{ ...person, name: person.name || addedFirst?.name || '' }], identity);
    if (addedFirst) {
        await settle([addedFirst], identity);
        return false;
    }
    await loadServerClock();
    await changeRequests(identity, ({ toSend }) => { toSend[npub] = Math.floor(serverNow()); });
    eventBus.emit(EVENTS.SYNC_UNSENT_CHANGES, { identity });
    return true;
}

/**
 * Send the requests that wait. One the server refuses stays for later.
 * @param {object} identity
 * @param {Set<string>} refusedBefore whom not to try again now; the refused ones are added
 * @returns {Promise<Set<string>>} the server's reasons for refusing
 */
export async function sendContactRequests(identity, refusedBefore) {
    const contacts = await contactsOf(identity);
    const waiting = Object.entries((await requestsOf(identity)).toSend).filter(([npub]) => !refusedBefore.has(npub));
    const due = waiting.filter(([npub]) => contacts.has(npub));
    const done = waiting.filter(([npub]) => !contacts.has(npub));
    const reasons = new Set();
    if (due.length) {
        const name = await currentNameOf(identity);
        const items = await Promise.all(due.map(async ([npub, at]) => ({
            type: 'contact_request',
            request: await signValue(CONTEXTS.contact, {
                npub: identity.publicKey, to: npub, name: await encryptNameFor(name === UNNAMED ? '' : cleanName(name), identity, npub, await contactsGroupId(npub)), at,
            }, identity),
        })));
        const { results } = await pushItems(items, identity);
        for (const [i, { status }] of results.entries()) {
            if (status === 'ok') {
                done.push(due[i]);
                continue;
            }
            refusedBefore.add(due[i][0]);
            reasons.add(status);
        }
    }
    if (done.length) await changeRequests(identity, ({ toSend }) => { for (const [npub, at] of done) if (toSend[npub] === at) delete toSend[npub]; });
    return reasons;
}

/**
 * Take over the requests the server lists. Those from people already in the contacts are answered without asking the user.
 * @param {object[]|undefined} listed undefined from a server that doesn't know them yet
 * @param {object} identity
 * @returns {Promise<boolean>} whether what waits for the user changed
 */
export async function takeContactRequests(listed, identity) {
    if (!Array.isArray(listed)) return false;
    const contacts = await contactsOf(identity);
    const { received: before } = await requestsOf(identity);
    const read = (await Promise.all(listed.map(signed => readRequest(signed, before[signed?.npub], identity)))).filter(Boolean);
    let changed = false;
    await changeRequests(identity, (requests) => {
        const isNew = ({ npub, at }) => !contacts.has(npub) && !(at <= requests.answered[npub]);
        const received = Object.fromEntries(read.filter(isNew).map(request => [request.npub, request]));
        changed = JSON.stringify(received) !== JSON.stringify(requests.received);
        requests.received = received;
    });
    await settle(read.filter(({ npub }) => contacts.has(npub)), identity);
    return changed;
}

/** @returns {Promise<ContactRequest|null>} null for one that its sender didn't sign for this identity */
async function readRequest(signed, before, identity) {
    if (before && before.sig === signed.sig) return before;
    if (!isNostrKey(signed?.npub) || signed.npub === identity.publicKey) return null;
    const { npub, sig } = signed;
    const request = await readSigned(CONTEXTS.contact, signed, npub).catch(() => null);
    if (request?.npub !== npub || request.to !== identity.publicKey || !Number.isSafeInteger(request.at)) return null;
    const name = await decryptNameFrom(request.name, identity, npub, await contactsGroupId(identity.publicKey)).catch(() => '');
    return { npub, name: cleanName(name), at: request.at, sig };
}

/** @param {ContactRequest[]} requests from people who are in the contacts now @param {object} identity */
async function settle(requests, identity) {
    if (!requests.length) return;
    await forget(requests, identity);
    // The next refresh tells the server when this doesn't: it finds them in the contacts.
    await pushItems(requests.map(({ npub }) => ({ type: 'contact_answer', npub })), identity).catch(err => console.warn('[Contacts] Answered later:', err));
}

/** @param {ContactRequest[]} requests @param {object} identity */
const forget = (requests, identity) => changeRequests(identity, ({ received, answered }) => {
    for (const { npub, at } of requests) {
        delete received[npub];
        answered[npub] = Math.max(at, answered[npub] ?? 0);
    }
});

/** @param {string[]} npubs @param {object} identity @returns {Promise<ContactRequest[]>} those now in the contacts */
export async function acceptContactRequests(npubs, identity) {
    const accepted = (await contactRequestsOf(identity)).filter(({ npub }) => npubs.includes(npub));
    await addContacts(accepted, identity);
    await settle(accepted, identity);
    return accepted;
}

/**
 * Turn people down. They aren't told, and the server keeps later requests of theirs from this identity.
 * @param {string[]} npubs
 * @param {object} identity
 */
export async function declineContactRequests(npubs, identity) {
    const declined = (await contactRequestsOf(identity)).filter(({ npub }) => npubs.includes(npub));
    await pushItems(declined.map(({ npub }) => ({ type: 'contact_answer', npub, declined: true })), identity);
    await forget(declined, identity);
}
