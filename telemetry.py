"""
Request telemetry — logs hashed IP, route, and available identifiers.
Raw IPs are never stored; they are HMAC-SHA256 hashed before writing.

Suspicious activity comments
-----------------------------
Routes set g.log_comment to annotate the RequestLog.comment column when
a request fails a security check. Server-set comments take priority over
client-provided ones. Current prefixes:

  bad_sig: {err}                     Invalid/missing ECDSA signature
  bad_identity: public_key mismatch  user_id does not match SHA-256(public_key)
  rate_limit: new_key_ip             Too many new identities from one IP
  rate_limit: {msg}                  Per-key request rate exceeded
  rate_limit: {description}          Flask-Limiter decorator limit exceeded
  groups: {statuses}                 Items of a group push that were refused
  join: {status}                     A request to join by link that was refused
  embed_origin: {origin}             Host site's ?origin= on an /embed/chart load
  embed_precache                     Service worker caching /embed/chart, not an embed
  embed_no_origin                    /embed/chart opened without ?origin=
"""

import hmac
import hashlib
import time
import re

from flask import g, request
from models import db, Identity, RequestLog
import config

_UUID_RE = re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', re.I)


def _hash_ip(ip):
    return hmac.new(
        config.IP_HASH_SECRET.encode(),
        ip.encode(),
        hashlib.sha256,
    ).hexdigest()


def _extract_chart_uuid():
    """Try URL path first, then JSON body."""
    match = _UUID_RE.search(request.path)
    if match:
        return match.group(0)
    if request.is_json:
        body = request.get_json(silent=True)
        chart_uuid = body.get('chart_uuid') if isinstance(body, dict) else None
        if isinstance(chart_uuid, str) and _UUID_RE.fullmatch(chart_uuid):
            return chart_uuid
    return None


def _extract_comment():
    if request.is_json:
        body = request.get_json(silent=True)
        if body and isinstance(body, dict) and body.get('comment'):
            # A row the database refuses would leave the request out of the rate limits.
            return str(body['comment'])[:256].encode('utf-8', 'replace').decode('utf-8').replace('\x00', ' ')
    return None


_LOG_PREFIXES = (
    '/api/sync',
    '/api/chart',
    '/api/groups',
    '/api/galleries',
    '/api/public-links',
    '/api/secret-link',
    '/api/identity',
    '/api/version-notice',
    '/embed/chart',
)


def log_request(response):
    """after_request handler — only logs requests to known API routes."""
    path = request.path
    if request.method == 'OPTIONS' or not any(path.startswith(p) for p in _LOG_PREFIXES):
        return response

    try:
        entry = RequestLog(
            timestamp=int(time.time()),
            ip_hash=_hash_ip(request.remote_addr or '0.0.0.0'),
            method=request.method,
            path=request.path[:256],
            status=response.status_code,
            user_id=getattr(g, 'verified_user_id', None),
            chart_uuid=_extract_chart_uuid(),
            bytes_uploaded=getattr(g, 'bytes_uploaded', None),
            bytes_downloaded=getattr(g, 'bytes_downloaded', None),
            comment=getattr(g, 'log_comment', None) or _extract_comment(),
        )
        db.session.add(entry)
        sub_key_claim = getattr(g, 'sub_key_claim', None)
        if entry.user_id and sub_key_claim is not None:
            Identity.query.filter_by(user_id=entry.user_id).update({'is_sub': sub_key_claim})
        db.session.commit()
    except Exception:
        db.session.rollback()
    return response
