import { CHARTS, openChartsDb } from './chartsDb.js';
import { chartGroupId, chartLinkSecret, cleanName, encryptNameFor, encryptNameForTeam, linkFragment, newLinkId } from './groupFormats.js';
import { addLink, addMembers, allOf, deleteGroup, directRole, listTeam, removeFromGroup, removeLink, setRole, stopSharing } from './groupState.js';
import { stateOf, teamsGivingAccess } from './groupStream.js';
import { askToJoin, pushItems } from './groupNetwork.js';
import { leaveItem } from './groupWrite.js';
import { chartHolder, changeHeld, changeRecord, readHeld, removeChart, roleIn, teamsOf } from './groupStore.js';
import { switchCharts } from './protocol7.js';
import { withoutMessages } from '../SCC/storage/messages.js';
import { isFromProtocol7 } from '../SCC/storage/pieces.js';
import { changeGroup, changeWaiting, createGroup, dropChart, flush, refreshChart, scheduleFlush, tellEveryTab, Unreadable, writeNames } from './groupSync.js';
import { addContacts } from './contacts.js';
import { joinUrl } from '../SCC/util/pages.js';
import { EVENTS } from '../SCC/eventBus.js';

// What people do with a chart's group: Docs/marmot-state-sync.md, Sharing.

export const LINK_DAYS = 14;

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** @param {string} chartId @param {object} identity @returns {Promise<import('./groupStore.js').Holder>} of a chart that has a group */
async function sharedHolder(chartId, identity) {
    const holder = chartHolder(chartId);
    let { record, content } = await readHeld(holder);
    if (isFromProtocol7(content)) {
        await switchCharts(identity, { only: chartId });
        ({ record, content } = await readHeld(holder));
        if (!record?.group && record?.stopped === 'behind') throw new Unreadable('behind');
    }
    if (!record?.group) await createGroup(holder, { group: await chartGroupId(identity.publicKey, chartId), kind: 'chart' }, identity);
    return holder;
}

/**
 * Share charts with people and teams. Someone already on a chart keeps their role, or gets a higher one.
 * @param {string[]} chartIds
 * @param {{people?: string[], teams?: string[], role: 'view'|'edit'}} who
 * @param {object} identity
 * @returns {Promise<Map<string, number>>} for each person and team, how many of the charts they already had
 */
export async function shareCharts(chartIds, { people = [], teams = [], role }, identity) {
    const already = new Map();
    for (const chartId of chartIds) {
        const holder = await sharedHolder(chartId, identity);
        const state = stateOf((await readHeld(holder)).record);
        const listed = id => state.members[id] ?? state.teams[id];
        const ids = [...people, ...teams];
        for (const id of ids) if (listed(id)) already.set(id, (already.get(id) ?? 0) + 1);
        const added = people.filter(id => !listed(id));
        const changes = [
            ...(added.length ? [addMembers(added, role)] : []),
            ...teams.filter(id => !listed(id)).map(id => listTeam(id, role)),
            ...(role === 'edit' ? ids.filter(id => listed(id)?.role === 'view').map(id => setRole(id, 'edit')) : []),
        ];
        if (changes.length) await changeGroup(holder, allOf(changes), identity);
        if (teams.length) await writeNames(holder, identity);
    }
    scheduleFlush(identity, 0);
    return already;
}

/**
 * The link for one role: the one there is, unless it is about to expire.
 * @param {string} chartId
 * @param {'view'|'edit'} role
 * @param {object} identity
 * @returns {Promise<{url: string, expires: number}>}
 */
export async function chartLink(chartId, role, identity) {
    const holder = await sharedHolder(chartId, identity);
    const { record } = await readHeld(holder);
    const live = Object.entries(stateOf(record).links).find(([, link]) => link.role === role && link.expires > nowSeconds() + 86400);
    const [id, expires] = live ? [live[0], live[1].expires] : [newLinkId(), nowSeconds() + LINK_DAYS * 86400];
    if (!live) await changeGroup(holder, addLink(id, role, expires), identity);
    const secret = await chartLinkSecret(identity, record.group, id);
    return { url: joinUrl(record.group, id, linkFragment({ kind: 'chart', owner: identity.publicKey, secret })), expires };
}

/** @param {string} chartId @param {string} link @param {object} identity */
export const deleteChartLink = (chartId, link, identity) => changeGroup(chartHolder(chartId), removeLink(link), identity);

/** @param {string} chartId @param {string} id a person or team @param {'view'|'edit'} role @param {object} identity */
export const changeRole = (chartId, id, role, identity) => changeGroup(chartHolder(chartId), setRole(id, role), identity);

/**
 * @param {string} chartId
 * @param {string[]} ids people and teams
 * @param {object} identity
 * @param {string[]} [links] to delete with them
 */
export const removeFromChart = (chartId, ids, identity, links = []) => changeGroup(chartHolder(chartId), removeFromGroup(ids, links), identity);

/** @param {string} chartId @param {object} identity */
export const stopSharingChart = (chartId, identity) => changeGroup(chartHolder(chartId), stopSharing(), identity);

/**
 * Ask to join through a link, and wait for the answer.
 * @param {string} group
 * @param {string} link
 * @param {import('./groupFormats.js').LinkFragment} target
 * @param {string} name
 * @param {object} identity
 * @returns {Promise<string>} 'ok', 'member', 'link' when the link is gone, or 'too_many'
 */
export async function joinThroughLink(group, link, target, name, identity) {
    const sealed = target.kind === 'chart'
        ? await encryptNameFor(cleanName(name), identity, target.owner, group) : await encryptNameForTeam(cleanName(name), target.secret, group);
    const { status } = await askToJoin(group, link, target.secret, sealed, identity);
    if (status === 'ok') {
        await changeWaiting(identity, (waiting) => {
            waiting[group] = {
                group, kind: target.kind, ...(target.kind === 'chart' ? { owner: target.owner } : { startAt: { gv: target.gv, hash: target.hash } }),
            };
        });
    }
    return status;
}

/**
 * Let people who asked in, with the role of the link they came through, and add them to the contacts.
 * @param {import('./groupStore.js').Holder} holder a chart's or a team's
 * @param {string[]} npubs
 * @param {object} identity
 */
export async function approveRequests(holder, npubs, identity) {
    const { record } = await readHeld(holder);
    const approved = record.requests.filter(request => npubs.includes(request.npub));
    if (!approved.length) return;
    await changeGroup(holder, allOf(approved.map(({ npub, role, link }) => addMembers([npub], role, link))), identity);
    await addContacts(approved.map(({ npub, name }) => ({ npub, name })), identity);
}

/** @param {import('./groupStore.js').Holder} holder @param {string} npub @param {object} identity */
export async function refuseRequest(holder, npub, identity) {
    const { record } = await readHeld(holder);
    await pushItems([{ type: 'refuse', group: record.group, npub }], identity);
    await changeRecord(holder, { requests: record.requests.filter(request => request.npub !== npub) });
}

/**
 * Delete a chart for everyone, or leave one that someone else owns. The server hears of it at the next contact.
 * @param {string} chartId
 * @param {object} identity
 */
export async function removeOrLeaveChart(chartId, identity) {
    await removeOrLeaveHere(chartId, identity);
    await flush(identity).catch(err => console.warn('[Sync] Will retry:', err));
}

/**
 * The part of `removeOrLeaveChart` on this device; the next `flush` tells the server.
 * @param {string} chartId
 * @param {object} identity
 */
export async function removeOrLeaveHere(chartId, identity) {
    const { record } = await readHeld(chartHolder(chartId));
    if (!record?.group) {
        await removeHere(chartId);
        return;
    }
    if (record.ended) {
        await dropChart(record, record.ended);
        return;
    }
    if (record.identityKey !== identity.publicKey) {
        // Another of the user's accounts holds the chart here; only this one leaves.
        await pushItems([await leaveItem(record, identity)], identity);
        await changeRecord(chartHolder(chartId), { alsoOf: record.alsoOf.filter(key => key !== identity.publicKey) });
        return;
    }
    const state = stateOf(record);
    const pending = record.owner === identity.publicKey ? 'delete' : 'leave';
    const staysThroughTeam = pending === 'leave' && teamsGivingAccess(state, identity.publicKey, await teamsOf(identity)).length > 0;
    if (staysThroughTeam && !state.members[identity.publicKey]) return;
    await changeHeld(chartHolder(chartId), held => ({ record: { ...held.record, pending, unsent: staysThroughTeam ? held.record.unsent : {} }, content: held.content }));
    if (!staysThroughTeam) {
        await (await openChartsDb()).delete(CHARTS, chartId);
    }
}

/** Remove a chart that has no group. @param {string} chartId */
async function removeHere(chartId) {
    await removeChart(chartId);
    tellEveryTab(EVENTS.SYNC_CHART_REMOVED, { chartId });
}

/**
 * Move an owned chart to another of the user's identities, as a new chart. Everyone else keeps a copy of the old one.
 * @param {string} chartId
 * @param {object} target
 * @param {object} source
 * @param {(chart: object, identity: object) => Promise<string|null>} makeChart
 * @returns {Promise<string>} the new chart's ID
 * @throws when the chart couldn't be brought up to date or copied, which leaves it where it is; also when the copy was made but
 *     the server didn't confirm that the old one is deleted: the copy stays, since it may be all there is
 */
export async function moveChart(chartId, target, source, makeChart) {
    const holder = chartHolder(chartId);
    const { record: before } = await readHeld(holder);
    if (before?.group && !before.ended && !await refreshChart(chartId, source)) throw new Unreadable('behind');
    const { record, content } = await readHeld(holder);
    if (record?.group && !record.ended && record.stopped && record.stopped !== 'server_schema') throw new Unreadable(record.stopped);
    const newId = content && await makeChart({ ...content, notes: withoutMessages(content.notes) }, target);
    if (!newId) throw new Error('The chart could not be copied');
    if (record?.group && !record.ended) {
        await changeGroup(holder, deleteGroup({ moveEveryoneOut: true }), source);
        await dropChart((await readHeld(holder)).record, 'deleted');
    } else {
        await removeHere(chartId);
    }
    return newId;
}

/**
 * Everyone on a chart, for the Share tab.
 * @param {string} chartId
 * @param {object} identity
 * @param {Map<string, import('./contacts.js').Contact>} contacts
 * @returns {Promise<{role: string|null, owner: object, members: object[], teams: object[], links: object[], requests: object[], record: object}|null>}
 *     null for a chart without a group
 */
export async function accessTo(chartId, identity, contacts) {
    const { record, content } = await readHeld(chartHolder(chartId));
    const state = stateOf(record);
    if (!state) return null;
    const teams = await teamsOf(identity);
    const role = roleIn(record, teams);
    const isOwner = role === 'owner';
    const nameOf = id => contacts.get(id)?.label || record.accepts[id]?.name || content?.memberNames?.[id] || contacts.get(id)?.name || '';
    const members = Object.entries(state.members).map(([npub, member]) => ({
        npub, role: member.role, via: member.via, name: nameOf(npub), you: npub === identity.publicKey,
        accepted: isOwner ? record.accepts[npub]?.since === member.since : !!content?.memberNames?.[npub],
        left: !directRole(state, npub, record.left),
    })).filter(member => isOwner || member.accepted || member.you);
    return {
        record, role, members,
        owner: { npub: state.owner, name: contacts.get(state.owner)?.label || content?.ownerName || '', you: isOwner },
        teams: Object.entries(state.teams).map(([id, listed]) => ({ id, role: listed.role, name: teams.get(id)?.name || content?.teamNames?.[id] || '', member: teams.has(id) })),
        links: Object.entries(state.links).map(([id, link]) => ({ id, ...link, expired: link.expires < nowSeconds() })),
        requests: record.requests.map(request => ({
            ...request, contact: contacts.get(request.npub) ?? null, wasHere: state.gone.includes(request.npub),
        })),
    };
}


