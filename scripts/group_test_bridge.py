"""Answers requests from static/Server/testBench.mjs with the group routes on an in-memory database, one JSON line each."""

import base64
import json
from pathlib import Path
import sqlite3
import sys
import time
from unittest.mock import patch

from flask import Flask
from sqlalchemy.pool import StaticPool

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
from extensions import limiter, socketio  # noqa: E402
from group_models import EPOCH_KEY, Group, GroupEntry  # noqa: E402
from models import Chart, ChartAccess, Identity, ServerMeta, db  # noqa: E402
from routes import galleries, groups, identity, protocol7, public_links, secret_links  # noqa: E402
from routes.helpers import user_id_of  # noqa: E402

SNAPSHOTS = {}


def make_app(schema):
    app = Flask(__name__)
    app.config.update(
        SQLALCHEMY_DATABASE_URI='sqlite://',
        SQLALCHEMY_ENGINE_OPTIONS={'poolclass': StaticPool, 'connect_args': {'check_same_thread': False}},
        SQLALCHEMY_TRACK_MODIFICATIONS=False, RATELIMIT_ENABLED=False, TESTING=True,
    )
    db.init_app(app)
    limiter.init_app(app)
    socketio.init_app(app, async_mode='threading')
    for blueprint in (groups.groups_bp, protocol7.protocol7_bp, identity.identity_bp, secret_links.secret_links_bp, galleries.galleries_bp, public_links.public_links_bp):
        app.register_blueprint(blueprint)
    config.CURRENT_SCHEMA_VERSION = schema
    config.PER_KEY_STORAGE_RATE_BYTES = config.PER_KEY_STORAGE_LIMIT_BYTES
    return app


def raw_connection():
    db.session.commit()
    return db.session.connection().connection.driver_connection


def control(command):
    name = command['control']
    if name == 'snapshot':
        SNAPSHOTS[command['name']] = copy = sqlite3.connect(':memory:', check_same_thread=False)
        raw_connection().backup(copy)
    elif name == 'restore':
        SNAPSHOTS[command['name']].backup(raw_connection())
        db.session.expire_all()
        db.session.get(ServerMeta, EPOCH_KEY).value = command['epoch']
        db.session.commit()
    elif name == 'inject':
        group = db.session.get(Group, command['group'])
        group.last_entry += 1
        entry = dict(command['entry'])
        if 'data' in entry:
            entry['data'] = base64.b64decode(entry['data'])
        db.session.add(GroupEntry(group_id=group.group_id, entry_id=group.last_entry, created_at=int(time.time() * 1000), size=0, **entry))
        db.session.commit()
    elif name == 'protocol7':
        fields = {key: base64.b64decode(value) if key in ('data', 'signature', 'header_sig') else value for key, value in command['chart'].items()}
        db.session.add(Chart(last_modified=1, legacy_content=False, created_by=user_id_of(command['owner']), **fields))
        for access in command['access']:
            key = access.pop('key')
            if not db.session.get(Identity, user_id_of(key)):
                db.session.add(Identity(user_id=user_id_of(key), public_key=key, created_at=1))
            for field in ('wrapped_key', 'left_sig'):
                if access.get(field) is not None:
                    access[field] = base64.b64decode(access[field])
            db.session.add(ChartAccess(chart_uuid=fields['chart_uuid'], user_id=user_id_of(key), **access))
        for record in command.get('migrated', []):
            row = Identity(user_id=user_id_of(record['old_key']), public_key=record['old_key'], created_at=1, migrated_to=record['nostr_key'], migration_old_sig=base64.b64decode(record['old_sig']), migration_nostr_sig=base64.b64decode(record['nostr_sig']))
            db.session.add(row)
        db.session.commit()
    elif name == 'config':
        setattr(groups if hasattr(groups, command['key']) else config, command['key'], command['value'])
    elif name == 'sql':
        rows = db.session.execute(db.text(command['query'])).fetchall()
        db.session.commit()
        return [list(row) for row in rows]
    return None


def main():
    app = make_app(int(sys.argv[1]))
    events = []
    with app.app_context(), patch.object(socketio, 'emit', lambda event, data, room: events.append([event, data, room])):
        db.create_all()
        client = app.test_client()
        for line in sys.stdin:
            ask = json.loads(line)
            if 'control' in ask:
                answer = {'result': control(ask)}
            else:
                response = client.open(ask['path'], method=ask['method'], headers=ask['headers'], data=ask.get('body'))
                answer = {'status': response.status_code, 'body': response.get_data(as_text=True)}
            print(json.dumps({'id': ask['id'], **answer, 'events': events}), flush=True)
            events.clear()


if __name__ == '__main__':
    main()
