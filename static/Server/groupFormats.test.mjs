import test from 'node:test';
import assert from 'node:assert/strict';
import * as formats from './groupFormats.js';
import { nostrPublicKey, sha256 } from './crypto.js';

const { CONTEXTS } = formats;
const identity = privateKey => ({ privateKey, publicKey: nostrPublicKey(privateKey) });

// Shared with Agents/hermes/scc/scc-charts/scripts/test_group_formats.py: both implementations must agree.
const VECTOR = {
    anaPrivateKey: '1111111111111111111111111111111111111111111111111111111111111111',
    leoPrivateKey: '2222222222222222222222222222222222222222222222222222222222222222',
    chart: '6f1c1a52-8f0e-4a39-9c63-2f9b1c4f7d10',
    group: '446fe6e89d2c40cb225c863a8e5631a7',
    contactsGroup: '2aa667a354e4eaea0f6fe451345ef5e6',
    teamNonce: 'abababababababababababababababab',
    team: 'd6a6a78064cd075861d177c1c7820b75',
    groupKey: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
    keyId: '70c667d866f121b46ca7c8435bd6e72a',
    teamKey: 'ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100',
    link: '0123456789abcdef',
    secret: 'bc4e25a75da21fceb566cb9d26868a9b',
    wrappedForLeo: 'M+gY3ADw+EmjPGrDcK0r85shm49xQRWq38aAmEVtvUBL1d3JitQv/A==',
    wrappedForTeam: 'N4tSd67DR6rV5TdTjHU10oFSskMMepKMhZW4J78PeMC2SG9SghDZaA==',
    wrappedOlder: '8+4gMtjZVvdo203Ot4SzjpQ+Yfy0Vkw/yNK8LVs8jKKLFZOpMuuyUA==',
    request: '{"group":"446fe6e89d2c40cb225c863a8e5631a7","link":"0123456789abcdef","npub":"466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27","name":"x"}',
    proof: '455b1fd198bf8e2f8006fb6e18283e812274a4151b2470a1f56b59032b85716c',
    stateText: '{"group":"446fe6e89d2c40cb225c863a8e5631a7","gv":1}',
    stateSig: 'UOfPe2/Vvhm1xYYmKluczTrvhXE3XE74nhQTRttlKE96txOceIn/t5PX7pGNfkAR4NSNPLAPWIwvNfKh6kMpSw==',
    stateHash: '67e5c75784fce8759d2feb1af30eb14688994cb631eb1aa68d3ab2897a5b69db',
    sealed: {
        text: '{"type":"full","group":"446fe6e89d2c40cb225c863a8e5631a7","chart":"6f1c1a52-8f0e-4a39-9c63-2f9b1c4f7d10","key":"70c667d866f121b46ca7c8435bd6e72a","schema":33,"covers":0,"teams":{}}',
        data: 'Y6R6JtVE1Re2GfaieFhZ5+d4mjnkXok6oqbe9DqojUQZay9ADZen9IJ57XLSmIih5qEsdHL1e6EblTcStWK8z0P/uDtMSHajV2fePI5E7dtva7j45g1qHeAVr56x+IVpEjWTfpje09VN9yX0Qx/WX38DNbmVyQblAHMoeUGp3RASnzJuW8WiM9Cn9TaEyx45Bsw9eYZwVFLr7StUaRR6mKX+ZC9h',
        sig: 'VdVafDfPArr7gfuYslkZTo8uIcBVJd9BFN7iwZY6tm8PrzpgC6G3LNCMlBgJDDL8OcCjKYoU8i4CQ1KMSy7OMQ==',
    },
    sealedHash: '23815410dbb7d41a7c0ed29fd0158ba19c4e94d549b20f38f2017db4b9a57f37',
    nameForAna: 'KsbFgf9SLYvg8joxLqMDZHviRw7JUgNSgIQJ++3WgVZojykK68M=',
    contactRequest: {
        text: '{"npub":"4f355bdcb7cc0af728ef3cceb9615d90684bb5b2ca5f859ab0f0b704075871aa","to":"466d7fcae563e5cb09a0d1870bb580344804617879a14949cf22285f1bae3f27","name":"Pxnb7/0x9aTjz6cofAiKZ53dxvIw7EUYEIZMcHeT+WB5K8m9CBRSTC4=","at":1800000000000}',
        sig: '+6RT2bCMiPnBtk8Y3nI4wKu5eFdf0hD1z8v9S/cy7MEQY+es0T0nWPKzg/N/AOMn7P4L4/d9b6+IeAvuO9mRhw==',
    },
    nameForTeam: 'onPFzN53vgOfr/Rfo8z8z5iCp2U40PV03b1Ma3bvardtzwfKCpU=',
};
const ana = identity(VECTOR.anaPrivateKey);
const leo = identity(VECTOR.leoPrivateKey);

test('IDs, secrets, wraps and proofs match the fixed vectors', async () => {
    const { group, team } = VECTOR;
    assert.equal(await formats.chartGroupId(ana.publicKey, VECTOR.chart), group);
    assert.equal(await formats.contactsGroupId(ana.publicKey), VECTOR.contactsGroup);
    assert.equal(await formats.teamGroupId(ana.publicKey, VECTOR.teamNonce), team);
    assert.equal(await formats.sealedHash(VECTOR.sealed), VECTOR.sealedHash);
    assert.equal(await formats.groupKeyId(group, VECTOR.groupKey), VECTOR.keyId);
    assert.equal(await formats.chartLinkSecret(ana, group, VECTOR.link), VECTOR.secret);
    assert.equal(await formats.wrapForMember(VECTOR.groupKey, ana, leo.publicKey, group), VECTOR.wrappedForLeo);
    assert.equal(await formats.wrapForTeam(VECTOR.groupKey, VECTOR.teamKey, group), VECTOR.wrappedForTeam);
    assert.equal(await formats.wrapOlderKey(VECTOR.groupKey, VECTOR.teamKey, team), VECTOR.wrappedOlder);
    assert.equal(await formats.joinProof(VECTOR.secret, VECTOR.request), VECTOR.proof);
    assert.equal(await sha256(VECTOR.stateText), VECTOR.stateHash);
});

test('a wrapped key opens only for its reader, in its group and for its purpose', async () => {
    const { group, team, teamKey, groupKey } = VECTOR;
    assert.equal(await formats.unwrapFromSigner(VECTOR.wrappedForLeo, leo, ana.publicKey, group), groupKey);
    assert.equal(await formats.unwrapFromTeam(VECTOR.wrappedForTeam, teamKey, group), groupKey);
    assert.equal(await formats.unwrapOlderKey(VECTOR.wrappedOlder, teamKey, team), groupKey);
    await assert.rejects(formats.unwrapFromSigner(VECTOR.wrappedForLeo, leo, ana.publicKey, team));
    await assert.rejects(formats.unwrapFromSigner(VECTOR.wrappedForLeo, leo, leo.publicKey, group));
    await assert.rejects(formats.unwrapFromTeam(VECTOR.wrappedOlder, teamKey, team));
    await assert.rejects(formats.unwrapOlderKey(VECTOR.wrappedForTeam, teamKey, group));
});

test('a signed text is accepted only as it was signed, for its purpose and from its signer', async () => {
    const signed = { text: VECTOR.stateText, sig: VECTOR.stateSig };
    assert.deepEqual(await formats.readSigned(CONTEXTS.state, signed, ana.publicKey), { group: VECTOR.group, gv: 1 });
    assert.equal(await formats.readSigned(CONTEXTS.keys, signed, ana.publicKey), null);
    assert.equal(await formats.readSigned(CONTEXTS.state, signed, leo.publicKey), null);
    assert.equal(await formats.readSigned(CONTEXTS.state, { ...signed, text: signed.text.replace('1}', '2}') }, ana.publicKey), null);
    assert.equal(await formats.readSigned(CONTEXTS.state, undefined, ana.publicKey), null);
    const list = await formats.signValue(CONTEXTS.state, [1], ana);
    assert.equal(await formats.readSigned(CONTEXTS.state, list, ana.publicKey), null);
});

test('a sealed entry opens with its key and its head unchanged', async () => {
    const { sealed, groupKey, teamKey } = VECTOR;
    assert.equal((await formats.readHead(sealed, ana.publicKey)).schema, 33);
    assert.deepEqual((await formats.openSealed(sealed, groupKey)).pieces, [[['chartName'], [1800000000000, 'abcdefgh'], 'Läsning']]);
    assert.equal(await formats.readHead(sealed, leo.publicKey), null);
    const moved = { ...sealed, text: sealed.text.replace('"schema":33', '"schema":34') };
    assert.equal(await formats.readHead(moved, ana.publicKey), null);
    await assert.rejects(formats.openSealed(moved, groupKey));
    await assert.rejects(formats.openSealed(sealed, teamKey));
    const again = await formats.seal(JSON.parse(sealed.text), { pieces: [] }, groupKey, ana);
    assert.ok(await formats.readHead(again, ana.publicKey));
    assert.notEqual(again.data, sealed.data);
});

test('names reach only the person or the link they are for', async () => {
    const { group, team, secret } = VECTOR;
    assert.equal(await formats.decryptNameFrom(VECTOR.nameForAna, ana, leo.publicKey, group), 'Leo Brandt');
    assert.equal(await formats.decryptNameForTeam(VECTOR.nameForTeam, secret, team), 'Leo Brandt');
    await assert.rejects(formats.decryptNameFrom(VECTOR.nameForAna, ana, leo.publicKey, team));
    await assert.rejects(formats.decryptNameForTeam(VECTOR.nameForTeam, '0'.repeat(32), team));
    assert.equal(await formats.decryptNameFrom(await formats.encryptNameFor('Åsa', ana, leo.publicKey, group), leo, ana.publicKey, group), 'Åsa');
});

test('a contact request opens only for the person it is for', async () => {
    const request = await formats.readSigned(CONTEXTS.contact, VECTOR.contactRequest, ana.publicKey);
    assert.deepEqual([request.npub, request.to, request.at], [ana.publicKey, leo.publicKey, 1800000000000]);
    assert.equal(await formats.decryptNameFrom(request.name, leo, ana.publicKey, await formats.contactsGroupId(leo.publicKey)), 'Ana Lindqvist');
    assert.equal(await formats.readSigned(CONTEXTS.join, VECTOR.contactRequest, ana.publicKey), null);
});

test('link fragments read back, and anything else is refused', () => {
    const chart = { kind: 'chart', owner: ana.publicKey, secret: VECTOR.secret };
    const team = { kind: 'team', gv: 12, hash: VECTOR.stateHash, secret: VECTOR.secret };
    assert.deepEqual(formats.readLinkFragment(formats.linkFragment(chart)), chart);
    assert.deepEqual(formats.readLinkFragment(formats.linkFragment(team)), team);
    for (const bad of ['', 'c.x.y', `c.${ana.publicKey}`, `t.0.${VECTOR.stateHash}.${VECTOR.secret}`, `${formats.linkFragment(chart)}0`]) {
        assert.equal(formats.readLinkFragment(bad), null);
    }
});

test('new IDs and keys have the fixed lengths', () => {
    assert.match(formats.newNonce(), /^[0-9a-f]{32}$/);
    assert.match(formats.newLinkId(), /^[0-9a-f]{16}$/);
    assert.match(formats.newTeamLinkSecret(), /^[0-9a-f]{32}$/);
    assert.match(formats.newGroupKey(), /^[0-9a-f]{64}$/);
});

test('what unpacks to too much, or is not the text JSON.parse reads, does not open', async () => {
    const head = JSON.parse(VECTOR.sealed.text);
    const open = async content => formats.openSealed(await formats.seal(head, content, VECTOR.groupKey, ana), VECTOR.groupKey);
    assert.equal((await open(JSON.stringify({ text: 'x'.repeat(1000) }))).text.length, 1000);
    await assert.rejects(open(`"${'x'.repeat(formats.MAX_UNPACKED_BYTES)}"`), /unpacks to too much/);
    await assert.rejects(open('{"pieces":[NaN]}'));
    await assert.rejects(open('\ufeff{"pieces":[]}'));
});
