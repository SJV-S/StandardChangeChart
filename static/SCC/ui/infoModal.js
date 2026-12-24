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
    // Capture: a dialog on top closes on the same key press, and has to be seen before it is gone.
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || overlay.classList.contains('hidden') || document.querySelector('[data-dialog]')) return;
        close();
    }, true);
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
