import { button, showDialog } from './dialog.js';
import { createConfirmToast } from './toaster.js';
import { getUserPreferences, isSyncEnabled, SERVER_USE, setUserPreference } from '../../Server/init.js';
import { checkServer } from '../../Server/onlineStatus.js';
import { whatNeedsServer } from '../../Server/serverUse.js';

const DEVICES = 'Your keys pass through our server once, encrypted, and are deleted when the other device has them.';

const NEEDED_FOR = {
    share: 'Sharing needs our server.',
    contacts: 'Contacts and teams need our server.',
    phone: `Your phone is reached through our server. ${DEVICES}`,
    device: `Your other devices are reached through our server. ${DEVICES}`,
    chartLink: 'This link is for a shared chart. Opening it needs our server.',
    teamLink: 'This link is for a team. Opening it needs our server.',
    contactLink: 'This link is for a contact. Adding them needs our server.',
    accountLink: 'A shared account comes through our server.',
    shareAccount: 'Sharing an account needs our server.',
    agent: 'Agents reach your charts through our server.',
    gallery: 'Galleries are on our server. We, and anyone with the link, can read the charts you publish.',
    publicLink: 'The image is on our server. We, and anyone with the link, can see it.',
    settings: 'Needed for your other devices, sharing, contacts and your phone.',
    feedback: 'Feedback is sent to our server. We read your text, but don\'t keep who sent it.',
    change: 'This needs our server.',
};

/**
 * Whether a feature that needs the server may go on. With the server off, the user is asked to turn it on.
 * @param {keyof NEEDED_FOR} feature
 * @returns {Promise<boolean>}
 */
export function askToUseServer(feature) {
    if (isSyncEnabled()) return Promise.resolve(true);
    return new Promise((resolve) => {
        const dialog = showDialog({
            draw: () => ({
                title: 'Use our server?',
                body: `<p class="text-sm text-gray-700">${NEEDED_FOR[feature]}</p>
                    <ul class="list-disc pl-5 mt-3 space-y-1 text-sm text-gray-700">
                        <li>Your charts and contacts are kept on our server, encrypted. We can't read them.</li>
                        <li>We can see your contact code, who is on each shared chart, and when and how much changes.</li>
                        <li>Each request is logged with the time. Your IP address isn't kept.</li>
                    </ul>
                    <p class="mt-3 text-xs text-gray-500">You can turn it off again in App Settings.</p>`,
                foot: button('Not now', 'refuse') + button('Use it', 'use', { kind: 'primary' }),
            }),
            on: {
                refuse: () => dialog.close(),
                async use(_, element) {
                    element.disabled = true;
                    await setUserPreference(SERVER_USE, true);
                    await checkServer();
                    resolve(true);
                    dialog.close();
                },
            },
            onClose: () => resolve(isSyncEnabled()),
        });
    });
}

/** @param {{shared: boolean, published: boolean}} needs @returns {string} */
const publishedStays = ({ published }) => (published ? ' Published galleries and public links stay public, without your changes.' : '');

/**
 * Turn the server off, after asking when something here depends on it.
 * @param {HTMLElement} anchor
 */
export async function turnServerOff(anchor) {
    const turnOff = async () => {
        await setUserPreference('toldServerIsOff', true);
        await setUserPreference(SERVER_USE, false);
    };
    const needs = await whatNeedsServer();
    if (!needs.shared && !needs.published) {
        await turnOff();
        return;
    }
    createConfirmToast({
        message: `Your shared charts, contacts and teams stop updating until you use our server again.${publishedStays(needs)}`,
        yesLabel: 'Turn off',
        noLabel: 'Keep it on',
        anchor,
        onYes: turnOff,
    });
}

/** Off used to leave shared charts syncing. Who had it off then is told once that it no longer does. */
export async function tellServerIsOff() {
    if (isSyncEnabled() || getUserPreferences().toldServerIsOff) return;
    const needs = await whatNeedsServer();
    const told = () => setUserPreference('toldServerIsOff', true);
    if (!needs.shared && !needs.published) {
        await told();
        return;
    }
    createConfirmToast({
        message: `You had sync turned off. The app no longer sends your charts or changes to our server, so your shared charts, contacts and teams have stopped updating.${publishedStays(needs)}`,
        yesLabel: 'Use our server',
        noLabel: 'Keep it off',
        position: 'top-right',
        onYes: async () => {
            await told();
            await setUserPreference(SERVER_USE, true);
        },
        onNo: told,
    });
}
