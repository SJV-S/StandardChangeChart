import base64
import copy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import uuid

from coincurve import PrivateKey
from flask import Flask
from sqlalchemy.pool import StaticPool

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
from extensions import limiter, socketio  # noqa: E402
from models import Chart, ChartAccess, RequestLog, ServerMeta, db  # noqa: E402
import group_models  # noqa: E402
from group_models import ContactRequest, Group, GroupEntry, JoinRequest  # noqa: E402
from routes import groups, protocol7  # noqa: E402
import telemetry  # noqa: E402

SCHEMA = config.CURRENT_SCHEMA_VERSION


def b64(data):
    return base64.b64encode(data).decode('ascii')


def sha(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def key_id(name):
    return sha(name)[:32]


def group_id(*parts):
    return sha('\n'.join(('scc-group-id', *parts)))[:32]


def sealed_message(text, data):
    return f'scc-group-sealed\n{text}\n{hashlib.sha256(data).hexdigest()}'


def make_app(path=None):
    app = Flask(__name__)
    in_memory = {'poolclass': StaticPool, 'connect_args': {'check_same_thread': False}}
    app.config.update(
        SQLALCHEMY_DATABASE_URI=f'sqlite:///{path}' if path else 'sqlite://', SQLALCHEMY_ENGINE_OPTIONS={} if path else in_memory,
        SQLALCHEMY_TRACK_MODIFICATIONS=False, RATELIMIT_ENABLED=False, TESTING=True,
    )
    db.init_app(app)
    limiter.init_app(app)
    socketio.init_app(app, async_mode='threading')
    app.register_blueprint(groups.groups_bp)
    return app


class Person:
    def __init__(self, client):
        self.client = client
        self.private = PrivateKey()
        self.key = self.private.public_key_xonly.format().hex()

    def sign(self, message):
        return b64(self.private.sign_schnorr(hashlib.sha256(message.encode('utf-8')).digest()))

    def signed(self, context, value):
        text = json.dumps(value)
        return {'text': text, 'sig': self.sign(f'{context}\n{text}')}

    def sealed(self, head, data=b'sealed'):
        text = json.dumps(head)
        return {'text': text, 'data': b64(data), 'sig': self.sign(sealed_message(text, data))}

    def call(self, method, path, body=None):
        payload = json.dumps(body) if body is not None else ''
        now = int(time.time())
        message = f'{method}\n{path}\n{now}\n{sha(payload)}'
        return self.client.open(path, method=method, data=payload, content_type='application/json', headers={
            'X-TC2-Version': '8', 'X-TC2-Key': self.key, 'X-Timestamp': str(now), 'X-Signature': self.sign(message)})

    def push(self, *items):
        response = self.call('POST', '/api/groups/push', {'items': list(items)})
        assert response.status_code == 200, response.get_data(as_text=True)
        return response.json['results']

    def index(self):
        return {entry['group']: entry for entry in self.call('GET', '/api/groups').json['groups']}

    def fetch(self, group_id, **known):
        answers = self.call('POST', '/api/groups/fetch', {'groups': {group_id: known}}).json['groups']
        return answers[0] if answers else None


class Owned:
    """A group as its owner, or a team's admin, keeps it: the newest state and how to change it."""

    def __init__(self, owner, kind='chart', chart=None):
        self.owner = owner
        self.kind = kind
        chart = (chart or str(uuid.uuid4())) if kind == 'chart' else ''
        self.nonce = sha(uuid.uuid4().hex)[:32]
        self.id = group_id(kind, owner.key, *({'chart': [chart], 'contacts': [], 'team': [self.nonce]}[kind]))
        self.state = {
            'group': self.id, 'kind': kind, 'chart': chart,
            'owner': None if kind == 'team' else owner.key, 'members': {}, 'teams': {}, 'gone': [], 'links': {},
            'key': {'n': 1, 'id': key_id(self.id + '1')}, 'gv': 0, 'deleted': False}
        if kind == 'team':
            self.state['members'] = {owner.key: {'role': 'admin', 'since': 1}}
        self.text = None
        self.last = 0

    def next(self, **changes):
        state = {**json.loads(json.dumps(self.state)), 'gv': self.state['gv'] + 1, 'prev': sha(self.text) if self.text else None, **changes}
        state.pop('nonce', None)
        return {**state, 'nonce': self.nonce} if self.kind == 'team' and not self.text else state

    def new_key(self, state):
        n = state['key']['n'] + 1
        state = {**state, 'key': {'n': n, 'id': key_id(f'{self.id}{n}')}}
        state.pop('full', None)
        return state

    def key_message(self, state, wrapped=None, teams=None, **more):
        readers = [*state['members'], *([state['owner']] if state['owner'] else [])]
        return {'group': self.id, 'gv': state['gv'], 'n': state['key']['n'], 'id': state['key']['id'],
                'wrapped': {key: 'wrap' for key in (readers if wrapped is None else wrapped)},
                'teams': teams or {}, **({'older': []} if self.kind == 'team' else {}), **more}

    def full_head(self, state, covers=None, **more):
        return {'type': 'full', 'group': self.id, 'chart': state['chart'], 'key': state['key']['id'], 'schema': SCHEMA,
                'covers': self.last if covers is None else covers, 'teams': {}, **more}

    def item(self, state, keys=None, full=None, signer=None, data=b'sealed', **more):
        """A chart's state names the full state that comes with it, unless it goes on with the one its key began with."""
        signer = signer or self.owner
        sealed = signer.sealed(full, data) if full else None
        if sealed and self.kind == 'chart' and 'full' not in state:
            state['full'] = sha(sealed_message(sealed['text'], data))
        item = {'type': 'owner', 'state': signer.signed('scc-group-state', state), **more}
        if keys:
            item['keys'] = signer.signed('scc-group-keys', keys)
        if sealed:
            item['full'] = sealed
        return item

    def push(self, state, keys=None, full=None, signer=None, **more):
        item = self.item(state, keys, full, signer, **more)
        result = (signer or self.owner).push(item)[0]
        if result['status'] == 'ok':
            self.state, self.text, self.last = state, item['state']['text'], result['id']
        return result

    def create(self, **changes):
        state = self.next(**changes)
        return self.push(state, self.key_message(state), self.full_head(state))

    def add(self, person, role='edit', full=True, signer=None):
        state = self.next()
        state['members'][person.key] = {'role': role, 'since': state['gv']}
        state['gone'] = [key for key in state['gone'] if key != person.key]
        return self.push(state, self.key_message(state, wrapped=[person.key]), self.full_head(state) if full else None, signer)

    def remove(self, person, signer=None, full=False):
        state = self.new_key(self.next())
        del state['members'][person.key]
        state['gone'] = [*state['gone'], person.key]
        return self.push(state, self.key_message(state), self.full_head(state) if full else None, signer=signer)

    def list_team(self, team, role='edit', **changes):
        state = self.next(**changes)
        state['teams'][team.id] = {'role': role, 'since': state['gv'], 'gv': team.state['gv'], 'hash': sha(team.text)}
        wraps = {team.id: {'key': team.state['key']['id'], 'wrapped': 'wrap'}}
        return self.push(state, self.key_message(state, wrapped=[], teams=wraps), self.full_head(state))

    def pieces(self, author, data=b'pieces', urgent=None, **head):
        entry = author.sealed({'type': 'pieces', 'group': self.id, 'chart': self.state['chart'], 'key': self.state['key']['id'],
                               'schema': SCHEMA, **head}, data)
        result = author.push({'type': 'pieces', 'entry': entry, **({} if urgent is None else {'urgent': urgent})})[0]
        self.last = max(self.last, result.get('id', 0))
        return result

    def accept(self, person, since=None, at=1):
        terms = {'since': since or self.state['members'][person.key]['since'], 'at': at}
        about = ({'gv': self.state['gv'], 'hash': sha(self.text)} if self.kind == 'team'
                 else {'chart': self.state['chart'], 'owner': self.state['owner'], 'name': 'sealed name'})
        return person.push({'type': 'accept', 'accept': person.signed('scc-group-accept', {
            'group': self.id, 'npub': person.key, **terms, **about})})[0]

    def leave(self, person, gv=None):
        return person.push({'type': 'leave', 'leave': person.signed('scc-group-leave', {
            'group': self.id, 'npub': person.key, 'gv': gv or self.state['gv']})})[0]

    def promote(self, person, role='admin', signer=None):
        state = self.next()
        state['members'][person.key]['role'] = role
        return self.push(state, signer=signer)


class GroupTestCase(unittest.TestCase):
    def setUp(self):
        self.app = make_app()
        self.context = self.app.app_context()
        self.context.push()
        db.create_all()
        self.client = self.app.test_client()
        self.ana, self.leo, self.mei = (Person(self.client) for _ in range(3))
        self.announced = []
        emit = patch.object(socketio, 'emit', lambda event, data, room: self.announced.append((event, data, room)))
        emit.start()
        self.addCleanup(emit.stop)

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.context.pop()

    def chart(self, *editors, owner=None):
        chart = Owned(owner or self.ana)
        self.assertEqual(chart.create()['status'], 'ok')
        for person in editors:
            self.assertEqual(chart.add(person)['status'], 'ok')
        return chart

    def team(self, *members, creator=None):
        team = Owned(creator or self.ana, 'team')
        self.assertEqual(team.create()['status'], 'ok')
        self.assertEqual(team.accept(team.owner)['status'], 'ok')
        for person in members:
            self.assertEqual(team.add(person, 'member', full=False)['status'], 'ok')
            self.assertEqual(team.accept(person)['status'], 'ok')
        return team

    def status(self, result, expected):
        self.assertEqual(result['status'], expected, result)


class ChartGroups(GroupTestCase):
    def test_a_private_chart_is_a_group_only_its_owner_sees(self):
        chart = self.chart()
        self.assertEqual(self.ana.index()[chart.id], {'group': chart.id, 'gv': 1, 'last': 1, 'answers': 0})
        self.assertEqual(self.leo.index(), {})
        self.assertIsNone(self.leo.fetch(chart.id))
        self.status(chart.pieces(self.ana), 'ok')
        self.status(chart.pieces(self.leo), 'forbidden')
        answer = self.ana.fetch(chart.id)
        self.assertTrue(answer['start'])
        self.assertEqual([(e['id'], e['kind']) for e in answer['entries']], [(1, 'owner'), (2, 'pieces')])
        self.assertEqual(set(answer['entries'][0]), {'id', 'at', 'kind', 'by', 'state', 'keys', 'full'})
        self.assertEqual([e['id'] for e in self.ana.fetch(chart.id, last=1)['entries']], [2])

    def test_entries_get_consecutive_ids_and_everyone_hears_about_them(self):
        chart = self.chart(self.leo)
        self.announced.clear()
        for expected in (3, 4, 5):
            self.assertEqual(chart.pieces(self.leo)['id'], expected)
        rooms = {room for _, _, room in self.announced}
        self.assertEqual(rooms, {f'identity:{sha(person.key)}' for person in (self.ana, self.leo)})
        self.assertEqual(self.announced[-1][1]['groups'], [{'group': chart.id, 'gv': 2, 'last': 5, 'answers': 0}])

    def test_only_an_urgent_entry_is_announced_as_urgent(self):
        chart = self.chart(self.leo)
        self.announced.clear()
        self.status(chart.pieces(self.leo), 'ok')
        self.assertNotIn('urgent', self.announced[-1][1]['groups'][0])
        self.status(chart.pieces(self.leo, urgent='yes'), 'invalid')
        self.status(chart.pieces(self.leo, urgent=True), 'ok')
        urgent = {room: 'urgent' in body['groups'][0] for _, body, room in self.announced[-2:]}
        self.assertEqual(urgent, {f'identity:{sha(self.ana.key)}': True, f'identity:{sha(self.leo.key)}': False})
        self.assertNotIn('urgent', self.ana.index()[chart.id])

    def rooms(self):
        return {room for _, _, room in self.announced}

    def test_whoever_a_push_adds_or_removes_hears_about_it(self):
        rooms = {person: f'identity:{sha(person.key)}' for person in (self.ana, self.leo, self.mei)}
        chart = self.chart(self.leo)
        out = chart.new_key(chart.next())
        out['members'], out['gone'] = {self.mei.key: {'role': 'edit', 'since': out['gv']}}, [self.leo.key]
        removal = chart.item(out, chart.key_message(out), chart.full_head(out))
        chart.state, chart.text, chart.last = out, removal['state']['text'], chart.last + 1
        after = chart.new_key(chart.next())
        after['members'], after['gone'] = {}, [self.leo.key, self.mei.key]
        self.announced.clear()
        results = self.ana.push(removal, chart.item(after, chart.key_message(after), chart.full_head(after)))
        self.assertEqual([r['status'] for r in results], ['ok', 'ok'], results)
        self.assertEqual(self.rooms(), set(rooms.values()))

        chart = self.chart(self.leo)
        entry = self.leo.sealed({'type': 'pieces', 'group': chart.id, 'chart': chart.state['chart'], 'key': chart.state['key']['id'], 'schema': SCHEMA})
        leave = self.leo.signed('scc-group-leave', {'group': chart.id, 'npub': self.leo.key, 'gv': chart.state['gv']})
        self.announced.clear()
        self.assertEqual([r['status'] for r in self.leo.push({'type': 'pieces', 'entry': entry}, {'type': 'leave', 'leave': leave})], ['ok', 'ok'])
        self.assertEqual(self.rooms(), {rooms[self.ana], rooms[self.leo]})

    def test_a_long_push_works_out_the_readers_once(self):
        teams = [self.team(self.leo), self.team(self.mei), self.team(self.leo)]
        chart = self.chart()
        for team in teams:
            self.status(chart.list_team(team), 'ok')
        state = teams[2].next(deleted=True)
        self.status(teams[2].push(state), 'ok')
        entry = {'type': 'pieces', 'group': chart.id, 'chart': chart.state['chart'], 'key': chart.state['key']['id'], 'schema': SCHEMA}
        self.announced.clear()
        with patch.object(groups, 'readers_of', wraps=groups.readers_of) as readers_of:
            results = self.ana.push(*({'type': 'pieces', 'entry': self.ana.sealed(entry)} for _ in range(20)))
        self.assertEqual({r['status'] for r in results}, {'ok'})
        self.assertEqual(readers_of.call_count, 1)
        self.assertEqual(self.rooms(), {f'identity:{sha(person.key)}' for person in (self.ana, self.leo, self.mei)})
        self.status(teams[1].leave(self.mei), 'ok')
        self.announced.clear()
        self.status(chart.pieces(self.ana), 'ok')
        self.assertEqual(self.rooms(), {f'identity:{sha(person.key)}' for person in (self.ana, self.leo)})

    def test_requests_can_not_stay_out_of_the_log_the_limits_count(self):
        self.app.after_request(telemetry.log_request)
        for extra in ({}, {'chart_uuid': {}}, {'chart_uuid': 'x'}, {'comment': '\ud800'}, {'comment': {'a': 1}}):
            with self.subTest(extra=extra):
                before = RequestLog.query.count()
                self.ana.call('POST', '/api/groups/push', {'items': [{}], **extra})
                self.assertEqual(RequestLog.query.count(), before + 1)
        self.assertEqual({row.chart_uuid for row in RequestLog.query}, {None})

    def test_only_the_owner_changes_the_state_and_only_from_the_newest_one(self):
        chart = self.chart(self.leo)
        self.status(chart.push(chart.next(), signer=self.leo), 'forbidden')
        taken = chart.next(owner=self.leo.key)
        self.status(chart.push({**taken, 'members': {}}, signer=self.leo), 'forbidden')
        self.status(chart.push(chart.next(prev=sha('x'))), 'stale')
        self.status(chart.push(chart.next(prev=None)), 'stale')
        self.status(chart.push(chart.next(gv=2)), 'invalid')
        self.status(chart.push(chart.next(chart=str(uuid.uuid4()))), 'invalid')
        without = chart.next()
        del without['prev']
        self.status(chart.push(without), 'invalid')
        self.status(chart.push(chart.next(gv=9, also=[sha('lost')])), 'ok')
        self.status(chart.push(chart.next(gv=10)), 'ok')

    def test_a_group_has_the_id_its_owner_gives_it(self):
        for group in (Owned(self.ana), Owned(self.ana, 'contacts'), Owned(self.ana, 'team')):
            for other in (Owned(self.leo, group.kind), Owned(self.ana, 'chart' if group.kind != 'chart' else 'team')):
                taken = {**group.next(), 'group': other.id}
                self.status(self.ana.push({'type': 'owner', 'state': self.ana.signed('scc-group-state', taken)})[0], 'invalid')
            self.status(group.create(), 'ok')
        team = Owned(self.ana, 'team')
        state = team.next()
        del state['nonce']
        self.status(team.push(state, team.key_message(state), team.full_head(state)), 'invalid')

    def test_everyone_starts_afresh_from_a_full_state_that_covers_everything(self):
        chart = self.chart(self.leo)
        state = chart.new_key(chart.next(members={}, gone=[self.leo.key]))
        self.status(chart.push({**state, 'full': sha('x')}, chart.key_message(state)), 'invalid')
        self.status(chart.push({**state, 'full': sha('x')}, chart.key_message(state), chart.full_head(state)), 'invalid')
        self.status(chart.pieces(self.leo), 'ok')
        self.status(chart.push(copy.deepcopy(state), chart.key_message(state), chart.full_head(state, covers=2)), 'stale')
        self.status(chart.push(state, chart.key_message(state), chart.full_head(state)), 'ok')
        self.status(chart.push(chart.next(full=sha('other'))), 'invalid')
        dropped = chart.next()
        del dropped['full']
        self.status(chart.push(dropped), 'invalid')
        self.status(chart.pieces(self.ana), 'ok')
        state = chart.next()
        self.status(chart.push(state, full=chart.full_head(state, covers=2)), 'ok')

    def test_a_signature_for_another_purpose_or_text_is_refused(self):
        chart = self.chart()
        state = chart.next()
        item = chart.item(state)
        item['state']['sig'] = self.ana.sign(item['state']['text'])
        self.status(self.ana.push(item)[0], 'invalid')
        item = chart.item(state)
        item['state']['text'] += ' '
        self.status(self.ana.push(item)[0], 'invalid')
        entry = self.ana.sealed({'type': 'pieces', 'group': chart.id, 'chart': state['chart'], 'key': state['key']['id'], 'schema': SCHEMA})
        self.status(self.ana.push({'type': 'pieces', 'entry': {**entry, 'data': b64(b'other')}})[0], 'invalid')

    def test_roles_decide_who_writes(self):
        chart = self.chart(self.leo)
        self.status(chart.add(self.mei, 'view'), 'ok')
        self.status(chart.pieces(self.leo), 'ok')
        self.status(chart.pieces(self.mei), 'forbidden')
        self.assertTrue(self.mei.fetch(chart.id)['entries'])
        self.status(chart.promote(self.leo, 'view'), 'ok')
        self.status(chart.pieces(self.leo), 'forbidden')

    def test_removing_someone_needs_a_new_key_and_locks_them_out(self):
        chart = self.chart(self.leo, self.mei)
        old_key = chart.state['key']['id']
        kept = chart.next()
        del kept['members'][self.leo.key]
        self.status(chart.push(kept), 'invalid')
        missing = chart.new_key(kept)
        self.status(chart.push(missing, chart.key_message(missing, wrapped=[self.ana.key])), 'invalid')
        self.status(chart.push(missing, chart.key_message(missing, wrapped=[self.ana.key, self.mei.key, self.leo.key])), 'invalid')
        self.status(chart.remove(self.leo), 'ok')
        removed_at = chart.last
        self.status(chart.pieces(self.leo), 'forbidden')
        self.status(chart.pieces(self.mei, key=old_key), 'key')
        self.status(chart.pieces(self.mei), 'ok')
        self.status(chart.push(chart.next()), 'ok')
        self.assertEqual(self.leo.index(), {})
        ended = self.leo.fetch(chart.id)['ended']
        self.assertEqual([entry['id'] for entry in ended], [removed_at])
        self.assertIn(self.leo.key, json.loads(ended[0]['state']['text'])['gone'])
        self.assertNotIn('keys', ended[0])

    def test_someone_added_gets_the_key_and_can_read_a_full_state(self):
        chart = self.chart(self.leo)
        state = chart.next()
        state['members'][self.mei.key] = {'role': 'edit', 'since': state['gv']}
        self.status(chart.push(state, chart.key_message(state, wrapped=[])), 'invalid')
        self.status(chart.push(state), 'invalid')
        self.status(chart.add(self.mei, full=False), 'ok')
        self.status(chart.remove(self.mei), 'ok')
        self.status(chart.add(self.mei, full=False), 'invalid')
        self.status(chart.add(self.mei), 'ok')
        self.assertNotIn(self.mei.key, chart.state['gone'])
        self.assertIn(chart.id, self.mei.index())

    def test_a_leave_stops_the_server_serving_and_cannot_be_replayed(self):
        chart = self.chart(self.leo)
        self.status(chart.leave(self.leo, gv=1), 'invalid')
        self.status(chart.leave(self.leo, gv=9), 'invalid')
        old = {'type': 'leave', 'leave': self.leo.signed('scc-group-leave', {'group': chart.id, 'npub': self.leo.key, 'gv': 2})}
        self.status(self.leo.push(old)[0], 'ok')
        self.assertEqual(self.leo.index(), {})
        self.assertEqual(self.leo.fetch(chart.id)['left']['kind'], 'leave')
        self.status(chart.pieces(self.leo), 'forbidden')
        chart.last += 1
        self.status(chart.remove(self.leo), 'ok')
        self.status(chart.add(self.leo), 'ok')
        self.status(self.leo.push(old)[0], 'invalid')
        self.assertIn(chart.id, self.leo.index())
        self.status(chart.leave(self.ana), 'forbidden')

    def test_accepts_count_for_the_current_invite_only(self):
        chart = self.chart(self.leo)
        self.status(chart.accept(self.leo), 'ok')
        self.status(chart.accept(self.leo, since=1), 'stale')
        self.status(chart.accept(self.leo, at=None), 'invalid')
        self.status(self.mei.push({'type': 'accept', 'accept': self.mei.signed('scc-group-accept', {
            'group': chart.id, 'npub': self.mei.key, 'chart': chart.state['chart'], 'owner': self.ana.key, 'since': 2, 'name': '', 'at': 1})})[0], 'forbidden')
        answers = self.ana.index()[chart.id]['answers']
        self.status(chart.accept(self.leo), 'ok')
        self.assertEqual(self.ana.index()[chart.id]['answers'], answers)
        mine = self.ana.fetch(chart.id, last=chart.last, answers=0)
        self.assertEqual([row['npub'] for row in mine['accepts']], [self.leo.key])
        self.assertNotIn('accepts', self.ana.fetch(chart.id, last=chart.last, answers=answers))
        theirs = self.leo.fetch(chart.id, last=chart.last, answers=0)
        self.assertIn('accept', theirs)
        self.assertNotIn('accepts', theirs)

    def test_a_state_can_name_the_schema_that_reading_it_takes(self):
        chart = self.chart(self.leo)
        refused = chart.push(chart.next(schema=SCHEMA + 1))
        self.assertEqual((refused['status'], refused['schema']), ('schema', SCHEMA))
        self.status(chart.push(chart.next(schema=True)), 'invalid')
        for schema in (SCHEMA - 1, SCHEMA):
            self.status(chart.push(chart.next(schema=schema)), 'ok')

    def test_schema_size_and_key_of_entries(self):
        chart = self.chart()
        result = chart.pieces(self.ana, schema=SCHEMA - 1)
        self.assertEqual((result['status'], result['schema']), ('schema', SCHEMA))
        with patch.object(config, 'MAX_CHART_SIZE_BYTES', 5):
            self.status(chart.pieces(self.ana, data=b'123456'), 'too_large')
        self.status(chart.pieces(self.ana, key=key_id('other')), 'key')
        self.status(chart.pieces(self.ana, chart=str(uuid.uuid4())), 'invalid')
        self.status(chart.pieces(self.ana, type='full'), 'invalid')

    def test_deleting_drops_the_content_and_tells_every_member(self):
        chart = self.chart(self.leo)
        chart.pieces(self.leo)
        self.status(chart.push(chart.next(deleted=True)), 'ok')
        self.assertEqual(GroupEntry.query.filter(GroupEntry.data.isnot(None) | GroupEntry.keys.isnot(None)).count(), 0)
        self.assertEqual((self.ana.index(), self.leo.index()), ({}, {}))
        for person in (self.ana, self.leo):
            self.assertTrue(json.loads(person.fetch(chart.id)['ended'][-1]['state']['text'])['deleted'])
        self.assertIsNone(self.mei.fetch(chart.id))
        self.status(chart.push(chart.next(deleted=False)), 'deleted')
        self.status(chart.pieces(self.leo), 'deleted')

    def test_a_full_account_can_still_remove_delete_and_compact(self):
        chart = self.chart(self.leo)
        self.status(chart.pieces(self.ana, data=b'x' * 40000), 'ok')
        with patch.object(config, 'PER_KEY_STORAGE_LIMIT_BYTES', 42000), patch.object(config, 'PER_KEY_STORAGE_RESERVE_BYTES', 50000):
            self.status(chart.pieces(self.ana, data=b'x' * 10000), 'quota')
            self.status(Owned(self.ana).create(), 'quota')
            self.status(chart.pieces(self.leo, data=b'x' * 10000), 'ok')
            self.status(chart.remove(self.leo, full=True), 'ok')
            state = chart.next()
            self.status(chart.push(state, full=chart.full_head(state), data=b'x' * 30000), 'ok')
            state = chart.next()
            self.status(chart.push(state, full=chart.full_head(state), data=b'x' * 30000), 'quota')
            self.status(chart.pieces(self.ana, data=b'x' * 10000), 'quota')
            self.status(self.ana.push({'type': 'compact', 'group': chart.id, 'covers': chart.last - 1})[0], 'ok')
            self.status(chart.pieces(self.ana, data=b'x' * 5000), 'ok')
            self.status(chart.push(chart.next(deleted=True)), 'ok')

    def test_states_and_keys_count_too_and_have_their_limits(self):
        chart = self.chart()
        people = {sha(str(i)): {'role': 'view', 'since': 2} for i in range(config.MAX_CHART_MEMBERS + 1)}
        crowded = chart.next(members=people)
        self.status(chart.push(crowded, chart.key_message(crowded)), 'too_many')
        long = chart.next(note='x' * 300_000)
        self.status(chart.push(long), 'too_large')
        with patch.object(config, 'PER_KEY_STORAGE_LIMIT_BYTES', 10000), patch.object(config, 'PER_KEY_STORAGE_RESERVE_BYTES', 10000):
            results = [chart.push(chart.next(note='x' * 3000))['status'] for _ in range(8)]
            self.assertEqual((results[0], results[-1]), ('ok', 'quota'))
            self.status(chart.push(chart.next(deleted=True)), 'ok')
        with patch.object(config, 'MAX_OWNER_ENTRIES_PER_DAY', 3):
            other = self.chart()
            self.assertEqual([other.push(other.next())['status'] for _ in range(3)], ['ok', 'ok', 'too_often'])
            self.status(other.push(other.next(deleted=True)), 'ok')
        with patch.object(config, 'MAX_TEAMS_PER_KEY', 1):
            self.status(Owned(self.leo, 'team').create(), 'ok')
            self.status(Owned(self.leo, 'team').create(), 'quota')

    def test_ids_with_anything_after_them_are_no_ids(self):
        chart = self.chart()
        state = chart.next()
        state['members'][self.leo.key + '\n'] = {'role': 'edit', 'since': state['gv']}
        self.status(chart.push(state, chart.key_message(state, wrapped=[self.leo.key + '\n'])), 'invalid')
        state = chart.next()
        state['members'][self.leo.key] = {'role': 'edit', 'since': state['gv']}
        self.status(chart.push(state, chart.key_message(state, wrapped=[self.leo.key], older=[])), 'invalid')

    def test_someone_removed_learns_nothing_about_what_goes_on(self):
        chart = self.chart(self.leo)
        self.status(chart.remove(self.leo), 'ok')
        before = self.leo.fetch(chart.id)
        self.status(chart.pieces(self.ana), 'ok')
        self.assertEqual(self.leo.fetch(chart.id), before)
        self.assertEqual(set(before), {'group', 'ended'})

    def test_the_owner_of_the_protocol_7_chart_takes_it_over_at_its_newest_revision(self):
        chart = Owned(self.ana)
        self.assertEqual(self.ana.index(), {})
        db.session.add(Chart(chart_uuid=chart.state['chart'], data=b'old', last_modified=1, created_by=sha(self.ana.key), rev=4, hv=1,
                             mode='edit', owner_key=self.ana.key, legacy_content=False))
        db.session.add(ChartAccess(chart_uuid=chart.state['chart'], user_id=sha(self.ana.key), wrapped_key=b''))
        db.session.commit()
        state = chart.next()
        parts = (chart.key_message(state), chart.full_head(state))
        self.assertEqual(chart.push(state, *parts), {'status': 'protocol7', 'rev': 4})
        self.status(chart.push(state, *parts, protocol7_rev=3), 'protocol7')
        thief = Owned(self.leo, chart=chart.state['chart'])
        stolen = thief.next()
        self.status(thief.push(stolen, thief.key_message(stolen), thief.full_head(stolen), protocol7_rev=4), 'forbidden')
        self.status(chart.push(state, *parts, protocol7_rev=4), 'ok')
        self.assertEqual(db.session.get(Chart, chart.state['chart']).data, b'old')
        self.status(chart.push(chart.next(deleted=True)), 'ok')
        self.assertEqual(db.session.get(Chart, chart.state['chart']).data, b'')

    def test_old_content_goes_a_year_after_its_chart_was_deleted_or_moved(self):
        now, year = int(time.time()), config.PROTOCOL_7_RETENTION_SECONDS
        moved, fresh = self.chart(), self.chart()
        Group.query.filter_by(group_id=moved.id).update({'created_at': now - year - 5})
        rows = {moved.state['chart']: None, fresh.state['chart']: None, 'deleted': now - year - 5, 'just deleted': now, 'kept': None}
        for chart_uuid, deleted_at in rows.items():
            db.session.add(Chart(chart_uuid=chart_uuid, data=b'old', last_modified=1, created_by=sha(self.ana.key), deleted_at=deleted_at))
        db.session.commit()
        with patch.object(protocol7, '_last_purge', 0):
            protocol7.purge_expired()
        emptied = {row.chart_uuid for row in Chart.query.filter(Chart.data == b'')}
        self.assertEqual(emptied, {moved.state['chart'], 'deleted'})


class StartingOver(GroupTestCase):
    def test_compaction_keeps_what_a_new_device_needs(self):
        chart = self.chart(self.leo)
        for _ in range(3):
            chart.pieces(self.leo)
        self.status(chart.remove(self.leo), 'ok')
        chart.pieces(self.ana)
        state = chart.next()
        self.status(chart.push(state, full=chart.full_head(state)), 'ok')
        covers = chart.last - 1
        self.status(self.leo.push({'type': 'compact', 'group': chart.id, 'covers': covers})[0], 'forbidden')
        self.status(self.ana.push({'type': 'compact', 'group': chart.id, 'covers': covers - 1})[0], 'stale')
        self.status(self.ana.push({'type': 'compact', 'group': chart.id, 'covers': covers})[0], 'ok')
        chart.pieces(self.ana)
        answer = self.ana.fetch(chart.id, last=2)
        self.assertTrue(answer['start'])
        entries = answer['entries']
        self.assertEqual([e['id'] for e in entries if e['kind'] == 'pieces'], [chart.last])
        self.assertEqual([e['id'] for e in entries if 'full' in e], [covers + 1])
        self.assertEqual([json.loads(e['keys']['text'])['n'] for e in entries if 'keys' in e], [2])
        self.assertEqual([json.loads(e['state']['text'])['gv'] for e in entries if e['kind'] == 'owner'], [1, 2, 3, 4])
        self.assertFalse(self.ana.fetch(chart.id, last=covers)['start'])

    def test_a_position_the_server_lost_starts_over(self):
        chart = self.chart()
        self.assertTrue(self.ana.fetch(chart.id, last=50)['start'])
        before = self.ana.call('GET', '/api/groups').json['epoch']
        self.assertEqual(self.ana.call('GET', '/api/groups').json['epoch'], before)
        db.session.get(ServerMeta, group_models.EPOCH_KEY).value = 'restored'
        db.session.commit()
        self.assertEqual(self.ana.call('GET', '/api/groups').json['epoch'], 'restored')

    def test_a_large_answer_is_cut_and_continued(self):
        chart = self.chart()
        for _ in range(5):
            chart.pieces(self.ana, data=b'x' * 100)
        other = self.chart()
        with patch.object(groups, 'MAX_ANSWER_BYTES', 250):
            answer = self.ana.call('POST', '/api/groups/fetch', {'groups': {chart.id: {}, other.id: {}}}).json
            self.assertEqual(answer['postponed'], [other.id])
            seen = [e['id'] for e in answer['groups'][0]['entries']]
            self.assertTrue(answer['groups'][0]['more'])
            while True:
                part = self.ana.fetch(chart.id, last=seen[-1], starting=True)
                self.assertTrue(part['start'])
                seen += [e['id'] for e in part['entries']]
                if not part.get('more'):
                    break
        self.assertEqual(seen, [1, 2, 3, 4, 5, 6])

    def test_the_rest_of_an_answer_comes_also_when_it_starts_before_what_was_compacted(self):
        chart = self.chart()
        for _ in range(6):
            self.status(chart.push(chart.next(note='x' * 500)), 'ok')
        state = chart.next()
        self.status(chart.push(state, full=chart.full_head(state)), 'ok')
        self.status(self.ana.push({'type': 'compact', 'group': chart.id, 'covers': chart.last - 1})[0], 'ok')
        seen, asked = [], {}
        with patch.object(groups, 'MAX_ANSWER_BYTES', 2000):
            for _ in range(10):
                part = self.ana.fetch(chart.id, **asked)
                seen += part['entries']
                if not part.get('more'):
                    break
                asked = {'last': seen[-1]['id'], 'starting': True}
        self.assertEqual([e['id'] for e in seen], list(range(1, 9)))
        self.assertEqual([e['id'] for e in seen if 'full' in e], [8])


class Links(GroupTestCase):
    def ask(self, person, group, link, proof='0' * 64):
        request = person.signed('scc-group-join', {'group': group.id, 'link': link, 'npub': person.key, 'name': 'sealed'})
        return person.call('POST', f'/api/groups/{group.id}/join', {'request': request, 'proof': proof}).json

    def linked(self, group, link='a' * 16, expires=None, role='edit'):
        links = {link: {'role': role, 'expires': expires or int(time.time()) + 1000}}
        self.status(group.push(group.next(links=links)), 'ok')
        return link

    def test_asking_through_a_live_link_reaches_the_owner_until_answered(self):
        chart = self.chart()
        link = self.linked(chart)
        self.announced.clear()
        self.status(self.ask(self.leo, chart, link), 'ok')
        self.assertEqual({room for _, _, room in self.announced}, {f'identity:{sha(self.ana.key)}'})
        self.status(self.ask(self.leo, chart, link), 'ok')
        self.assertEqual([r['npub'] for r in self.ana.fetch(chart.id, last=2, answers=0)['requests']], [self.leo.key])
        self.assertEqual(self.leo.fetch(chart.id), {'group': chart.id, 'waiting': True})
        self.status(self.mei.push({'type': 'refuse', 'group': chart.id, 'npub': self.leo.key})[0], 'forbidden')
        self.status(self.ana.push({'type': 'refuse', 'group': chart.id, 'npub': self.leo.key})[0], 'ok')
        self.assertIsNone(self.leo.fetch(chart.id))
        self.status(self.ask(self.leo, chart, link), 'ok')
        self.status(chart.add(self.leo), 'ok')
        self.assertEqual(JoinRequest.query.count(), 0)
        self.status(self.ask(self.leo, chart, link), 'member')

    def test_links_that_are_gone_expired_or_full(self):
        chart = self.chart()
        self.status(self.ask(self.leo, chart, 'b' * 16), 'link')
        self.status(self.ask(self.leo, chart, self.linked(chart, expires=5)), 'link')
        link = self.linked(chart)
        with patch.object(config, 'MAX_JOIN_REQUESTS_PER_LINK', 1):
            self.status(self.ask(self.leo, chart, link), 'ok')
            self.status(self.ask(self.mei, chart, link), 'too_many')
            self.status(self.ask(self.leo, chart, link), 'ok')
        self.status(chart.push(chart.next(links={})), 'ok')
        self.assertEqual(JoinRequest.query.count(), 0)
        self.assertIsNone(self.leo.fetch(chart.id))
        request = self.leo.signed('scc-group-join', {'group': chart.id, 'link': link, 'npub': self.mei.key, 'name': 'x'})
        self.status(self.leo.call('POST', f'/api/groups/{chart.id}/join', {'request': request, 'proof': '0' * 64}).json, 'invalid')


class Contacts(GroupTestCase):
    def test_a_contacts_group_has_only_its_owner(self):
        contacts = Owned(self.ana, 'contacts')
        self.status(contacts.create(), 'ok')
        self.status(contacts.pieces(self.ana), 'ok')
        self.status(contacts.pieces(self.leo), 'forbidden')
        with_member = contacts.next()
        with_member['members'] = {self.leo.key: {'role': 'view', 'since': 2}}
        self.status(contacts.push(with_member, contacts.key_message(with_member)), 'invalid')
        self.status(contacts.push(contacts.next(links={'a' * 16: {'role': 'view', 'expires': 9}})), 'invalid')
        self.assertEqual(list(self.ana.index()), [contacts.id])


class ContactRequests(GroupTestCase):
    def ask(self, sender, recipient, **fields):
        return {'type': 'contact_request', 'request': sender.signed('scc-contact-request', {'npub': sender.key, 'to': recipient.key, 'name': 'x', 'at': 1, **fields})}

    def answer(self, sender, **fields):
        return {'type': 'contact_answer', 'npub': sender.key, **fields}

    def waiting(self, person):
        return [ask['npub'] for ask in person.call('GET', '/api/groups').json['contact_requests']]

    def test_a_request_reaches_only_its_recipient_and_goes_with_the_answer(self):
        ask = self.ask(self.ana, self.leo)
        self.announced.clear()
        self.status(self.ana.push(ask)[0], 'ok')
        self.assertEqual([(event, room) for event, _, room in self.announced], [('contact_requests_updated', f'identity:{sha(self.leo.key)}')])
        self.assertEqual((self.waiting(self.leo), self.waiting(self.ana), self.waiting(self.mei)), ([self.ana.key], [], []))
        [listed] = self.leo.call('GET', '/api/groups').json['contact_requests']
        self.assertEqual(listed, {'npub': self.ana.key, **ask['request']})
        self.announced.clear()
        self.status(self.ana.push(ask)[0], 'ok')
        self.assertEqual((self.announced, self.waiting(self.leo)), ([], [self.ana.key]))
        self.status(self.mei.push(self.answer(self.ana))[0], 'ok')
        self.assertEqual(self.waiting(self.leo), [self.ana.key])
        self.status(self.leo.push(self.answer(self.ana))[0], 'ok')
        self.assertEqual((self.waiting(self.leo), ContactRequest.query.count()), ([], 0))
        self.status(self.ana.push(ask)[0], 'ok')
        self.assertEqual(self.waiting(self.leo), [self.ana.key])

    def test_a_decline_holds_until_the_one_who_declined_adds_them(self):
        self.ana.push(self.ask(self.ana, self.leo))
        self.leo.push(self.answer(self.ana, declined=True))
        row = ContactRequest.query.one()
        self.assertEqual((row.text, row.sig, self.waiting(self.leo)), (None, None, []))
        self.announced.clear()
        self.status(self.ana.push(self.ask(self.ana, self.leo))[0], 'ok')
        self.assertEqual((self.announced, self.waiting(self.leo)), ([], []))
        self.status(self.leo.push(self.ask(self.leo, self.ana))[0], 'ok')
        self.assertEqual(self.waiting(self.ana), [self.leo.key])
        self.status(self.ana.push(self.ask(self.ana, self.leo))[0], 'ok')
        self.assertEqual((self.waiting(self.leo), self.waiting(self.ana)), ([self.ana.key], []))

    def test_requests_that_nobody_signed_or_could_mean_are_refused(self):
        forged = {'type': 'contact_request', 'request': self.mei.signed('scc-contact-request', {'npub': self.ana.key, 'to': self.leo.key, 'name': 'x', 'at': 1})}
        elsewhere = {'type': 'contact_request', 'request': self.ana.signed('scc-group-join', {'npub': self.ana.key, 'to': self.leo.key, 'name': 'x', 'at': 1})}
        bad = [forged, elsewhere, self.ask(self.ana, self.ana), self.ask(self.ana, self.leo, to='x'), self.ask(self.ana, self.leo, npub=self.mei.key),
               self.ask(self.ana, self.leo, at='1'), self.ask(self.ana, self.leo, name=3), self.ask(self.ana, self.leo, name='x' * 513),
               {'type': 'contact_request'}, {'type': 'contact_answer'}, {'type': 'contact_answer', 'npub': self.leo.key, 'declined': 'yes'}]
        self.assertEqual({result['status'] for result in self.ana.push(*bad)}, {'invalid'})
        self.assertEqual(ContactRequest.query.count(), 0)

    def test_one_account_can_have_only_so_many_waiting(self):
        with patch.object(config, 'MAX_CONTACT_REQUESTS', 1):
            self.status(self.ana.push(self.ask(self.ana, self.leo))[0], 'ok')
            self.status(self.ana.push(self.ask(self.ana, self.mei))[0], 'too_many')
            self.status(self.ana.push(self.ask(self.ana, self.leo))[0], 'ok')
            ContactRequest.query.update({'created_at': 1})
            db.session.commit()
            self.status(self.ana.push(self.ask(self.ana, self.mei))[0], 'ok')
            self.assertEqual(self.waiting(self.leo), [self.ana.key])


class Teams(GroupTestCase):
    def test_admins_change_the_team_one_state_after_another(self):
        team = self.team(self.leo)
        self.status(team.add(self.mei, 'member', full=False, signer=self.leo), 'forbidden')
        self.status(team.push({**team.next(), 'prev': sha('x')}), 'stale')
        self.status(team.push(team.next(gv=9)), 'invalid')
        state = team.next()
        state['members'][self.mei.key] = {'role': 'admin', 'since': state['gv']}
        self.status(team.push(state, team.key_message(state, wrapped=[self.mei.key])), 'not_accepted')
        self.status(team.promote(self.leo), 'ok')
        self.status(team.add(self.mei, 'member', full=False, signer=self.leo), 'ok')
        self.status(team.promote(self.mei), 'not_accepted')
        self.status(team.accept(self.mei), 'ok')
        self.status(team.promote(self.mei), 'ok')

    def test_states_that_no_client_could_read_are_refused(self):
        team = self.team(self.leo)
        ownerless = {key: value for key, value in team.next().items() if key != 'owner'}
        for state in (ownerless, team.next(links={'a' * 16: {'role': 'member', 'expires': True}}), team.next(later=float('nan')),
                      team.next(also=[sha('x')]), team.next(full=sha('x')), team.next(kind=['team'])):
            with self.subTest(state=state):
                self.status(team.push(state), 'invalid')
        stray = team.item(team.next())
        stray['state']['sig'] = f"!{stray['state']['sig']}"
        self.status(self.ana.push(stray)[0], 'invalid')
        self.status(team.push(team.next()), 'ok')

    def test_a_team_always_keeps_an_admin(self):
        team = self.team(self.leo)
        self.status(team.leave(self.ana), 'admin')
        self.status(team.promote(self.ana, 'member'), 'last_admin')
        self.status(team.promote(self.leo), 'ok')
        self.status(team.promote(self.ana, 'member'), 'ok')
        self.status(team.leave(self.ana), 'ok')
        self.assertEqual(self.ana.index(), {})
        self.status(team.remove(self.ana, signer=self.leo), 'ok')
        with patch.object(config, 'MAX_TEAM_MEMBERS', 1):
            self.status(team.add(self.mei, 'member', full=False, signer=self.leo), 'too_many')

    def test_members_reach_the_charts_of_their_team(self):
        team = self.team(self.leo)
        chart = self.chart()
        self.status(chart.list_team(team, 'edit'), 'ok')
        self.assertEqual(set(self.leo.index()), {team.id, chart.id})
        via = {'team': team.id, 'gv': team.state['gv'], 'hash': sha(team.text)}
        self.status(chart.pieces(self.leo), 'forbidden')
        self.status(chart.pieces(self.leo, via=via), 'ok')
        self.status(chart.pieces(self.leo, via={**via, 'gv': float(via['gv'])}), 'invalid')
        self.status(chart.pieces(self.mei, via=via), 'forbidden')
        self.status(team.add(self.mei, 'member', full=False), 'ok')
        result = chart.pieces(self.leo, via=via)
        self.assertEqual((result['status'], result['team']), ('team', team.id))
        self.assertEqual({group: entry.get('invite') for group, entry in self.mei.index().items()}, {team.id: True})
        self.status(team.accept(self.mei), 'ok')
        self.assertEqual({group: entry.get('invite') for group, entry in self.mei.index().items()}, {team.id: None, chart.id: None})
        self.status(team.remove(self.leo), 'ok')
        self.assertEqual(self.leo.index(), {})
        self.assertIsNone(self.leo.fetch(chart.id))
        self.assertEqual([e['id'] for e in self.leo.fetch(team.id, gv=0)['ended']], [1, 2, 3, 4])

    def test_a_removal_from_the_team_forces_a_new_chart_key(self):
        team = self.team(self.leo, self.mei)
        chart = self.chart()
        chart.list_team(team)
        self.status(team.remove(self.leo), 'ok')
        result = chart.push(chart.next(links={}))
        self.assertEqual((result['status'], result['team']), ('team_key', team.id))
        state = chart.new_key(chart.next())
        old = {team.id: {'key': key_id(team.id + '1'), 'wrapped': 'wrap'}}
        self.status(chart.push(state, chart.key_message(state, teams=old)), 'team_key')
        new = {team.id: {'key': team.state['key']['id'], 'wrapped': 'wrap'}}
        self.status(chart.push(state, chart.key_message(state, teams=new)), 'ok')
        self.status(chart.push(chart.next()), 'ok')
        self.status(chart.push(chart.next(deleted=True)), 'ok')

    def test_an_owner_outside_the_team_cannot_list_it_and_loses_it(self):
        team = self.team(self.leo)
        theirs = self.chart(owner=self.mei)
        result = theirs.list_team(team)
        self.assertEqual((result['status'], result['team']), ('team', team.id))
        chart = self.chart(owner=self.leo)
        self.status(chart.list_team(team), 'ok')
        self.assertIn(chart.id, self.ana.index())
        self.status(team.leave(self.leo), 'ok')
        self.assertNotIn(chart.id, self.ana.index())
        self.status(chart.push(chart.next()), 'team')
        off = chart.new_key(chart.next(teams={}, gone=[team.id]))
        self.status(chart.push(off, chart.key_message(off)), 'ok')
        self.assertEqual(json.loads(self.ana.fetch(chart.id)['ended'][0]['state']['text'])['gone'], [team.id])

    def test_readers_outside_the_team_get_only_its_states(self):
        team = self.team(self.leo)
        chart = self.chart(self.mei)
        self.assertIsNone(self.mei.fetch(team.id, through=chart.id))
        chart.list_team(team)
        answer = self.mei.fetch(team.id, through=chart.id)
        self.assertEqual([set(e) for e in answer['states']], [{'id', 'at', 'kind', 'by', 'state'}] * 2)
        self.assertEqual(len(self.mei.fetch(team.id, through=chart.id, gv=1)['states']), 1)
        self.assertIsNone(self.mei.fetch(team.id, through=team.id))
        off = chart.new_key(chart.next(teams={}, gone=[team.id]))
        self.status(chart.push(off, chart.key_message(off)), 'ok')
        self.assertEqual(len(self.mei.fetch(team.id, through=chart.id)['states']), 2)
        GroupEntry.query.filter(GroupEntry.group_id == chart.id).update({'created_at': GroupEntry.created_at - 2 * groups.CLOCK_SLACK_MS})
        GroupEntry.query.filter(GroupEntry.group_id == team.id).update({'created_at': GroupEntry.created_at - 4 * groups.CLOCK_SLACK_MS})
        db.session.commit()
        self.status(team.remove(self.leo), 'ok')
        self.assertEqual(len(self.mei.fetch(team.id, through=chart.id)['states']), 2)

    def test_nobody_gets_at_a_team_by_naming_it(self):
        team = self.team(self.leo)
        spying = self.chart(owner=self.mei)
        self.status(spying.push(spying.next(gone=[team.id])), 'ok')
        self.assertIsNone(self.mei.fetch(team.id, through=spying.id))
        former = self.chart(owner=self.leo)
        self.status(former.list_team(team), 'ok')
        self.assertEqual(len(self.leo.fetch(team.id, gv=0)['entries']), 2)
        self.status(team.remove(self.leo), 'ok')
        self.status(team.add(self.mei, 'member', full=False), 'ok')
        self.assertEqual(len(self.leo.fetch(team.id, through=former.id)['states']), 3)

    def test_many_invites_leave_room_for_other_peoples(self):
        for _ in range(4):
            self.assertEqual(Owned(self.ana, 'team').create()['status'], 'ok')
        for _ in range(3):
            self.chart(self.leo)
        theirs = self.chart(self.leo, owner=self.mei)
        own = self.chart(owner=self.leo)
        with patch.object(config, 'MAX_INVITES_LISTED', 2):
            index = self.leo.index()
        self.assertEqual(len(index), 3)
        self.assertNotIn('invite', index[own.id])
        self.assertTrue(index[theirs.id]['invite'])

    def test_lost_states_are_taken_back_in_order(self):
        team = self.team(self.leo)
        states = [(e['by'], e['state'], e.get('keys')) for e in self.leo.fetch(team.id)['entries'] if e['kind'] == 'owner']
        for model in (Group, GroupEntry, group_models.GroupAccess, group_models.InviteAnswer, group_models.GroupGone):
            model.query.delete()
        db.session.commit()
        item = [{'type': 'team_state', 'by': by, 'state': state, 'keys': keys} for by, state, keys in states]
        self.status(self.mei.push(item[0])[0], 'forbidden')
        self.assertEqual([r['status'] for r in self.leo.push(item[1], item[0])], ['invalid', 'forbidden'])
        self.assertEqual([r['status'] for r in self.ana.push(item[0], item[0], item[1])], ['ok', 'stale', 'ok'])
        self.assertIn(team.id, self.leo.index())
        forged = self.leo.signed('scc-group-state', {**team.next(), 'members': {self.leo.key: {'role': 'admin', 'since': 2}}})
        self.status(self.leo.push({'type': 'team_state', 'by': self.leo.key, 'state': forged})[0], 'forbidden')


class Concurrency(unittest.TestCase):
    def test_pushes_at_the_same_time_get_consecutive_ids(self):
        with tempfile.TemporaryDirectory() as folder, patch.object(socketio, 'emit', lambda *args, **kwargs: None):
            app = make_app(f'{folder}/test.db')
            with app.app_context():
                db.create_all()
                db.session.execute(db.text('PRAGMA journal_mode=WAL'))
            ana = Person(app.test_client())
            chart = Owned(ana)
            self.assertEqual(chart.create()['status'], 'ok')
            results = []

            def write():
                writer = copy.copy(ana)
                writer.client = app.test_client()
                for _ in range(8):
                    results.append(chart.pieces(writer))

            threads = [threading.Thread(target=write) for _ in range(6)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
            self.assertEqual({result['status'] for result in results}, {'ok'})
            self.assertEqual(sorted(result['id'] for result in results), list(range(2, 50)))


class Malformed(GroupTestCase):
    def test_nothing_malformed_is_stored_or_breaks_the_push(self):
        chart = self.chart()
        bad_states = [
            {**chart.next(), 'members': []}, {**chart.next(), 'members': {'x': {'role': 'edit', 'since': 1}}},
            {**chart.next(), 'members': {self.leo.key: {'role': 'admin', 'since': 1}}}, {**chart.next(), 'gv': True},
            {**chart.next(), 'key': {'n': 1}}, {**chart.next(), 'kind': 'other'}, {**chart.next(), 'gone': ['x']}, {**chart.next(), 'links': {'x': 1}},
            {**chart.next(), 'teams': {'a' * 32: {'role': 'edit', 'since': 1}}}, {**chart.next(), 'group': None},
            {**chart.next(), 'members': {self.leo.key: {'role': 'edit', 'since': 2}}, 'gone': [self.leo.key]},
        ]
        items = [chart.item(state) for state in bad_states] + [None, 3, {}, {'type': 'owner'}, {'type': 'pieces', 'entry': 5}, {'type': 'leave'},
                 {'type': 'compact', 'group': {}}, {'type': 'refuse', 'group': chart.id, 'npub': 4}, {'type': 'team_state', 'state': {}},
                 {'type': 'owner', 'state': {'text': '[' * 100000, 'sig': 'x'}}, {'type': 'accept', 'accept': self.ana.signed('scc-group-accept', [])}]
        results = self.ana.push(*items)
        self.assertEqual([r['status'] for r in results[:len(bad_states)]], ['invalid'] * len(bad_states), results)
        self.assertNotIn('ok', [r['status'] for i, r in enumerate(results) if items[i] != {'type': 'refuse', 'group': chart.id, 'npub': 4}])
        self.assertEqual(self.ana.index()[chart.id]['last'], 1)
        self.assertEqual(self.ana.call('POST', '/api/groups/push', {'items': []}).status_code, 400)
        self.assertEqual(self.ana.call('POST', '/api/groups/fetch', {'groups': [1]}).status_code, 400)
        self.assertEqual(self.ana.call('POST', '/api/groups/fetch', {'groups': {'x': {}, chart.id: 4}}).json['groups'], [])


if __name__ == '__main__':
    unittest.main()
