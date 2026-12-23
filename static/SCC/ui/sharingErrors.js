import { createToast, createConfirmToast } from './toaster.js';
import { askToUseServer } from './serverDialog.js';
import { isOnline } from '../../Server/onlineStatus.js';
import { GroupChanged, GroupRefused, TeamProblem, TooLarge, Unreadable, changeGroup, identityFor } from '../../Server/groupSync.js';
import { CLOCKS_DIFFER } from '../../Server/groupNetwork.js';
import { chartHolder } from '../../Server/groupStore.js';
import { removeFromGroup } from '../../Server/groupState.js';
import { listTeams } from '../../Server/teams.js';
import { contactsOf } from '../../Server/contacts.js';
import { getActiveIdentity } from '../../Server/init.js';
import { COLORS } from '../config.js';

const REFUSED = {
    quota: 'This account\'s space on the server is full.',
    too_large: 'The chart is too large to share (limit 2 MB).',
    too_many: 'That is more than a chart or team can have.',
    last_admin: 'You are the only admin. Make someone else admin first, or delete the team.',
    not_accepted: 'Someone has to join the team before they can be an admin.',
    schema: 'Update the app first.',
    too_often: 'This was changed too many times today. Try again tomorrow.',
    behind: 'The server has an older list of who has this chart than this device. Try again in a minute.',
};

/**
 * Do something to a group, and say so when it doesn't work out.
 * @param {() => Promise<*>} action
 * @param {{anchor?: HTMLElement, chartId?: string}} [options] `chartId` when it is about that chart
 * @returns {Promise<boolean>} whether it worked
 */
export async function attempt(action, { anchor, chartId } = {}) {
    if (!await askToUseServer('change')) return false;
    if (!isOnline()) {
        createToast({ message: 'No connection. Nothing was changed.', type: 'refusal', anchor });
        return false;
    }
    try {
        await action();
        return true;
    } catch (err) {
        if (err instanceof TeamProblem && chartId) {
            await offerToTakeOff(err.teams, chartId, anchor);
            return false;
        }
        console.error('[Sharing]', err);
        createToast({ message: messageFor(err), type: err instanceof GroupChanged ? 'refusal' : 'error', anchor });
        return false;
    }
}

/** @param {Error} err @returns {string} */
function messageFor(err) {
    if (err instanceof GroupChanged) return 'This was changed on another device meanwhile. Check it and try again.';
    if (err instanceof TooLarge) return REFUSED.too_large;
    if (err instanceof Unreadable) return REFUSED[err.stopped] ?? 'This can\'t be opened right now. Try again later.';
    if (err instanceof GroupRefused) return REFUSED[err.status] ?? 'The server didn\'t accept this. Try again later.';
    if (err?.reason === CLOCKS_DIFFER) return 'This device\'s clock and the server\'s are more than a day apart. Check the date on this device.';
    return 'This didn\'t work. Try again later.';
}

/** A chart can't change while it lists a team that can't be checked, so that team has to come off first. */
async function offerToTakeOff(teams, chartId, anchor) {
    const identity = await identityFor(chartId, getActiveIdentity());
    const names = (await listTeams(identity, await contactsOf(identity))).filter(team => teams.includes(team.id)).map(team => team.name);
    const what = names.length ? names.join(' and ') : 'A team on this chart';
    createConfirmToast({
        message: `${what} can't be checked any more, so nothing else on this chart can change. Take it off the chart?`,
        yesLabel: 'Take it off',
        noLabel: 'Cancel',
        primaryColor: COLORS.ERROR,
        anchor,
        onYes: () => attempt(() => changeGroup(chartHolder(chartId), removeFromGroup(teams), identity), { anchor, chartId }),
    });
}

