import base64
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import unittest

from coincurve import PrivateKey
from flask import Flask

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from extensions import limiter  # noqa: E402
import group_models  # noqa: E402,F401
from models import Identity, db, init_db, _drop_feedback_author  # noqa: E402
from routes.feedback import MAX_TEXT_LENGTH, TEXT_FIELDS, feedback_bp  # noqa: E402
from telemetry import log_request  # noqa: E402

OLD_TABLE = '''CREATE TABLE feedback (
    id INTEGER NOT NULL, user_id VARCHAR(64) NOT NULL, submitted_at INTEGER NOT NULL,
    tried TEXT, experienced TEXT, suggestion TEXT,
    PRIMARY KEY (id), FOREIGN KEY(user_id) REFERENCES identities (user_id))'''
AUTHOR = hashlib.sha256(b'whoever wrote it').hexdigest()
ROWS = [(1, 1700000000, 'Add a goal', None, 'Größer, please'), (2, 1700000000, None, 'Nothing', None), (7, 1700086400, '', 'a', 'b')]
KILL_AT_STATEMENT = '''
import os, sys
sys.path.insert(0, sys.argv[1])
from flask import Flask
from sqlalchemy import event
from models import db, _drop_feedback_author
app = Flask('interrupted')
app.config['SQLALCHEMY_DATABASE_URI'] = 'sqlite:///' + sys.argv[2]
db.init_app(app)
left = int(sys.argv[3])
with app.app_context():
    @event.listens_for(db.engine, 'after_cursor_execute')
    def count(*_):
        global left
        left -= 1
        if left == 0:
            os._exit(9)
    @event.listens_for(db.engine, 'commit')
    def before_commit(_):
        count()
    _drop_feedback_author(app)
'''


def start(path):
    app = Flask(__name__)
    app.config.update(SQLALCHEMY_DATABASE_URI=f'sqlite:///{path}', SQLALCHEMY_TRACK_MODIFICATIONS=False,
                      RATELIMIT_ENABLED=False, TESTING=True)
    init_db(app)
    limiter.init_app(app)
    app.register_blueprint(feedback_bp)
    app.after_request(log_request)
    return app


def read(path, query):
    connection = sqlite3.connect(path)
    try:
        return connection.execute(query).fetchall()
    finally:
        connection.close()


def tables(path):
    return {name for name, in read(path, "SELECT name FROM sqlite_master WHERE type = 'table'")}


class FeedbackTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.path = str(Path(self.folder.name) / 'scc.db')

    def tearDown(self):
        self.folder.cleanup()

    def keep_old_feedback(self):
        app = start(self.path)
        with app.app_context():
            db.session.remove()
            db.engine.dispose()
        connection = sqlite3.connect(self.path)
        connection.execute('DROP TABLE feedback')
        connection.execute(OLD_TABLE)
        connection.executemany('INSERT INTO feedback VALUES (?, ?, ?, ?, ?, ?)', [(row[0], AUTHOR, *row[1:]) for row in ROWS])
        connection.commit()
        connection.close()

    def assert_converted(self):
        self.assertEqual([column[1] for column in read(self.path, 'PRAGMA table_info(feedback)')],
                         ['id', 'submitted_at', 'tried', 'experienced', 'suggestion'])
        self.assertEqual(read(self.path, 'SELECT id, submitted_at, tried, experienced, suggestion FROM feedback ORDER BY id'), ROWS)
        self.assertEqual({name for name in tables(self.path) if 'feedback' in name}, {'feedback'})

    def post(self, client, private, rows, signed=True):
        key = private.public_key_xonly.format().hex()
        return self.send(client, private, {'user_id': hashlib.sha256(key.encode()).hexdigest(), 'rows': rows}, signed)

    def send(self, client, private, body, signed=True):
        key = private.public_key_xonly.format().hex()
        body = json.dumps(body).encode()
        now = str(int(time.time()))
        message = f'POST\n/api/feedback\n{now}\n{hashlib.sha256(body).hexdigest()}'.encode()
        headers = {'X-TC2-Version': '8', 'X-TC2-Key': key, 'X-Timestamp': now, 'X-TC2-Sub-Key': '0'}
        if signed:
            headers['X-Signature'] = base64.b64encode(private.sign_schnorr(hashlib.sha256(message).digest())).decode()
        return client.post('/api/feedback', data=body, content_type='application/json', headers=headers)

    def test_nothing_kept_ties_the_text_to_the_account(self):
        app = start(self.path)
        client, writer, stranger = app.test_client(), PrivateKey(), PrivateKey()
        key = writer.public_key_xonly.format().hex()
        user_id = hashlib.sha256(key.encode()).hexdigest()
        with app.app_context():
            db.session.add(Identity(user_id=user_id, public_key=key, created_at=1))
            db.session.commit()
        rows = [{'tried': 'Add a goal'}, {'suggestion': 'Bigger'}, {'tried': ' '}]
        self.assertEqual(self.post(client, stranger, rows).status_code, 403)
        self.assertEqual(self.post(client, writer, rows, signed=False).status_code, 401)
        answer = self.post(client, writer, rows)
        self.assertEqual((answer.status_code, answer.json), (200, {'saved': 2}))
        self.assertEqual(read(self.path, 'SELECT tried, suggestion FROM feedback'), [('Add a goal', None), (None, 'Bigger')])
        for table in tables(self.path) - {'identities'}:
            kept = repr(read(self.path, f'SELECT * FROM "{table}"'))
            self.assertNotIn(user_id, kept, table)
            self.assertNotIn(key, kept, table)

    def registered(self, app, key):
        with app.app_context():
            db.session.add(Identity(user_id=hashlib.sha256(key.encode()).hexdigest(), public_key=key, created_at=1))
            db.session.commit()

    def test_without_a_signature_nobody_learns_who_is_registered(self):
        app = start(self.path)
        client, writer, stranger = app.test_client(), PrivateKey(), PrivateKey()
        self.registered(app, writer.public_key_xonly.format().hex())
        known, unknown = (self.post(client, person, [{'tried': 'a'}], signed=False) for person in (writer, stranger))
        self.assertEqual((known.status_code, known.data), (401, unknown.data))
        self.assertEqual(unknown.status_code, 401)
        user_id = hashlib.sha256(writer.public_key_xonly.format().hex().encode()).hexdigest()
        self.assertEqual(self.send(client, stranger, {'user_id': user_id, 'rows': [{'tried': 'a'}]}).status_code, 401)
        self.registered(app, 'an old P-256 key')
        old = self.send(client, stranger, {'user_id': hashlib.sha256(b'an old P-256 key').hexdigest(), 'rows': []}, signed=False)
        self.assertEqual((old.status_code, old.json), (410, {'error': 'migrate_first'}))

    def test_malformed_or_too_long_feedback_is_refused_whole(self):
        app = start(self.path)
        client, writer = app.test_client(), PrivateKey()
        self.registered(app, writer.public_key_xonly.format().hex())
        for body in ([1], 'text', 5, None, {}, {'user_id': 5}):
            with self.subTest(body=body):
                self.assertEqual(self.send(client, writer, body).status_code, 400)
        fine = {'tried': 'a'}
        for rows in (None, {}, 'text', [], [fine, 'text'], [fine, None], [fine, {'tried': 5}], [fine, {'suggestion': ['a']}], [fine, {'experienced': False}]):
            with self.subTest(rows=rows):
                self.assertEqual(self.post(client, writer, rows).status_code, 400)
        for field in TEXT_FIELDS:
            answer = self.post(client, writer, [fine, {field: 'é' * (MAX_TEXT_LENGTH + 1)}])
            self.assertEqual((answer.status_code, '5,000 characters' in answer.json['error']), (400, True))
        self.assertEqual(read(self.path, 'SELECT * FROM feedback'), [])
        longest = 'é' * MAX_TEXT_LENGTH
        self.assertEqual(self.post(client, writer, [{'tried': f' {longest} ', 'experienced': None}]).json, {'saved': 1})
        self.assertEqual(read(self.path, 'SELECT tried FROM feedback'), [(longest,)])

    def test_an_old_table_loses_who_wrote_it_and_nothing_else(self):
        self.keep_old_feedback()
        app = start(self.path)
        self.assert_converted()
        with app.app_context():
            db.session.execute(db.text("INSERT INTO feedback (submitted_at, tried) VALUES (1, 'next')"))
            db.session.commit()
            self.assertEqual(db.session.execute(db.text('SELECT MAX(id) FROM feedback')).scalar(), 8)
            db.session.execute(db.text('DELETE FROM feedback WHERE id = 8'))
            db.session.commit()
            db.session.remove()
            db.engine.dispose()
        self.assertFalse(AUTHOR.encode() in Path(self.path).read_bytes(), 'the file still holds who wrote it')
        start(self.path)
        self.assert_converted()

    def test_an_interrupted_conversion_loses_nothing_and_is_finished_by_the_next_start(self):
        for statement in range(1, 20):
            with self.subTest(statement=statement):
                Path(self.path).unlink(missing_ok=True)
                self.keep_old_feedback()
                ended = subprocess.run([sys.executable, '-c', KILL_AT_STATEMENT, str(ROOT), self.path, str(statement)], capture_output=True, text=True)
                self.assertIn(ended.returncode, (0, 9), ended.stderr)
                self.assertEqual(read(self.path, 'SELECT id, submitted_at, tried, experienced, suggestion FROM feedback ORDER BY id'), ROWS)
                start(self.path)
                self.assert_converted()
                if ended.returncode == 0:
                    self.assertGreater(statement, 5)
                    return
        self.fail('the conversion never came to its end')

    def test_several_workers_starting_at_once(self):
        self.keep_old_feedback()
        app = Flask(__name__)
        app.config['SQLALCHEMY_DATABASE_URI'] = f'sqlite:///{self.path}'
        db.init_app(app)
        together, failures = threading.Barrier(8), []

        def worker():
            with app.app_context():
                together.wait()
                try:
                    _drop_feedback_author(app)
                except Exception as error:
                    failures.append(error)

        with app.app_context():
            workers = [threading.Thread(target=worker) for _ in range(8)]
            for thread in workers:
                thread.start()
            for thread in workers:
                thread.join()
            db.engine.dispose()
        self.assertEqual(failures, [])
        self.assert_converted()


if __name__ == '__main__':
    unittest.main()
