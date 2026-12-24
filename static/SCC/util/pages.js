const IS_EXTENSION = location.protocol === 'app:' || location.protocol.endsWith('-extension:');

const SERVER_ORIGIN = location.origin;

const API_ORIGIN = SERVER_ORIGIN;

const LINK_ORIGIN = SERVER_ORIGIN;

const EXTENSION_PAGES = {
    home: '/index.html',
    chart: '/chart.html',
    welcome: '/welcome.html',
    sync: '/sync.html',
};

const GALLERY_ID = /^[\w-]{1,16}$/;

/** @returns {string} */
export function serverOrigin() {
    return SERVER_ORIGIN;
}

/**
 * @param {string} path
 * @returns {string}
 */
export function serverUrl(path) {
    return SERVER_ORIGIN + path;
}

/** @returns {string} */
export function apiOrigin() {
    return API_ORIGIN;
}

/**
 * @param {string} path
 * @returns {string}
 */
export function apiUrl(path) {
    return API_ORIGIN + path;
}

/** @returns {string} */
export function homeUrl() {
    return IS_EXTENSION ? EXTENSION_PAGES.home : '/';
}

/**
 * @param {string} chartId
 * @returns {string}
 */
export function chartUrl(chartId) {
    return IS_EXTENSION ? `${EXTENSION_PAGES.chart}?id=${encodeURIComponent(chartId)}` : websiteChartPath(chartId);
}

/**
 * @param {HTMLAnchorElement} link
 * @param {string|null} label
 */
export function setNewChartLabel(link, label) {
    // After the # so that the server never sees the label.
    link.hash = label ? `label=${encodeURIComponent(label)}` : '';
}

/** @returns {string} */
export function newChartLabel() {
    return new URLSearchParams(location.hash.slice(1)).get('label') ?? '';
}

/** @returns {string} */
export function linkOrigin() {
    return LINK_ORIGIN;
}

/**
 * @param {string} path
 * @param {string} secret
 * @returns {string}
 */
export function secretLinkUrl(path, secret) {
    return `${LINK_ORIGIN}${path}#${secret}`;
}

/**
 * @param {string} group
 * @param {string} link
 * @param {string} fragment
 * @returns {string}
 */
export function joinUrl(group, link, fragment) {
    return secretLinkUrl(`/join/${group}/${link}`, fragment);
}

/**
 * @param {string} pathname
 * @returns {{group: string, link: string}|null}
 */
export function joinLinkFromPath(pathname) {
    const match = pathname.match(/^\/join\/([0-9a-f]{32})\/([0-9a-f]{16})$/);
    return match ? { group: match[1], link: match[2] } : null;
}

/** @returns {{group: string, link: string}|null} the join link this page was opened with */
export function currentJoinLink() {
    return joinLinkFromPath(IS_EXTENSION ? new URLSearchParams(location.search).get('join') ?? '' : location.pathname);
}

/**
 * @param {string} chartId
 * @returns {string}
 */
function websiteChartPath(chartId) {
    return `/chart/${chartId}`;
}

/**
 * @param {string} linkId
 * @returns {string}
 */
export function syncLinkUrl(linkId) {
    return `/sync/${linkId}`;
}

/**
 * @param {string} linkId
 * @returns {string}
 */
export function shareInviteUrl(linkId) {
    return `/?share_invite=${linkId}`;
}

/**
 * @param {URL} link
 * @returns {string}
 */
export function pageUrlFromLink(link) {
    if (!IS_EXTENSION) return link.pathname + link.search + link.hash;
    if (joinLinkFromPath(link.pathname)) return `${homeUrl()}?join=${encodeURIComponent(link.pathname)}${link.hash}`;
    if (isHomePath(link.pathname)) return homeUrl() + link.search + link.hash;
    return serverUrl(link.pathname + link.search + link.hash);
}

/**
 * @param {string} pathname
 * @returns {boolean}
 */
export function isHomePath(pathname) {
    return pathname === '/';
}

/** @returns {string} */
export function phoneUrl() {
    return '/phone';
}

/** @returns {boolean} */
export function onPhonePage() {
    return location.pathname === phoneUrl();
}

/** @returns {boolean} */
export function usesServiceWorker() {
    return !IS_EXTENSION && !onWelcomePage();
}

/** @returns {boolean} */
export function onWelcomePage() {
    return IS_EXTENSION
        ? location.pathname === EXTENSION_PAGES.welcome
        : location.pathname.startsWith('/welcome');
}

/** @returns {string|null} */
export function currentChartId() {
    return IS_EXTENSION
        ? new URLSearchParams(location.search).get('id')
        : chartIdFromPath(location.pathname);
}

/**
 * @param {string} pathname
 * @returns {string|null}
 */
export function chartIdFromPath(pathname) {
    return pathname.match(/^\/chart\/([^/]+)$/)?.[1] ?? null;
}

/** @returns {string|null} */
export function currentGalleryId() {
    const id = IS_EXTENSION
        ? new URLSearchParams(location.search).get('id')
        : location.pathname.match(/^\/g\/([^/]+)$/)?.[1];
    return id && GALLERY_ID.test(id) ? id : null;
}

/** @returns {string|null} */
export function currentSyncLinkId() {
    return IS_EXTENSION
        ? new URLSearchParams(location.search).get('link')
        : syncLinkIdFromPath(location.pathname);
}

/**
 * @param {string} pathname
 * @returns {string|null}
 */
export function syncLinkIdFromPath(pathname) {
    return pathname.match(/^\/sync\/([^/]+)$/)?.[1] ?? null;
}
