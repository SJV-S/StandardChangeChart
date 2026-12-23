// Run: node --test static/SCC/util/codes.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { protocol: 'https:', origin: 'https://scc.test', pathname: '/' };
const { checkNumber, computerCode, contactCode, readCode } = await import('./codes.js');
const { npubOf, nostrPublicKey } = await import('../../Server/crypto.js');

const key = nostrPublicKey('11'.repeat(32));
const linkId = '0b8e2f0e-5f2b-4f0a-9d0f-6b8a3a1c2d3e';
const secret = 'ab'.repeat(32);

test('a contact code holds the public code and the name, after the #', () => {
    const code = contactCode(key, '  Zoë & Max #1 ');
    assert.deepEqual(readCode(code), { kind: 'contact', npub: key, name: 'Zoë & Max #1' });
    assert.equal(new URL(code).pathname + new URL(code).search, '/');
});

test('a bare account code works too', () => {
    assert.deepEqual(readCode(` ${npubOf(key)} `), { kind: 'contact', npub: key, name: '' });
});

test('the codes that connect devices are told apart', () => {
    assert.deepEqual(readCode(`https://scc.test/sync/${linkId}#${secret}`), { kind: 'account', linkId, secret });
    assert.deepEqual(readCode(computerCode(linkId, secret)), { kind: 'computer', linkId, secret });
});

test('anything else is refused', () => {
    const wrong = [
        '', null, 'hello', 'https://example.com/', `https://scc.test/sync/${linkId}`, `https://scc.test/sync/${linkId}#short`, `https://scc.test/sync/nothing#${secret}`,
        `https://scc.test/phone#computer=${linkId}`, 'https://scc.test/#contact=npub1wrong&name=Sam', 'javascript:alert(1)', `https://scc.test/?share_invite=${linkId}#${secret}`,
    ];
    for (const text of wrong) assert.equal(readCode(text), null, String(text));
});

test('both devices show the same four digits', async () => {
    assert.match(await checkNumber(secret), /^\d\d \d\d$/);
    assert.equal(await checkNumber(secret), await checkNumber(secret));
    assert.notEqual(await checkNumber(secret), await checkNumber('cd'.repeat(32)));
});
