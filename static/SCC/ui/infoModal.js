import { getUserPreferences, setUserPreference } from '../../Server/init.js';

let infoModalInitialized = false;

function setupInfoModal() {
    if (infoModalInitialized) return;
    infoModalInitialized = true;

    const overlay = document.getElementById('info-modal');
    const closeBtn = document.getElementById('info-modal-close-btn');
    const checkbox = document.getElementById('info-modal-dont-show');

    function close() {
        setUserPreference('hideInfoModal', checkbox.checked);
        overlay.classList.add('hidden');
        overlay.classList.remove('flex');
    }

    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) close();
    });
}

export function showInfoModal() {
    setupInfoModal();
    const checkbox = document.getElementById('info-modal-dont-show');
    checkbox.checked = !!getUserPreferences().hideInfoModal;
    const overlay = document.getElementById('info-modal');
    overlay.classList.remove('hidden');
    overlay.classList.add('flex');
}

export function initInfoModal() {
    if (getUserPreferences().hideInfoModal) return;
    showInfoModal();
}
