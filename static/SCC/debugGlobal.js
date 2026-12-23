
import {
    createSubIdentity, setPrimaryIdentity, getPrimaryIdentity,
    getSubIdentities, getActiveIdentity, setActiveIdentity, getIdentityKeyMaterial,
    openIdentityDb
} from '../Server/init.js';
import { moveChart } from '../Server/sharing.js';
import { importChart } from './storage/chartStorage.js';
import { shareSubIdentity } from '../Server/sharedIdentityLink.js';
import { exportIdentityCSV } from '../Server/identityExport.js';
import { createBotIdentityWithQR } from './ui/botIdentityQr.js';

window.createSubIdentity = createSubIdentity;
window.setPrimaryIdentity = setPrimaryIdentity;
window.getPrimaryIdentity = getPrimaryIdentity;
window.getSubIdentities = getSubIdentities;
window.getActiveIdentity = getActiveIdentity;
window.setActiveIdentity = setActiveIdentity;
window.getIdentityKeyMaterial = getIdentityKeyMaterial;
window.moveChart = (chartId, target, source = getActiveIdentity()) => moveChart(chartId, target, source, importChart);
window.shareSubIdentity = shareSubIdentity;
window.exportIdentityCSV = exportIdentityCSV;
window.createBotIdentityWithQR = createBotIdentityWithQR;

window.listIdentities = async function() {
    const primary = await getPrimaryIdentity();
    const subs = await getSubIdentities();

    const rows = [];
    if (primary) {
        rows.push({ role: 'primary', displayName: primary.displayName, useCase: primary.useCase, userId: primary.userId });
    }
    for (const sub of subs) {
        rows.push({ role: 'sub', displayName: sub.displayName, useCase: sub.useCase, userId: sub.userId });
    }

    console.table(rows);
    return rows;
};

window.printIdentity = async function(match) {
    const db = await openIdentityDb();
    const all = await db.getAll('identities');
    const records = match ? all.filter(r => r.userId === match || r.displayName === match) : all;

    if (records.length === 0) {
        console.log('No matching identity found.');
        return records;
    }
    records.forEach(r => console.log(r.displayName, r));
    return records;
};
