import { button, delegate, linkRow, people, quiet, ROLE_NAMES } from './dialog.js';
import { attempt } from './sharingErrors.js';
import { confirmLeave, confirmStopSharing } from './sharingConfirms.js';
import { chooseRole, openPeopleList, openRequests, personName, requestNotes } from './shareDialogs.js';
import { escapeHtml } from '../util/dom.js';
import { eventBus, EVENTS } from '../eventBus.js';
import { isFromProtocol7 } from '../storage/pieces.js';
import { accessTo, approveRequests, deleteChartLink, refuseRequest } from '../../Server/sharing.js';
import { contactsOf } from '../../Server/contacts.js';
import { chartHolder, readHeld } from '../../Server/groupStore.js';
import { identityFor } from '../../Server/groupSync.js';
import { listTeams } from '../../Server/teams.js';
import { getActiveIdentity, isSyncEnabled, SERVER_USE } from '../../Server/init.js';

const SHORT_LIST = 4;
const SHORT_READER_LIST = 3;

const above = html => `<div class="mb-3 pb-3 border-b border-gray-200">${html}</div>`;
const below = html => `<div class="mt-3 pt-3 border-t border-gray-200">${html}</div>`;
const line = (name, right) => `<div class="flex items-center gap-2 min-h-10 px-2 text-sm text-gray-700"><span class="flex-1 min-w-0 truncate">${name}</span>${right}</div>`;

/** Why a chart doesn't sync, in words, by what its record says. */
const STOPPED = {
    schema: 'Update the app to get and send changes.',
    server_schema: 'The server is being updated. Changes are kept on this device until then.',
    behind: 'The server has an older list of who has this chart than this device, as after a restore from a backup. It syncs again once its owner has opened the app.',
    unlisted: 'The server no longer has this chart.',
    team: 'A team on this chart can\'t be checked right now.',
    key: 'This chart can\'t be opened right now. The app tries again by itself.',
    unreadable: 'The app can\'t read what the server sent for this chart. Changes are kept on this device.',
};

/** @param {{stopped: ?string}} record @returns {string|null} */
export function stoppedReason(record) {
    if (!record?.stopped) return null;
    return STOPPED[record.stopped] ?? 'The server sent something that isn\'t signed by the owner, so it was not used. Changes are kept on this device.';
}

/** @param {{moved: boolean, mode: 'view'|'edit', isListed?: boolean}} chart @returns {string} */
export const waitingReason = ({ moved, mode, isListed = true }) => (isListed
    ? `You ${mode === 'edit' ? 'can edit this chart' : 'get changes to this chart'} again once its owner ${moved ? 'confirms that you keep access' : 'has opened the updated app'}.`
    : 'This copy no longer gets its owner\'s changes. Ask them to share the chart with you again.');

/** The role menu of the chart page's narrow panel, under the name. */
function entry(id, name, note, role) {
    return `<div class="px-2 py-1 text-sm text-gray-700"><div class="flex items-center gap-2"><span class="flex-1 min-w-0 truncate">${escapeHtml(name)}</span><span class="text-xs text-gray-500">${note}</span></div>
        <select class="select w-full min-h-7 p-0 border-transparent text-gray-500" data-change="role" data-value="${id}" aria-label="Access for ${escapeHtml(name)}">
        ${[...Object.entries(ROLE_NAMES), ['remove', 'Remove']].map(([value, label]) => `<option value="${value}" ${value === role ? 'selected' : ''}>${label}</option>`).join('')}</select></div>`;
}

/** @param {object} access @param {Map<string, number>} sizes of the teams @returns {{top: string, bottom: string}} */
function ownerSections(access, sizes) {
    const { requests } = access;
    let top = '';
    if (requests.length === 1) {
        const [request] = requests;
        top = above(`<div class="px-2 text-sm text-gray-700"><span class="font-semibold">${escapeHtml(personName(request))}</span> wants to ${request.role} this chart</div>
            ${requestNotes(request).map(note => `<div class="px-2 text-xs text-gray-500">${note}</div>`).join('')}
            <div class="flex gap-2 mt-3">${button('Refuse', 'refuse', { value: request.npub, extra: 'flex-1 px-2' })}${button('Approve', 'approve', { value: request.npub, kind: 'primary', extra: 'flex-1 px-2' })}</div>`);
    } else if (requests.length) {
        top = above(button(`${requests.length} want to join`, 'requests', { kind: 'primary', extra: 'w-full' }));
    }
    const entries = [
        ...access.teams.map(team => entry(team.id, team.name, sizes.has(team.id) ? people(sizes.get(team.id)) : '', team.role)),
        ...access.members.map(m => entry(m.npub, personName(m), m.accepted ? '' : 'Invited', m.role)),
    ];
    const shown = entries.length > SHORT_LIST ? entries.slice(0, SHORT_LIST - 1) : entries;
    const more = entries.length > shown.length ? `<button type="button" class="action-row text-brand-hover" data-act="everyone">${entries.length - shown.length} more</button>` : '';
    const links = access.links.map(link => linkRow(`${ROLE_NAMES[link.role]} link`, link, 'deleteLink')).join('');
    const bottom = entries.length || links ? below(shown.join('') + more + links) + below(button('Stop sharing chart', 'stop', { kind: 'danger', extra: 'w-full' })) : '';
    return { top, bottom };
}

/** @param {object} access @param {Map<string, number>} sizes @returns {{top: string, bottom: string}} */
function readerSections(access, sizes) {
    const you = access.members.find(m => m.you && !m.left);
    const others = access.members.filter(m => !m.you && m.accepted);
    const rows = [
        line(escapeHtml(personName(access.owner)), quiet('Owner')),
        ...access.teams.map(team => line(`${escapeHtml(team.name)} ${sizes.has(team.id) ? quiet(String(sizes.get(team.id))) : ''}`, quiet(ROLE_NAMES[team.role]))),
        ...(you ? [line('You', quiet(ROLE_NAMES[you.role]))] : []),
        ...others.slice(0, SHORT_READER_LIST).map(m => line(escapeHtml(personName(m)), quiet(ROLE_NAMES[m.role]))),
        ...(others.length > SHORT_READER_LIST ? [line(quiet(`${others.length - SHORT_READER_LIST} more`), '')] : []),
    ];
    return {
        top: access.role === 'view' ? above('<div class="px-2 text-sm font-semibold text-gray-700">View-only</div>') : '',
        bottom: below(rows.join('')) + below(`<div class="space-y-2">${button('Copy chart', 'copy', { extra: 'w-full' })}${you ? button('Leave chart', 'leave', { kind: 'danger', extra: 'w-full' }) : ''}</div>`),
    };
}

/**
 * The parts of the Share tab that depend on who has the chart.
 * @param {HTMLElement} top
 * @param {HTMLElement} bottom
 * @param {{chart: () => object, copyChart: () => Promise<*>, makeOwn: () => Promise<*>, keepCopy: (chartId: string) => Promise<*>, left: () => void,
 *     showRequests: (count: number) => void}} page
 * @returns {{draw: () => Promise<void>}}
 */
export function createSharePane(top, bottom, page) {
    let access = null;
    const chartId = () => page.chart().id;
    const act = async (element, action) => {
        await attempt(action, { anchor: element, chartId: chartId() });
        await draw();
    };
    const identity = () => identityFor(chartId(), getActiveIdentity());
    const on = {
        requests: async () => openRequests({ chartId: chartId() }, await identity()),
        refuse: (npub, element) => act(element, async () => refuseRequest(chartHolder(chartId()), npub, await identity())),
        approve: (npub, element) => act(element, async () => approveRequests(chartHolder(chartId()), [npub], await identity())),
        everyone: async () => openPeopleList(chartId(), await identity()),
        role: async (id, element) => { await chooseRole(chartId(), id, element, access, await identity()); await draw(); },
        deleteLink: (link, element) => act(element, async () => deleteChartLink(chartId(), link, await identity())),
        stop: async (_, element) => { if (await confirmStopSharing(chartId(), element, await identity())) await draw(); },
        copy: () => page.copyChart(),
        own: () => page.makeOwn(),
        leave: async (_, element) => { if (await confirmLeave(chartId(), element, access, await identity(), page.keepCopy)) page.left(); },
    };
    for (const part of [top, bottom]) delegate(part, () => on);

    async function draw() {
        const chart = page.chart();
        if (!chart.id) return;
        const me = await identity();
        const { record } = await readHeld(chartHolder(chart.id));
        const contacts = await contactsOf(me);
        access = await accessTo(chart.id, me, contacts);
        let sections = { top: '', bottom: '' };
        if (record?.ended) {
            sections.top = above(`<div class="px-2 mb-3 text-sm text-gray-700">You no longer have access. This copy doesn't get updates.</div>${button('Make it my own chart', 'own', { kind: 'primary', extra: 'w-full' })}`);
        } else if (access) {
            const sizes = new Map((await listTeams(me, contacts)).map(team => [team.id, team.members.filter(m => m.accepted).length]));
            sections = access.role === 'owner' ? ownerSections(access, sizes) : readerSections(access, sizes);
            const reason = isSyncEnabled() ? stoppedReason(record) : record.group && 'Turn on Use our server in App Settings to get and send changes.';
            if (reason) sections.top = above(`<div class="px-2 text-sm text-gray-700"><span class="font-semibold">Not syncing.</span> ${reason}</div>`) + sections.top;
        } else if (isFromProtocol7(chart) && record?.owner && record.owner !== me?.publicKey) {
            const isListed = (chart.collaborators ?? []).some(c => c.publicKey === me?.publicKey);
            sections.top = above(`<div class="px-2 text-sm text-gray-700">${waitingReason({ ...record, isListed })}</div>`);
            sections.bottom = below(button('Copy chart', 'copy', { extra: 'w-full' }));
        }
        top.innerHTML = sections.top;
        bottom.innerHTML = sections.bottom;
        page.showRequests(access?.role === 'owner' && !record.ended ? access.requests.length : 0);
    }

    eventBus.subscribe(EVENTS.SYNC_GROUPS_CHANGED, draw);
    eventBus.subscribe(EVENTS.USER_PREFERENCE_CHANGED, ({ key }) => { if (key === SERVER_USE) draw(); }, true);
    return { draw };
}
