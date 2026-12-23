import test from 'node:test';
import assert from 'node:assert/strict';
import { isGroupState, isKeyMessage, keepsWriters, mergeStates } from './groupState.js';

const [OWNER, ANA, LEO, MEI, ZED] = '1234 5'.replace(' ', '').split('').map(digit => digit.repeat(64));
const [GROUP, KEY, TEAM] = ['a', 'b', 'c'].map(letter => letter.repeat(32));
const HASH = 'd'.repeat(64);
const LINK = 'e'.repeat(16);
const edit = since => ({ role: 'edit', since });
const view = since => ({ role: 'view', since });

const chart = fields => ({
    group: GROUP, kind: 'chart', chart: '6f1c1a52-8f0e-4a39-9c63-2f9b1c4f7d10', owner: OWNER, members: {}, teams: {}, gone: [], links: {},
    key: { n: 1, id: KEY }, gv: 9, deleted: false, prev: HASH, ...fields,
});
const team = fields => ({ ...chart(), kind: 'team', chart: '', owner: null, members: { [ANA]: { role: 'admin', since: 1 } }, ...fields });

test('a state has to have the shape of its kind', () => {
    for (const state of [
        chart(), chart({ prev: null, full: HASH, also: [HASH] }), chart({ members: { [LEO]: { ...edit(2), via: LINK } }, teams: { [TEAM]: { ...view(3), gv: 1, hash: HASH } }, gone: [MEI, GROUP] }),
        chart({ links: { [LINK]: { role: 'view', expires: 5 } } }), chart({ kind: 'contacts', chart: '' }), team(), team({ nonce: KEY }), chart({ later: 'x' }),
    ]) assert.ok(isGroupState(state), JSON.stringify(state));
    for (const state of [
        null, [], 'x', {}, chart({ kind: 'other' }), chart({ kind: ['chart'] }), chart({ gv: 0 }), chart({ gv: '9' }), chart({ gv: 1.5 }), chart({ deleted: 0 }), chart({ prev: undefined }), chart({ prev: 'x' }),
        chart({ key: null }), chart({ key: { n: 1, id: 'x' } }), chart({ members: [] }), chart({ members: { x: edit(1) } }), chart({ members: { [LEO]: edit(10) } }), chart({ members: { [LEO]: null } }),
        chart({ members: { [LEO]: { role: 'admin', since: 1 } } }), chart({ members: { [LEO]: { ...edit(1), via: 5 } } }), chart({ members: { [OWNER]: edit(1) } }), chart({ teams: { [TEAM]: edit(1) } }),
        chart({ gone: [5] }), chart({ gone: {} }), chart({ links: { x: { role: 'view', expires: 5 } } }), chart({ links: { [LINK]: { role: 'view', expires: 'x' } } }), chart({ owner: null }), chart({ chart: 'x' }),
        chart({ group: `${GROUP}\n` }), chart({ group: [GROUP] }), chart({ full: 5 }), chart({ also: 'x' }), chart({ also: [5] }), chart({ kind: 'contacts' }), team({ owner: OWNER }), team({ members: { [LEO]: edit(1) } }),
        JSON.parse(JSON.stringify(chart()).replace('"members":{}', '"members":{"__proto__":{"role":"edit","since":1}}')),
    ]) assert.ok(!isGroupState(state), JSON.stringify(state));
});

test('a key message too', () => {
    const message = fields => ({ group: GROUP, gv: 1, n: 1, id: KEY, wrapped: { [LEO]: 'x' }, teams: { [TEAM]: { key: KEY, wrapped: 'x' } }, ...fields });
    for (const good of [message(), message({ older: [] }), message({ older: [{ n: 1, id: KEY, wrapped: 'x' }] })]) assert.ok(isKeyMessage(good));
    for (const bad of [null, message({ older: 5 }), message({ older: [null] }), message({ wrapped: 5 }), message({ wrapped: { [LEO]: 5 } }), message({ teams: { x: {} } }), message({ teams: undefined }), message({ id: 5 })]) {
        assert.ok(!isKeyMessage(bad), JSON.stringify(bad));
    }
});

test('of two lists, whoever is off in either is off, whoever is new in either is on, and the lower role counts', () => {
    const base = chart({ members: { [ANA]: edit(2), [LEO]: edit(3), [MEI]: view(4) }, links: { [LINK]: { role: 'edit', expires: 5 } } });
    const merged = (mine, theirs, from = base) => mergeStates(from, { ...from, ...mine }, { ...from, ...theirs });
    const { [LEO]: leo, ...withoutLeo } = base.members;
    assert.deepEqual(merged({ members: withoutLeo, gone: [LEO] }, {}), { members: withoutLeo, teams: {}, links: base.links, gone: [LEO], deleted: false });
    assert.deepEqual(merged({}, { members: withoutLeo, gone: [LEO], links: {} }), { members: withoutLeo, teams: {}, links: {}, gone: [LEO], deleted: false });
    assert.deepEqual(merged({ members: { ...base.members, [ZED]: view(10) } }, { members: withoutLeo, gone: [LEO] }).members, { ...withoutLeo, [ZED]: view(10) });
    const roles = (mine, theirs) => Object.values(merged({ members: { ...base.members, [LEO]: mine } }, { members: { ...base.members, [LEO]: theirs } }).members).map(m => m.role)[1];
    assert.deepEqual([roles(view(3), edit(3)), roles(edit(3), view(3)), roles(edit(3), edit(3))], ['view', 'view', 'edit']);
    const raised = merged({ members: { ...base.members, [MEI]: edit(4) } }, {}).members[MEI];
    assert.deepEqual(raised, edit(4));
    assert.equal(merged({ members: { ...base.members, [ZED]: edit(10) } }, { members: { ...base.members, [ZED]: view(11) } }).members[ZED].role, 'view');
    assert.equal(merged({ deleted: true }, {}).deleted, true);
});

test('someone added again after they were off before is on, also when only one list has them', () => {
    const base = chart({ gone: [LEO] });
    const merged = mergeStates(base, { ...base, members: { [LEO]: edit(10) }, gone: [] }, base);
    assert.deepEqual([merged.members, merged.gone], [{ [LEO]: edit(10) }, []]);
    const nothingInCommon = mergeStates(null, chart({ members: { [LEO]: edit(2) } }), chart({ gone: [LEO], members: { [MEI]: view(2) } }));
    assert.deepEqual([nothingInCommon.members, nothingInCommon.gone], [{ [MEI]: view(2) }, [LEO]]);
});

test('writers are kept when everyone who could write still can', () => {
    const before = chart({ members: { [LEO]: edit(2), [MEI]: view(3) }, teams: { [TEAM]: { ...edit(4), gv: 1, hash: HASH } } });
    const now = fields => ({ ...structuredClone(before), ...fields });
    assert.ok(keepsWriters(before, now({ members: { [LEO]: edit(2), [ZED]: edit(5) } })));
    assert.ok(!keepsWriters(before, now({ members: { [LEO]: view(2) } })));
    assert.ok(!keepsWriters(before, now({ members: {} })));
    assert.ok(!keepsWriters(before, now({ teams: {} })));
    assert.ok(!keepsWriters(before, now({ teams: { [TEAM]: { ...edit(4), gv: 2, hash: 'f'.repeat(64) } } })));
});
