const DEVELOPER_MODE = true;

const SW_VERSION = '0.14.17';
const CACHE_NAME = `scc-cache-v${SW_VERSION}`;

const PRECACHE_PAGES = [
    '/',
    '/phone',
    '/new',
    '/chart/_shell',
    '/embed/chart',
];

const PRECACHE_STATIC = [
    '/static/SCC/manifest.json',
    '/static/SCC/manifest-phone.json',
    '/static/favicon.ico',
    // Icons
    '/static/SCC/icons/icon-192.png',
    '/static/SCC/icons/icon-512.png',
    '/static/SCC/icons/icon-phone-180.png',
    '/static/SCC/icons/icon-phone-512.png',
    '/static/SCC/icons/celeration.svg',
    '/static/SCC/icons/icon-black.svg',
    // Images
    // CSS
    '/static/SCC/css/chart_menu.css',
    '/static/SCC/css/chart_overlays.css',
    '/static/SCC/css/tailwind.css',
    '/static/SCC/css/fonts.css',
    '/static/SCC/fonts/open-sans-latin.woff2',
    '/static/SCC/fonts/open-sans-latin-ext.woff2',
    // Core modules
    '/static/SCC/debugGlobal.js',
    '/static/SCC/feedbackModal.js',
    '/static/SCC/main.js',
    '/static/SCC/chartExplorer.js',
    '/static/SCC/chartPage.js',
    '/static/SCC/chartState.js',
    '/static/SCC/config.js',
    '/static/SCC/debug.js',
    '/static/SCC/eventBus.js',
    '/static/SCC/navigation.js',
    '/static/SCC/newChartFlow.js',
    '/static/SCC/pageFade.js',
    '/static/SCC/phonePage.js',
    '/static/SCC/phoneRedirect.js',
    '/static/SCC/pwaInstall.js',
    '/static/SCC/welcomeFlow.js',
    // Libraries
    '/static/lib/qrcode-generator.min.js',
    '/static/lib/idb.js',
    '/static/lib/noble-secp256k1-2.5.0.js',
    '/static/lib/qr-0.7.2.js',
    '/static/lib/socket.io-4.7.4.min.js',
    '/static/lib/xlsx.full.min.js',
    // Chart engine
    '/static/SCC/engine/chartEngine.js',
    '/static/SCC/engine/credits.js',
    '/static/SCC/engine/export.js',
    '/static/SCC/engine/fan.js',
    '/static/SCC/engine/frame.js',
    '/static/SCC/engine/furniture.js',
    '/static/SCC/engine/lines.js',
    '/static/SCC/engine/liveChart.js',
    '/static/SCC/engine/overlays.js',
    '/static/SCC/engine/scene.js',
    '/static/SCC/engine/series.js',
    '/static/SCC/engine/snapshot.js',
    '/static/SCC/engine/svgRenderer.js',
    // Storage
    '/static/SCC/storage/backupStorage.js',
    '/static/SCC/storage/chartStorage.js',
    '/static/SCC/storage/compactJson.js',
    '/static/SCC/storage/labelStorage.js',
    '/static/SCC/storage/messages.js',
    '/static/SCC/storage/newCharts.js',
    '/static/SCC/storage/pieces.js',
    '/static/SCC/storage/thumbnailCache.js',
    '/static/SCC/storage/undoStack.js',
    // Series
    '/static/SCC/series/dataEntry.js',
    '/static/SCC/series/entryVisibility.js',
    '/static/SCC/series/rowIds.js',
    '/static/SCC/series/dataUpdate.js',
    '/static/SCC/series/countSeries.js',
    '/static/SCC/series/calculatedSeries.js',
    '/static/SCC/series/calculatedCopies.js',
    '/static/SCC/series/countSeriesActions.js',
    '/static/SCC/series/seriesClickHandler.js',
    '/static/SCC/series/seriesFlash.js',
    '/static/SCC/series/storedEntries.js',
    '/static/SCC/series/tracePipeline.js',
    '/static/SCC/series/traceStyles.js',
    // Lines
    '/static/SCC/lines/aimLines.js',
    '/static/SCC/lines/areaDrag.js',
    '/static/SCC/lines/rangeTool.js',
    '/static/SCC/lines/allLines.js',
    '/static/SCC/lines/celLine.js',
    '/static/SCC/lines/lineClickHandler.js',
    '/static/SCC/lines/lineLabels.js',
    '/static/SCC/lines/phaseLines.js',
    '/static/SCC/lines/textNotes.js',
    // UI
    '/static/SCC/ui/advancedToggles.js',
    '/static/SCC/ui/advancedVisibility.js',
    '/static/SCC/ui/aimLineEditor.js',
    '/static/SCC/ui/rangeSection.js',
    '/static/SCC/ui/aboutModal.js',
    '/static/SCC/ui/botIdentityQr.js',
    '/static/SCC/ui/celLineEditor.js',
    '/static/SCC/ui/celSettingsModal.js',
    '/static/SCC/ui/chartTooltip.js',
    '/static/SCC/ui/celerationFan.js',
    '/static/SCC/ui/chartThumbnails.js',
    '/static/SCC/ui/chartUrl.js',
    '/static/SCC/ui/chartZoom.js',
    '/static/SCC/ui/credit.js',
    '/static/SCC/ui/dimensionsModal.js',
    '/static/SCC/ui/chatPane.js',
    '/static/SCC/ui/crosshair.js',
    '/static/SCC/ui/connectDialogs.js',
    '/static/SCC/ui/contactsDialog.js',
    '/static/SCC/ui/customLegend.js',
    '/static/SCC/ui/dialog.js',
    '/static/SCC/ui/serverDialog.js',
    '/static/SCC/ui/eventsTab.js',
    '/static/SCC/ui/goalsTab.js',
    '/static/SCC/ui/helpModal.js',
    '/static/SCC/ui/icons.js',
    '/static/SCC/ui/infoModal.js',
    '/static/SCC/ui/linkDialog.js',
    '/static/SCC/ui/initIcons.js',
    '/static/SCC/ui/lineEditorFactory.js',
    '/static/SCC/ui/lineSettingsModal.js',
    '/static/SCC/ui/modalHelpers.js',
    '/static/SCC/ui/panSlider.js',
    '/static/SCC/ui/phaseLineEditor.js',
    '/static/SCC/ui/phoneScreens.js',
    '/static/SCC/ui/pictureZoom.js',
    '/static/SCC/ui/qrCode.js',
    '/static/SCC/ui/qrScanner.js',
    '/static/SCC/ui/resetSettings.js',
    '/static/SCC/ui/settingsModal.js',
    '/static/SCC/ui/share.js',
    '/static/SCC/ui/shareDialogs.js',
    '/static/SCC/ui/galleryDialogs.js',
    '/static/SCC/ui/publicLinkDialog.js',
    '/static/SCC/ui/sharedIdentityInviteModal.js',
    '/static/SCC/ui/sharePane.js',
    '/static/SCC/ui/sharingConfirms.js',
    '/static/SCC/ui/sharingErrors.js',
    '/static/SCC/ui/sharingInbox.js',
    '/static/SCC/ui/siloControls.js',
    '/static/SCC/ui/siloLabels.js',
    '/static/SCC/ui/startDateModal.js',
    '/static/SCC/ui/swatchPicker.js',
    '/static/SCC/ui/toaster.js',
    '/static/SCC/ui/tooltip.js',
    '/static/SCC/ui/trendTab.js',
    // Util
    '/static/SCC/util/agg.js',
    '/static/SCC/util/chartAccess.js',
    '/static/SCC/util/chartPointer.js',
    '/static/SCC/util/codes.js',
    '/static/SCC/util/dates.js',
    '/static/SCC/util/dom.js',
    '/static/SCC/util/download.js',
    '/static/SCC/util/entryDates.js',
    '/static/SCC/util/filePathStore.js',
    '/static/SCC/util/filePicker.js',
    '/static/SCC/util/fit_lines.js',
    '/static/SCC/util/format.js',
    '/static/SCC/util/lifehash.js',
    '/static/SCC/util/lineInterpolation.js',
    '/static/SCC/util/pages.js',
    '/static/SCC/util/silos.js',
    // Import
    '/static/SCC/import/chartImport.js',
    '/static/SCC/import/dataImport.js',
    '/static/SCC/import/importUI.js',
    '/static/SCC/import/jsonBackwardsCompatibility.js',
    '/static/SCC/import/nativeImport.js',
    // Server sync
    '/static/Server/accountLink.js',
    '/static/Server/appUpdate.js',
    '/static/Server/chartsDb.js',
    '/static/Server/client-api.js',
    '/static/Server/compress.js',
    '/static/Server/contactRequests.js',
    '/static/Server/contacts.js',
    '/static/Server/crypto.js',
    '/static/Server/groupFormats.js',
    '/static/Server/groupNetwork.js',
    '/static/Server/groupState.js',
    '/static/Server/groupStore.js',
    '/static/Server/groupStream.js',
    '/static/Server/groupSync.js',
    '/static/Server/groupWrite.js',
    '/static/Server/identityExport.js',
    '/static/Server/identitySocket.js',
    '/static/Server/init.js',
    '/static/Server/onlineStatus.js',
    '/static/Server/serverUse.js',
    '/static/Server/protocol7.js',
    '/static/Server/secretLink.js',
    '/static/Server/serverClock.js',
    '/static/Server/sharedIdentityLink.js',
    '/static/Server/sharing.js',
    '/static/Server/galleries.js',
    '/static/Server/publicLinks.js',
    '/static/Server/syncClient.js',
    '/static/Server/syncLinkFlow.js',
    '/static/Server/teams.js',
    '/static/SCC/embed/embedBridge.js',
    '/static/SCC/embed/embedState.js',
    '/static/SCC/embed/postMessageBridge.js',
];

function isStaticAsset(url) {
    const path = new URL(url).pathname;
    return path.startsWith('/static/');
}

function isNavigationRequest(request) {
    return request.mode === 'navigate';
}

/** @returns {string|null} the cached page that shows an address which has no page of its own in the cache */
function shellFor(url) {
    const path = new URL(url).pathname;
    if (path.startsWith('/chart/')) return '/chart/_shell';
    return path.startsWith('/join/') ? '/' : null;
}

async function assertServerRunsThisVersion() {
    const response = await fetch('/version.json', { cache: 'no-store' });
    const { v } = await response.json();
    if (v !== SW_VERSION) {
        throw new Error(`Server runs v${v}, not v${SW_VERSION}`);
    }
}

self.addEventListener('install', (event) => {
    const fresh = { cache: 'reload' };
    event.waitUntil((async () => {
        await assertServerRunsThisVersion();
        const cache = await caches.open(CACHE_NAME);
        await cache.addAll(PRECACHE_PAGES.map(url => new Request(url, { ...fresh, headers: { 'X-SCC-Precache': '1' } })));
        await cache.addAll(PRECACHE_STATIC.map(url => new Request(url, fresh)));
        await assertServerRunsThisVersion();
    })());
});

self.addEventListener('message', (event) => {
    if (event.data?.type === 'SKIP_WAITING') {
        self.skipWaiting();
    } else if (event.data?.type === 'GET_VERSION') {
        event.ports[0]?.postMessage(SW_VERSION);
    }
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then(cacheNames => {
                const deletePromises = cacheNames
                    .filter(name => name.startsWith('scc-cache-') && name !== CACHE_NAME)
                    .map(name => caches.delete(name));
                return Promise.all(deletePromises);
            })
            .then(() => self.registration.navigationPreload?.enable())
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (event) => {
    const url = event.request.url;
    const request = event.request;

    if (request.method !== 'GET') {
        return;
    }

    if (!url.startsWith('http')) {
        return;
    }

    if (DEVELOPER_MODE) {
        return;
    }

    if (isNavigationRequest(request)) {
        event.respondWith(serverPageFirst(event));
        return;
    }

    if (isStaticAsset(url)) {
        event.respondWith(cacheFirstWithNetwork(request));
        return;
    }
});

async function serverPageFirst(event) {
    const request = event.request;
    let response;
    try {
        response = (await event.preloadResponse) ?? await fetch(request);
    } catch (err) {
        const cached = await cachedPage(request);
        if (cached) return cached;
        throw err;
    }
    // Cached assets belong to SW_VERSION, so a page from another server version is served from the cache.
    if (response.type !== 'basic' || response.headers.get('X-SCC-Version') === SW_VERSION) {
        return response;
    }
    return (await cachedPage(request)) ?? response;
}

async function cachedPage(request) {
    // Never caches.match() globally: older SW_VERSION buckets hold different bytes under the same unversioned URLs.
    const cache = await caches.open(CACHE_NAME);
    const shell = shellFor(request.url);
    return (await cache.match(request, { ignoreSearch: true })) ?? (shell ? cache.match(shell) : undefined);
}

async function cacheFirstWithNetwork(request) {
    const cache = await caches.open(CACHE_NAME);
    const cachedResponse = await cache.match(request);
    if (cachedResponse) {
        return cachedResponse;
    }

    try {
        const networkResponse = await fetch(request);

        if (networkResponse.ok) {
            cache.put(request, networkResponse.clone());
        }

        return networkResponse;
    } catch (err) {
        console.error(`[SW ${SW_VERSION}] Fetch failed: ${request.url.substring(0, 60)}...`, err);
        throw err;
    }
}
