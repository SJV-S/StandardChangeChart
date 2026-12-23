import hashlib
import re
import time
from functools import wraps
from base64 import b64encode, b64decode
from binascii import Error as Base64Error

from flask import current_app, request, jsonify, g
from cryptography.hazmat.primitives.asymmetric import ec, utils as ec_utils
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.serialization import load_der_public_key
from cryptography.exceptions import InvalidSignature
from coincurve import PublicKeyXOnly
from models import db, Identity
from routes.key_limits import check_new_key_limits, check_key_rate
from telemetry import _hash_ip
import config

TC2_VERSION = 8
ACCEPTED_CLIENT_VERSIONS = {TC2_VERSION}
SUB_KEY_HEADER_VALUES = {'0': False, '1': True}


def check_client_version():
    """Return (True, None) if client sends an accepted version header, else (False, response).
    Call at the top of any endpoint that reads or writes chart data.
    """
    version = request.headers.get('X-TC2-Version', type=int)
    if version not in ACCEPTED_CLIENT_VERSIONS:
        return False, (jsonify({'error': f'Client upgrade required (expected version {TC2_VERSION}). '
                                         f'Agents: re-download /api/agent-skill and read /api/agent-info'}), 426)
    return True, None

_RE_USER_ID = re.compile(r'^[0-9a-f]{64}$', re.I)
_RE_NOSTR_KEY = re.compile(r'^[0-9a-f]{64}$')
_RE_UUID = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', re.I)


def valid_user_id(v):
    return isinstance(v, str) and _RE_USER_ID.fullmatch(v) is not None


def valid_uuid(v):
    return isinstance(v, str) and _RE_UUID.fullmatch(v) is not None


def is_nostr_key(key):
    return isinstance(key, str) and _RE_NOSTR_KEY.fullmatch(key) is not None


def user_id_of(public_key):
    return hashlib.sha256(public_key.encode('utf-8')).hexdigest()


def decode_blob(value):
    """Decode a base64-encoded string to bytes, passthrough if already bytes."""
    return b64decode(value) if isinstance(value, str) else value


def encode_blob(value):
    """Encode bytes to a base64 string for JSON responses."""
    return b64encode(value).decode('ascii')


def verify_user_id(user_id, public_key):
    """Verify that user_id is the SHA-256 hash of the public key string."""
    return user_id.lower() == user_id_of(public_key)


def ensure_identity(user_id, public_key, ip_hash=None):
    """Store a Nostr public key on first encounter, verify match on subsequent requests.

    Returns (True, None) on success.
    Returns (False, 'auth') if public_key is missing, not a Nostr key or doesn't match.
    Returns (False, 'rate') if new-key rate limit is exceeded.
    """
    if not is_nostr_key(public_key):
        return False, 'auth'
    if not verify_user_id(user_id, public_key):
        current_app.logger.warning(f'[Identity] user_id {user_id[:8]}… does not match public key hash')
        return False, 'auth'
    if db.session.get(Identity, user_id):
        return True, None

    # New key — enforce rate limits
    if ip_hash:
        ok, msg = check_new_key_limits(ip_hash)
        if not ok:
            current_app.logger.warning(f'[Identity] new-key limit hit for {user_id[:8]}…: {msg}')
            return False, 'rate'

    try:
        identity = Identity(user_id=user_id, public_key=public_key, created_at=int(time.time()))
        db.session.add(identity)
        db.session.flush()
    except Exception:
        db.session.rollback()  # Concurrent insert — already stored
    return True, None


def get_public_key_for_user(user_id):
    identity = db.session.get(Identity, user_id)
    return identity.public_key if identity else None


def verify_signature(public_key, signature_bytes, data_bytes):
    """Schnorr (BIP-340, over SHA-256 of the data) for a 64-hex Nostr key, ECDSA P-256/SHA-256 (P1363) otherwise."""
    if is_nostr_key(public_key):
        return verify_schnorr(public_key, signature_bytes, data_bytes)
    try:
        der_bytes = b64decode(public_key)
        public_key = load_der_public_key(der_bytes)
        if not isinstance(public_key, ec.EllipticCurvePublicKey) or not isinstance(public_key.curve, ec.SECP256R1):
            return False

        # Convert P1363 (r || s) to DER format for cryptography library
        if len(signature_bytes) != 64:
            return False
        r = int.from_bytes(signature_bytes[:32], 'big')
        s = int.from_bytes(signature_bytes[32:], 'big')
        der_signature = ec_utils.encode_dss_signature(r, s)

        public_key.verify(der_signature, data_bytes, ec.ECDSA(hashes.SHA256()))
        return True
    except (InvalidSignature, ValueError, TypeError):
        return False


def verify_schnorr(public_key_hex, signature_bytes, data_bytes):
    try:
        if len(signature_bytes) != 64:
            return False
        return PublicKeyXOnly(bytes.fromhex(public_key_hex)).verify(signature_bytes, hashlib.sha256(data_bytes).digest())
    except (ValueError, TypeError):
        return False


def require_signature(user_id, signature_bytes, data_bytes):
    """Verify signature against stored public key for user_id.

    Returns (True, None) on success.
    Returns (False, error_message) on failure.
    """
    if not signature_bytes:
        return False, 'Signature required'
    public_key = get_public_key_for_user(user_id)
    if not public_key:
        return False, 'Unknown identity'
    if not is_nostr_key(public_key):
        return False, 'migrate_first'
    if not verify_signature(public_key, signature_bytes, data_bytes):
        return False, 'Invalid signature'
    g.verified_user_id = user_id
    return True, None


def header_message(chart_uuid, hv, mode, owner_key):
    return f'tc2-header\n{chart_uuid}\n{hv}\n{mode}\n{owner_key}'.encode('utf-8')


def content_message(chart_uuid, rev, ciphertext):
    return f'tc2-content\n{chart_uuid}\n{rev}\n{hashlib.sha256(ciphertext).hexdigest()}'.encode('utf-8')


def left_message(chart_uuid, left_at):
    return f'tc2-left\n{chart_uuid}\n{left_at}'.encode('utf-8')


def migration_message(old_key, nostr_key):
    return f'scc-identity-migration-v1\n{old_key}\n{nostr_key}'.encode('utf-8')


def migration_record(identity):
    return {'old_key': identity.public_key, 'nostr_key': identity.migrated_to,
            'old_sig': encode_blob(identity.migration_old_sig), 'nostr_sig': encode_blob(identity.migration_nostr_sig)}


def legacy_key_response(public_key):
    """410 for a request made with a P-256 key: the only thing it may still do is be migrated."""
    g.log_comment = 'legacy_key'
    identity = db.session.get(Identity, user_id_of(public_key)) if isinstance(public_key, str) else None
    if identity and identity.migrated_to:
        return jsonify({'error': 'This key was migrated to a Nostr key', 'migrated_to': identity.migrated_to}), 410
    return jsonify({'error': 'migrate_first'}), 410


def is_fresh(timestamp):
    return (isinstance(timestamp, int) and not isinstance(timestamp, bool)
            and abs(timestamp - int(time.time())) <= config.IDENTITY_REQUEST_MAX_AGE_SECONDS)


def signed_endpoint(write=False):
    """Version, request signature, identity registration and per-key rate limit.

    The signing key travels in X-TC2-Key; sets g.user_id and g.user_key."""
    def decorate(view):
        @wraps(view)
        def wrapper(*args, **kwargs):
            ok, err_response = check_client_version()
            if not ok:
                return err_response
            key = request.headers.get('X-TC2-Key', '')
            if not key:
                return unsigned_request_response()
            if not is_nostr_key(key):
                if _RE_USER_ID.fullmatch(key):
                    return jsonify({'error': 'X-TC2-Key must be lowercase hex'}), 400
                return legacy_key_response(key)
            user_id = user_id_of(key)
            if not is_request_signed_by(user_id, key):
                return unsigned_request_response()
            ok, reason = ensure_identity(user_id, key, _hash_ip(request.remote_addr or '0.0.0.0'))
            if not ok:
                if reason == 'rate':
                    g.log_comment = 'rate_limit: new_key_ip'
                    return jsonify({'error': 'Too many new accounts from this network; try again later'}), 429
                g.log_comment = 'bad_identity: public_key mismatch'
                return jsonify({'error': 'public key does not match user_id'}), 403
            ok, msg = check_key_rate(user_id, is_write=write)
            if not ok:
                g.log_comment = f'rate_limit: {msg}'
                return jsonify({'error': msg}), 429
            g.user_id = user_id
            g.user_key = key
            return view(*args, **kwargs)
        return wrapper
    return decorate


def signed_request_message(timestamp):
    query = request.query_string.decode('ascii')
    target = f'{request.path}?{query}' if query else request.path
    body_hash = hashlib.sha256(request.get_data()).hexdigest()
    return f'{request.method}\n{target}\n{timestamp}\n{body_hash}'.encode('utf-8')


def is_request_signed_by(user_id, public_key=None):
    try:
        timestamp = int(request.headers.get('X-Timestamp', ''))
        signature = b64decode(request.headers.get('X-Signature', ''), validate=True)
    except (ValueError, Base64Error):
        return False
    if abs(time.time() - timestamp) > config.IDENTITY_REQUEST_MAX_AGE_SECONDS:
        return False

    key = get_public_key_for_user(user_id)
    if not key and is_nostr_key(public_key) and verify_user_id(user_id, public_key):
        key = public_key
    if not is_nostr_key(key) or not verify_signature(key, signature, signed_request_message(timestamp)):
        return False

    g.verified_user_id = user_id
    g.sub_key_claim = SUB_KEY_HEADER_VALUES.get(request.headers.get('X-TC2-Sub-Key'))
    return True


def unsigned_request_response():
    g.log_comment = 'bad_identity: unsigned request'
    return jsonify({'error': 'Request signature required'}), 401
