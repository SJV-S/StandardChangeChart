import { CHARTS, openChartsDb, TEAMS } from './chartsDb.js';
import { contactsOf } from './contacts.js';
import { publishedBy } from './galleries.js';
import { openIdentityDb } from './init.js';
import { hasPublicLinks } from './publicLinks.js';

/** @returns {Promise<{shared: boolean, published: boolean}>} what any account here has that stands still without the server */
export async function whatNeedsServer() {
    const db = await openChartsDb();
    const accounts = (await (await openIdentityDb()).getAll('identities')).map(({ nostrPublicKey }) => ({ publicKey: nostrPublicKey }));
    const [charts, teams, contacts, galleries, links] = await Promise.all([
        db.getAll(CHARTS), db.getAll(TEAMS), Promise.all(accounts.map(contactsOf)), Promise.all(accounts.map(publishedBy)),
        Promise.all(accounts.map(hasPublicLinks)),
    ]);
    return {
        shared: charts.some(chart => chart.shared) || teams.some(team => !team.ended) || contacts.some(list => list.size > 0),
        published: galleries.some(published => published.galleries.length > 0) || links.includes(true),
    };
}
