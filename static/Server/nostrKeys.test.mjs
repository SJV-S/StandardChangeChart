import test from 'node:test';
import assert from 'node:assert/strict';
import {
    deriveNostrPrivateKey, nostrPublicKey, npubOf, generateNostrPrivateKey, isNostrKey, signText, verifyText,
    secp256k1SharedSecret, nostrWrapKey, nostrUnwrapKey, toHex, fromHex
} from './crypto.js';

// Shared with Agents/hermes/scc/scc-charts/scripts/test_nostr_keys.py: both implementations must agree.
const VECTOR = {
    signingPrivateKey: 'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgvVhDnJCfRpEMVBbUz9LVQQae4/r0usTWb4jbunaqwZShRANCAAQv9Ssiio1IXOh05c8u6/CK8ZlRZS8WRIRaPYKQT/jziTt+EsGUg98V0DaVraDBKofcbuNg5LGtXdfaIfWJFBKT',
    nostrPrivateKey: '6796bca6557a6ec36bf21eb4291ad43342516eb55442fe5ac2927e1c182959ae',
    nostrPublicKey: '903ed21378d44d168754aeaa5da8e08dcff2379d6a69053cd39d2a0e546b6834',
    npub: 'npub1jqldyymc63x3dp654649m28q3h8lyduadf5s20xnn54qu4rtdq6q64dffq',
    sharedSecret: '9ca63aeb064f02f207a9034f65fe578395b8277c18459754f6d784705d5982b1',
    chartKey: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
    chartUuid: '6f1c1a52-8f0e-4a39-9c63-2f9b1c4f7d10',
    wrappedChartKey: '/uwcW2fQHGcAMXeqYdNRTa3qfKvGQ5FTabU0mKCSdXYZgJWncO/29g==',
    pythonSignatureOfHello: 'hsFfd0ZTo2k96sfFoQ5iD4SKGwA0nIr+0Eja6y8dVr1dn824rw9VPH7pamYAgCN84GfFKkmiflIEcptWB7611w==',
};

const importChartKey = hex => crypto.subtle.importKey('raw', fromHex(hex), { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);

test('an existing identity derives the fixed Nostr key from its P-256 signing key', async () => {
    assert.equal(await deriveNostrPrivateKey(VECTOR.signingPrivateKey), VECTOR.nostrPrivateKey);
    assert.equal(nostrPublicKey(VECTOR.nostrPrivateKey), VECTOR.nostrPublicKey);
    assert.equal(npubOf(VECTOR.nostrPublicKey), VECTOR.npub);
});

test('a new identity is a valid Nostr key pair', () => {
    const privateKey = generateNostrPrivateKey();
    const publicKey = nostrPublicKey(privateKey);
    assert.ok(isNostrKey(privateKey));
    assert.ok(isNostrKey(publicKey));
    assert.match(npubOf(publicKey), /^npub1[02-9ac-hj-np-z]{58}$/);
});

test('the self-wrap matches the fixed secp256k1 ECDH vector and round-trips', async () => {
    assert.equal(toHex(secp256k1SharedSecret(VECTOR.nostrPrivateKey, VECTOR.nostrPublicKey)), VECTOR.sharedSecret);
    const wrapped = await nostrWrapKey(await importChartKey(VECTOR.chartKey), VECTOR.nostrPrivateKey, VECTOR.nostrPublicKey, VECTOR.chartUuid);
    assert.equal(wrapped, VECTOR.wrappedChartKey);
    const unwrapped = await nostrUnwrapKey(wrapped, VECTOR.nostrPrivateKey, VECTOR.nostrPublicKey, VECTOR.chartUuid);
    assert.equal(toHex(new Uint8Array(await crypto.subtle.exportKey('raw', unwrapped))), VECTOR.chartKey);
});

test('Schnorr signatures verify across the browser and Python implementations', async () => {
    const identity = { privateKey: VECTOR.nostrPrivateKey };
    const signature = await signText(identity, 'tc2-left\nchart\n1');
    assert.ok(await verifyText('tc2-left\nchart\n1', signature, VECTOR.nostrPublicKey));
    assert.ok(!await verifyText('tc2-left\nchart\n2', signature, VECTOR.nostrPublicKey));
    assert.ok(await verifyText('hello', VECTOR.pythonSignatureOfHello, VECTOR.nostrPublicKey));
});

test('verifyText still checks old P-256 signatures', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const spki = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey)).toString('base64');
    const signature = Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey,
        new TextEncoder().encode('tombstone\nx\n1'))).toString('base64');
    assert.ok(await verifyText('tombstone\nx\n1', signature, spki));
    assert.ok(!await verifyText('tombstone\nx\n2', signature, spki));
});
