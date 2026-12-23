import { getPathHandle, setPathHandle } from './filePathStore.js';
import { downloadFile } from './download.js';

/**
 * @param {string|Blob} content
 * @param {string} filename
 * @param {string} mimeType
 * @param {string} pathKey
 * @param {Array} types
 * @returns {Promise<boolean>}
 */
export async function saveFilePicker(content, filename, mimeType, pathKey, types) {
    if (!window.showSaveFilePicker) {
        downloadFile(content, filename, mimeType);
        return true;
    }

    const startIn = (await getPathHandle(pathKey)) ?? 'downloads';

    let handle;
    try {
        handle = await window.showSaveFilePicker({ suggestedName: filename, startIn, types });
    } catch (e) {
        if (e.name === 'AbortError') return false;
        throw e;
    }

    const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();

    await setPathHandle(pathKey, handle);
    return true;
}

/**
 * @param {string} pathKey
 * @param {Array} types
 * @param {string} fallbackAccept
 * @returns {Promise<File|null>}
 */
export async function openFilePicker(pathKey, types, fallbackAccept) {
    if (!window.showOpenFilePicker) {
        return openFileViaInput(fallbackAccept);
    }

    const startIn = await rememberedStart(pathKey);

    let handles;
    try {
        handles = await pickFiles(startIn, types);
    } catch (e) {
        if (startIn === 'downloads') throw e;
        handles = await pickFiles('downloads', types);
    }
    if (!handles) return null;

    const handle = handles[0];
    try {
        await setPathHandle(pathKey, handle);
    } catch (e) {
        console.warn('Could not remember file path:', e);
    }
    return handle.getFile();
}

async function rememberedStart(pathKey) {
    try {
        return (await getPathHandle(pathKey)) ?? 'downloads';
    } catch (e) {
        console.warn('Could not read remembered file path:', e);
        return 'downloads';
    }
}

async function pickFiles(startIn, types) {
    try {
        return await window.showOpenFilePicker({ startIn, types, multiple: false });
    } catch (e) {
        if (e.name === 'AbortError') return null;
        throw e;
    }
}

function openFileViaInput(accept) {
    return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        if (accept) input.accept = accept;
        input.style.display = 'none';
        document.body.appendChild(input);

        input.addEventListener('change', () => {
            document.body.removeChild(input);
            resolve(input.files?.[0] ?? null);
        }, { once: true });

        input.addEventListener('cancel', () => {
            document.body.removeChild(input);
            resolve(null);
        }, { once: true });

        input.click();
    });
}
