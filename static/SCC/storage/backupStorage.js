
import { openChartsDb, clearChartsDb, CHARTS, CONTACTS, META, SYNC, TEAMS } from '../../Server/chartsDb.js';
import {
    openIdentityDb, resetSync, initServerSync, identityKeysFromPayload, identityRecord, exportableKeys, switchLegacyIdentities, withCurrentKeys
} from '../../Server/init.js';
import { canWrite, changeHeld, chartFields, chartHolder, hasChart, newRecord, readHeld, roleIn, teamsIn } from '../../Server/groupStore.js';
import { differs, isSameCopy, passOnCopiesSetAside, setAside, tellEveryTab } from '../../Server/groupSync.js';
import { isChartOwner } from '../../Server/syncClient.js';
import { EVENTS } from '../eventBus.js';
import { migrateChart, NewerSchemaError } from '../import/jsonBackwardsCompatibility.js';
import { migrateFromFirstColumn } from '../import/nativeImport.js';
import { chainOf } from '../../Server/groupStream.js';
import { highestRole } from '../../Server/groupState.js';
import { fullStateOf, isFromProtocol7, mergePieces } from './pieces.js';
import { expandChart } from './compactJson.js';
import { exportLabelData, forgetLabelsOf, importLabelData, labelsOfCharts } from './labelStorage.js';
import { putOwnChart } from './newCharts.js';

// The browser extension keeps these with the preferences, and the PWA's backups don't have them.
const EXTENSION_PREFERENCES = ['agent', 'agentInstructions', 'agentKeptRequests', 'ppqSetAside'];
const PUBLISHED_DETAILS = ['galleries', 'galleryPicks', 'galleryDrops', 'publicLinks'];
const ACCOUNT_DETAILS = [...PUBLISHED_DETAILS, 'aside', 'waiting', 'contactRequests', 'states'];

/** @type {Map<string, {save: () => Promise<*>, restore: (saved: *) => Promise<void>}>} */
const parts = new Map();

/**
 * @param {string} name
 * @param {{save: () => Promise<*>, restore: (saved: *) => Promise<void>}} part what else this app keeps, as JSON
 */
export function addBackupPart(name, part) {
    parts.set(name, part);
}

/** @param {string} key @returns {string[]} */
const kindAndOwner = key => key.split(':');

export async function createBackupData() {
    const identityDb = await openIdentityDb();
    const chartsDb   = await openChartsDb();
    const labelData = await exportLabelData();
    const saved = await Promise.all([...parts].map(async ([name, part]) => [name, await part.save()]));
    const metaKeys = await chartsDb.getAllKeys(META);
    const backup = backupFromRecords({
        identities:  await identityDb.getAll('identities'),
        preferences: await identityDb.get('meta', 'user_preferences'),
        charts:      await chartsDb.getAll(CHARTS),
        sync:        await chartsDb.getAll(SYNC),
        contacts:    await chartsDb.getAll(CONTACTS),
        teams:       await chartsDb.getAll(TEAMS),
        folders:     labelData.folders,
        memberships: labelData.memberships,
        details:     await Promise.all(metaKeys.map(async key => [key, await chartsDb.get(META, key)])),
    });
    return { ...backup, parts: Object.fromEntries(saved) };
}

/**
 * @param {{identities: object[], preferences: ?object, charts: object[], sync: object[], contacts: object[], teams: object[], folders: object[], memberships: object[], details?: [string, *][]}} records
 * @returns {object}
 */
export function backupFromRecords({ identities, preferences, charts, sync, contacts, teams, folders, memberships, details = [] }) {
    const primary    = identities.find(r => r.primary) ?? identities[0];
    const subRecords = identities.filter(r => r !== primary);

    const identity = primary ? {
        ...(primary.nostrPrivateKey
            ? exportableKeys(primary)
            : { signingPrivateKey: primary.signingPrivateKey, ecdhPrivateKey: primary.ecdhPrivateKey || null }),
        display_name:     primary.displayName || null,
        user_preferences: preferences ?? null,
    } : {};

    return {
        backupVersionFormat: 5,
        exportedAt: new Date().toISOString(),
        identity,
        subIdentities: subRecords,
        charts,
        // Who owns each chart and the newest state of its group, so a restored server can't go back behind it.
        groups: sync.filter(r => r.kind === 'chart' && r.group)
            .map(({ id, group, identityKey, owner, state, chain, accept, ended }) => ({ id, group, identityKey, owner, state, chain, accept, ...(ended ? { ended } : {}) })),
        contacts: contacts.map(({ identityKey, schema, content }) => ({ identityKey, schema, content })),
        teams,
        folders,
        folderMemberships: memberships,
        accountDetails: details.filter(([key]) => ACCOUNT_DETAILS.includes(kindAndOwner(key)[0])),
    };
}

/**
 * @param {string} str
 * @returns {Promise<Blob>}
 */
async function gzipString(str) {
    const stream = new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Response(stream).blob();
}

/** @returns {Promise<{blob: Blob, filename: string}>} */
export async function createBackupFile() {
    const backup = await createBackupData();
    const blob = await gzipString(JSON.stringify(backup));
    const today = new Date().toLocaleDateString('en-CA');
    const name = backup.identity?.display_name
        ?.replaceAll(' ', '-')
        .replace(/[\/\\:*?"<>|]/g, '-');
    const filename = name ? `${name}-scc-full-backup-${today}.json.gz` : `scc-full-backup-${today}.json.gz`;
    return { blob, filename };
}

/** @param {File} file */
export async function readBackupFile(file) {
    if (file.name.endsWith('.gz')) {
        const stream = file.stream().pipeThrough(new DecompressionStream('gzip'));
        return JSON.parse(await new Response(stream).text());
    }
    return JSON.parse(await file.text());
}

/**
 * @param {object} backup
 * @param {{discardExisting: boolean, keep?: object[]}} options `keep`: accounts here that stay as extra ones, with all they have
 * @returns {Promise<{chartsRestored: number, chartsSkipped: number}>} `chartsSkipped` can't be read
 */
export async function restoreFromBackup(backup, { discardExisting, keep = [] }) {
    const identity = backup.identity || {};
    const restored = hasIdentityKeys(identity) ? await accountsIn(backup) : [];
    const charts = await readableCharts(backup.charts ?? []);
    const chartsSkipped = (backup.charts ?? []).length - charts.length;
    if (discardExisting && chartsSkipped && !charts.length) throw Object.assign(new Error('No chart in the backup can be read'), { unreadable: true });
    backup = { ...backup, charts };

    if (discardExisting) await clearChartsDb();

    let leaving = [];
    let given = [];
    if (restored.length) {
        await switchLegacyIdentities();
        const identityDb = await openIdentityDb();
        const here = await identityDb.getAll('identities');
        const others = here.filter(isOneOf(keep));
        leaving = here.filter(rec => !isOneOf([...restored, ...keep])(rec));
        const tx = identityDb.transaction(['identities', 'meta'], 'readwrite');
        const identitiesStore = tx.objectStore('identities');
        // Those that leave go last, so that no chart is without an account if the restore breaks off.
        for (const rec of here) identitiesStore.put({ ...rec, primary: false, active: false });
        for (const rec of restored) identitiesStore.put(rec);
        if (identity.user_preferences) {
            const meta = tx.objectStore('meta');
            const current = await meta.get('user_preferences') ?? {};
            meta.put({
                ...identity.user_preferences, ...extensionPreferences(current, identity.user_preferences),
                // Whether a daily backup failed is about this device.
                lastBackupFailedTimestamp: current.lastBackupFailedTimestamp ?? 0,
            }, 'user_preferences');
        }
        await tx.done;
        let stuck;
        ({ given, stuck } = await handOver(leaving, [...restored, ...others], backup));
        leaving = leaving.filter(rec => !stuck.includes(rec));
        await restoreContactsAndTeams(backup, restored, [...others, ...stuck]);
    }

    resetSync();
    let chartsRestored = 0;
    if (charts.length > 0) {
        const groups = new Map((backup.groups ?? []).map(group => [group.id, group]));
        const primary = { publicKey: (await identityKeysFromPayload(identity).catch(() => null))?.nostrPublicKey };
        const stays = (await (await openIdentityDb()).getAll('identities')).filter(rec => !isOneOf(leaving)(rec));
        const teams = await (await openChartsDb()).getAll(TEAMS);
        const accounts = new Map(stays.map(rec => [rec.nostrPublicKey, teamsIn(teams, rec.nostrPublicKey)]));
        for (const chart of charts) await restoreChart(await withCurrentKeys(chart), groups.get(chart.id), primary, accounts);
        chartsRestored = charts.length;
    }
    await restoreEndedGroups(backup);

    if (backup.folders?.length || backup.folderMemberships?.length) {
        const labelled = new Set(discardExisting ? [] : (await exportLabelData()).memberships.map(m => m.chartId));
        await importLabelData({
            folders: backup.folders || [],
            memberships: (backup.folderMemberships || []).filter(m => !labelled.has(m.chartId)),
        });
    }

    for (const [name, saved] of Object.entries(backup.parts ?? {})) await parts.get(name)?.restore(saved);

    const tx = (await openIdentityDb()).transaction('identities', 'readwrite');
    for (const { userId } of leaving) tx.objectStore('identities').delete(userId);
    await tx.done;
    await initServerSync();
    for (const chartId of given) tellEveryTab(EVENTS.SYNC_CHART_REMOVED, { chartId });

    return { chartsRestored, chartsSkipped };
}

/**
 * The backup's, or this device's where the backup has none. PPQ can't recover a lost credit ID, so none that is here goes.
 * @param {object} here @param {object} theirs @returns {object}
 */
function extensionPreferences(here, theirs) {
    const own = Object.fromEntries(EXTENSION_PREFERENCES.filter(name => name in here).map(name => [name, here[name]]));
    const merged = { ...own, ...Object.fromEntries(EXTENSION_PREFERENCES.filter(name => name in theirs).map(name => [name, theirs[name]])) };
    const credits = [here.agent, here.ppqSetAside].filter(account => account?.creditId && account.creditId !== merged.agent?.creditId);
    // There is room for one next to the account in use.
    if (credits.length > 1) return { ...merged, agent: here.agent, ppqSetAside: here.ppqSetAside };
    return credits.length ? { ...merged, ppqSetAside: credits[0] } : merged;
}

/** @param {object} backup @returns {Promise<object[]>} the accounts in it, the main one first */
async function accountsIn({ identity, subIdentities }) {
    const accounts = [identityRecord(await identityKeysFromPayload(identity), identity.display_name, identity.use_case, { primary: true, active: true })];
    for (const sub of Array.isArray(subIdentities) ? subIdentities : []) {
        if (!hasIdentityKeys(sub ?? {})) continue;
        const { signingPrivateKey, signingPublicKey, ecdhPrivateKey, ecdhPublicKey, chartKeysSwitched, ...rest } = sub;
        accounts.push({ ...rest, ...await identityKeysFromPayload(sub), primary: false, active: false });
    }
    return accounts;
}

/** @param {object[]} charts as a backup has them @returns {Promise<object[]>} those that `restoreChart` can put back */
async function readableCharts(charts) {
    const readable = [];
    for (const chart of charts) {
        try {
            if (chart?.id == null) throw new Error('It has no ID');
            const copy = structuredClone(chart);
            expandChart(copy);
            // One from protocol 7 is stored as it is.
            if (!isFromProtocol7(copy)) {
                await migrateChart(copy);
                fullStateOf(copy);
            }
            readable.push(chart);
        } catch (err) {
            if (err instanceof NewerSchemaError) readable.push(chart);
            else console.warn(`[Backup] Chart ${chart?.id} can't be read:`, err);
        }
    }
    return readable;
}

/** @param {object[]} accounts @returns {(rec: object) => boolean} */
const isOneOf = accounts => rec => accounts.some(({ userId }) => userId === rec.userId);

/**
 * Give away the charts of the accounts that leave. One that another account is on too goes on under that one; the others become the
 * main account's own, which nobody else has.
 * @param {object[]} leaving
 * @param {object[]} staying the main account first
 * @param {object} backup
 * @returns {Promise<{given: string[], stuck: object[]}>} the charts that are new ones now, and the accounts with one that couldn't be given away
 */
async function handOver(leaving, staying, backup) {
    if (!leaving.length) return { given: [], stuck: [] };
    const main = { publicKey: staying[0].nostrPublicKey, displayName: staying[0].displayName };
    const backedUp = new Map((backup.charts ?? []).map(chart => [chart.id, chart]));
    const groups = new Map((backup.groups ?? []).map(group => [group.id, group]));
    const db = await openChartsDb();
    const rows = [...backup.teams ?? [], ...await db.getAll(TEAMS)];
    const teams = new Map([...leaving, ...staying].map(rec => [rec.nostrPublicKey, teamsIn(rows, rec.nostrPublicKey)]));
    const stays = staying.map(rec => rec.nostrPublicKey);
    const given = [];
    const stuck = [];
    for (const id of await db.getAllKeys(CHARTS)) {
        const [chart, record] = await Promise.all([db.get(CHARTS, id), db.get(SYNC, id)]);
        const from = chart && leaving.find(rec => hasChart(chart, record, rec.nostrPublicKey, teams.get(rec.nostrPublicKey)));
        if (!from || stays.includes(record?.identityKey)) continue;
        try {
            const theirs = backedUp.get(id);
            const isOld = !!theirs && (isFromProtocol7(chart) || !!record?.ended);
            if (isOld && !differs(...await Promise.all([chart, theirs].map(upgraded)))) continue;
            const heir = isOld ? undefined : heirOf({ chart, record, theirs, group: groups.get(id) }, stays, teams);
            if (heir) {
                await passOn(id, heir, stays, teams);
                continue;
            }
            const labels = await labelsOfCharts([{ id, owned: isChartOwner(chart, { publicKey: from.nostrPublicKey }), tags: chart.tags }]);
            await putOwnChart({ ...chart, tags: labels.get(id) }, main, { lastModified: chart.lastModified, replaces: id });
            given.push(id);
        } catch (err) {
            console.warn(`[Backup] Chart ${id} stays with the account it has:`, err);
            stuck.push(from);
        }
    }
    await forgetLabelsOf(given);
    for (const rec of leaving) if (!stuck.includes(rec)) await passOnCopiesSetAside({ publicKey: rec.nostrPublicKey }, main);
    return { given, stuck };
}

/** @param {object} chart @returns {Promise<object>} a copy as this version of the app reads it */
async function upgraded(chart) {
    const copy = structuredClone(chart);
    expandChart(copy);
    await migrateChart(copy);
    return copy;
}

/**
 * The account that goes on with a chart, when one that stays is in its group: of several, the one that may do the most.
 * @param {{chart: object, record: ?object, theirs: object|undefined, group: object|undefined}} held `theirs` and `group` as the backup has them
 * @param {string[]} stays the main account first
 * @param {Map<string, Map<string, object>>} teams
 * @returns {string|undefined}
 */
function heirOf({ chart, record, theirs, group }, stays, teams) {
    if (!record?.state) return stays.find(npub => hasChart(chart, record, npub, teams.get(npub)));
    // Changes that were refused to one account aren't the other's to send.
    if (record.ended || record.notice?.unsent || (group && (group.ended || group.group !== record.group))) return undefined;
    const roleOf = npub => roleIn({ ...record, identityKey: npub }, teams.get(npub));
    // An extra account may only have been invited: it counts if it has the chart here or in the backup.
    const having = stays.filter(npub => npub === stays[0] || npub === record.owner || record.alsoOf?.includes(npub) || (group ? npub === group.identityKey : theirs));
    const role = highestRole(having.map(roleOf));
    if (!canWrite(role) && Object.keys(record.unsent).length) return undefined;
    return having.find(npub => role && roleOf(npub) === role);
}

/** Keep what a record knows of its group, under another account. */
async function passOn(id, heir, stays, teams) {
    await changeHeld(chartHolder(id), ({ record, content }) => {
        if (!record?.state) return record && { record: { ...record, identityKey: heir }, content };
        const passed = {
            ...recordFrom(id, { ...record, identityKey: heir, accept: null }), unsent: record.unsent,
            alsoOf: (record.alsoOf ?? []).filter(npub => npub !== heir && stays.includes(npub)), nameDue: record.owner !== heir,
        };
        return { record: passed, content: chartFields(content, passed, roleIn(passed, teams.get(heir)), false) };
    });
}

/**
 * Contacts and teams belong to the identities, so a backup replaces both together.
 * @param {object} backup
 * @param {object[]} restored the accounts in the backup
 * @param {object[]} others accounts that stay next to them, with their own contacts and teams
 */
async function restoreContactsAndTeams({ contacts = [], teams = [], accountDetails = [] }, restored, others) {
    const isOthers = npub => others.some(rec => rec.nostrPublicKey === npub);
    const isRestored = npub => restored.some(rec => rec.nostrPublicKey === npub);
    const isKept = (key, [kind, npub] = kindAndOwner(key)) => key === 'clockOffset' || isOthers(npub) || (isRestored(npub) && ['aside', ...PUBLISHED_DETAILS].includes(kind));
    const tx = (await openChartsDb()).transaction([CONTACTS, TEAMS, META], 'readwrite');
    for (const store of [CONTACTS, TEAMS].map(name => tx.objectStore(name))) {
        for (const row of await store.getAll()) if (!isOthers(row.identityKey)) store.delete(row.id);
    }
    const meta = tx.objectStore(META);
    for (const key of await meta.getAllKeys()) if (!isKept(key)) meta.delete(key);
    for (const [key, value] of accountDetails) {
        const [kind, npub] = kindAndOwner(key);
        if (!isRestored(npub) || !ACCOUNT_DETAILS.includes(kind)) continue;
        const here = await meta.get(key);
        if (kind === 'aside') meta.put([...here ?? [], ...value.filter(copy => !here?.some(mine => isSameCopy(mine, copy)))], key);
        else if (!here) meta.put(value, key);
    }
    // Without a group yet, as the server's is taken in and merged, or made when it has none.
    for (const { identityKey, schema, content } of contacts) tx.objectStore(CONTACTS).put({ ...newRecord({ id: identityKey, identityKey, kind: 'contacts' }), schema, content });
    for (const team of teams) tx.objectStore(TEAMS).put(team.kind === 'outside' ? team : { ...team, position: 0, epoch: null });
    await tx.done;
}

/** @param {object} group as a backup has it @param {string} [publicKey] the chart's owner, when the backup doesn't know its group */
function recordFrom(id, group, publicKey) {
    return {
        ...newRecord({ id, identityKey: group?.identityKey ?? publicKey, group: group?.group ?? null, owner: group?.owner ?? publicKey }),
        state: group?.state ?? null, chain: group?.chain ?? [], accept: group?.accept ?? null, ...(group?.ended ? { ended: group.ended } : {}),
    };
}

/** Charts that were deleted or left before the backup stay away, whatever an older copy of the server says. */
async function restoreEndedGroups({ charts = [], groups = [] }) {
    const restored = new Set(charts.map(chart => chart.id));
    for (const group of groups.filter(g => g.ended && !restored.has(g.id))) {
        await changeHeld(chartHolder(group.id), ({ record, content }) => (record || content ? null : { record: recordFrom(group.id, group), content: null }));
    }
}

/**
 * Put a chart back, next to or into the copy that is here. Its group is read from the start, which merges the two.
 * @param {object} chart
 * @param {object|undefined} group what the backup knows of its group
 * @param {{publicKey: string|undefined}} primary
 * @param {Map<string, Map<string, object>>} accounts those that stay on this device, with their teams
 */
async function restoreChart(chart, group, primary, accounts) {
    expandChart(chart);
    const holder = chartHolder(chart.id);
    const here = await readHeld(holder);
    const inGroup = here.record?.kind === 'chart' && here.record.group && !here.record.ended && here.content;
    const isOld = isFromProtocol7(chart);
    if (here.content && (isOld || isFromProtocol7(here.content)) && await staysInstead(here, chart, primary, accounts)) return;
    if (isOld) {
        const stored = Array.isArray(chart.Silos) ? chart : await withFirstColumn(chart);
        const tx = (await openChartsDb()).transaction([CHARTS, SYNC], 'readwrite');
        await Promise.all([tx.objectStore(CHARTS).put(stored), tx.objectStore(SYNC).delete(chart.id), tx.done]);
        return;
    }
    const isNewer = await migrateChart(chart).then(() => false, (err) => {
        if (err instanceof NewerSchemaError) return true;
        throw err;
    });
    // This version of the app can't merge it, so what is here stays.
    if (isNewer && here.content) return;
    const restored = recordFrom(chart.id, group, chart.publicKey);
    await changeHeld(holder, ({ record, content }) => {
        // What the server has is checked against the newest state known here, whichever of the two copies has it.
        const backupIsNewer = inGroup && chainOf(record).at(-1) !== chainOf(restored).at(-1) && chainOf(restored).includes(chainOf(record).at(-1));
        const keepsRecord = inGroup && !backupIsNewer;
        if (content && !isFromProtocol7(content)) {
            mergePieces(chart, fullStateOf(content));
            if (content.lastModified > (chart.lastModified ?? 0)) chart.lastModified = content.lastModified;
        }
        return { record: { ...(keepsRecord ? record : restored), position: 0, epoch: null }, content: chart };
    });
}

/** @param {object} chart from before there were silos @returns {Promise<object>} as it was when it can't be brought up to date */
async function withFirstColumn(chart) {
    const copy = structuredClone(chart);
    try {
        await migrateFromFirstColumn(copy);
        return copy;
    } catch (err) {
        console.warn(`[Backup] Chart ${chart.id} stays as it was:`, err);
        return chart;
    }
}

/**
 * Two copies can't be merged while one is from protocol 7: one of them stays, and if they differ the user is asked about the other.
 * @param {{record: ?object, content: object}} here
 * @param {object} chart the backup's
 * @param {{publicKey: string|undefined}} primary
 * @param {Map<string, Map<string, object>>} accounts
 * @returns {Promise<boolean>} whether the copy that is here stays
 */
async function staysInstead({ record, content }, chart, primary, accounts) {
    if (![...accounts].some(([npub, teams]) => hasChart(content, record, npub, teams))) return false;
    const copies = await Promise.all([content, chart].map(upgraded)).catch(() => null);
    // This version of the app can't compare them, so what is here stays.
    if (!copies) return true;
    const [mine, theirs] = copies;
    const isOld = isFromProtocol7(chart);
    const isCurrent = !record?.ended && (!!record?.group || !isFromProtocol7(content));
    if (!differs(mine, theirs)) return isOld;
    const stays = isOld && (isCurrent || (mine.lastModified ?? 0) >= (theirs.lastModified ?? 0));
    await setAside(stays ? theirs : mine, isOld && !isCurrent ? 'backup' : 'protocol7', primary);
    return stays;
}

/**
 * @param {object} identity a backup's identity block or a sub-identity record
 * @returns {boolean}
 */
export function hasIdentityKeys(identity) {
    return !!(identity?.nostrPrivateKey || identity?.signingPrivateKey);
}
