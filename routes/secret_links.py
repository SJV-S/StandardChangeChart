import time
from base64 import b64decode

from flask import Blueprint, request, jsonify, current_app
from models import db, SecretLink
from extensions import limiter
from routes.helpers import (valid_uuid, valid_user_id, decode_blob, encode_blob, ensure_identity, require_signature,
                            check_client_version, is_request_signed_by, unsigned_request_response, is_nostr_key,
                            get_public_key_for_user, legacy_key_response)
from routes.key_limits import check_secret_link_rate
from telemetry import _hash_ip
import config

secret_links_bp = Blueprint('secret_links', __name__)


def _purge_expired():
    """Opportunistic cleanup of expired rows — runs on both mint and redeem
    (unlike the old account-link handler, which only swept on redeem, letting
    abandoned rows nobody ever queries again linger indefinitely)."""
    now = int(time.time())
    expired = SecretLink.query.filter(SecretLink.created_at + SecretLink.ttl_seconds < now).delete()
    if expired:
        db.session.commit()


def _is_expired(link, now):
    return link.created_at + link.ttl_seconds < now


def refuse_legacy_key(user_id, public_key):
    key = public_key or get_public_key_for_user(user_id)
    return legacy_key_response(key) if key and not is_nostr_key(key) else None


@secret_links_bp.route('/api/secret-link', methods=['POST'])
@limiter.limit(config.RATELIMIT_SECRET_LINK)
def create_secret_link():
    ok, err_response = check_client_version()
    if not ok:
        return err_response

    data = request.get_json()
    if not data:
        return jsonify({'error': 'Request body required'}), 400

    link_id = data.get('link_id')
    purpose = data.get('purpose')
    ttl_seconds = data.get('ttl_seconds')
    encrypted_blob = data.get('encrypted_blob')
    user_id = data.get('user_id')

    if not valid_uuid(link_id):
        return jsonify({'error': 'Invalid link_id'}), 400
    if not purpose or not isinstance(purpose, str) or len(purpose) > 32:
        return jsonify({'error': 'purpose required (max 32 chars)'}), 400
    if not isinstance(ttl_seconds, int) or not (0 < ttl_seconds <= config.MAX_SECRET_LINK_TTL_SECONDS):
        return jsonify({'error': f'ttl_seconds must be between 1 and {config.MAX_SECRET_LINK_TTL_SECONDS}'}), 400
    if not valid_user_id(user_id):
        return jsonify({'error': 'Invalid user_id'}), 400
    user_id = user_id.lower()

    if not encrypted_blob or not isinstance(encrypted_blob, str):
        return jsonify({'error': 'encrypted_blob required'}), 400
    blob_bytes = b64decode(encrypted_blob)
    if len(blob_bytes) > config.MAX_SECRET_LINK_BLOB_SIZE_BYTES:
        return jsonify({'error': 'encrypted_blob too large'}), 400

    if db.session.get(SecretLink, link_id):
        return jsonify({'error': 'Link already exists'}), 409

    refusal = refuse_legacy_key(user_id, data.get('public_key'))
    if refusal:
        return refusal
    if not is_request_signed_by(user_id, data.get('public_key')):
        return unsigned_request_response()

    ip_hash = _hash_ip(request.remote_addr or '0.0.0.0')
    ok, reason = ensure_identity(user_id, data.get('public_key'), ip_hash)
    if not ok:
        if reason == 'rate':
            return jsonify({'error': 'Too many new accounts from this network; try again later'}), 429
        return jsonify({'error': 'public_key required and must match user_id'}), 403

    ok, msg = check_secret_link_rate(user_id)
    if not ok:
        return jsonify({'error': msg}), 429

    pending_count = SecretLink.query.filter(
        SecretLink.created_by_user_id == user_id,
        SecretLink.created_at + SecretLink.ttl_seconds >= int(time.time()),
    ).count()
    if pending_count >= config.SECRET_LINK_MAX_PENDING_PER_KEY:
        return jsonify({'error': 'Too many pending secret links for this identity'}), 429

    signature = decode_blob(data['signature']) if data.get('signature') else None
    ok, err = require_signature(user_id, signature, blob_bytes)
    if not ok:
        current_app.logger.warning(f'[SecretLink] Signature check failed for {link_id[:8]}…: {err}')
        return jsonify({'error': err}), 403

    _purge_expired()

    link = SecretLink(
        link_id=link_id,
        purpose=purpose,
        encrypted_blob=blob_bytes,
        created_at=int(time.time()),
        ttl_seconds=ttl_seconds,
        created_by_user_id=user_id,
    )
    db.session.add(link)
    db.session.commit()

    return jsonify({'success': True}), 201


@secret_links_bp.route('/api/secret-link/<link_id>')
@limiter.limit(config.RATELIMIT_SECRET_LINK_REDEEM)
def redeem_secret_link(link_id):
    """Redeem a SecretLink — unauthenticated (redeeming an account-link is
    sometimes how a brand-new device gets its first identity, so there's
    nothing to sign with yet). Deletes on successful (filled) read — true
    one-time-use, unlike the old account-link handler which only deleted
    expired rows and let a valid link be replayed for its full TTL."""
    if not valid_uuid(link_id):
        return jsonify({'error': 'Invalid link_id'}), 400

    link = db.session.get(SecretLink, link_id)
    if not link:
        return jsonify({'error': 'Link not found or expired'}), 404

    now = int(time.time())
    if _is_expired(link, now):
        db.session.delete(link)
        db.session.commit()
        _purge_expired()
        return jsonify({'error': 'Link has expired'}), 404

    blob = encode_blob(link.encrypted_blob)
    db.session.delete(link)
    db.session.commit()

    return jsonify({'filled': True, 'encrypted_blob': blob})
