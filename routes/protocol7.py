"""What is left of protocol 7: charts whose owner hasn't moved them to a group yet. Docs/marmot-state-sync.md, Switching."""

import time

from flask import Blueprint, current_app, g, jsonify, request

import config
from extensions import limiter
from group_models import Group
from models import Chart, ChartAccess, Identity, db
from routes.group_checks import is_id
from routes.helpers import (content_message, decode_blob, encode_blob, header_message, is_fresh, is_nostr_key, left_message,
                            migration_record, signed_endpoint, user_id_of, valid_uuid, verify_signature)

protocol7_bp = Blueprint('protocol7', __name__)

MAX_FETCH_ITEMS = 500

_last_purge = 0


def purge_expired():
    """Empty the content of charts that were deleted, or moved to a group, longer ago than the retention period."""
    global _last_purge
    now = int(time.time())
    if now - _last_purge < 86400:
        return
    _last_purge = now
    cutoff = now - config.PROTOCOL_7_RETENTION_SECONDS
    moved = db.session.query(Group.chart_uuid).filter(Group.kind == 'chart', Group.created_at < cutoff)
    Chart.query.filter(Chart.data != b'', db.or_(Chart.deleted_at < cutoff, Chart.chart_uuid.in_(moved))).update({'data': b''}, synchronize_session=False)
    db.session.commit()


def switched(chart):
    """Whether the chart's owner has made its group; others may have groups that merely name it."""
    return any(user_id_of(group.owner_key) == chart.created_by for group in Group.query.filter_by(chart_uuid=chart.chart_uuid, kind='chart'))


def migrations_for(keys):
    """The migration record of every key in `keys` that migrated, or that another key migrated to."""
    rows = {}
    for key in {k for k in keys if k}:
        if is_nostr_key(key):
            for row in Identity.query.filter(Identity.migrated_to == key):
                rows[row.user_id] = row
        else:
            row = db.session.get(Identity, user_id_of(key))
            if row and row.migrated_to:
                rows[row.user_id] = row
    return [migration_record(row) for row in rows.values()]


def chart_item(chart, access):
    keys = [chart.owner_key, chart.author_key]
    item = {
        'uuid': chart.chart_uuid, 'rev': chart.rev, 'hv': chart.hv, 'mode': chart.mode, 'owner': chart.owner_key,
        'header_sig': encode_blob(chart.header_sig) if chart.header_sig and chart.hv else None,
        'author': chart.author_key, 'content_sig': encode_blob(chart.signature) if chart.signature else None,
        'legacy': bool(chart.legacy_content), 'wrapped_key': encode_blob(access.wrapped_key) if access.wrapped_key else None,
    }
    if chart.created_by == g.user_id:
        # The owner confirms who becomes a member of the group, knowing who left and which keys became which.
        others = (db.session.query(ChartAccess, Identity).join(Identity, Identity.user_id == ChartAccess.user_id)
                  .filter(ChartAccess.chart_uuid == chart.chart_uuid, ChartAccess.user_id != g.user_id).all())
        keys += [identity.public_key for _, identity in others]
        item['left'] = [{'key': identity.public_key, 'left_at': row.left_at, 'left_sig': encode_blob(row.left_sig)}
                        for row, identity in others if row.left_at is not None and row.left_sig]
    item['migrations'] = migrations_for(keys)
    if chart.hv == 0 and chart.mode == 'deleted':
        item['tombstone'] = {'deleted_at': chart.deleted_at, 'signature': encode_blob(chart.header_sig)}
    if chart.mode != 'deleted' and chart.data:
        item['data'] = encode_blob(chart.data)
    return item


def open_chart(chart_uuid):
    """(chart, access) of a chart the caller has and that hasn't switched, else (None, None)."""
    access = db.session.get(ChartAccess, (chart_uuid, g.user_id)) if valid_uuid(chart_uuid) else None
    chart = db.session.get(Chart, chart_uuid) if access and access.left_at is None else None
    return (chart, access) if chart and not switched(chart) else (None, None)


@protocol7_bp.route('/api/charts', methods=['GET'])
@signed_endpoint()
def chart_index():
    purge_expired()
    rows = (db.session.query(Chart, ChartAccess).join(ChartAccess, Chart.chart_uuid == ChartAccess.chart_uuid)
            .filter(ChartAccess.user_id == g.user_id).all())
    charts = []
    for chart, access in rows:
        if access.left_at is not None:
            charts.append({'uuid': chart.chart_uuid, 'left_at': access.left_at, 'left_sig': encode_blob(access.left_sig)})
        elif not switched(chart):
            charts.append({'uuid': chart.chart_uuid, 'rev': chart.rev, 'hv': chart.hv, 'mode': chart.mode})
    # Some of the people on the caller's charts get their Nostr key only after a chart has moved.
    members = (db.session.query(Identity.public_key).join(ChartAccess, ChartAccess.user_id == Identity.user_id)
               .join(Chart, Chart.chart_uuid == ChartAccess.chart_uuid)
               .filter(Chart.created_by == g.user_id, ChartAccess.user_id != g.user_id, ChartAccess.left_at.is_(None)))
    return jsonify({'charts': charts, 'migrations': [migration_record(row) for row in Identity.query.filter(Identity.migrated_to.in_(members))]})


@protocol7_bp.route('/api/charts/fetch', methods=['POST'])
@signed_endpoint()
def fetch_charts():
    wanted = (request.get_json(silent=True) or {}).get('charts')
    if not isinstance(wanted, dict) or len(wanted) > MAX_FETCH_ITEMS:
        return jsonify({'error': f'charts must map at most {MAX_FETCH_ITEMS} chart ids to {{rev, hv}}'}), 400
    found = [open_chart(chart_uuid) for chart_uuid in wanted]
    items = [chart_item(chart, access) for chart, access in found if chart]
    g.bytes_downloaded = sum(len(chart.data) for chart, _ in found if chart) or None
    return jsonify({'charts': items})


def store_item(item):
    """An editor's last changes, or the owner's deletion."""
    chart, access = open_chart(item.get('uuid'))
    if chart is None:
        return 'forbidden'
    now = int(time.time())
    if item.get('header') is not None:
        header = item['header']
        if chart.created_by != g.user_id or header.get('mode') != 'deleted' or header.get('owner') != g.user_key:
            return 'forbidden'
        if header.get('hv') != chart.hv + 1:
            return 'stale'
        signature = decode_blob(header.get('sig') or '')
        if not verify_signature(g.user_key, signature, header_message(chart.chart_uuid, header['hv'], 'deleted', g.user_key)):
            return 'invalid'
        chart.hv, chart.mode, chart.owner_key, chart.header_sig = header['hv'], 'deleted', g.user_key, signature
        chart.data, chart.deleted_at = b'', now
        return 'ok'
    content = item.get('content') or {}
    if chart.mode != 'edit' or not chart.hv or access.scope == 'view':
        return 'forbidden'
    if item.get('base_rev') != chart.rev or content.get('rev') != chart.rev + 1:
        return 'stale'
    data, signature = decode_blob(content.get('data') or ''), decode_blob(content.get('sig') or '')
    if len(data) > config.MAX_CHART_SIZE_BYTES:
        return 'too_large'
    if content.get('author') != g.user_key or not verify_signature(g.user_key, signature, content_message(chart.chart_uuid, content['rev'], data)):
        return 'invalid'
    chart.data, chart.rev, chart.signature, chart.author_key, chart.legacy_content = data, content['rev'], signature, g.user_key, False
    chart.last_modified = now
    g.bytes_uploaded = getattr(g, 'bytes_uploaded', 0) + len(data)
    return 'ok'


@protocol7_bp.route('/api/charts/push', methods=['POST'])
@limiter.limit(config.RATELIMIT_GROUP_WRITE)
@signed_endpoint(write=True)
def push_charts():
    items = (request.get_json(silent=True) or {}).get('items')
    if not isinstance(items, list) or not items:
        return jsonify({'error': 'items must be a non-empty list'}), 400
    results = []
    for item in items:
        try:
            status = store_item(item)
        except (ValueError, TypeError, KeyError, AttributeError):
            status = 'invalid'
        results.append({'uuid': item.get('uuid') if isinstance(item, dict) else None, 'status': status})
    db.session.commit()
    return jsonify({'results': results})


@protocol7_bp.route('/api/charts/<chart_uuid>/access', methods=['DELETE'])
@limiter.limit(config.RATELIMIT_API_DELETE)
@signed_endpoint()
def leave_chart(chart_uuid):
    body = request.get_json(silent=True) or {}
    left_at = body.get('left_at')
    if not valid_uuid(chart_uuid) or not is_fresh(left_at):
        return jsonify({'error': 'left_at must be current Unix seconds'}), 400
    signature = decode_blob(body.get('sig') or '')
    if not verify_signature(g.user_key, signature, left_message(chart_uuid, left_at)):
        return jsonify({'error': 'Invalid signature'}), 403
    access = db.session.get(ChartAccess, (chart_uuid, g.user_id))
    if access and access.left_at is None:
        access.left_at, access.left_sig, access.wrapped_key = left_at, signature, b''
        db.session.commit()
    return jsonify({'left_at': access.left_at if access else left_at})


@protocol7_bp.route('/api/sync/verify-fail', methods=['POST'])
@limiter.limit(config.RATELIMIT_VERIFY_FAIL)
@signed_endpoint()
def report_verify_fail():
    """Diagnostic report of something a browser didn't accept; nothing else happens."""
    body = request.get_json(silent=True) or {}
    group, reason = body.get('group'), str(body.get('reason', 'unknown'))[:120]
    if not is_id(group):
        return jsonify({'error': 'Invalid format'}), 400
    current_app.logger.warning(f'[Sync] Client verify failed for group {group[:8]}… ({reason}) user={g.user_id[:8]}…')
    g.log_comment = f'verify_fail: {reason[:60]}'
    return '', 204
