import { createToast } from './toaster.js';
import { button, charts, delegate, field, fieldValue, plural, quiet, ROLE_NAMES, showDialog, whileBusy } from './dialog.js';
import { attempt } from './sharingErrors.js';
import { askToUseServer } from './serverDialog.js';
import { groupBy } from '../util/agg.js';
import { escapeHtml } from '../util/dom.js';
import { openChartsDb, CHARTS } from '../../Server/chartsDb.js';
import { getActiveIdentity } from '../../Server/init.js';
import { acceptContactRequests, contactRequestsOf, declineContactRequests } from '../../Server/contactRequests.js';
import { contactsOf, shortKey, shownName } from '../../Server/contacts.js';
import { cleanName } from '../../Server/groupFormats.js';
import { stateOf } from '../../Server/groupStream.js';
import { changeRecord, chartHolder, endedTeamsOf, holderOf, readHeld, recordsOf, teamHolder } from '../../Server/groupStore.js';
import {
    acceptForkedTeam, acceptInvites, catchUp, changeWaiting, copiesSetAside, dropChart, forgetCopySetAside, forgetInvites, invitesOf, refreshAll, renameIdentity,
    waitingOf
} from '../../Server/groupSync.js';
import { pushItems } from '../../Server/groupNetwork.js';
import { CONTEXTS, signValue } from '../../Server/groupFormats.js';
import { leaveTeam } from '../../Server/teams.js';
import { joinThroughLink } from '../../Server/sharing.js';

// What waits for the user's answer: invites and the like as cards above the chart list, and what happened to charts as
// dialogs.

// More people than this who aren't contacts share one card.
const MAX_STRANGERS = 3;

const bold = text => `<span class="font-semibold">${escapeHtml(text)}</span>`;
const noteLine = text => (text ? `<span class="block text-xs text-gray-500">${escapeHtml(text)}</span>` : '');

function card(html, buttons, note = '') {
    return `<div class="flex items-center gap-2 mb-4 px-4 py-3 border border-gray-200 rounded-lg text-sm text-gray-700"><span class="flex-1 min-w-0">${html}${noteLine(note)}</span>${buttons}</div>`;
}

const groupsOf = invites => invites.map(i => i.group).join(' ');

/** One card per person, for their charts and for their teams. What someone who isn't a contact calls themselves proves nothing, so the card says so. */
function cardsOfPerson(invites, contact) {
    const who = bold(contact ? shownName(contact) : invites[0].byName || shortKey(invites[0].by));
    const note = contact ? '' : 'Not in your contacts';
    const answer = list => button('Decline', 'decline', { value: groupsOf(list) }) + button('Accept', 'accept', { value: groupsOf(list), kind: 'primary' });
    const invitation = (list, one, many) => (list.length ? [card(`${who} invites you to ${list.length === 1 ? one(list[0]) : bold(many)}`, answer(list), note)] : []);
    const [teams, conflicts, shared] = [i => i.kind === 'team', i => i.conflict, i => i.kind === 'chart' && !i.conflict].map(test => invites.filter(test));
    return [
        ...invitation(teams, team => bold(team.name), plural(teams.length, 'team', 'teams')),
        ...invitation(shared, chart => `${escapeHtml(chart.role)} ${bold(chart.name)}`, charts(shared.length)),
        ...conflicts.map(invite => card(`${who} invites you to ${bold(invite.name)}, but you already have this chart from someone else, so it can't be opened.`,
            button('Decline', 'decline', { value: invite.group }), note)),
    ];
}

/** @param {object[]} invites @param {Map<string, object>} contacts @param {boolean} showsStrangers @returns {string[]} */
function inviteCards(invites, contacts, showsStrangers) {
    const people = [...groupBy(invites, i => i.by)];
    const strangers = people.filter(([by]) => !contacts.has(by));
    const together = strangers.length > MAX_STRANGERS && !showsStrangers;
    const cards = people.filter(([by]) => !together || contacts.has(by)).flatMap(([by, list]) => cardsOfPerson(list, contacts.get(by)));
    if (!together) return cards;
    return [...cards, card(`${bold(`${strangers.length} people`)} who aren't in your contacts invite you`,
        button('Decline all', 'decline', { value: groupsOf(strangers.flatMap(([, list]) => list)) }) + button('Show', 'strangers', { kind: 'primary' }))];
}

/** @param {import('../../Server/contactRequests.js').ContactRequest[]} requests @param {boolean} showsStrangers @returns {string[]} */
function contactRequestCards(requests, showsStrangers) {
    if (requests.length > MAX_STRANGERS && !showsStrangers) {
        return [card(`${bold(`${requests.length} people`)} who aren't in your contacts added you as a contact`,
            button('Decline all', 'declineContacts', { value: requests.map(({ npub }) => npub).join(' ') }) + button('Show', 'strangers', { kind: 'primary' }))];
    }
    return requests.map(({ npub, name }) => card(`${bold(name || shortKey(npub))} added you as a contact`,
        button('Decline', 'declineContacts', { value: npub }) + button('Accept', 'acceptContact', { value: npub, kind: 'primary' }), 'Not in your contacts'));
}

/**
 * Cards above the chart list.
 * @param {HTMLElement} container
 * @param {{onChange: () => Promise<void>, openChart: (chartId: string) => void}} page
 * @returns {{draw: () => Promise<void>}}
 */
export function createInbox(container, { onChange, openChart }) {
    const identity = getActiveIdentity;
    let showsStrangers = false;
    delegate(container, () => ({
        strangers: async () => { showsStrangers = true; await inbox.draw(); },
        accept: (groups, element) => whileBusy(element, async () => {
            const accepted = groups.split(' ');
            const invites = (await invitesOf(identity())).filter(i => accepted.includes(i.group));
            await attempt(async () => {
                await acceptInvites(accepted, identity());
                await refreshAll(identity());
            }, { anchor: element });
            await onChange();
            if (invites.length === 1 && invites[0].kind === 'chart' && (await readHeld(chartHolder(invites[0].chart))).content) openChart(invites[0].chart);
            else if (invites.length === 1 && invites[0].kind === 'team') createToast({ message: `You joined ${invites[0].name}.`, duration: 4000, position: 'top-right' });
        }),
        decline: (groups, element) => whileBusy(element, async () => {
            const declined = (await invitesOf(identity())).filter(i => groups.split(' ').includes(i.group));
            await attempt(async () => {
                const leaves = declined.filter(i => i.since).map(({ group, gv }) => signValue(CONTEXTS.leave, { group, npub: identity().publicKey, gv }, identity()));
                if (leaves.length) await pushItems((await Promise.all(leaves)).map(leave => ({ type: 'leave', leave })), identity());
                await forgetInvites(declined.map(i => i.group), identity());
            }, { anchor: element });
            await onChange();
        }),
        acceptContact: (npub, element) => whileBusy(element, async () => {
            if (!await askToUseServer('contacts')) return;
            const [added] = await acceptContactRequests([npub], identity());
            await onChange();
            if (added) createToast({ message: `${added.name || shortKey(npub)} is in your contacts.`, duration: 4000, position: 'top-right' });
        }),
        declineContacts: (npubs, element) => whileBusy(element, async () => {
            await attempt(() => declineContactRequests(npubs.split(' '), identity()), { anchor: element });
            await onChange();
        }),
        dismiss: async (group) => { await dismissWaiting(group, identity()); await onChange(); },
        fork: team => openForkedTeam(team, identity(), onChange),
    }));
    const inbox = {
        async draw() {
            if (!identity()) return;
            const contacts = await contactsOf(identity());
            const records = await recordsOf(identity());
            const forked = await Promise.all(records.filter(r => r.notice?.type === 'forked').map(async r => [r, (await readHeld(holderOf(r))).content.pieces['["team"]']?.name]));
            container.innerHTML = [
                ...forked.map(([r, name]) => card(`${bold(name ?? 'A team')} changed in another way after the server was restored from a backup. Its charts wait until you have looked at it.`, button('Review', 'fork', { value: r.group, kind: 'primary' }))),
                ...inviteCards(await invitesOf(identity()), contacts, showsStrangers),
                ...contactRequestCards(await contactRequestsOf(identity()), showsStrangers),
                ...Object.values(await waitingOf(identity())).map(({ group, kind, refused }) => card(
                    `${bold(`Shared ${kind}`)} ${quiet(refused ? 'Your request wasn\'t approved' : 'Waiting for approval')}`,
                    refused ? button('Dismiss', 'dismiss', { value: group }) : '')),
            ].join('');
        },
    };
    return inbox;
}

/** A team whose states went two ways after a server restore: the user decides whether the server's one counts. */
async function openForkedTeam(team, identity, onChange) {
    const { record, content } = await readHeld(teamHolder(identity.publicKey, team));
    const contacts = await contactsOf(identity);
    const nameOf = npub => (npub === identity.publicKey ? 'You' : contacts.get(npub)?.label || content.pieces[JSON.stringify(['member', npub])] || contacts.get(npub)?.name || shortKey(npub));
    const { mine, servers } = record.notice;
    const names = (members, others) => Object.entries(members).map(([npub, { role }]) => `<li class="truncate ${others[npub] ? '' : 'font-semibold'}">${escapeHtml(nameOf(npub))}${role === 'admin' ? ` ${quiet('Admin')}` : ''}</li>`).join('');
    const dialog = showDialog({
        draw: () => ({
            title: content.pieces['["team"]']?.name ?? 'Team',
            body: `<p class="mb-3">The server was restored from a backup, and the team was changed there before your copy of it arrived. Only go on if the new list is right.</p>
                <div class="flex gap-4 text-sm text-gray-700"><div class="flex-1 min-w-0"><div class="panel-label">As you knew it</div><ul>${names(mine, servers)}</ul></div>
                <div class="flex-1 min-w-0"><div class="panel-label">Now</div><ul>${names(servers, mine)}</ul></div></div>`,
            foot: button('Leave team', 'leave', { kind: 'danger', extra: 'modal-footer-start' }) + button('Go on with this team', 'accept', { kind: 'primary' }),
        }),
        on: {
            accept: (_, element) => whileBusy(element, async () => {
                if (await attempt(() => acceptForkedTeam(team, identity), { anchor: element })) dialog.close();
                await onChange();
            }),
            leave: (_, element) => whileBusy(element, async () => {
                if (await attempt(() => leaveTeam(team, identity), { anchor: element })) dialog.close();
                await onChange();
            }),
        },
    });
}

/** @param {string} group @param {object} identity */
const dismissWaiting = (group, identity) => changeWaiting(identity, (waiting) => { delete waiting[group]; });

const chartName = async id => (await (await openChartsDb()).get(CHARTS, id))?.chartName || 'Unnamed';

/** Ask about one thing, with two answers. Resolves with the answer's name. */
function askEither({ title, body, discard, keep }) {
    return new Promise((resolve) => {
        const dialog = showDialog({
            mustAnswer: true,
            draw: () => ({ title, body: body.map(text => `<p class="mt-2 first:mt-0">${escapeHtml(text)}</p>`).join(''), foot: button(discard, 'discard') + button(keep, 'keep', { kind: 'primary' }) }),
            on: {
                discard: () => { dialog.close(); resolve('discard'); },
                keep: () => { dialog.close(); resolve('keep'); },
            },
        });
    });
}

let showing = false;

/**
 * Tell the user what happened to their charts, one thing at a time.
 * @param {object} identity
 * @param {{keepCopy: (chart: object) => Promise<*>, onChange: () => Promise<void>, chartId?: string}} page `chartId` when only that chart matters
 */
export async function showNotices(identity, { keepCopy, onChange, chartId }) {
    if (showing || !identity) return;
    showing = true;
    const keep = chart => keepCopy(chart).catch((err) => {
        createToast({ message: 'The chart couldn\'t be copied. You will be asked again.', type: 'error', position: 'top-right' });
        throw err;
    });
    try {
        await tellAboutLostTeams(identity, { keepCopy: keep, chartId });
        for (const record of (await recordsOf(identity)).filter(r => r.kind === 'chart' && r.notice && (!chartId || r.id === chartId))) await tellAbout(record, identity, keep);
        if (!chartId) await tellAboutCopies(identity, keep);
        await onChange();
    } finally {
        showing = false;
    }
}

/** Charts that went with a team are asked about together. */
async function tellAboutLostTeams(identity, { keepCopy, chartId }) {
    const ended = await endedTeamsOf(identity);
    const lost = (await recordsOf(identity)).filter(r => r.kind === 'chart' && r.ended === 'removed' && r.notice && !r.notice.unsent && !stateOf(r).members[identity.publicKey]);
    const byTeam = groupBy(lost, r => Object.keys(stateOf(r).teams).find(team => ended.has(team)) ?? null);
    for (const [team, records] of byTeam) {
        if (!team || (chartId && !records.some(r => r.id === chartId))) continue;
        const name = (await readHeld(teamHolder(identity.publicKey, team))).content?.pieces['["team"]']?.name ?? 'the team';
        const answer = await askEither({
            title: `You are no longer in ${name}`, body: [`${charts(records.length)} no longer ${records.length === 1 ? 'gets' : 'get'} updates.`], discard: 'Remove them', keep: 'Keep copies',
        });
        for (const record of records) {
            if (answer === 'keep') await keepCopy((await readHeld(chartHolder(record.id))).content);
            await dropChart(record, record.ended);
        }
    }
}

const SENT_NOWHERE = 'Some of your changes weren\'t added to it.';

async function tellAbout(record, identity, keepCopy) {
    const holder = chartHolder(record.id);
    const { type, unsent } = record.notice;
    const name = await chartName(record.id);
    const toast = message => createToast({ message, duration: 6000, position: 'top-right' });
    if (type === 'restored') {
        await askAboutRestore(record, identity, name);
        await changeRecord(holder, { notice: null });
        return;
    }
    if (type === 'demoted' && !unsent) toast(`You can now only view ${name}`);
    if (type === 'removed' && !unsent) toast(`You were removed from ${name}`);
    if (!unsent) {
        await changeRecord(holder, { notice: null });
        return;
    }
    const title = { demoted: `You can now only view ${name}`, removed: `You were removed from ${name}`, deleted: `${name} was deleted`, left: `You left ${name}` }[type];
    const answer = await askEither({ title, body: [SENT_NOWHERE], discard: 'Discard', keep: 'Keep as a separate chart' });
    if (answer === 'keep') await keepCopy((await readHeld(holder)).content);
    if (type === 'demoted') {
        const fresh = await changeRecord(holder, { notice: null, unsent: {}, position: 0 });
        await attempt(() => catchUp([fresh], identity));
    } else if (type === 'removed' && answer === 'discard') {
        await changeRecord(holder, { notice: null, unsent: {} });
    } else {
        await dropChart(record, type);
    }
}

async function askAboutRestore(record, identity, name) {
    const contacts = await contactsOf(identity);
    const { content } = await readHeld(chartHolder(record.id));
    const { mine, servers, now } = record.notice;
    const names = members => Object.entries(members).map(([npub, { role }]) => `${contacts.get(npub)?.label || content?.memberNames?.[npub] || shortKey(npub)} (${ROLE_NAMES[role].toLowerCase()})`).join(', ') || 'nobody';
    await new Promise((resolve) => {
        const dialog = showDialog({
            draw: () => ({
                title: `Check who has ${name}`,
                body: `<p>The server had another list of people than this device, because it was restored from a backup or you changed the list on two devices. Whoever was taken off in either list is off now.</p>
                    <p class="mt-2"><span class="font-semibold">Now:</span> ${escapeHtml(names(now))}</p><p class="mt-2">On this device before: ${escapeHtml(names(mine))}</p><p class="mt-2">On the server before: ${escapeHtml(names(servers))}</p>`,
                foot: button('OK', 'ok', { kind: 'primary' }),
            }),
            on: { ok: () => dialog.close() },
            onClose: resolve,
        });
    });
}

/**
 * Copies that a group replaced: kept after a removal, with changes protocol 7 never sent, or holding more than its owner's
 * chart. And the older copy of a chart that a restore couldn't merge.
 */
async function tellAboutCopies(identity, keepCopy) {
    const ended = new Set((await recordsOf(identity)).filter(r => r.ended).map(r => r.id));
    const copies = groupBy(await copiesSetAside(identity), ({ why, chart }) => (why === 'again' && ended.has(chart.id) ? 'againEnded' : why));
    for (const about of ['again', 'againEnded', 'changed', 'protocol7', 'backup']) {
        const list = (copies.get(about) ?? []).map(copy => copy.chart);
        if (!list.length) continue;
        const one = list.length === 1;
        const what = one ? list[0].chartName || 'Unnamed' : charts(list.length);
        const answer = await askEither({
            again: {
                title: `${what} ${one ? 'is' : 'are'} shared with you again`,
                body: [one ? 'The shared chart replaces the copy you kept.' : 'The shared charts replace the copies you kept.'],
                discard: one ? 'Remove my copy' : 'Remove my copies', keep: 'Keep both',
            },
            againEnded: {
                title: `You kept an older copy of ${what}`,
                body: [`${one ? 'It is' : 'They are'} from before ${one ? 'the chart was' : 'the charts were'} shared with you again. You have lost access since.`],
                discard: one ? 'Remove the older copy' : 'Remove the older copies', keep: one ? 'Keep it' : 'Keep them',
            },
            changed: {
                title: `${what} changed when someone lost access`,
                body: [`This device had changes that the owner's ${one ? 'chart doesn\'t' : 'charts don\'t'} have. ${one ? 'The chart' : 'The charts'} now ${one ? 'shows' : 'show'} the owner's version.`],
                discard: one ? 'Remove my version' : 'Remove my versions', keep: 'Keep both',
            },
            protocol7: {
                title: `${what} changed in two places`,
                body: [`Changes made on this device before the update were never sent. ${one ? 'The chart' : 'The charts'} now ${one ? 'shows' : 'show'} the version the others have.`],
                discard: one ? 'Remove my version' : 'Remove my versions', keep: 'Keep both',
            },
            backup: {
                title: `${what} ${one ? 'is' : 'are'} different in the backup`,
                body: [one ? 'The chart shows the newer version.' : 'The charts show the newer versions.'],
                discard: one ? 'Remove the older version' : 'Remove the older versions', keep: 'Keep both',
            },
        }[about]);
        for (const { why, chart } of copies.get(about)) {
            if (answer === 'keep') await keepCopy(chart);
            await forgetCopySetAside({ why, chart }, identity);
        }
    }
}

/**
 * Ask to join through a link the user opened.
 * @param {{group: string, link: string, target: import('../../Server/groupFormats.js').LinkFragment}} join
 * @param {object} identity
 * @returns {Promise<string|null>} what came of it, as `joinThroughLink` says, or null when the user closed the dialog
 */
export function openJoinDialog({ group, link, target }, identity) {
    return new Promise((resolve) => {
        let outcome = null;
        const dialog = showDialog({
            draw: () => ({
                title: `Ask to join this ${target.kind}?`,
                body: field('join-name', target.kind === 'team' ? 'Your name, shown to the team' : 'Your name, shown to the owner', identity.displayName === 'Unnamed' ? '' : identity.displayName ?? ''),
                foot: button('Ask to join', 'ask', { kind: 'primary' }),
            }),
            on: {
                ask: (_, element) => whileBusy(element, async () => {
                    const name = cleanName(fieldValue('join-name'));
                    if (!name) {
                        document.getElementById('join-name').focus();
                        return;
                    }
                    if (identity.displayName === 'Unnamed' && identity.primary) await renameIdentity(identity, name);
                    if (await attempt(async () => { outcome = await joinThroughLink(group, link, target, name, identity); }, { anchor: element })) dialog.close();
                }),
            },
            onClose: () => resolve(outcome),
        });
    });
}
