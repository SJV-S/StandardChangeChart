
import { openDB } from '../../lib/idb.js';

const DB_NAME = 'SCC_FilePaths';
const STORE = 'handles';

function db() {
    return openDB(DB_NAME, 1, {
        upgrade(db) { db.createObjectStore(STORE); }
    });
}

export async function getPathHandle(key) {
    return (await db()).get(STORE, key);
}

export async function setPathHandle(key, handle) {
    return (await db()).put(STORE, handle, key);
}
