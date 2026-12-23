import { after, before, test } from 'node:test';
import { Server, Browser, newPrivateKey, assert } from './testBench.mjs';

let server;
before(() => { server = new Server(); });
after(() => server.stop());

async function browser(name, options = {}) {
    const b = await new Browser(server, name, { privateKey: newPrivateKey(), ...options }).start();
    b.galleries = await b.load('static/Server/galleries.js');
    return b;
}

const publicJson = async (path) => {
    const response = await server.fetch({ name: 'anyone' }, `https://scc.test${path}`);
    return { status: response.status, body: response.status === 200 ? await response.json() : null };
};
const shown = async gallery => (await publicJson(`/api/galleries/${gallery}/charts`)).body?.charts.map(c => c.name);
const copyOf = async (gallery, chart) => (await publicJson(`/api/galleries/${gallery}/charts/${chart}`)).body;
const galleryRequests = () => server.requests.filter(r => r.path.startsWith('/api/galleries'));

test('a published chart is shown to anyone, without its notes or who it is shared with', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    await ana.addRow(id, 100, 5);
    const stored = await ana.chart(id);
    await ana.db.put('charts', { ...stored, notes: [{ id: 1, text: 'private' }], memberNames: { x: 'Leo' }, traceStyles: { corrects: { '0': { color: 'red', notes: 'about Leo' } } } });
    const { id: gallery, added } = await ana.galleries.publishCharts(ana.identity, { name: 'Class' }, [id]);
    assert.equal(added, 1);
    assert.deepEqual(await shown(gallery), ['Reading']);
    const copy = await copyOf(gallery, id);
    assert.deepEqual([copy.notes, copy.memberNames, copy.publicKey, copy._v, copy.traceStyles.corrects['0']], [undefined, undefined, undefined, undefined, { color: 'red' }]);
    assert.deepEqual(copy.series.xValues, [100]);
    assert.equal((await publicJson('/api/galleries/nothing/charts')).status, 404);
});

test('an edit reaches the gallery, and nothing is sent when nothing changed', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    const { id: gallery } = await ana.galleries.publishCharts(ana.identity, { name: 'Class' }, [id]);
    await ana.rename(id, 'Reading, spring');
    await ana.galleries.sendChangedCopies(ana.identity);
    assert.deepEqual(await shown(gallery), ['Reading, spring']);
    const before = galleryRequests().length;
    await ana.galleries.sendChangedCopies(ana.identity);
    assert.equal(galleryRequests().length, before);
});

test('a label change reaches the gallery', async () => {
    const ana = await browser('Ana');
    const id = await ana.newChart('Reading');
    const { id: gallery } = await ana.galleries.publishCharts(ana.identity, { name: 'Class' }, [id]);
    await ana.edit(id, (page) => { page.tags = ['Fluency']; });
    await ana.galleries.sendChangedCopies(ana.identity);
    assert.deepEqual((await publicJson(`/api/galleries/${gallery}/charts`)).body.charts[0].labels, ['Fluency']);
});

test('charts are added to and removed from a gallery under the same link, and the last one unpublishes it', async () => {
    const ana = await browser('Ana');
    const [first, second] = [await ana.newChart('First'), await ana.newChart('Second')];
    const { id: gallery } = await ana.galleries.publishCharts(ana.identity, { name: 'Class' }, [first]);
    const added = await ana.galleries.publishCharts(ana.identity, { galleryId: gallery }, [second, first]);
    assert.equal(added.id, gallery);
    assert.deepEqual(await shown(gallery), ['First', 'Second']);
    await ana.galleries.removeFromGallery(ana.identity, gallery, [first]);
    assert.deepEqual(await shown(gallery), ['Second']);
    await ana.galleries.dropFromGalleries(ana.identity, [second]);
    assert.equal((await publicJson(`/api/galleries/${gallery}/charts`)).status, 404);
    assert.deepEqual((await ana.galleries.publishedBy(ana.identity)).galleries, []);
});

test('only charts the identity owns are published', async () => {
    const [ana, leo] = [await browser('Ana'), await browser('Leo')];
    const hers = await ana.newChart('Hers');
    await ana.shareWith(hers, [leo], 'edit');
    await leo.acceptAll();
    const his = await leo.newChart('His');
    const result = await leo.galleries.publishCharts(leo.identity, { name: 'Mine' }, [hers, his]);
    assert.deepEqual([result.added, result.skipped], [1, 1]);
    assert.deepEqual(await shown(result.id), ['His']);
});

test('another device of the account finds the galleries, and an older copy does not replace a newer one', async () => {
    const ana = await browser('Ana');
    ana.syncEnabled = true;
    const id = await ana.newChart('Reading');
    await ana.share(id);
    await ana.flush();
    const laptop = await browser('Ana', { privateKey: ana.privateKey });
    laptop.syncEnabled = true;
    laptop.galleries = await laptop.load('static/Server/galleries.js');
    await laptop.refresh();
    const { id: gallery } = await ana.galleries.publishCharts(ana.identity, { name: 'Class' }, [id]);
    await ana.rename(id, 'Newer');
    await ana.galleries.sendChangedCopies(ana.identity);
    assert.deepEqual((await laptop.galleries.knownGalleries(laptop.identity)).galleries.map(g => g.id), [gallery]);
    await laptop.galleries.sendChangedCopies(laptop.identity);
    assert.deepEqual(await shown(gallery), ['Newer']);
});

test('publishing from a second device keeps the charts the first one added', async () => {
    const ana = await browser('Ana');
    const laptop = await browser('Ana', { privateKey: ana.privateKey });
    const [one, two, three] = [await ana.newChart('One'), await ana.newChart('Two'), await laptop.newChart('Three')];
    const { id: gallery } = await ana.galleries.publishCharts(ana.identity, { name: 'Class' }, [one]);
    await laptop.galleries.listGalleries(laptop.identity);
    await ana.galleries.publishCharts(ana.identity, { galleryId: gallery }, [two]);
    await laptop.galleries.publishCharts(laptop.identity, { galleryId: gallery }, [three]);
    assert.deepEqual(await shown(gallery), ['One', 'Two', 'Three']);
});

test('charts deleted at the same time all leave the gallery', async () => {
    const ana = await browser('Ana');
    const ids = [];
    for (const name of ['A', 'B', 'C', 'D', 'Keep']) ids.push(await ana.newChart(name));
    const { id: gallery } = await ana.galleries.publishCharts(ana.identity, { name: 'Class' }, ids);
    const { id: emptied } = await ana.galleries.publishCharts(ana.identity, { name: 'Gone' }, ids.slice(0, 4));
    await Promise.all(ids.slice(0, 4).map(id => ana.galleries.dropFromGalleries(ana.identity, [id])));
    assert.deepEqual(await shown(gallery), ['Keep']);
    assert.equal(await shown(emptied), undefined);
});

test('a chart deleted while the server is away leaves the gallery afterwards', async () => {
    const ana = await browser('Ana');
    const [gone, kept] = [await ana.newChart('Gone'), await ana.newChart('Kept')];
    const { id: gallery } = await ana.galleries.publishCharts(ana.identity, { name: 'Class' }, [gone, kept]);
    const { fetch } = server;
    server.fetch = async (from, ...rest) => {
        if (from.name === 'Ana') throw new TypeError('offline');
        return fetch.call(server, from, ...rest);
    };
    try {
        await assert.rejects(ana.galleries.dropFromGalleries(ana.identity, [gone]));
    } finally {
        server.fetch = fetch;
    }
    assert.deepEqual(await shown(gallery), ['Gone', 'Kept']);
    await ana.galleries.sendChangedCopies(ana.identity);
    assert.deepEqual(await shown(gallery), ['Kept']);
    assert.deepEqual(await ana.galleries.waitingDrops(ana.identity), []);
});

/** Answer as a server that names charts as published on its own. */
async function whileServerClaims(answer, action) {
    const { fetch } = server;
    const bodies = [];
    server.fetch = async (from, url, options) => {
        if (!new URL(url).pathname.startsWith('/api/galleries')) return fetch.call(server, from, url, options);
        if (options?.body) bodies.push(JSON.parse(options.body));
        return new Response(JSON.stringify(answer), { status: 200 });
    };
    try {
        await action();
    } finally {
        server.fetch = fetch;
    }
    return bodies.flatMap(body => (body.copies ?? []).map(copy => copy.chart));
}

test('a chart the user never published is not sent, whatever the server lists', async () => {
    const ana = await browser('Ana');
    ana.syncEnabled = true;
    const [secret, shownOne] = [await ana.newChart('Private'), await ana.newChart('Public')];
    const listing = { id: 'made-up', galleries: [{ id: 'made-up', name: 'X', charts: [secret], created: 1 }], copies: { [secret]: 0, [shownOne]: 0 } };
    assert.deepEqual(await whileServerClaims(listing, async () => {
        await ana.galleries.knownGalleries(ana.identity);
        await ana.galleries.sendChangedCopies(ana.identity);
        await ana.galleries.noteChartChanged(ana.identity, secret);
        await new Promise((resolve) => { setTimeout(resolve, 60); });
    }), []);
    const { id: gallery } = await ana.galleries.publishCharts(ana.identity, { name: 'Class' }, [shownOne]);
    const both = { ...listing, galleries: [{ ...listing.galleries[0], id: gallery, charts: [secret, shownOne] }] };
    assert.deepEqual(await whileServerClaims(both, () => ana.galleries.publishCharts(ana.identity, { galleryId: gallery }, [shownOne])), [shownOne]);
    assert.deepEqual(await whileServerClaims(both, () => ana.galleries.sendChangedCopies(ana.identity)), [shownOne]);
});

test('a chart that was removed, unpublished or deleted is not sent again, even when the server still lists it', async () => {
    const ana = await browser('Ana');
    const [removed, stays, dropped, unpublished] = [await ana.newChart('A'), await ana.newChart('B'), await ana.newChart('C'), await ana.newChart('D')];
    const { id: first } = await ana.galleries.publishCharts(ana.identity, { name: 'First' }, [removed, stays, dropped]);
    const { id: second } = await ana.galleries.publishCharts(ana.identity, { name: 'Second' }, [stays, unpublished]);
    await ana.galleries.removeFromGallery(ana.identity, first, [removed]);
    await ana.galleries.dropFromGalleries(ana.identity, [dropped]);
    await ana.galleries.unpublishGallery(ana.identity, second);
    const all = [removed, stays, dropped, unpublished];
    const claimed = { galleries: [first, second].map(id => ({ id, name: 'X', charts: all, created: 1 })), copies: Object.fromEntries(all.map(id => [id, 0])) };
    await whileServerClaims(claimed, () => ana.galleries.listGalleries(ana.identity));
    assert.deepEqual(await whileServerClaims(claimed, () => ana.galleries.sendChangedCopies(ana.identity)), [stays]);
});

test('another device removes from and unpublishes a gallery, and keeps a chart current once it is published there too', async () => {
    const ana = await browser('Ana');
    ana.syncEnabled = true;
    const [one, two] = [await ana.newChart('One'), await ana.newChart('Two')];
    await ana.refresh();
    const laptop = await browser('Ana', { privateKey: ana.privateKey });
    laptop.syncEnabled = true;
    await laptop.refresh();
    const { id: gallery } = await ana.galleries.publishCharts(ana.identity, { name: 'Class' }, [one, two]);
    await laptop.rename(one, 'One, changed');
    await laptop.galleries.listGalleries(laptop.identity);
    await laptop.galleries.sendChangedCopies(laptop.identity);
    assert.deepEqual(await shown(gallery), ['One', 'Two']);
    await laptop.galleries.publishCharts(laptop.identity, { galleryId: gallery }, [one]);
    await laptop.rename(one, 'One, again');
    await laptop.galleries.sendChangedCopies(laptop.identity);
    assert.deepEqual(await shown(gallery), ['One, again', 'Two']);
    await laptop.galleries.removeFromGallery(laptop.identity, gallery, [two]);
    assert.deepEqual(await shown(gallery), ['One, again']);
    await laptop.galleries.unpublishGallery(laptop.identity, gallery);
    assert.equal(await shown(gallery), undefined);
});
