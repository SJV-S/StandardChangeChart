import { showDialog } from './dialog.js';
import { qrSvg } from './qrCode.js';
import { askToUseServer } from './serverDialog.js';
import { createToast } from './toaster.js';
import { checkNumber, computerCode } from '../util/codes.js';
import { homeUrl } from '../util/pages.js';
import { askPhoneForAccounts, awaitAccounts, createAccountLink, takeAccounts } from '../../Server/accountLink.js';
import { getActiveIdentity, getIdentityKeyMaterial, getPrimaryIdentity, getSubIdentities } from '../../Server/init.js';
import { refreshAll } from '../../Server/syncClient.js';

const LASTS_SECONDS = 900;

/** @param {number} seconds @returns {string} */
const clock = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * @param {{title: string, about?: string, instruction: string, code: string, below?: string, onClose?: () => void}} options `about`, `instruction` and `below` are HTML
 * @returns {{close: () => void}}
 */
function showCode({ title, about, instruction, code, below = '', onClose }) {
    const until = Date.now() + LASTS_SECONDS * 1000;
    const left = () => Math.max(0, Math.round((until - Date.now()) / 1000));
    const picture = qrSvg(code);
    const dialog = showDialog({
        draw: () => ({
            title,
            body: `${about ? `<p class="mb-4 text-sm text-gray-600">${about}</p>` : ''}<p class="text-sm text-gray-600">${instruction}</p>
                <div class="w-64 h-64 mx-auto mt-6" role="img" aria-label="Code for the phone" data-phone-code>${picture}</div>${below}
                <p class="mt-6 text-xs text-center text-gray-500">Works once. Expires in <span data-countdown>${clock(left())}</span>.</p>`,
        }),
        onClose: () => {
            clearInterval(timer);
            onClose?.();
        },
    });
    const timer = setInterval(() => {
        const countdown = document.querySelector('[data-countdown]');
        if (countdown) countdown.textContent = clock(left());
        if (!left()) dialog.close();
    }, 1000);
    return dialog;
}

const accountsHere = async () => [await getPrimaryIdentity(), ...await getSubIdentities()].filter(Boolean);

/** Charts of every account have to be on the server before a phone can get them. */
async function sendEverything() {
    for (const { userId } of await accountsHere()) {
        const active = getActiveIdentity();
        await refreshAll(userId === active.userId ? active : await getIdentityKeyMaterial(userId));
    }
}

/** @param {HTMLElement} anchor */
export async function openConnectPhone(anchor) {
    if (!await askToUseServer('phone')) return;
    let url;
    try {
        ({ url } = await createAccountLink());
    } catch (err) {
        console.error('[Connect] No code:', err);
        createToast({ message: 'No code was made. Check the connection and try again.', type: 'error', anchor });
        return;
    }
    showCode({
        title: 'Connect phone',
        about: 'Your phone gets a copy of all your accounts, charts and contacts. Use it to enter data when you are away from the computer. Everything stays in sync, and the copy is an extra backup.',
        instruction: 'Scan this with your phone\'s camera.',
        code: url,
    });
    sendEverything().catch(err => console.warn('[Connect] The charts are sent later:', err));
}

export async function openRestoreFromPhone() {
    if (!await askToUseServer('phone')) return;
    const link = askPhoneForAccounts();
    const waiting = new AbortController();
    const number = await checkNumber(link.linkSecret);
    const dialog = showCode({
        title: 'Restore from your phone',
        instruction: 'On the phone, tap your picture and then <span class="font-semibold whitespace-nowrap">Connect a computer</span>.',
        below: `<div class="mt-3 text-center text-4xl font-bold tracking-wide text-gray-700" data-check-number>${number}</div>`,
        code: computerCode(link.linkId, link.linkSecret),
        onClose: () => waiting.abort(),
    });
    try {
        const accounts = await awaitAccounts(link, waiting.signal);
        if (!accounts) return;
        await takeAccounts(accounts);
    } catch (err) {
        console.error('[Connect] Nothing was taken over:', err);
        dialog.close();
        createToast({ message: 'Copying from the phone failed. Make a new code and try again.', type: 'error', position: 'top-right' });
        return;
    }
    dialog.close();
    window.location.href = homeUrl();
}
