function hide() {
    const overlay = document.getElementById('about-modal');
    overlay.classList.add('hidden');
    overlay.classList.remove('flex');
}

export function showAboutModal() {
    const overlay = document.getElementById('about-modal');
    overlay.classList.remove('hidden');
    overlay.classList.add('flex');
}

export function initAboutModal() {
    const overlay = document.getElementById('about-modal');
    document.getElementById('about-close-btn').addEventListener('click', hide);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) hide();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !overlay.classList.contains('hidden')) hide();
    });
}
