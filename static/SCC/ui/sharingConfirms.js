import { createConfirmToast, createToast } from './toaster.js';
import { attempt } from './sharingErrors.js';
import { charts, people, plural, ROLE_NAMES } from './dialog.js';
import { COLORS } from '../config.js';
import { contactsOf, deleteContact, shortKey } from '../../Server/contacts.js';
import { chartsOfTeam, deleteTeam, leaveTeam, listTeams, otherWayIn, removeFromTeam } from '../../Server/teams.js';
import { removeFromChart, removeOrLeaveChart, stopSharingChart } from '../../Server/sharing.js';
import { stateOf } from '../../Server/groupStream.js';

/**
 * @param {string} text
 * @returns {{element: HTMLLabelElement, checked: () => boolean}} a ticked box for a confirm card
 */
function tickBox(text) {
    const element = document.createElement('label');
    element.className = 'flex items-center gap-2 cursor-pointer';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = true;
    input.className = 'accent-brand w-4 h-4';
    element.append(input, text);
    return { element, checked: () => input.checked };
}

/**
 * Ask first, then act. Resolves once the user answered and the action is done.
 * @param {{message: string, yes: string, box?: {element: HTMLElement}, anchor: HTMLElement, act: () => Promise<*>, chartId?: string, isLocal?: boolean}} options `isLocal` when it works without a connection
 * @returns {Promise<boolean>} whether it was done
 */
function confirm({ message, yes, box, anchor, act, chartId, isLocal = false }) {
    return new Promise((resolve, reject) => {
        createConfirmToast({
            message, extra: box?.element, yesLabel: yes, noLabel: 'Cancel', primaryColor: COLORS.ERROR, anchor,
            onYes: () => (isLocal ? act().then(() => true) : attempt(act, { anchor, chartId })).then(resolve, reject),
            onNo: () => resolve(false),
        });
    });
}

const stillThrough = ({ role, team }) => `still have it through ${team} (${ROLE_NAMES[role].toLowerCase()}).`;

/**
 * Remove a person or a team from a chart.
 * @param {string} chartId
 * @param {string} id
 * @param {HTMLElement} anchor
 * @param {object} access as `accessTo` gives it
 * @param {object} identity
 * @returns {Promise<boolean>}
 */
export async function confirmRemoval(chartId, id, anchor, access, identity) {
    const teams = await listTeams(identity, await contactsOf(identity));
    const state = stateOf(access.record);
    const team = access.teams.find(t => t.id === id);
    if (team) {
        const losing = teams.find(t => t.id === id)?.members.filter(m => m.accepted && !otherWayIn(state, m.npub, id, teams)).length ?? 0;
        const effect = losing ? ` ${plural(losing, 'person loses', 'people lose')} access to this chart.` : '';
        return confirm({ message: `Remove ${team.name}?${effect}`, yes: 'Remove', anchor, chartId, act: () => removeFromChart(chartId, [id], identity) });
    }
    const member = access.members.find(m => m.npub === id);
    const way = otherWayIn(state, id, null, teams);
    const link = access.links.find(l => l.id === member.via && !l.expired);
    const box = link && tickBox(`Delete the ${ROLE_NAMES[link.role].toLowerCase()} link too`);
    return confirm({
        message: `Remove ${member.name || shortKey(id)}? They ${way ? stillThrough(way) : 'keep the copy they have, without updates.'}`,
        yes: 'Remove', box, anchor, chartId, act: () => removeFromChart(chartId, [id], identity, box?.checked() ? [link.id] : []),
    });
}

/** @param {string} chartId @param {HTMLElement} anchor @param {object} identity @returns {Promise<boolean>} */
export const confirmStopSharing = (chartId, anchor, identity) => confirm({
    message: 'Stop sharing? Everyone keeps the copy they have, without updates. Links stop working.', yes: 'Stop sharing', anchor, chartId,
    act: () => stopSharingChart(chartId, identity),
});

/**
 * Leave a chart someone else owns.
 * @param {string} chartId
 * @param {HTMLElement} anchor
 * @param {object} access
 * @param {object} identity
 * @param {(chartId: string) => Promise<*>} keepCopy
 * @returns {Promise<boolean>}
 */
export async function confirmLeave(chartId, anchor, access, identity, keepCopy) {
    const way = otherWayIn(stateOf(access.record), identity.publicKey, null, await listTeams(identity, await contactsOf(identity)));
    const unsent = Object.keys(access.record.unsent).length;
    const box = unsent && way?.role !== 'edit' ? tickBox('Keep a copy with my unsent changes') : null;
    return confirm({
        message: `Leave this chart? ${way ? `You ${stillThrough(way)}` : 'It is removed from all your devices.'}`, yes: 'Leave', box, anchor,
        act: async () => {
            if (box?.checked()) await keepCopy(chartId);
            await removeOrLeaveChart(chartId, identity);
        },
    });
}

/**
 * @param {object} team as `listTeams` gives it
 * @param {string} npub
 * @param {HTMLElement} anchor
 * @param {object} identity
 * @returns {Promise<boolean>}
 */
export async function confirmRemovalFromTeam(team, npub, anchor, identity) {
    const teams = await listTeams(identity, await contactsOf(identity));
    const shared = await chartsOfTeam(team.id, identity);
    const lost = shared.filter(chart => !otherWayIn(chart.state, npub, team.id, teams)).length;
    const own = shared.filter(chart => chart.owner === npub).length;
    const member = team.members.find(m => m.npub === npub);
    const link = team.links.find(l => l.id === member.via && !l.expired);
    const box = link && tickBox('Delete the team link too');
    return confirm({
        message: `Remove ${member.name || shortKey(npub)} from the team?${lost ? ` They lose ${charts(lost)}.` : ''}${own ? ` The team loses ${own} of their charts.` : ''}`,
        yes: 'Remove', box, anchor, act: () => removeFromTeam(team.id, [npub], identity, box?.checked() ? [link.id] : []),
    });
}

/** @param {string} npub @param {string} name @param {HTMLElement} anchor @param {object} identity @returns {Promise<boolean>} */
export const confirmDeleteContact = (npub, name, anchor, identity) => confirm({
    message: `Delete ${name} from your contacts? You need their code to add them again.`, yes: 'Delete', anchor, isLocal: true,
    act: () => deleteContact(npub, identity),
});

/** @param {object} team @param {HTMLElement} anchor @param {object} identity @returns {Promise<boolean>} */
export async function confirmDeleteTeam(team, anchor, identity) {
    const shared = (await chartsOfTeam(team.id, identity)).length;
    return confirm({
        message: `Delete ${team.name}?${shared ? ` Its ${people(team.members.filter(m => m.accepted).length)} lose ${charts(shared)}. The owners keep them.` : ''}`,
        yes: 'Delete team', anchor, act: () => deleteTeam(team.id, identity),
    });
}

/**
 * @param {object} team
 * @param {HTMLElement} anchor
 * @param {object} identity
 * @param {(chartId: string) => Promise<*>} keepCopy
 * @returns {Promise<boolean>}
 */
export async function confirmLeaveTeam(team, anchor, identity, keepCopy) {
    if (team.isAdmin && !team.members.some(m => m.role === 'admin' && !m.you)) {
        createToast({ message: 'You are the only admin. Make someone else admin first, or delete the team.', type: 'refusal', anchor });
        return false;
    }
    const teams = await listTeams(identity, await contactsOf(identity));
    const shared = await chartsOfTeam(team.id, identity);
    const lost = shared.filter(chart => !otherWayIn(chart.state, identity.publicKey, team.id, teams));
    const own = shared.filter(chart => chart.owner === identity.publicKey).length;
    const unsent = lost.filter(chart => chart.unsent);
    const box = unsent.length ? tickBox('Keep copies with my unsent changes') : null;
    return confirm({
        message: `Leave ${team.name}?${lost.length ? ` You lose ${charts(lost.length)}.` : ''}${own ? ` The team loses ${own} of your charts.` : ''}`,
        yes: 'Leave', box, anchor,
        act: async () => {
            if (box?.checked()) for (const { id } of unsent) await keepCopy(id);
            await leaveTeam(team.id, identity);
        },
    });
}
