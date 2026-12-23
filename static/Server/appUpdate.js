import { createToast } from '../SCC/ui/toaster.js';
import { usesServiceWorker } from '../SCC/util/pages.js';

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

let applyingUpdate = false;
let updateToast = null;

/**
 * @param {ServiceWorker} worker
 * @returns {Promise<string>}
 */
function versionOf(worker) {
    return new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (e) => resolve(e.data);
        worker.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
    });
}

/** @param {ServiceWorkerRegistration} reg */
function applyUpdate(reg) {
    applyingUpdate = true;
    if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    else location.reload();
}

/**
 * @param {ServiceWorkerRegistration} reg
 * @param {ServiceWorker} worker
 */
async function offerUpdate(reg, worker) {
    const version = await versionOf(worker);
    updateToast?.remove();
    updateToast = createToast({
        message: `Version ${version} has been released.`,
        buttons: [{ label: 'Update', type: 'primary', onClick: () => applyUpdate(reg) }],
    });
}

function checkForUpdate(reg) {
    reg.update().catch(() => {});
}

async function registerServiceWorker() {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!applyingUpdate) return;
        applyingUpdate = false;
        location.reload();
    });

    const reg = await navigator.serviceWorker.register('/service-worker.js');

    if (reg.waiting && navigator.serviceWorker.controller) {
        applyUpdate(reg);
        return;
    }

    reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        worker?.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
                offerUpdate(reg, worker);
            }
        });
    });

    setInterval(() => checkForUpdate(reg), UPDATE_CHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkForUpdate(reg);
    });
}

if ('serviceWorker' in navigator && usesServiceWorker()) {
    registerServiceWorker().catch((err) => console.error('[SW] Registration failed:', err));
}
