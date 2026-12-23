import { contactsHolder, newRecord, readHeld, changeHeld, writeOwn } from './groupStore.js';
import { cleanName } from './groupFormats.js';
import { isNostrKey } from './crypto.js';
import { eventBus, EVENTS } from '../SCC/eventBus.js';

// An identity's contact list: Docs/marmot-state-sync.md, Contacts.

/** @typedef {{npub: string, name: string, label?: string}} Contact */

const keyOf = npub => JSON.stringify(['contact', npub]);

/** @param {Contact} contact @returns {string} */
export const shownName = ({ npub, name, label }) => label || name || shortKey(npub);

/** @param {string} key @returns {string} */
export const shortKey = key => `${key.slice(0, 6)}…${key.slice(-4)}`;

/**
 * @param {object} identity
 * @returns {Promise<Map<string, Contact>>} by key, in the order of their shown names
 */
export async function contactsOf(identity) {
    const { content } = await readHeld(contactsHolder(identity.publicKey));
    const contacts = Object.entries(content?.pieces ?? {}).map(([key, value]) => ({ npub: JSON.parse(key)[1], ...value }))
        .filter(({ npub }) => npub !== identity.publicKey);
    contacts.sort((a, b) => shownName(a).localeCompare(shownName(b)));
    return new Map(contacts.map(contact => [contact.npub, contact]));
}

/**
 * Add people to the list, or bring the names they gave up to date. A label that is already there stays.
 * @param {Contact[]} people
 * @param {object} identity
 */
export async function addContacts(people, identity) {
    const holder = contactsHolder(identity.publicKey);
    const added = people.filter(({ npub }) => isNostrKey(npub) && npub !== identity.publicKey);
    if (!added.length) return;
    await startList(holder, identity);
    await writeContacts(holder, identity, (pieces) => {
        const changes = new Map();
        for (const { npub, name, label } of added) {
            const before = pieces[keyOf(npub)];
            const next = { name: cleanName(name) || before?.name || '', ...(label || before?.label ? { label: cleanName(label) || before.label } : {}) };
            if (JSON.stringify(next) !== JSON.stringify(before)) changes.set(keyOf(npub), JSON.stringify(next));
        }
        return changes;
    });
}

/** @param {import('./groupStore.js').Holder} holder @param {object} identity */
async function startList(holder, identity) {
    await changeHeld(holder, ({ record }) => (record ? null : {
        record: newRecord({ id: identity.publicKey, identityKey: identity.publicKey, kind: 'contacts' }), content: holder.empty(),
    }));
}

/**
 * Keep an identity's own name in its list, from where its other devices take it.
 * @param {object} identity
 * @param {string} name
 */
export async function keepOwnName(identity, name) {
    const holder = contactsHolder(identity.publicKey);
    const own = JSON.stringify({ name: cleanName(name) });
    await startList(holder, identity);
    await writeContacts(holder, identity, pieces => (JSON.stringify(pieces[keyOf(identity.publicKey)]) === own ? new Map() : new Map([[keyOf(identity.publicKey), own]])));
}

/** @param {object} identity @returns {Promise<string|undefined>} the name its own list has for it, when it was changed on any device */
export async function ownNameOf(identity) {
    const { content } = await readHeld(contactsHolder(identity.publicKey));
    return content?.pieces[keyOf(identity.publicKey)]?.name;
}

/**
 * @param {Map<string, string>} names by key, as the people themselves gave them
 * @param {object} identity
 */
export async function updateContactNames(names, identity) {
    const contacts = await contactsOf(identity);
    await addContacts([...names].filter(([npub, name]) => name && contacts.has(npub)).map(([npub, name]) => ({ npub, name })), identity);
}

/** @param {string} npub @param {string} label empty to show the name they gave @param {object} identity */
export async function labelContact(npub, label, identity) {
    await writeContacts(contactsHolder(identity.publicKey), identity, (pieces) => {
        const before = pieces[keyOf(npub)];
        const text = cleanName(label);
        if (!before || (before.label ?? '') === text) return new Map();
        return new Map([[keyOf(npub), JSON.stringify({ name: before.name, ...(text && text !== before.name ? { label: text } : {}) })]]);
    });
}

/** @param {string} npub @param {object} identity */
export async function deleteContact(npub, identity) {
    await writeContacts(contactsHolder(identity.publicKey), identity, pieces => (pieces[keyOf(npub)] ? new Map([[keyOf(npub), null]]) : new Map()));
}

async function writeContacts(holder, identity, changesFor) {
    if (await writeOwn(holder, content => changesFor(content.pieces))) eventBus.emit(EVENTS.SYNC_UNSENT_CHANGES, { identity });
}
