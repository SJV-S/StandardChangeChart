import { openDB } from '../lib/idb.js';

const DB_NAME = 'SCC_Charts';
const DB_VERSION = 5;
export const CHARTS = 'charts';
export const SYNC = 'sync';
export const CONTACTS = 'contacts';
export const TEAMS = 'teams';
export const META = 'meta';
const STORES = { [CHARTS]: { keyPath: 'id' }, [SYNC]: { keyPath: 'id' }, [CONTACTS]: { keyPath: 'id' }, [TEAMS]: { keyPath: 'id' }, [META]: undefined };

let dbPromise = null;

/** The groups of version 4 had IDs nobody could check: this device's own charts and contacts get new ones, as if they had never been synced. */
async function startGroupsAnew(tx) {
    for (const name of [SYNC, CONTACTS]) {
        const store = tx.objectStore(name);
        for (const row of await store.getAll()) {
            if (!row.kind) continue;
            if (row.owner === row.identityKey && !row.ended) store.put({ ...row, group: null, state: null, chain: [], unsent: {} });
            else store.delete(row.id);
        }
    }
    tx.objectStore(TEAMS).clear();
}

/** @returns {Promise<import('../lib/idb.js').IDBPDatabase>} */
export function openChartsDb() {
    dbPromise ??= openDB(DB_NAME, DB_VERSION, {
        async upgrade(db, oldVersion, newVersion, tx) {
            for (const [name, options] of Object.entries(STORES)) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, options);
            if (oldVersion === 4) await startGroupsAnew(tx);
        },
        // Another tab is upgrading to a newer version: let it, and pick up the new code.
        blocking() {
            dbPromise?.then(db => db.close());
            dbPromise = null;
            location.reload();
        },
    }).catch(err => {
        dbPromise = null;
        throw err;
    });
    return dbPromise;
}

/** @returns {Promise<void>} */
export async function clearChartsDb() {
    const tx = (await openChartsDb()).transaction(Object.keys(STORES), 'readwrite');
    await Promise.all([...Object.keys(STORES).map(name => tx.objectStore(name).clear()), tx.done]);
}
