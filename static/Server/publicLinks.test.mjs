import { after, before, test } from 'node:test';
import { Server, Browser, newPrivateKey, assert } from './testBench.mjs';

let server;
before(() => { server = new Server(); });
after(() => server.stop());

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000004b000000276', 'hex').toString('base64');
const drawn = [];
const draw = async (copy) => {
    drawn.push(copy);
    return { svg: `<svg xmlns="http://www.w3.org/2000/svg"><text>${copy.chartName}</text></svg>`, png: PNG };
};

async function browser(name, options = {}) {
    const b = await new Browser(server, name, { privateKey: newPrivateKey(), ...options }).start();
    b.syncEnabled = true;
    b.links = await b.load('static/Server/publicLinks.js');
    return b;
}

/** @returns {Promise<string|null>} the name in the image, as anyone sees it */
async function shown({ id }) {
    const response = await server.fetch({ name: 'anyone' }, `https://scc.test/p/${id}.svg`);
    return response.status === 200 ? (await response.text()).match(/<text>(.*)<\/text>/)[1] : null;
}
const linkRequests = () => server.requests.filter(r => r.path.startsWith('/api/public-links'));

test('the image follows the chart, is drawn without private parts, and is not sent when nothing changed', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    await ana.db.put('charts', { ...await ana.chart(id), notes: [{ id: 1, text: 'private' }], memberNames: { x: 'Leo' } });
    const link = await ana.links.putPublicLink(ana.identity, id, draw);
    assert.equal(await shown(link), 'Reading');
    assert.deepEqual([drawn.at(-1).notes, drawn.at(-1).memberNames, drawn.at(-1).publicKey], [undefined, undefined, undefined]);
    await ana.rename(id, 'Spring');
    await ana.links.sendChangedImages(ana.identity, draw);
    assert.equal(await shown(link), 'Spring');
    const before = linkRequests().length;
    await ana.links.sendChangedImages(ana.identity, draw);
    assert.equal(linkRequests().length, before);
});

test('a deleted link stays deleted when the chart changes, also on another device that kept it', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    await ana.refresh();
    const laptop = await browser('Ana', { privateKey: ana.privateKey });
    await laptop.refresh();
    const link = await ana.links.putPublicLink(ana.identity, id, draw);
    assert.deepEqual({ ...await laptop.links.findPublicLink(laptop.identity, id) }, { id: link.id, kept: false });
    assert.equal((await laptop.links.putPublicLink(laptop.identity, id, draw)).id, link.id);
    await laptop.links.deletePublicLink(laptop.identity, id);
    assert.equal(await shown(link), null);
    await ana.rename(id, 'Changed');
    await ana.links.sendChangedImages(ana.identity, draw);
    assert.equal(await ana.links.findPublicLink(ana.identity, id), null);
    assert.equal(await ana.links.hasPublicLinks(ana.identity), false);
});

test('a chart deleted while the server is away loses its link afterwards', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    const link = await ana.links.putPublicLink(ana.identity, id, draw);
    ana.offline = true;
    await assert.rejects(ana.links.dropPublicLinks(ana.identity, [id]));
    ana.offline = false;
    assert.equal(await shown(link), 'Reading');
    await ana.links.sendChangedImages(ana.identity, draw);
    assert.equal(await shown(link), null);
});

test('only the owner makes a link, and a chart without one is never sent', async () => {
    const [ana, leo] = [await browser('Ana'), await browser('Leo')];
    const id = await ana.newChart('Hers');
    await ana.shareWith(id, [leo], 'edit');
    await leo.acceptAll();
    await assert.rejects(leo.links.putPublicLink(leo.identity, id, draw));
    const before = linkRequests().length;
    await ana.rename(id, 'Changed');
    await ana.links.sendChangedImages(ana.identity, draw);
    await ana.links.dropPublicLinks(ana.identity, [id]);
    assert.equal(linkRequests().length, before);
});

test('with the server off nothing is sent', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    const link = await ana.links.putPublicLink(ana.identity, id, draw);
    ana.syncEnabled = false;
    await ana.rename(id, 'Changed');
    await ana.links.sendChangedImages(ana.identity, draw);
    assert.equal(await shown(link), 'Reading');
    ana.syncEnabled = true;
    await ana.links.sendChangedImages(ana.identity, draw);
    assert.equal(await shown(link), 'Changed');
});
