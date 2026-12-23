
import { createSubIdentity } from '../../Server/init.js';
import { shareSubIdentity } from '../../Server/sharedIdentityLink.js';
import { createModalHeader } from './modalHelpers.js';

function renderOverlay(identity, url) {
    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 bg-black/50 flex items-center justify-center z-50';

    const card = document.createElement('div');
    card.className = 'modal-shell max-w-sm mx-4 gap-3';

    const { header } = createModalHeader(`Scan to import: ${identity.displayName}`, () => overlay.remove());
    header.classList.add('mb-0');
    card.appendChild(header);

    const qrContainer = document.createElement('div');
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    qrContainer.className = 'flex justify-center';
    qrContainer.innerHTML = qr.createSvgTag(4, 0);
    card.appendChild(qrContainer);

    const userIdEl = document.createElement('div');
    userIdEl.textContent = `userId: ${identity.userId}`;
    userIdEl.className = 'text-xs text-gray-500 break-all text-center';
    card.appendChild(userIdEl);

    const expiryEl = document.createElement('div');
    expiryEl.textContent = 'Expires in 15 minutes — scan promptly.';
    expiryEl.className = 'text-xs text-gray-500';
    card.appendChild(expiryEl);

    const urlEl = document.createElement('textarea');
    urlEl.value = url;
    urlEl.readOnly = true;
    urlEl.className = 'field w-full text-xs';
    urlEl.rows = 3;
    card.appendChild(urlEl);

    const closeBtn = document.createElement('button');
    closeBtn.textContent = 'Close';
    closeBtn.className = 'btn btn-secondary';
    closeBtn.addEventListener('click', () => overlay.remove());
    const footer = document.createElement('div');
    footer.className = 'modal-footer mt-3';
    footer.appendChild(closeBtn);
    card.appendChild(footer);

    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
    document.body.appendChild(overlay);
}

/**
 * @param {string} displayName
 * @param {string} [purposeNote]
 * @returns {Promise<object>}
 */
export async function createBotIdentityWithQR(displayName, purposeNote) {
    const identity = await createSubIdentity(displayName, 'Both');
    const { url } = await shareSubIdentity(identity.userId, purposeNote || `Bot: ${displayName}`);
    renderOverlay(identity, url);
    return identity;
}
