import { createBackupFile, restoreFromBackup, readBackupFile, hasIdentityKeys } from '/static/SCC/storage/backupStorage.js';
import { listCharts } from '/static/SCC/storage/chartStorage.js';
import {
    setUserPreference, getUserPreferences, getDisplayName, getActiveIdentity, getIdentityKeyMaterial,
    getPrimaryIdentity, getSubIdentities, createSubIdentity, deleteSubIdentity, isSyncEnabled, SERVER_USE
} from '/static/Server/init.js';
import { saveFilePicker, openFilePicker } from '/static/SCC/util/filePicker.js';
import { renameIdentity } from '/static/Server/syncClient.js';
import { shareSubIdentity } from '/static/Server/sharedIdentityLink.js';
import { nowUnixSeconds } from '/static/SCC/util/dates.js';
import { checkServer, getStatusText } from '/static/Server/onlineStatus.js';
import { showInfoModal } from '/static/SCC/ui/infoModal.js';
import { initAboutModal, showAboutModal } from '/static/SCC/ui/aboutModal.js';
import { drawLifeHash } from '/static/SCC/util/lifehash.js';
import { createToast, createConfirmToast, createTextInputDialog } from '/static/SCC/ui/toaster.js';
import { openAccountLinkDialog } from '/static/SCC/ui/linkDialog.js';
import { charts, icon, showDialog } from '/static/SCC/ui/dialog.js';
import { openConnectPhone, openRestoreFromPhone } from '/static/SCC/ui/connectDialogs.js';
import { askToUseServer, turnServerOff } from '/static/SCC/ui/serverDialog.js';
import { attachTooltip } from '/static/SCC/ui/initIcons.js';
import { serverOrigin } from '/static/SCC/util/pages.js';
import { npubOf } from '/static/Server/crypto.js';
import { eventBus, EVENTS } from '/static/SCC/eventBus.js';
import { knownGalleries } from '/static/Server/galleries.js';
import { openPublishedGalleries } from '/static/SCC/ui/galleryDialogs.js';

export async function performBackupExport() {
    const { blob, filename } = await createBackupFile();
    const saved = await saveFilePicker(blob, filename, 'application/gzip', 'filePathBackup', [
        { description: 'SCC Backup', accept: { 'application/gzip': ['.json.gz'] } }
    ]);
    if (saved) {
        await setUserPreference('lastBackupSavedTimestamp', nowUnixSeconds());
        await setUserPreference('lastBackupTimestamp', nowUnixSeconds());
    }
    renderLastSaved();
}

function renderLastSaved() {
    const el = document.getElementById('backup-last-saved');
    if (!el) return;
    const { lastBackupSavedTimestamp: savedAt, lastBackupFailedTimestamp: failedAt } = getUserPreferences();
    const failed = failedAt > savedAt;
    el.textContent = !savedAt ? 'Last saved: never'
        : failed ? `The daily backup failed on ${new Date(failedAt * 1000).toLocaleDateString()}.`
        : '';
    el.classList.toggle('hidden', !el.textContent);
}

export const BACKUP_NOT_SAVED = 'The backup wasn\'t saved. Try again.';
const NOT_A_BACKUP = 'This isn\'t a backup file, or it\'s damaged.';
const NO_LINK_MADE = 'No link was made. Check the connection and try again.';
const RESTORE_STEPS = ['backup-import-section', 'restore-confirm', 'sync-confirm'];

let pendingBackupData = null;
let sharedLinkCountdownTimer = null;

let onChartsChanged = () => {};
let onDisplayNameChanged = () => {};
let onIdentitiesChanged = () => {};
let onAdvancedSettingsChanged = () => {};

function showImportStatus(message, isError) {
    const el = document.getElementById('import-status');
    el.textContent = message;
    el.className = `text-sm mt-2 ${isError ? 'text-red-600' : 'text-gray-600'}`;
    el.classList.remove('hidden');
}

function hideImportStatus() {
    const el = document.getElementById('import-status');
    el.classList.add('hidden');
    el.textContent = '';
}

async function showGalleriesRow() {
    const { galleries } = await knownGalleries(getActiveIdentity());
    document.getElementById('galleries-row').classList.toggle('hidden', !galleries.length);
}

async function openGalleries() {
    const identity = getActiveIdentity();
    const names = new Map((await listCharts(identity)).map(chart => [chart.id, chart.chartName || 'Unnamed']));
    await openPublishedGalleries(identity, names, showGalleriesRow);
}

function showServerUse() {
    document.getElementById('settings-sync-checkbox').checked = isSyncEnabled();
    const { text, reachable } = getStatusText();
    const status = document.getElementById('settings-status');
    status.textContent = text;
    status.style.color = reachable ? '#6b7280' : '#dc2626';
}

async function openSettingsModal() {
    const prefs = getUserPreferences();
    showServerUse();
    document.getElementById('settings-advanced-checkbox').checked = prefs.advancedSettingsOn ?? false;

    const displayName = await getDisplayName();
    document.getElementById('settings-owner-name').value = displayName || '';

    document.getElementById('backup-reminder-checkbox').checked = prefs.backupRemindersEnabled;
    document.getElementById('backup-reminder-options').classList.toggle('hidden', !prefs.backupRemindersEnabled);
    document.getElementById('backup-reminder-interval').value = prefs.backupReminderInterval;
    document.getElementById('backup-reminder-unit').value = prefs.backupReminderUnit;
    renderLastSaved();

    const advancedOn = prefs.advancedSettingsOn ?? false;
    document.getElementById('accounts-row').classList.toggle('hidden', !advancedOn);
    showGalleriesRow();

    document.getElementById('settings-modal').classList.remove('hidden');
    document.getElementById('settings-modal').classList.add('flex');
}

function resetSharedAccountLinkUI() {
    if (sharedLinkCountdownTimer) {
        clearInterval(sharedLinkCountdownTimer);
        sharedLinkCountdownTimer = null;
    }
    document.getElementById('shared-account-link-result').classList.add('hidden');
    document.getElementById('accounts-list').classList.remove('hidden');
    document.getElementById('add-account-actions').classList.remove('hidden');
    document.getElementById('shared-account-link-qr').innerHTML = '';
    document.getElementById('shared-account-link-url').value = '';
    document.getElementById('shared-account-agent-text').value = '';
    document.getElementById('shared-account-url-row').classList.remove('hidden');
    document.getElementById('shared-account-agent-row').classList.add('hidden');
}

/** @param {string} [shown] one of RESTORE_STEPS, by default the first */
function showRestoreStep(shown = RESTORE_STEPS[0]) {
    for (const id of RESTORE_STEPS) document.getElementById(id).classList.toggle('hidden', id !== shown);
}

function showSettingsPanel() {
    document.getElementById('accounts-panel').classList.add('hidden');
    document.getElementById('settings-panel').classList.remove('hidden');
    resetSharedAccountLinkUI();
}

function showAccountsPanel() {
    document.getElementById('settings-panel').classList.add('hidden');
    document.getElementById('accounts-panel').classList.remove('hidden');
}

function closeSettingsModal() {
    document.getElementById('settings-modal').classList.add('hidden');
    document.getElementById('settings-modal').classList.remove('flex');

    // Reset sync state
    pendingBackupData = null;
    showRestoreStep();
    hideImportStatus();

    // Always land back on the settings panel next time the modal opens
    showSettingsPanel();
}

/** @param {KeyboardEvent} event */
function closeOnEscape(event) {
    if (event.key !== 'Escape' || document.getElementById('settings-modal').classList.contains('hidden')) return;
    if (document.querySelector('[data-dialog], [data-toast] input, [data-toast] textarea')) return;
    // The fields save when they lose focus.
    document.activeElement?.blur();
    closeSettingsModal();
}

async function performBackupImport(discardExisting) {
    const backup = pendingBackupData;
    if (!backup) return;

    try {
        const { chartsSkipped } = await restoreFromBackup(backup, { discardExisting });

        pendingBackupData = null;

        closeSettingsModal();
        if (chartsSkipped) {
            createToast({ message: `${charts(chartsSkipped)} in the backup couldn't be read, so ${chartsSkipped === 1 ? 'it wasn\'t' : 'they weren\'t'} restored.`, type: 'error', position: 'top-right' });
        }
        await onChartsChanged();
    } catch (err) {
        console.error('[Backup Import] Error:', err);
        showRestoreStep();
        showImportStatus(err?.unreadable
            ? 'No chart in this backup can be read, so nothing was deleted or restored.'
            : 'The restore didn\'t finish. Try again with the same file.', true);
    }
}

async function runBackupExport(btn) {
    const originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = 'Saving...';
    try {
        await performBackupExport();
    } catch (err) {
        console.error('Backup export failed:', err);
        createToast({ message: BACKUP_NOT_SAVED, type: 'error', anchor: btn });
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalHtml;
    }
}

function chooseBackup() {
    const choice = (act, label, picture) => `<button type="button" data-act="${act}" class="flex flex-col items-center gap-3 px-3 py-6 rounded-lg border border-gray-300 text-sm font-semibold text-gray-700 transition-colors hover:bg-gray-50">
        <span class="text-gray-500">${icon(picture, 'w-8 h-8')}</span>${label}</button>`;
    const dialog = showDialog({
        draw: () => ({ title: 'Restore backup', body: `<div class="grid grid-cols-2 gap-3">${choice('file', 'Backup file', 'file')}${choice('phone', 'Your phone', 'phone')}</div>` }),
        on: {
            file() {
                dialog.close();
                restoreFromFile();
            },
            phone() {
                dialog.close();
                openRestoreFromPhone();
            },
        },
    });
}

async function restoreFromFile() {
    const file = await openFilePicker(
        'filePathBackup',
        [{ description: 'SCC Backup', accept: { 'application/gzip': ['.json.gz'], 'application/json': ['.json'] } }],
        '.json,.json.gz'
    );
    if (!file) return;

    try {
        let json;
        try {
            json = await readBackupFile(file);
        } catch (parseErr) {
            console.warn('[Backup Import] Not readable as a backup:', parseErr);
            showImportStatus(NOT_A_BACKUP, true);
            return;
        }

        if (!json?.backupVersionFormat) {
            console.warn('[Backup Import] No backupVersionFormat in', file.name);
            showImportStatus(NOT_A_BACKUP, true);
            return;
        }

        if (!hasIdentityKeys(json.identity)) {
            showImportStatus(
                'This backup is too old to restore. Save a new one on a device where you are logged in.',
                true
            );
            return;
        }

        pendingBackupData = json;
        showRestoreStep('restore-confirm');
    } catch (err) {
        console.error('[Backup Import] Parse error:', err);
        showImportStatus('This backup couldn\'t be read.', true);
    }
}

function cancelRestore() {
    pendingBackupData = null;
    showRestoreStep();
}

/** @returns {Promise<number>} the charts of every account here, which are the ones that can be kept */
async function countExistingCharts() {
    const ids = new Set();
    for (const { userId } of [await getPrimaryIdentity(), ...await getSubIdentities()].filter(Boolean)) {
        for (const { id } of await listCharts(await getIdentityKeyMaterial(userId))) ids.add(id);
    }
    return ids.size;
}

async function confirmRestore() {
    document.getElementById('restore-confirm').classList.add('hidden');
    const existingCharts = await countExistingCharts();
    if (existingCharts > 0) {
        document.getElementById('sync-chart-count').textContent = charts(existingCharts);
        showRestoreStep('sync-confirm');
    } else {
        await performBackupImport(false);
    }
}

// --- Manage Accounts ---

function buildAgentInstructions(url) {
    const origin = serverOrigin();
    return [
        'You have been given a sub-account for the Standard Change Chart (SCC) app.',
        'Do steps 1 to 3 right away: the link in step 3 works once and expires in 15 minutes.',
        `1. Download ${origin}/api/agent-skill (a zip) and unzip it into your skills directory. It holds the scc-charts and scc-chart-authoring skills.`,
        '2. Install the packages its client needs (in a virtual environment if the system refuses):',
        'python3 -m pip install cryptography coincurve',
        '3. Save the account. Only the client may open the link, never a browser or fetcher:',
        `python3 scc-charts/scripts/scc.py setup --invite '${url}'`,
        '4. Check that it works. "no charts" is normal for a new account:',
        'python3 scc-charts/scripts/scc.py list',
        '5. Read scc-charts/SKILL.md before you make or change a chart.',
        `Only if you need them: ${origin}/api/agent-info lists the technical documents, and ${origin}/static/SCC/scc-manual-ai-prompt.md explains the app's screens.`
    ].join('\n');
}

function showSharedAccountLinkResult(url, { isAgent = false } = {}) {
    if (sharedLinkCountdownTimer) {
        clearInterval(sharedLinkCountdownTimer);
        sharedLinkCountdownTimer = null;
    }
    document.getElementById('accounts-list').classList.add('hidden');
    document.getElementById('add-account-actions').classList.add('hidden');
    document.getElementById('shared-account-link-result').classList.remove('hidden');

    const descEl = document.getElementById('shared-account-link-desc');
    descEl.textContent = isAgent
        ? 'Copy and paste these instructions and one-time access link into your AI agent. The link works once and expires in 15 minutes.'
        : 'Share this link with whoever should have equal access to this account. It works once and expires in 15 minutes.';

    const qrContainer = document.getElementById('shared-account-link-qr');
    qrContainer.innerHTML = '';
    if (isAgent) {
        qrContainer.classList.add('hidden');
    } else {
        qrContainer.classList.remove('hidden');
        const qr = qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        qrContainer.innerHTML = qr.createSvgTag(4, 0);
    }

    document.getElementById('shared-account-link-url').value = url;
    document.getElementById('shared-account-agent-text').value = isAgent ? buildAgentInstructions(url) : '';
    document.getElementById('shared-account-url-row').classList.toggle('hidden', isAgent);
    document.getElementById('shared-account-agent-row').classList.toggle('hidden', !isAgent);

    let remaining = 900;
    const countdownEl = document.getElementById('shared-account-link-countdown');
    const tick = () => {
        const min = Math.floor(remaining / 60);
        const sec = remaining % 60;
        countdownEl.textContent = `${min}:${sec.toString().padStart(2, '0')}`;
        if (remaining <= 0) {
            clearInterval(sharedLinkCountdownTimer);
            sharedLinkCountdownTimer = null;
            resetSharedAccountLinkUI();
        }
        remaining--;
    };
    tick();
    sharedLinkCountdownTimer = setInterval(tick, 1000);
}

/**
 * @param {Object} identity
 * @param {HTMLElement} anchor
 */
async function startShareAccount(identity, anchor) {
    if (!await askToUseServer('shareAccount')) return;
    try {
        const { url } = await shareSubIdentity(identity.userId);
        showSharedAccountLinkResult(url);
    } catch (err) {
        console.error('[ManageAccounts] Share failed:', err);
        createToast({ message: NO_LINK_MADE, type: 'error', anchor });
    }
}

/** @param {string} npub @returns {HTMLButtonElement} */
function npubCopyButton(npub) {
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn-icon';
    copyBtn.title = `Copy npub (${npub})`;
    copyBtn.setAttribute('aria-label', 'Copy npub');
    copyBtn.innerHTML = `<svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>`;
    copyBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await navigator.clipboard.writeText(npub);
        createToast({ message: 'npub copied', duration: 1500, anchor: copyBtn });
    });
    return copyBtn;
}

function npubLine(npub) {
    const line = document.createElement('div');
    line.className = 'flex items-center gap-1';

    const value = document.createElement('span');
    value.className = 'truncate text-xs text-gray-500 font-mono';
    value.textContent = `${npub.slice(0, 12)}…${npub.slice(-6)}`;
    value.title = npub;

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'text-gray-500 hover:text-gray-700 p-0.5';
    copyBtn.title = 'Copy npub';
    copyBtn.innerHTML = `<svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>`;
    copyBtn.addEventListener('click', async () => {
        await navigator.clipboard.writeText(npub);
        createToast({ message: 'npub copied', duration: 1500, anchor: copyBtn });
    });

    line.append(value, copyBtn);
    return line;
}

/**
 * @param {Object} identity
 * @param {HTMLElement} anchor
 */
function confirmRemoveAccount(identity, anchor) {
    createConfirmToast({
        message: `Remove "${identity.displayName || 'Unnamed'}" from this device? If this is the only copy of its key, you will lose access unless someone shares it with you again.`,
        yesLabel: 'Remove',
        noLabel: 'Cancel',
        anchor,
        onYes: async () => {
            await deleteSubIdentity(identity.userId);
            await renderAccountsList();
            onIdentitiesChanged();
        }
    });
}

async function renderAccountsList() {
    const list = document.getElementById('accounts-list');
    list.innerHTML = '';

    const primary = await getPrimaryIdentity();
    const subs = await getSubIdentities();
    const all = [primary, ...subs].filter(Boolean);

    for (const identity of all) {
        const row = document.createElement('div');
        row.className = identity.primary
            ? 'flex items-center gap-2 px-2 py-2 border border-gray-200 rounded-lg'
            : 'group/row flex items-center gap-2 px-2 py-2 border border-gray-200 rounded-lg';

        const canvas = document.createElement('canvas');
        canvas.className = 'rounded-full flex-shrink-0';
        canvas.style.width = '20px';
        canvas.style.height = '20px';
        drawLifeHash(canvas, identity.avatarKey);

        const label = document.createElement('span');
        label.className = 'block truncate text-sm text-gray-700';
        label.textContent = identity.displayName || 'Unnamed';

        const text = document.createElement('div');
        text.className = 'flex-1 min-w-0';
        text.append(label);
        if (!identity.primary) text.append(npubLine(npubOf(identity.nostrPublicKey)));

        row.append(canvas, text);

        if (identity.primary) {
            const badge = document.createElement('span');
            badge.className = 'shrink-0 px-1.5 py-0.5 rounded text-[11px] font-semibold uppercase tracking-wide bg-brand-light text-brand-hover';
            badge.textContent = 'Main';
            badge.dataset.tooltip = 'This is your primary account. For security reasons, this cannot be shared or deleted.';
            attachTooltip(badge);
            row.append(badge, npubCopyButton(npubOf(identity.nostrPublicKey)));
        } else {
            const shareBtn = document.createElement('button');
            shareBtn.type = 'button';
            shareBtn.className = 'opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 [@media(any-pointer:coarse)]:opacity-100 text-gray-500 hover:text-gray-700 p-1 transition-opacity';
            shareBtn.title = 'Share this account with someone else';
            shareBtn.innerHTML = `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1"/></svg>`;
            shareBtn.addEventListener('click', () => startShareAccount(identity, shareBtn));

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 [@media(any-pointer:coarse)]:opacity-100 text-gray-500 hover:text-red-600 p-1 transition-opacity';
            removeBtn.title = 'Remove this account from this device';
            removeBtn.innerHTML = `<svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>`;
            removeBtn.addEventListener('click', () => confirmRemoveAccount(identity, removeBtn));

            row.append(shareBtn, removeBtn);
        }

        list.appendChild(row);
    }
}

export function initSettingsModal(deps) {
    onChartsChanged = deps.onChartsChanged;
    if (deps.onDisplayNameChanged) onDisplayNameChanged = deps.onDisplayNameChanged;
    if (deps.onIdentitiesChanged) onIdentitiesChanged = deps.onIdentitiesChanged;
    if (deps.onAdvancedSettingsChanged) onAdvancedSettingsChanged = deps.onAdvancedSettingsChanged;

    document.getElementById('settings-btn').addEventListener('click', openSettingsModal);
    document.getElementById('settings-close-btn').addEventListener('click', closeSettingsModal);
    // Capture: a dialog on top closes on the same key press, and has to be seen before it is gone.
    document.addEventListener('keydown', closeOnEscape, true);
    document.getElementById('settings-basics-btn').addEventListener('click', () => {
        closeSettingsModal();
        showInfoModal();
    });
    initAboutModal();
    document.getElementById('settings-about-btn').addEventListener('click', () => {
        closeSettingsModal();
        showAboutModal();
    });

    document.getElementById('settings-modal').addEventListener('click', (e) => {
        if (e.target.id === 'settings-modal') closeSettingsModal();
    });

    document.getElementById('settings-sync-checkbox').addEventListener('change', ({ target }) => {
        if (target.checked) askToUseServer('settings');
        else turnServerOff(target);
        // Unchanged until the user has confirmed.
        showServerUse();
    });

    document.getElementById('settings-advanced-checkbox').addEventListener('change', (e) => {
        setUserPreference('advancedSettingsOn', e.target.checked);
        setUserPreference('advancedTogglesOpen', {});
        document.getElementById('accounts-row').classList.toggle('hidden', !e.target.checked);
        onAdvancedSettingsChanged();
    });

    document.getElementById('settings-owner-name').addEventListener('blur', async (e) => {
        const name = e.target.value.trim();
        if (name === (await getDisplayName() ?? '')) return;
        await renameIdentity(getActiveIdentity(), name);
        onDisplayNameChanged();
    });

    // --- Manage Accounts Panel ---
    document.getElementById('accounts-open-btn').addEventListener('click', async () => {
        await renderAccountsList();
        showAccountsPanel();
    });

    document.getElementById('accounts-back-btn').addEventListener('click', showSettingsPanel);
    document.getElementById('accounts-close-btn').addEventListener('click', closeSettingsModal);
    document.getElementById('accounts-footer-close-btn').addEventListener('click', closeSettingsModal);

    document.getElementById('backup-export-btn').addEventListener('click', (e) => runBackupExport(e.currentTarget));

    eventBus.subscribe(EVENTS.USER_PREFERENCE_CHANGED, ({ key }) => {
        if (key === 'lastBackupSavedTimestamp' || key === 'lastBackupFailedTimestamp') renderLastSaved();
        if (key === SERVER_USE) checkServer().then(showServerUse);
    }, true);

    document.getElementById('backup-reminder-checkbox').addEventListener('change', async (e) => {
        const enabled = e.target.checked;
        await setUserPreference('backupRemindersEnabled', enabled);
        document.getElementById('backup-reminder-options').classList.toggle('hidden', !enabled);
        if (enabled) {
            const prefs = getUserPreferences();
            if (!prefs.lastBackupTimestamp) {
                await setUserPreference('lastBackupTimestamp', nowUnixSeconds());
            }
        }
    });

    document.getElementById('backup-reminder-interval').addEventListener('change', async (e) => {
        const val = Math.max(1, Math.min(365, parseInt(e.target.value) || 1));
        e.target.value = val;
        await setUserPreference('backupReminderInterval', val);
    });

    document.getElementById('backup-reminder-unit').addEventListener('change', async (e) => {
        await setUserPreference('backupReminderUnit', e.target.value);
    });

    document.getElementById('restore-save-first-btn').addEventListener('click', (e) => runBackupExport(e.currentTarget));
    document.getElementById('restore-confirm-btn').addEventListener('click', confirmRestore);
    document.getElementById('restore-cancel-btn').addEventListener('click', cancelRestore);
    document.getElementById('sync-cancel-btn').addEventListener('click', cancelRestore);
    document.getElementById('sync-keep-btn').addEventListener('click', () => performBackupImport(false));
    document.getElementById('sync-discard-btn').addEventListener('click', () => performBackupImport(true));

    document.getElementById('backup-import-btn').addEventListener('click', () => {
        hideImportStatus();
        chooseBackup();
    });

    document.getElementById('galleries-open-btn').addEventListener('click', openGalleries);

    document.getElementById('connect-phone-btn').addEventListener('click', async ({ currentTarget: btn }) => {
        btn.disabled = true;
        await openConnectPhone(btn);
        btn.disabled = false;
    });

    // --- Manage Accounts ---
    document.getElementById('add-account-btn').addEventListener('click', () => {
        let overlay;
        overlay = createTextInputDialog({
            title: 'Name this account',
            maxLength: 50,
            singleLine: true,
            position: 'top-right',
            checkbox: {
                question: 'Is this for an AI agent?',
                label: 'Yes',
                defaultChecked: false
            },
            onSubmit: async (name, isAgent) => {
                overlay.remove();
                if (isAgent && !await askToUseServer('agent')) return;
                const identity = await createSubIdentity(name, 'Both');
                await renderAccountsList();
                onIdentitiesChanged();
                if (isAgent) {
                    try {
                        const { url } = await shareSubIdentity(identity.userId);
                        showSharedAccountLinkResult(url, { isAgent: true });
                    } catch (err) {
                        console.error('[ManageAccounts] Agent share failed:', err);
                        createToast({ message: NO_LINK_MADE, type: 'error', anchor: document.getElementById('add-account-btn') });
                    }
                }
            },
            onCancel: () => overlay.remove()
        });
    });

    document.getElementById('account-from-link-btn').addEventListener('click', async () => {
        if (await askToUseServer('accountLink')) openAccountLinkDialog();
    });

    document.getElementById('shared-account-copy-btn').addEventListener('click', () => {
        const urlInput = document.getElementById('shared-account-link-url');
        const btn = document.getElementById('shared-account-copy-btn');
        navigator.clipboard.writeText(urlInput.value).then(() => {
            btn.textContent = 'Copied!';
            setTimeout(() => { btn.textContent = 'Copy'; }, 2000);
        });
    });

    document.getElementById('shared-account-agent-copy-btn').addEventListener('click', () => {
        const textEl = document.getElementById('shared-account-agent-text');
        const btn = document.getElementById('shared-account-agent-copy-btn');
        navigator.clipboard.writeText(textEl.value).then(() => {
            btn.textContent = 'Copied!';
            setTimeout(() => { btn.textContent = 'Copy instructions & link'; }, 2000);
        });
    });

    document.getElementById('shared-account-link-done-btn').addEventListener('click', () => {
        resetSharedAccountLinkUI();
    });
}
