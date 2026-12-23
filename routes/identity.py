import time
from binascii import Error as Base64Error

from flask import Blueprint, g, request, jsonify, current_app
from sqlalchemy.exc import IntegrityError

from models import db, Identity, Chart, ChartAccess, SecretLink
from extensions import limiter
from routes.helpers import (check_client_version, decode_blob, is_nostr_key, user_id_of, verify_signature,
                            migration_message)
from routes.key_limits import check_new_key_limits
from telemetry import _hash_ip
import config

identity_bp = Blueprint('identity', __name__)


def verify_migration(old_key, nostr_key, old_sig, nostr_sig):
    message = migration_message(old_key, nostr_key)
    return verify_signature(old_key, old_sig, message) and verify_signature(nostr_key, nostr_sig, message)


def answer_for_migrated(old, nostr_key):
    if old.migrated_to == nostr_key:
        return jsonify({'migrated_to': old.migrated_to}), 200
    g.log_comment = 'migrate: conflict'
    return jsonify({'error': 'This key was already migrated to a different Nostr key', 'migrated_to': old.migrated_to}), 409


def apply_migration(old_key, nostr_key, old_sig, nostr_sig):
    old_id, new_id = user_id_of(old_key), user_id_of(nostr_key)
    old = db.session.get(Identity, old_id)
    if old and old.migrated_to:
        return answer_for_migrated(old, nostr_key)
    if db.session.get(Identity, new_id):
        g.log_comment = 'migrate: nostr key taken'
        return jsonify({'error': 'This Nostr key already has an identity'}), 409

    now = int(time.time())
    known = old is not None
    if not known:
        ok, msg = check_new_key_limits(_hash_ip(request.remote_addr or '0.0.0.0'))
        if not ok:
            g.log_comment = 'rate_limit: new_key_ip'
            return jsonify({'error': msg}), 429
        old = Identity(user_id=old_id, public_key=old_key, created_at=now)
        db.session.add(old)
    db.session.add(Identity(user_id=new_id, public_key=nostr_key, created_at=old.created_at, is_sub=old.is_sub))
    db.session.flush()

    Chart.query.filter_by(created_by=old_id).update({'created_by': new_id}, synchronize_session=False)
    ChartAccess.query.filter_by(user_id=old_id).update({'user_id': new_id}, synchronize_session=False)
    SecretLink.query.filter_by(created_by_user_id=old_id).update({'created_by_user_id': new_id},
                                                                 synchronize_session=False)
    old.migrated_to = nostr_key
    old.migration_old_sig = old_sig
    old.migration_nostr_sig = nostr_sig
    old.migrated_at = now if known else None
    db.session.commit()
    current_app.logger.info(f'[Identity] {old_id[:8]}… migrated to {new_id[:8]}…')
    return jsonify({'migrated_to': nostr_key}), 200


@identity_bp.route('/api/identity/migrate', methods=['POST'])
@limiter.limit(config.RATELIMIT_IDENTITY_MIGRATE)
def migrate_identity():
    """Move everything a P-256 key owns or can access to its Nostr key, on a record both keys signed."""
    ok, err_response = check_client_version()
    if not ok:
        return err_response
    body = request.get_json(silent=True) or {}
    old_key, nostr_key = body.get('old_key'), body.get('nostr_key')
    if not isinstance(old_key, str) or not old_key or is_nostr_key(old_key) or not is_nostr_key(nostr_key):
        return jsonify({'error': 'old_key (base64 SPKI P-256) and nostr_key (64 lowercase hex) required'}), 400
    try:
        old_sig, nostr_sig = decode_blob(body.get('old_sig') or ''), decode_blob(body.get('nostr_sig') or '')
    except (Base64Error, ValueError):
        return jsonify({'error': 'old_sig and nostr_sig must be base64'}), 400
    if not verify_migration(old_key, nostr_key, old_sig, nostr_sig):
        g.log_comment = 'bad_sig: migrate'
        return jsonify({'error': 'Invalid migration signature'}), 403

    g.verified_user_id = user_id_of(nostr_key)
    try:
        return apply_migration(old_key, nostr_key, old_sig, nostr_sig)
    except IntegrityError:
        db.session.rollback()
    old = db.session.get(Identity, user_id_of(old_key))
    if old and old.migrated_to:
        return answer_for_migrated(old, nostr_key)
    g.log_comment = 'migrate: nostr key taken'
    return jsonify({'error': 'This Nostr key already has an identity'}), 409
