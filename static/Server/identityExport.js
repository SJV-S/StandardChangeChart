
import { getPrimaryIdentityRaw, getIdentityRaw } from './init.js';
import { downloadFile } from '../SCC/util/download.js';
import { serverOrigin } from '../SCC/util/pages.js';

function csvField(value) {
    return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

/** @param {string} userId */
export async function exportIdentityCSV(userId) {
    const primary = await getPrimaryIdentityRaw();
    if (primary && userId === primary.userId) {
        throw new Error('Refusing to export the primary identity — create a sub-identity to export instead');
    }

    const rec = await getIdentityRaw(userId);
    if (!rec) throw new Error(`Identity ${userId} not found`);

    const columns = [
        'serverUrl', 'userId', 'displayName', 'nostrPrivateKey', 'nostrPublicKey', 'serverMigrated',
        'legacySigningPublicKeyB64', 'legacySigningPrivateKeyB64', 'legacyEcdhPrivateKeyB64', 'legacyEcdhPublicKeyB64'
    ];
    const legacy = rec.legacyKeys || {};
    const row = {
        serverUrl: serverOrigin(),
        userId: rec.userId,
        displayName: rec.displayName,
        nostrPrivateKey: rec.nostrPrivateKey,
        nostrPublicKey: rec.nostrPublicKey,
        serverMigrated: rec.legacyKeys ? String(rec.serverMigrated === true) : 'true',
        legacySigningPublicKeyB64: legacy.signingPublicKey,
        legacySigningPrivateKeyB64: legacy.signingPrivateKey,
        legacyEcdhPrivateKeyB64: legacy.ecdhPrivateKey,
        legacyEcdhPublicKeyB64: legacy.ecdhPublicKey,
    };

    const csv = columns.join(',') + '\n' + columns.map(c => csvField(row[c])).join(',') + '\n';

    const safeFileName = (rec.displayName || 'bot-identity').replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
    downloadFile(csv, `${safeFileName}-identity.csv`, 'text/csv');

    console.log(`[IdentityExport] Downloaded CSV for identity ${rec.userId}`);
}
