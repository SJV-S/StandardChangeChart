import { joinLinkFromPath, isHomePath, pageUrlFromLink } from '../util/pages.js';
import { readLinkFragment } from '../../Server/groupFormats.js';
import { escapeHtml } from '../util/dom.js';
import { createToast } from './toaster.js';
import { button, field, fieldValue, showDialog } from './dialog.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @param {string} raw
 * @returns {URL|null}
 */
function parseReceivedLink(raw) {
    let url;
    try {
        url = new URL(raw, window.location.origin);
    } catch {
        return null;
    }
    const secret = url.hash.slice(1);
    if (!secret) return null;
    if (joinLinkFromPath(url.pathname)) return readLinkFragment(secret) ? url : null;
    return isHomePath(url.pathname) && UUID_PATTERN.test(url.searchParams.get('share_invite') ?? '') ? url : null;
}

/** @param {{title: string, text: string, action: string}} options */
function openLinkDialog({ title, text, action }) {
    const follow = (_, element) => {
        const url = parseReceivedLink(fieldValue('received-link'));
        if (url) window.location.href = pageUrlFromLink(url);
        else createToast({ message: 'This link doesn\'t work here. Copy the whole link and paste it again.', type: 'refusal', anchor: element });
    };
    showDialog({
        draw: () => ({
            title,
            body: `<p class="text-sm text-gray-500 mb-3">${escapeHtml(text)}</p>${field('received-link', 'Link', '', { maxLength: 2000, placeholder: 'https://…' })}`,
            foot: button(action, 'follow', { kind: 'primary' }),
        }),
        on: { follow },
    });
    const input = document.getElementById('received-link');
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') follow(undefined, input); });
    input.focus();
}

export const openJoinLinkDialog = () => openLinkDialog({
    title: 'Join with a link',
    text: 'Got a link to a chart or team? Paste it here to ask to join.',
    action: 'Continue',
});

export const openAccountLinkDialog = () => openLinkDialog({
    title: 'Add a shared account',
    text: 'Paste the link someone sent you. You see whose account it is before it is added.',
    action: 'Continue',
});
