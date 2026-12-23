
let initialized = false;

function hide() {
    const overlay = document.getElementById('help-modal');
    overlay.classList.add('hidden');
    overlay.classList.remove('flex');
}

function show() {
    const overlay = document.getElementById('help-modal');
    overlay.classList.remove('hidden');
    overlay.classList.add('flex');
}

export function initHelpModal() {
    if (initialized) return;
    initialized = true;

    const openBtn = document.getElementById('help-btn');
    const overlay = document.getElementById('help-modal');
    const closeBtn = document.getElementById('help-modal-close-btn');
    if (!openBtn || !overlay || !closeBtn) return;

    openBtn.addEventListener('click', show);
    closeBtn.addEventListener('click', hide);

    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) hide();
    });

    // toggled by class, so setupModalClose()'s style.display check never matches.
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !overlay.classList.contains('hidden')) hide();
    });

    // Downloading is the whole point of the modal — close it once the user has.
    const downloadBtn = document.getElementById('help-download-btn');
    if (downloadBtn) downloadBtn.addEventListener('click', hide);
}
