import base64
import hashlib
import json
from pathlib import Path
import sys
import time
import unittest
from unittest.mock import patch

from coincurve import PrivateKey
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from flask import Flask
from sqlalchemy.exc import IntegrityError
from sqlalchemy.pool import StaticPool

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
from extensions import limiter, socketio  # noqa: E402
from models import db, Identity, Chart, ChartAccess, SecretLink  # noqa: E402
from telemetry import log_request  # noqa: E402
from routes import identity as identity_routes  # noqa: E402
from routes.helpers import migration_message, require_signature, header_message  # noqa: E402


def b64(data):
    return base64.b64encode(data).decode('ascii')


def user_id(key):
    return hashlib.sha256(key.encode('utf-8')).hexdigest()


class OldKey:
    def __init__(self):
        self.private = ec.generate_private_key(ec.SECP256R1())
        self.public = b64(self.private.public_key().public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo))

    def sign(self, data):
        r, s = decode_dss_signature(self.private.sign(data, ec.ECDSA(hashes.SHA256())))
        return b64(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))


class NostrKey:
    def __init__(self):
        self.private = PrivateKey()
        self.public = self.private.public_key_xonly.format().hex()

    def sign(self, data):
        return b64(self.private.sign_schnorr(hashlib.sha256(data).digest()))


def migration_body(old, new):
    message = migration_message(old.public, new.public)
    return {'old_key': old.public, 'nostr_key': new.public, 'old_sig': old.sign(message), 'nostr_sig': new.sign(message)}


def make_app():
    app = Flask(__name__)
    app.config.update(
        SQLALCHEMY_DATABASE_URI='sqlite://',
        SQLALCHEMY_ENGINE_OPTIONS={'poolclass': StaticPool, 'connect_args': {'check_same_thread': False}},
        SQLALCHEMY_TRACK_MODIFICATIONS=False,
        RATELIMIT_ENABLED=False,
        TESTING=True,
    )
    db.init_app(app)
    limiter.init_app(app)
    socketio.init_app(app, async_mode='threading')
    from routes.groups import groups_bp
    from routes.protocol7 import protocol7_bp
    from routes.activity import activity_bp
    from routes.feedback import feedback_bp
    from routes.secret_links import secret_links_bp
    for blueprint in (groups_bp, protocol7_bp, activity_bp, feedback_bp, secret_links_bp, identity_routes.identity_bp):
        app.register_blueprint(blueprint)
    app.after_request(log_request)
    with app.app_context():
        db.create_all()
    return app


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.app = make_app()
        self.client = self.app.test_client()
        self.ctx = self.app.app_context()
        self.ctx.push()
        self.old, self.new = OldKey(), NostrKey()
        now = int(time.time())
        db.session.add(Identity(user_id=user_id(self.old.public), public_key=self.old.public,
                                created_at=now - 30 * 86400, is_sub=False))
        db.session.add(Chart(chart_uuid='11111111-1111-4111-8111-111111111111', data=b'ciphertext', last_modified=now,
                             created_by=user_id(self.old.public), rev=1, hv=1, mode='private',
                             owner_key=self.old.public, header_sig=b'h', author_key=self.old.public, signature=b's',
                             legacy_content=False, created_at=now))
        db.session.add(ChartAccess(chart_uuid='11111111-1111-4111-8111-111111111111',
                                   user_id=user_id(self.old.public), wrapped_key=b'wrapped'))
        db.session.add(SecretLink(link_id='22222222-2222-4222-8222-222222222222', purpose='account-link',
                                  created_at=now, ttl_seconds=900, created_by_user_id=user_id(self.old.public)))
        db.session.commit()

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.ctx.pop()

    def migrate(self, body):
        return self.client.post('/api/identity/migrate', json=body, headers={'X-TC2-Version': '8'})

    def signed(self, key, method, path, body=None):
        data = json.dumps(body).encode('utf-8') if body is not None else b''
        timestamp = str(int(time.time()))
        message = f'{method}\n{path}\n{timestamp}\n{hashlib.sha256(data).hexdigest()}'.encode('utf-8')
        headers = {'X-TC2-Version': '8', 'X-TC2-Key': key.public, 'X-Timestamp': timestamp,
                   'X-Signature': key.sign(message), 'X-TC2-Sub-Key': '0'}
        if body is not None:
            headers['Content-Type'] = 'application/json'
        return self.client.open(path, method=method, data=data, headers=headers)

    def test_migration_moves_everything_and_is_idempotent(self):
        response = self.migrate(migration_body(self.old, self.new))
        self.assertEqual(response.status_code, 200, response.json)
        self.assertEqual(response.json['migrated_to'], self.new.public)
        new_id = user_id(self.new.public)
        chart = db.session.get(Chart, '11111111-1111-4111-8111-111111111111')
        self.assertEqual(chart.created_by, new_id)
        self.assertEqual(chart.owner_key, self.old.public)
        self.assertIsNotNone(db.session.get(ChartAccess, ('11111111-1111-4111-8111-111111111111', new_id)))
        self.assertEqual(db.session.get(SecretLink, '22222222-2222-4222-8222-222222222222').created_by_user_id, new_id)
        old_row, new_row = db.session.get(Identity, user_id(self.old.public)), db.session.get(Identity, new_id)
        self.assertEqual(new_row.created_at, old_row.created_at)
        self.assertFalse(new_row.is_sub)
        self.assertIsNotNone(old_row.migrated_at)
        self.assertEqual(self.migrate(migration_body(self.old, self.new)).status_code, 200)

    def test_refusals(self):
        bad = migration_body(self.old, self.new)
        bad['old_sig'] = bad['nostr_sig']
        self.assertEqual(self.migrate(bad).status_code, 403)
        self.assertEqual(self.migrate(migration_body(self.old, self.new)).status_code, 200)
        self.assertEqual(self.migrate(migration_body(self.old, NostrKey())).status_code, 409)
        taken = NostrKey()
        self.assertEqual(self.signed(taken, 'GET', '/api/charts').status_code, 200)
        self.assertEqual(self.migrate(migration_body(OldKey(), taken)).status_code, 409)
        from cryptography.hazmat.primitives.asymmetric import x25519
        x_key = b64(x25519.X25519PrivateKey.generate().public_key().public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo))
        self.assertEqual(self.migrate(dict(migration_body(OldKey(), NostrKey()), old_key=x_key)).status_code, 403)
        swapped = migration_body(self.old, self.new)
        swapped['old_key'], swapped['nostr_key'] = self.new.public, self.old.public
        self.assertEqual(self.migrate(swapped).status_code, 400)

    def test_old_key_requests_get_410(self):
        response = self.signed(self.old, 'GET', '/api/charts')
        self.assertEqual((response.status_code, response.json.get('error')), (410, 'migrate_first'))
        self.migrate(migration_body(self.old, self.new))
        response = self.signed(self.old, 'GET', '/api/charts')
        self.assertEqual((response.status_code, response.json.get('migrated_to')), (410, self.new.public))
        upper = NostrKey()
        upper.public = upper.public.upper()
        self.assertEqual(self.signed(upper, 'GET', '/api/charts').status_code, 400)
        ok, error = require_signature(user_id(self.old.public), b'x' * 64, b'join')
        self.assertEqual((ok, error), (False, 'migrate_first'))

    def test_migrated_identity_reads_its_charts_with_migration_records(self):
        self.migrate(migration_body(self.old, self.new))
        index = self.signed(self.new, 'GET', '/api/charts')
        self.assertEqual([c['uuid'] for c in index.json['charts']], ['11111111-1111-4111-8111-111111111111'])
        fetched = self.signed(self.new, 'POST', '/api/charts/fetch',
                              {'charts': {'11111111-1111-4111-8111-111111111111': {'rev': 0, 'hv': 0}}})
        item = fetched.json['charts'][0]
        self.assertEqual(item['owner'], self.old.public)
        self.assertEqual(len(item['migrations']), 1)
        record = item['migrations'][0]
        self.assertEqual((record['old_key'], record['nostr_key']), (self.old.public, self.new.public))
        self.assertTrue(identity_routes.verify_migration(self.old.public, self.new.public,
                                                         base64.b64decode(record['old_sig']),
                                                         base64.b64decode(record['nostr_sig'])))

    def test_owner_deletes_a_chart_after_migration(self):
        self.migrate(migration_body(self.old, self.new))
        uuid = '11111111-1111-4111-8111-111111111111'
        def push(mode):
            header = {'hv': 2, 'mode': mode, 'owner': self.new.public, 'sig': self.new.sign(header_message(uuid, 2, mode, self.new.public))}
            return self.signed(self.new, 'POST', '/api/charts/push', {'items': [{'uuid': uuid, 'header': header}]}).json['results'][0]['status']
        self.assertEqual(push('view'), 'forbidden')
        self.assertEqual(push('deleted'), 'ok')
        chart = db.session.get(Chart, uuid)
        self.assertEqual((chart.owner_key, chart.mode, chart.data), (self.new.public, 'deleted', b''))

    def test_a_secret_link_belongs_to_its_key_however_the_id_is_written(self):
        blob = b64(b'sealed')
        body = {'link_id': '33333333-3333-4333-8333-333333333333', 'purpose': 'x', 'ttl_seconds': 60, 'encrypted_blob': blob,
                'user_id': user_id(self.new.public).upper(), 'public_key': self.new.public, 'signature': self.new.sign(b'sealed')}
        self.assertEqual(self.signed(self.new, 'POST', '/api/secret-link', {**body, 'encrypted_blob': {'a': 1}}).status_code, 400)
        response = self.signed(self.new, 'POST', '/api/secret-link', body)
        self.assertEqual(response.status_code, 201, response.json)
        self.assertEqual(db.session.get(SecretLink, body['link_id']).created_by_user_id, user_id(self.new.public))

    def test_unseen_old_key_counts_against_new_key_limit(self):
        with patch.object(config, 'NEW_KEYS_PER_IP_PER_HOUR', 1):
            self.assertEqual(self.migrate(migration_body(OldKey(), NostrKey())).status_code, 200)
            self.assertEqual(self.migrate(migration_body(OldKey(), NostrKey())).status_code, 429)
            self.assertEqual(self.migrate(migration_body(self.old, self.new)).status_code, 200)

    def test_race_on_the_nostr_row_answers_like_a_repeat(self):
        real = identity_routes.apply_migration

        def lose_race(*args):
            real(*args)
            raise IntegrityError('insert', {}, Exception('duplicate'))

        with patch.object(identity_routes, 'apply_migration', lose_race):
            response = self.migrate(migration_body(self.old, self.new))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json['migrated_to'], self.new.public)

    def test_activity_follows_migrated_operator_and_counts_migrations(self):
        operator_old, operator_new = OldKey(), NostrKey()
        db.session.add(Identity(user_id=user_id(operator_old.public), public_key=operator_old.public,
                                created_at=int(time.time()) - 86400, is_sub=False))
        db.session.commit()
        self.migrate(migration_body(operator_old, operator_new))
        self.migrate(migration_body(self.old, self.new))
        self.migrate(migration_body(OldKey(), NostrKey()))
        timestamp = str(int(time.time()))
        message = f'GET\n/api/activity\n{timestamp}'.encode('utf-8')
        with patch.object(config, 'ACTIVITY_API_PUBLIC_KEYS', [operator_old.public]), \
                patch.object(config, 'ACTIVITY_EXCLUDED_PUBLIC_KEYS', [operator_old.public]):
            response = self.client.get('/api/activity', headers={'X-Timestamp': timestamp,
                                                                 'X-Signature': operator_new.sign(message)})
        self.assertEqual(response.status_code, 200, response.json)
        today = response.json['daily'][-1]
        self.assertEqual((today['migrations'], today['total_migrated']), (1, 1))


if __name__ == '__main__':
    unittest.main()
