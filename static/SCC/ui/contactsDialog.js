import { copyText, createToast } from './toaster.js';
import {
    showDialog, closeDialog, list, row, pickRow, segments, button, field, fieldValue, icon, linkRow, nameCell, avatar, teamIcon, pickedValues, quiet,
    roleSelect, whileBusy, charts, people, plural
} from './dialog.js';
import { attempt } from './sharingErrors.js';
import { confirmDeleteContact, confirmDeleteTeam, confirmLeaveTeam, confirmRemovalFromTeam } from './sharingConfirms.js';
import { openJoinLinkDialog } from './linkDialog.js';
import { qrSvg } from './qrCode.js';
import { copyTeamLink, openRequests, personName } from './shareDialogs.js';
import { contactCode, readCode } from '../util/codes.js';
import { escapeHtml } from '../util/dom.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { npubOf } from '../../Server/crypto.js';
import { currentNameOf, UNNAMED } from '../../Server/init.js';
import { addByCode } from '../../Server/contactRequests.js';
import { contactsOf, labelContact, shortKey, shownName } from '../../Server/contacts.js';
import { addToTeam, chartsOfTeam, createTeam, deleteTeamLink, listTeams, renameTeam, setTeamRole } from '../../Server/teams.js';

// The window in front draws itself again when sync brings changes to its groups.
let onGroupsChanged = null;
eventBus.subscribe(EVENTS.SYNC_GROUPS_CHANGED, () => onGroupsChanged?.());

/** @param {number} n @returns {string} */
const countBadge = text => `<span class="px-1.5 py-0.5 rounded text-xs font-semibold bg-brand-light text-brand-hover whitespace-nowrap">${text}</span>`;
/** @param {number} n @returns {string} */
export const requestBadge = n => countBadge(plural(n, 'request', 'requests'));
/** @param {number} n @returns {string} */
export const messageBadge = n => countBadge(plural(n, 'new message', 'new messages'));

const PLACE_LABEL = 'w-full btn btn-secondary mt-3';
const addButton = (label, act) => `<button type="button" class="${PLACE_LABEL}" data-act="${act}">${icon('plus')}${label}</button>`;

/**
 * The contacts window, and the windows it opens.
 * @param {object} identity
 * @param {{keepCopy: (chartId: string) => Promise<*>, tab?: 'people'|'teams'}} options
 */
export async function openContacts(identity, { keepCopy, tab = 'people' }) {
    let contacts;
    let teams;
    const load = async () => {
        contacts = await contactsOf(identity);
        teams = await listTeams(identity, contacts);
    };
    await load();
    const dialog = showDialog({
        wide: true,
        draw: () => ({
            title: 'Contacts',
            body: segments('tab', [['people', 'People'], ['teams', 'Teams']], tab, 'mb-3') + (tab === 'teams'
                ? list(teams.map(team => row(team.name, `${teamIcon}${nameCell(team.name)}${team.isAdmin && team.requests.length ? requestBadge(team.requests.length) : ''}${quiet(people(team.members.filter(m => m.accepted).length))}`, { act: 'team', value: team.id })),
                    'A team sees every chart shared with it.') + addButton('New team', 'newTeam')
                : list([...contacts.values()].map(contact => row(shownName(contact), avatar(contact.npub) + nameCell(shownName(contact)), { act: 'contact', value: contact.npub })),
                    'People you share charts with appear here.') + addButton('Add contact', 'addContact')),
            foot: button('Join with a link', 'joinLink', { extra: 'modal-footer-start' }) + button('Copy my contact code', 'copyCode')
                + `<button type="button" class="btn-icon" data-act="showCode" title="Show my contact code as a QR code" aria-label="Show my contact code as a QR code">${icon('qr')}</button>`,
        }),
        on: {
            tab: (value) => { tab = value; dialog.redraw(); },
            team: id => openTeam(id, identity, { keepCopy, onClose: refresh }),
            newTeam: () => openAddPeople(null, identity, { onDone: async (id) => { await refresh(); openTeam(id, identity, { keepCopy, onClose: refresh }); } }),
            contact: npub => openContact(contacts.get(npub), teams, identity, refresh),
            addContact: () => openAddContact(identity, refresh),
            joinLink: openJoinLinkDialog,
            copyCode: () => copyText(npubOf(identity.publicKey), 'Contact code copied'),
            showCode: () => showMyCode(identity),
        },
        onClose: () => { onGroupsChanged = null; eventBus.emit(EVENTS.SYNC_GROUPS_CHANGED); },
    });
    onGroupsChanged = refresh;
    async function refresh() {
        await load();
        onGroupsChanged = refresh;
        dialog.redraw();
    }
}

/** @param {object} contact @param {object[]} teams @param {object} identity @param {() => Promise<void>} refresh */
function openContact(contact, teams, identity, refresh) {
    const shared = teams.filter(team => team.members.some(m => m.npub === contact.npub)).map(team => team.name);
    const done = async () => { dialog.close(); await refresh(); };
    const dialog = showDialog({
        draw: () => ({
            title: 'Contact',
            body: field('contact-name', 'Name (only you see it)', shownName(contact)) + (shared.length ? `<p class="text-sm text-gray-500">In ${shared.map(escapeHtml).join(', ')}</p>` : ''),
            foot: button('Delete', 'remove', { kind: 'danger', extra: 'modal-footer-start' }) + button('Save', 'save', { kind: 'primary' }),
        }),
        on: {
            save: async () => { await labelContact(contact.npub, fieldValue('contact-name'), identity); await done(); },
            remove: async (_, element) => { if (await confirmDeleteContact(contact.npub, shownName(contact), element, identity)) await done(); },
        },
    });
}

/** @param {object} identity */
async function showMyCode(identity) {
    const name = await currentNameOf(identity);
    showDialog({
        draw: () => ({
            title: 'My contact code',
            body: `<div class="flex items-center justify-center gap-2 text-gray-700 font-semibold">${avatar(identity.publicKey)}<span class="min-w-0 truncate">${escapeHtml(name || UNNAMED)}</span></div>
                <div class="w-64 h-64 mx-auto mt-4 mb-2" role="img" aria-label="My contact code">${qrSvg(contactCode(identity.publicKey, name === UNNAMED ? '' : name))}</div>`,
        }),
    });
}

/**
 * @param {object} identity
 * @param {() => Promise<void>} refresh
 * @param {{npub: string, name: string}} [given] from a contact code this page was opened with
 */
export function openAddContact(identity, refresh, given) {
    const contactFrom = (text) => {
        const code = readCode(text);
        return code?.kind === 'contact' ? code : null;
    };
    showDialog({
        draw: () => ({
            title: 'Add contact',
            body: (given ? `<div class="flex items-center gap-2 mb-3 text-gray-700">${avatar(given.npub)}${nameCell(shortKey(given.npub))}</div>`
                : field('contact-code', 'Code they sent you', '', { maxLength: 500, placeholder: 'npub1…' })) + field('contact-name', 'Name', given?.name ?? ''),
            foot: button('Add', 'add', { kind: 'primary' }),
        }),
        on: {
            async add(_, element) {
                const contact = given ?? contactFrom(fieldValue('contact-code'));
                if (!contact || contact.npub === identity.publicKey) {
                    createToast({ message: contact ? 'This is your own code.' : 'This isn\'t a contact code.', type: 'refusal', anchor: element });
                    return;
                }
                const { npub, name } = contact;
                const typed = fieldValue('contact-name');
                const isAsked = await addByCode({ npub, name, ...(typed && typed !== name ? { label: typed } : {}) }, identity);
                closeDialog();
                const added = `${typed || name || shortKey(npub)} is in your contacts.`;
                createToast({ message: isAsked ? `${added} They get a request to add you too.` : added, duration: 5000, position: 'top-right' });
                await refresh();
            },
        },
    });
    document.getElementById('contact-code')?.addEventListener('input', ({ target }) => {
        const nameField = document.getElementById('contact-name');
        const name = contactFrom(target.value)?.name;
        if (name && !nameField.value) nameField.value = name;
    });
}

/**
 * Pick contacts for a team, or for a new one.
 * @param {object|null} team
 * @param {object} identity
 * @param {{onDone: (team: string) => Promise<void>}} options
 */
async function openAddPeople(team, identity, { onDone }) {
    const contacts = await contactsOf(identity);
    const free = [...contacts.values()].filter(contact => !team?.members.some(m => m.npub === contact.npub));
    showDialog({
        draw: () => ({
            title: team ? `Add to ${team.name}` : 'New team',
            body: (team ? '' : field('team-name', 'Name', '')) + list(free.map(contact => pickRow(contact.npub, shownName(contact), avatar(contact.npub))),
                contacts.size ? 'Everyone in your contacts is in this team.' : 'No contacts yet. You can add people later, or with a link.'),
            foot: (team ? button('Copy link', 'copyLink', { extra: 'modal-footer-start' }) : '') + button(team ? 'Add' : 'Create team', 'save', { kind: 'primary' }),
        }),
        on: {
            copyLink: (_, element) => whileBusy(element, () => copyTeamLink(team.id, identity, element)),
            save: (_, element) => whileBusy(element, async () => {
                const picked = pickedValues();
                const name = team ? '' : fieldValue('team-name');
                if (!team && !name) {
                    document.getElementById('team-name').focus();
                    return;
                }
                let id = team?.id;
                const worked = await attempt(async () => {
                    if (team) await addToTeam(team.id, picked, identity);
                    else id = await createTeam(name, picked, identity);
                }, { anchor: element });
                if (!worked) return;
                closeDialog();
                await onDone(id);
            }),
        },
    });
}

/**
 * @param {string} id
 * @param {object} identity
 * @param {{keepCopy: (chartId: string) => Promise<*>, onClose: () => Promise<void>}} options
 */
async function openTeam(id, identity, { keepCopy, onClose }) {
    let team;
    let shared;
    let contacts;
    let tab = 'people';
    const load = async () => {
        contacts = await contactsOf(identity);
        team = (await listTeams(identity, contacts)).find(t => t.id === id);
        shared = await chartsOfTeam(id, identity);
    };
    const refresh = async () => {
        await load();
        if (team) dialog.redraw();
        else dialog.close();
    };
    await load();
    const order = (a, b) => Number(b.you) - Number(a.you) || Number(b.role === 'admin') - Number(a.role === 'admin') || personName(a).localeCompare(personName(b));
    const nameOf = m => (m.you ? 'You' : personName(m));
    const memberRow = m => row(nameOf(m), avatar(m.npub) + nameCell(nameOf(m), m.accepted ? '' : 'Invited') + (team.isAdmin
        ? roleSelect('role', m.npub, m.role, nameOf(m), [['member', 'Member'], ...(m.accepted ? [['admin', 'Admin']] : []), ['remove', m.you ? 'Leave' : 'Remove']])
        : quiet(m.role === 'admin' ? 'Admin' : 'Member')));
    const ownerOf = chart => (chart.owner === identity.publicKey ? 'You' : contacts.get(chart.owner) ? shownName(contacts.get(chart.owner)) : personName(team.members.find(m => m.npub === chart.owner) ?? { npub: chart.owner, name: '' }));
    const dialog = showDialog({
        wide: true,
        draw: () => ({
            title: team.name,
            body: (team.isAdmin && team.requests.length ? `<div class="mb-3">${button(team.requests.length === 1 ? '1 person wants to join' : `${team.requests.length} want to join`, 'requests', { kind: 'primary', extra: 'w-full' })}</div>` : '')
                + segments('tab', [['people', people(team.members.filter(m => m.accepted).length)], ['charts', charts(shared.length)]], tab, 'mb-3')
                + (tab === 'charts'
                    ? list(shared.map(chart => row(chart.name, nameCell(chart.name) + quiet(escapeHtml(ownerOf(chart))))), 'No charts yet.')
                    : list([...team.members].sort(order).map(memberRow))
                        + (team.isAdmin ? team.links.map(link => `<div class="mt-3 pt-3 border-t border-gray-200">${linkRow('Team link', link, 'deleteLink')}</div>`).join('') : '')),
            foot: team.isAdmin
                ? button('Delete team', 'deleteTeam', { kind: 'danger', extra: 'modal-footer-start' }) + button('Rename', 'rename') + button('Add people', 'addPeople', { kind: 'primary' })
                : button('Leave team', 'leave', { kind: 'danger', extra: 'modal-footer-start' }),
        }),
        on: {
            tab: (value) => { tab = value; dialog.redraw(); },
            requests: async () => { await openRequests({ team: id }, identity); },
            async role(npub, element) {
                const member = team.members.find(m => m.npub === npub);
                const wanted = element.value;
                element.value = member.role;
                if (wanted !== 'remove') await attempt(() => setTeamRole(id, npub, wanted, identity), { anchor: element });
                else if (member.you) await confirmLeaveTeam(team, element, identity, keepCopy);
                else await confirmRemovalFromTeam(team, npub, element, identity);
                await refresh();
            },
            deleteLink: (link, element) => whileBusy(element, async () => {
                await attempt(() => deleteTeamLink(id, link, identity), { anchor: element });
                await refresh();
            }),
            addPeople: () => openAddPeople(team, identity, { onDone: refresh }),
            rename: () => openRename(team, identity, refresh),
            deleteTeam: async (_, element) => { if (await confirmDeleteTeam(team, element, identity)) dialog.close(); },
            leave: async (_, element) => { if (await confirmLeaveTeam(team, element, identity, keepCopy)) dialog.close(); },
        },
        onClose: () => {
            onGroupsChanged = null;
            onClose();
        },
    });
    onGroupsChanged = refresh;
}

/** @param {object} team @param {object} identity @param {() => Promise<void>} refresh */
function openRename(team, identity, refresh) {
    showDialog({
        draw: () => ({ title: 'Rename team', body: field('team-name', 'Name', team.name), foot: button('Save', 'save', { kind: 'primary' }) }),
        on: {
            async save() {
                const name = fieldValue('team-name');
                if (!name) return;
                await renameTeam(team.id, name, identity);
                closeDialog();
                await refresh();
            },
        },
    });
}
