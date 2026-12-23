
export const PROTOCOL_VERSION = 1;

const configEl = document.getElementById('embed-config');
const ALLOWED_ORIGINS = (configEl?.dataset.allowedOrigins || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

const requestedOrigin = new URLSearchParams(window.location.search).get('origin');
export const hostOrigin = requestedOrigin && ALLOWED_ORIGINS.includes(requestedOrigin) ? requestedOrigin : null;

export function postToHost(message) {
    if (!hostOrigin) {
        console.error('[Embed] No allowed host origin (missing/unrecognized ?origin= query param) — refusing to postMessage');
        return;
    }
    window.parent.postMessage(message, hostOrigin);
}

/**
 * @param {'csv'|'json'|'png'} exportType
 * @param {string} filename
 * @param {string} mimeType
 * @param {string} content
 */
export function postExportRequest(exportType, filename, mimeType, content) {
    postToHost({
        type: 'TC2_EMBED_EXPORT_REQUEST',
        version: PROTOCOL_VERSION,
        payload: { exportType, filename, mimeType, content }
    });
}
