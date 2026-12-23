
import { redeemSecretLink } from '/static/Server/secretLink.js';
import { importSharedSubIdentity, setActiveIdentity, hasLocalIdentityForPayload } from '/static/Server/init.js';
import { askToUseServer } from './serverDialog.js';
import { createToast } from './toaster.js';

const PURPOSE = 'shared-identity';

function parseInviteParams() {
    const params = new URLSearchParams(window.location.search);
    const linkId = params.get('share_invite');
    const linkSecret = window.location.hash?.slice(1) || null;
    if (!linkId || !linkSecret) return null;
    return { linkId, linkSecret };
}

function stripInviteFromUrl() {
    const url = new URL(window.location.href);
    url.searchParams.delete('share_invite');
    url.hash = '';
    window.history.replaceState({}, '', url);
}

function showInviteModal(payload) {
    const overlay = document.getElementById('shared-identity-invite-modal');
    const acceptBtn = document.getElementById('shared-identity-invite-accept');
    const declineBtn = document.getElementById('shared-identity-invite-decline');

    document.getElementById('shared-identity-invite-sender').textContent = payload.sharedByDisplayName || 'Unnamed';
    document.getElementById('shared-identity-invite-account').textContent = payload.displayName || 'Unnamed';

    // Purpose note is optional — only the bot QR flow supplies one, so the row
    // stays hidden for links made from Manage Accounts.
    const purposeRow = document.getElementById('shared-identity-invite-purpose-row');
    document.getElementById('shared-identity-invite-purpose').textContent = payload.purposeNote || '';
    purposeRow.classList.toggle('hidden', !payload.purposeNote);

    overlay.classList.remove('hidden');
    overlay.classList.add('flex');

    acceptBtn.addEventListener('click', async () => {
        acceptBtn.disabled = true;
        declineBtn.disabled = true;
        try {
            const record = await importSharedSubIdentity(payload);
            await setActiveIdentity(record.userId);
        } catch (err) {
            console.error('[SharedIdentityInvite] Import failed:', err);
            createToast({ message: 'The account wasn\'t added. Ask for a new invite link.', type: 'error' });
        }
        overlay.classList.add('hidden');
        overlay.classList.remove('flex');
    }, { once: true });

    declineBtn.addEventListener('click', () => {
        overlay.classList.add('hidden');
        overlay.classList.remove('flex');
    }, { once: true });
}

export async function checkForSharedIdentityInvite() {
    const params = parseInviteParams();
    if (!params) return;
    if (!await askToUseServer('accountLink')) {
        stripInviteFromUrl();
        return;
    }

    let payload;
    try {
        payload = await redeemSecretLink(params.linkId, params.linkSecret, PURPOSE);
    } catch (err) {
        console.error('[SharedIdentityInvite] Redeem failed:', err);
        stripInviteFromUrl();
        createToast({ message: navigator.onLine ? 'This invite link no longer works. Ask for a new one.' : 'No connection. Open the invite link again once you are online.', type: 'error' });
        return;
    }
    stripInviteFromUrl();

    if (await hasLocalIdentityForPayload(payload)) return;

    showInviteModal(payload);
}
