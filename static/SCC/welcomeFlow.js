
import { createPrimaryIdentity } from '/static/Server/init.js';
import { restoreFromBackup, readBackupFile, hasIdentityKeys } from '/static/SCC/storage/backupStorage.js';
import { openRestoreFromPhone } from '/static/SCC/ui/connectDialogs.js';
import { openFilePicker } from '/static/SCC/util/filePicker.js';
import { homeUrl } from '/static/SCC/util/pages.js';

const pathChoice = document.getElementById('path-choice');
const createFlow = document.getElementById('create-flow');
const importFlow = document.getElementById('import-flow');

function showView(view) {
    pathChoice.classList.add('hidden');
    createFlow.classList.add('hidden');
    importFlow.classList.add('hidden');
    view.classList.remove('hidden');
}

document.getElementById('choose-create').addEventListener('click', () => {
    showView(createFlow);
    document.getElementById('display-name').focus();
});

document.getElementById('choose-import').addEventListener('click', () => {
    showView(importFlow);
});

document.getElementById('back-from-create').addEventListener('click', () => {
    showView(pathChoice);
});

document.getElementById('back-from-import').addEventListener('click', () => {
    showView(pathChoice);
    clearImportStatus();
});

// --- Create new user ---
const nameInput = document.getElementById('display-name');
const getStartedBtn = document.getElementById('get-started-btn');

function updateReady() {
    getStartedBtn.disabled = !nameInput.value.trim().length;
}

nameInput.addEventListener('input', updateReady);

getStartedBtn.addEventListener('click', async () => {
    const displayName = nameInput.value.trim();
    if (!displayName) return;

    getStartedBtn.disabled = true;
    getStartedBtn.textContent = 'Setting up...';

    await createPrimaryIdentity(displayName, 'Both');
    window.location.href = homeUrl();
});

// --- Import: shared status helpers ---
const importStatus = document.getElementById('import-status');

function showImportStatus(msg, isError) {
    importStatus.textContent = msg;
    importStatus.className = isError
        ? 'mt-4 px-4 py-3 rounded-lg text-sm bg-red-50 text-red-600 border border-red-200'
        : 'mt-4 px-4 py-3 rounded-lg text-sm bg-gray-50 text-gray-700 border border-gray-200';
    importStatus.classList.remove('hidden');
}

function clearImportStatus() {
    importStatus.classList.add('hidden');
    importStatus.textContent = '';
}

const NOT_A_BACKUP = 'This isn\'t a backup file, or it\'s damaged.';
const backupFileBtn = document.getElementById('backup-file-btn');
const backupFileName = document.getElementById('backup-file-name');

// Backups are gzipped (.json.gz); plain .json is still accepted for older files.
backupFileBtn.addEventListener('click', async () => {
    const file = await openFilePicker(
        'filePathBackup',
        [{ description: 'SCC Backup', accept: { 'application/gzip': ['.json.gz'], 'application/json': ['.json'] } }],
        '.json,.json.gz'
    );
    if (!file) return;

    clearImportStatus();
    backupFileName.textContent = file.name;
    backupFileName.classList.remove('hidden');
    backupFileBtn.disabled = true;
    backupFileBtn.textContent = 'Importing...';

    const fail = (message, err) => {
        console.warn('[Welcome] Backup restore refused:', err ?? message);
        showImportStatus(message, true);
        backupFileBtn.disabled = false;
        backupFileBtn.textContent = 'Choose backup file...';
        backupFileName.classList.add('hidden');
    };

    let backup;
    try {
        backup = await readBackupFile(file);
    } catch (err) {
        return fail(NOT_A_BACKUP, err);
    }
    if (!backup?.backupVersionFormat) return fail(NOT_A_BACKUP);
    if (!hasIdentityKeys(backup.identity)) return fail('This backup is too old to restore. Save a new one on a device where you are logged in.');

    try {
        const { chartsSkipped } = await restoreFromBackup(backup, { discardExisting: false });
        if (chartsSkipped) {
            showImportStatus(`${chartsSkipped === 1 ? '1 chart' : `${chartsSkipped} charts`} in the backup couldn't be read. Opening the others...`, true);
            await new Promise(resolve => setTimeout(resolve, 5000));
        }
        window.location.href = homeUrl();
    } catch (err) {
        console.error('[Welcome] Restore failed:', err);
        showImportStatus('The restore didn\'t finish. Try again with the same file.', true);
        backupFileBtn.disabled = false;
        backupFileBtn.textContent = 'Choose backup file...';
        backupFileName.classList.add('hidden');
    }
});

document.getElementById('restore-from-phone-btn').addEventListener('click', openRestoreFromPhone);
