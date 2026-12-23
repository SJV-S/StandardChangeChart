import { copyText, createToast } from './toaster.js';
import { openPublishDialog } from './galleryDialogs.js';
import { openPublicLinkDialog } from './publicLinkDialog.js';
import {
    showDialog, list, row, pickRow, segments, button, roleSelect, nameCell, avatar, teamIcon, pickedValues,
    whileBusy, charts, people, ROLE_NAMES
} from './dialog.js';
import { attempt } from './sharingErrors.js';
import { confirmRemoval } from './sharingConfirms.js';
import { escapeHtml } from '../util/dom.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { accessTo, approveRequests, changeRole, chartLink, refuseRequest, shareCharts } from '../../Server/sharing.js';
import { listTeams, teamLink } from '../../Server/teams.js';
import { contactsOf, shortKey, shownName } from '../../Server/contacts.js';
import { chartHolder, teamHolder } from '../../Server/groupStore.js';

/**
 * @param {{id: string, name: string}[]} targets
 * @param {object} identity
 */
export async function openShareDialog(targets, identity) {
    const contacts = await contactsOf(identity);
    const only = targets.length === 1 ? targets[0] : null;
    const access = only && await accessTo(only.id, identity, contacts);
    const has = id => access?.members.some(m => m.npub === id) || access?.teams.some(t => t.id === id);
    const teams = (await listTeams(identity, contacts)).filter(team => !has(team.id));
    const free = [...contacts.values()].filter(contact => !has(contact.npub));
    let role = 'view';
    let chosen = [];
    const allowShare = () => { document.querySelector('[data-dialog] [data-act=share]').disabled = !pickedValues().length; };

    const dialog = showDialog({
        draw: () => ({
            title: only ? 'Share chart' : `Share ${charts(targets.length)}`,
            body: `<div class="contents" data-change="pick">${list([
                ...teams.map(team => pickRow(`team:${team.id}`, team.name, teamIcon, people(team.members.filter(m => m.accepted).length))),
                ...free.map(contact => pickRow(contact.npub, shownName(contact), avatar(contact.npub))),
            ], contacts.size || teams.length ? 'Everyone in your contacts is already on this chart.' : 'No contacts yet. Copy a link to share with someone.')}</div>`
                + segments('role', Object.entries(ROLE_NAMES), role, 'mt-4'),
            foot: (only ? button('Copy link', 'copyLink', { extra: 'modal-footer-start' }) : '') + button('Share', 'share', { kind: 'primary' })
                + `<div class="w-full mt-3 pt-3 border-t border-gray-200 flex gap-2">${only ? button('Public link', 'publicLink', { extra: 'flex-1' }) : ''}${button('Publish to gallery', 'publish', { extra: 'flex-1' })}</div>`,
        }),
        on: {
            role(value) {
                chosen = pickedValues();
                role = value;
                dialog.redraw();
                tick(chosen);
                allowShare();
            },
            pick: allowShare,
            publish: (_, element) => whileBusy(element, async () => {
                dialog.close();
                await openPublishDialog(targets, identity);
            }),
            publicLink: (_, element) => whileBusy(element, () => openPublicLinkDialog(only.id, identity, element, () => dialog.close())),
            copyLink(_, element) {
                whileBusy(element, () => attempt(async () => {
                    const { url } = await chartLink(only.id, role, identity);
                    dialog.close();
                    await copyText(url, `${ROLE_NAMES[role]} link copied. You approve who joins.`);
                    changed(only.id);
                }, { anchor: element, chartId: only.id }));
            },
            share(_, element) {
                const picked = pickedValues();
                if (!picked.length) return;
                const who = {
                    people: picked.filter(value => !value.startsWith('team:')), teams: picked.filter(value => value.startsWith('team:')).map(value => value.slice(5)), role,
                };
                whileBusy(element, () => attempt(async () => {
                    const already = await shareCharts(targets.map(t => t.id), who, identity);
                    dialog.close();
                    createToast({ message: sharedMessage(targets, who, already, contacts, teams), duration: 5000, position: 'top-right' });
                    for (const { id } of targets) changed(id);
                }, { anchor: element, ...(only ? { chartId: only.id } : {}) }));
            },
        },
    });
    allowShare();
}

/** @param {string[]} values */
function tick(values) {
    for (const input of document.querySelectorAll('[data-dialog] [name=pick]')) input.checked = values.includes(input.value);
}

/** @param {string} chartId */
const changed = chartId => eventBus.emit(EVENTS.SYNC_GROUPS_CHANGED, { chartId });

function sharedMessage(targets, who, already, contacts, teams) {
    const ids = [...who.people, ...who.teams];
    const nameOf = id => teams.find(team => team.id === id)?.name ?? shownName(contacts.get(id));
    const what = targets.length === 1 ? targets[0].name : charts(targets.length);
    const first = `${what} shared with ${ids.length > 2 ? `${ids.length} people and teams` : ids.map(nameOf).join(' and ')}`;
    if (!already.size) return first;
    const repeats = already.size > 2 ? `${already.size} of them already had some of the charts`
        : [...already].map(([id, n]) => `${nameOf(id)} already had ${n === targets.length ? (n === 1 ? 'it' : 'all of them') : `${n} of them`}`).join('. ');
    return `${first}. ${repeats}.`;
}

/**
 * Everyone on a chart, with their roles.
 * @param {string} chartId
 * @param {object} identity
 */
export async function openPeopleList(chartId, identity) {
    let access;
    const load = async () => { access = await accessTo(chartId, identity, await contactsOf(identity)); };
    await load();
    const dialog = showDialog({
        draw: () => ({
            title: 'Who has access',
            body: list([
                ...access.teams.map(team => row(team.name, teamIcon + nameCell(team.name) + roleSelect('role', team.id, team.role, team.name))),
                ...access.members.map(m => row(personName(m), avatar(m.npub) + nameCell(personName(m), m.accepted ? '' : 'Invited') + roleSelect('role', m.npub, m.role, personName(m)))),
            ], 'Nobody else has this chart.'),
        }),
        on: {
            role: async (id, element) => {
                await chooseRole(chartId, id, element, access, identity);
                await load();
                dialog.redraw();
            },
        },
    });
}

/** @param {{npub: string, name: string}} person @returns {string} */
export const personName = ({ npub, name }) => name || shortKey(npub);

/**
 * What a role menu does: change the role, or ask before removing.
 * @param {string} chartId
 * @param {string} id a person or team
 * @param {HTMLSelectElement} element
 * @param {object} access
 * @param {object} identity
 */
export async function chooseRole(chartId, id, element, access, identity) {
    const listed = access.members.find(m => m.npub === id) ?? access.teams.find(t => t.id === id);
    if (element.value === 'remove') {
        element.value = listed.role;
        await confirmRemoval(chartId, id, element, access, identity);
        return;
    }
    if (!await attempt(() => changeRole(chartId, id, element.value, identity), { anchor: element, chartId })) element.value = listed.role;
    changed(chartId);
}

/** @param {{contact: ?object, wasHere: boolean}} request @returns {string[]} */
export const requestNotes = ({ contact, wasHere }) => [...(contact ? [] : ['Not in your contacts']), ...(wasHere ? ['Was here before'] : [])];

/**
 * People asking to join a chart or a team.
 * @param {{chartId?: string, team?: string}} target
 * @param {object} identity
 */
export async function openRequests({ chartId, team }, identity) {
    const holder = team ? teamHolder(identity.publicKey, team) : chartHolder(chartId);
    let requests;
    const load = async () => {
        const contacts = await contactsOf(identity);
        ({ requests } = team ? (await listTeams(identity, contacts)).find(t => t.id === team) : await accessTo(chartId, identity, contacts));
    };
    await load();
    const answer = async (element, action) => {
        await whileBusy(element, () => attempt(action, { anchor: element, chartId }));
        await load();
        if (chartId) changed(chartId);
        if (requests.length) dialog.redraw();
        else dialog.close();
    };
    const dialog = showDialog({
        draw: () => ({
            title: requests.length === 1 ? '1 person wants to join' : `${requests.length} want to join`,
            body: `<div class="max-h-72 overflow-y-auto -mx-2 px-2 flex flex-col gap-2" data-scroll>${requests.map(request => row(personName(request), `
                <span class="flex-1 min-w-0"><span class="block truncate">${escapeHtml(personName(request))}</span>
                ${[...(team ? [] : [ROLE_NAMES[request.role]]), ...requestNotes(request)].map(note => `<span class="block text-xs text-gray-500">${note}</span>`).join('')}</span>
                ${button('Refuse', 'refuse', { kind: 'quiet', value: request.npub, extra: 'px-2' })}${button('Approve', 'approve', { value: request.npub, extra: 'px-2' })}`)).join('')}</div>`,
            foot: requests.length > 1 ? button('Approve all', 'approveAll', { kind: 'primary' }) : '',
        }),
        on: {
            refuse: (npub, element) => answer(element, () => refuseRequest(holder, npub, identity)),
            approve: (npub, element) => answer(element, () => approveRequests(holder, [npub], identity)),
            approveAll: (_, element) => answer(element, () => approveRequests(holder, requests.map(r => r.npub), identity)),
        },
    });
}

/** @param {string} team @param {object} identity @param {HTMLElement} anchor */
export async function copyTeamLink(team, identity, anchor) {
    await attempt(async () => copyText((await teamLink(team, identity)).url, 'Team link copied. An admin approves who joins.'), { anchor });
}

