import { hasNoAccountYet, redeemAccountLink, takeAccounts } from '/static/Server/accountLink.js';
import { identityKeysFromPayload, loadUserPreferences } from '/static/Server/init.js';
import { askToUseServer } from '/static/SCC/ui/serverDialog.js';
import { drawLifeHash } from '/static/SCC/util/lifehash.js';
import { currentSyncLinkId, homeUrl } from '/static/SCC/util/pages.js';

const loadingEl = document.getElementById('link-loading');
const errorEl   = document.getElementById('link-error');
const errorMsg  = document.getElementById('link-error-msg');
const confirmEl = document.getElementById('link-confirm');
const confirmBtn = document.getElementById('confirm-btn');

function showError(msg) {
    loadingEl.classList.add('hidden');
    errorMsg.textContent = msg;
    errorEl.classList.remove('hidden');
}

/** @param {import('./accountLink.js').Accounts} accounts */
async function ask(accounts) {
    await drawLifeHash(document.getElementById('confirm-lifehash'), (await identityKeysFromPayload(accounts)).nostrPublicKey);
    document.getElementById('confirm-name').textContent = accounts.displayName || 'Unnamed';
    const others = document.getElementById('confirm-others');
    const names = (accounts.others ?? []).map(({ displayName }) => displayName || 'Unnamed');
    others.textContent = `${names.join(', ')} ${names.length === 1 ? 'comes' : 'come'} with it.`;
    others.classList.toggle('hidden', !names.length);
    loadingEl.classList.add('hidden');
    confirmEl.classList.remove('hidden');
    confirmBtn.addEventListener('click', async () => {
        confirmBtn.disabled = true;
        confirmBtn.textContent = 'Connecting...';
        await takeAccounts(accounts);
        window.location.href = homeUrl();
    });
}

/** A device without accounts has nothing to keep off the server, and its other device agreed. */
async function mayRedeem() {
    await loadUserPreferences();
    return await hasNoAccountYet() || askToUseServer('device');
}

const linkId = currentSyncLinkId();
const linkSecret = window.location.hash?.slice(1) || null;
if (!linkId || !linkSecret) {
    showError('This link is incomplete. Copy the whole link and open it again.');
} else {
    mayRedeem().then(async (may) => {
        if (may) await ask(await redeemAccountLink(linkId, linkSecret));
        else showError('Nothing was copied. Open the link again to go on.');
    }).catch((err) => {
        console.error('[AccountLink] Redeem failed:', err);
        showError(navigator.onLine
            ? 'This link was already used or has expired. Make a new one on your other device.'
            : 'No connection. Open the link again once you are online.');
    });
}
