import { openChartsDb, CHARTS, TEAMS } from './chartsDb.js';
import { currentNameOf } from './init.js';
import { cleanName, linkFragment, newLinkId, newNonce, newTeamLinkSecret, teamGroupId } from './groupFormats.js';
import { addLink, addMembers, deleteGroup, directRole, removeFromGroup, removeLink, setRole } from './groupState.js';
import { stateOf } from './groupStream.js';
import { leaveItem } from './groupWrite.js';
import { pushItems } from './groupNetwork.js';
import { changeHeld, chartHolder, newRecord, readHeld, recordsOf, teamHolder, writeOwn } from './groupStore.js';
import { changeGroup, catchUp, createGroup, flush, GroupRefused, scheduleFlush, sendAccept } from './groupSync.js';
import { LINK_DAYS } from './sharing.js';
import { joinUrl } from '../SCC/util/pages.js';

// Teams: Docs/marmot-state-sync.md, Teams.

const NAME = '["team"]';
const memberKey = npub => JSON.stringify(['member', npub]);
const linkKey = id => JSON.stringify(['link', id]);
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** @param {object} identity @param {string} team @returns {import('./groupStore.js').Holder} */
const held = (identity, team) => teamHolder(identity.publicKey, team);

/** @param {import('./groupStore.js').Holder} holder @param {Record<string, *>} pieces undefined to delete one */
async function writeTeam(holder, pieces) {
    await writeOwn(holder, content => new Map(Object.entries(pieces)
        .filter(([key, value]) => JSON.stringify(content.pieces[key]) !== JSON.stringify(value))
        .map(([key, value]) => [key, value === undefined ? null : JSON.stringify(value)])));
}

/**
 * @param {string} name
 * @param {string[]} npubs
 * @param {object} identity
 * @returns {Promise<string>} the team's ID
 */
export async function createTeam(name, npubs, identity) {
    const nonce = newNonce();
    const team = await teamGroupId(identity.publicKey, nonce);
    const holder = held(identity, team);
    await changeHeld(holder, () => ({
        record: { ...newRecord({ id: holder.id, identityKey: identity.publicKey, kind: 'team', owner: null }), group: null }, content: holder.empty(),
    }));
    await writeTeam(holder, { [NAME]: { name: cleanName(name) }, [memberKey(identity.publicKey)]: cleanName(await currentNameOf(identity)) });
    await createGroup(holder, { group: team, kind: 'team', nonce }, identity);
    await sendAccept(holder, identity);
    if (npubs.length) await addToTeam(team, npubs, identity);
    return team;
}

/** @param {string} team @param {string} name @param {object} identity */
export async function renameTeam(team, name, identity) {
    await writeTeam(held(identity, team), { [NAME]: { name: cleanName(name) } });
    scheduleFlush(identity, 0);
}

/** @param {string} team @param {string[]} npubs @param {object} identity */
export const addToTeam = (team, npubs, identity) => changeGroup(held(identity, team), addMembers(npubs, 'member'), identity);

/** @param {string} team @param {string} npub @param {'admin'|'member'} role @param {object} identity */
export const setTeamRole = (team, npub, role, identity) => changeGroup(held(identity, team), setRole(npub, role), identity);

/** @param {string} team @param {string[]} npubs @param {object} identity @param {string[]} [links] to delete with them */
export const removeFromTeam = (team, npubs, identity, links = []) => changeGroup(held(identity, team), removeFromGroup(npubs, links), identity);

/** @param {string} team @param {object} identity */
export const deleteTeam = (team, identity) => changeGroup(held(identity, team), deleteGroup(), identity);

/**
 * The team's link: the one there is, unless it is about to expire.
 * @param {string} team
 * @param {object} identity
 * @returns {Promise<{url: string, expires: number}>}
 */
export async function teamLink(team, identity) {
    const holder = held(identity, team);
    const { record, content } = await readHeld(holder);
    const live = Object.entries(stateOf(record).links).find(([id, link]) => link.expires > nowSeconds() + 86400 && content.pieces[linkKey(id)]);
    const [id, expires] = live ? [live[0], live[1].expires] : [newLinkId(), nowSeconds() + LINK_DAYS * 86400];
    const secret = live ? content.pieces[linkKey(id)] : newTeamLinkSecret();
    if (!live) {
        // The other admins need the secret to check a request, so it is stored before the link can be used.
        await writeTeam(holder, { [linkKey(id)]: secret });
        await flush(identity);
        if (Object.keys((await readHeld(holder)).record.unsent).length) throw new GroupRefused({ status: 'unsent' });
        await changeGroup(holder, addLink(id, 'member', expires), identity);
    }
    const { gv, hash } = (await readHeld(holder)).record.states.at(-1);
    return { url: joinUrl(team, id, linkFragment({ kind: 'team', gv, hash, secret })), expires };
}

/** @param {string} team @param {string} link @param {object} identity */
export async function deleteTeamLink(team, link, identity) {
    await changeGroup(held(identity, team), removeLink(link), identity);
    await writeTeam(held(identity, team), { [linkKey(link)]: undefined });
    scheduleFlush(identity, 0);
}

/** @param {string} team @param {object} identity @returns {Promise<object[]>} records of the identity's own charts that list the team */
async function ownChartsIn(team, identity) {
    return (await recordsOf(identity)).filter(r => r.kind === 'chart' && !r.ended && r.owner === identity.publicKey && stateOf(r)?.teams[team]);
}

/**
 * The charts shared with a team that this browser holds, the identity's own included.
 * @param {string} team
 * @param {object} identity
 * @returns {Promise<{id: string, name: string, owner: string, state: import('./groupState.js').GroupState, unsent: boolean}[]>}
 */
export async function chartsOfTeam(team, identity) {
    const db = await openChartsDb();
    const records = (await recordsOf(identity)).filter(r => r.kind === 'chart' && !r.ended && stateOf(r)?.teams[team]);
    return Promise.all(records.map(async r => ({
        id: r.id, name: (await db.get(CHARTS, r.id))?.chartName ?? '', owner: r.owner, state: stateOf(r), unsent: Object.keys(r.unsent).length > 0,
    })));
}

/**
 * How someone still has a chart without one of the ways in.
 * @param {import('./groupState.js').GroupState} state
 * @param {string} npub
 * @param {string|null} without a team, or null for their direct membership
 * @param {object[]} teams as `listTeams` gives them
 * @returns {{role: string, team?: string}|null}
 */
export function otherWayIn(state, npub, without, teams) {
    if (state.owner === npub) return { role: 'edit' };
    const ways = [];
    if (without && state.members[npub]) ways.push({ role: state.members[npub].role });
    for (const team of teams) {
        if (team.id !== without && state.teams[team.id] && team.members.some(m => m.npub === npub && !m.left)) ways.push({ role: state.teams[team.id].role, team: team.name });
    }
    return ways.find(way => way.role === 'edit') ?? ways[0] ?? null;
}

/**
 * Leave a team: its charts stop being shared with it first, and an admin becomes a member first.
 * @param {string} team
 * @param {object} identity
 */
export async function leaveTeam(team, identity) {
    const holder = held(identity, team);
    for (const { id } of await ownChartsIn(team, identity)) await changeGroup(chartHolder(id), removeFromGroup([team]), identity);
    if (directRole(stateOf((await readHeld(holder)).record), identity.publicKey) === 'admin') await setTeamRole(team, identity.publicKey, 'member', identity);
    const { record } = await readHeld(holder);
    const { results: [result] } = await pushItems([await leaveItem(record, identity)], identity);
    if (result.status !== 'ok') throw new GroupRefused(result);
    await catchUp([record], identity);
}

/**
 * The teams an identity is in, for the contacts window.
 * @param {object} identity
 * @param {Map<string, import('./contacts.js').Contact>} contacts
 * @returns {Promise<object[]>}
 */
export async function listTeams(identity, contacts) {
    const rows = (await (await openChartsDb()).getAll(TEAMS)).filter(r => r.identityKey === identity.publicKey && r.state && !r.ended);
    return rows.map((record) => {
        const state = stateOf(record);
        const { pieces } = record.content;
        const isAdmin = directRole(state, identity.publicKey, record.left) === 'admin';
        return {
            id: record.group, record, isAdmin, name: pieces[NAME]?.name ?? '',
            members: Object.entries(state.members).map(([npub, member]) => ({
                npub, role: member.role, via: member.via, you: npub === identity.publicKey,
                name: contacts.get(npub)?.label || pieces[memberKey(npub)] || contacts.get(npub)?.name || '',
                accepted: npub === identity.publicKey || (isAdmin ? record.accepts[npub]?.since === member.since : !!pieces[memberKey(npub)]),
                left: !directRole(state, npub, record.left),
            })).filter(member => isAdmin || member.accepted),
            links: Object.entries(state.links).map(([id, link]) => ({ id, ...link, expired: link.expires < nowSeconds() })),
            requests: record.requests.map(request => ({ ...request, contact: contacts.get(request.npub) ?? null, wasHere: state.gone.includes(request.npub) })),
        };
    }).sort((a, b) => a.name.localeCompare(b.name));
}
