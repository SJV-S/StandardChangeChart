// PWA Install Handler
// Must be loaded as regular script (not module) to catch beforeinstallprompt early

let deferredPrompt = null;
const INSTALLED_FLAG = 'pwa-installed';

function initInstallButton() {
    const installRow = document.getElementById('install-row');
    const installBtn = document.getElementById('install-btn');
    const helpUnsupported = document.getElementById('install-help-unsupported');
    const helpSupported = document.getElementById('install-help-supported');
    if (!installRow || !installBtn) return;

    if (location.protocol.endsWith('-extension:') || window.matchMedia('(display-mode: standalone)').matches) {
        installRow.classList.add('hidden');
        return;
    }

    if (localStorage.getItem(INSTALLED_FLAG)) installRow.classList.add('hidden');

    // Browsers fire this only while the app isn't installed.
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredPrompt = e;
        localStorage.removeItem(INSTALLED_FLAG);
        installRow.classList.remove('hidden');
        installBtn.disabled = false;
        if (helpUnsupported) helpUnsupported.classList.add('hidden');
        if (helpSupported) helpSupported.classList.remove('hidden');
    });

    installBtn.addEventListener('click', async () => {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        console.log('[PWA] Install outcome:', outcome);
        deferredPrompt = null;
        installRow.classList.add('hidden');
    });

    window.addEventListener('appinstalled', () => {
        console.log('[PWA] App installed');
        deferredPrompt = null;
        localStorage.setItem(INSTALLED_FLAG, '1');
        installRow.classList.add('hidden');
    });
}

// Run when DOM is ready
function initPWA() {
    initInstallButton();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPWA);
} else {
    initPWA();
}
