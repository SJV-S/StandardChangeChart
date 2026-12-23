import time
from base64 import b64decode
from collections import Counter, defaultdict
from binascii import Error as Base64Error
from datetime import date, datetime, timedelta, timezone

from flask import Blueprint, request, jsonify
from sqlalchemy import and_, func, or_

from extensions import limiter
from group_models import Group
from models import db, Chart, Identity, RequestLog
from routes.helpers import verify_signature, user_id_of
import config

activity_bp = Blueprint('activity', __name__)

SECONDS_PER_DAY = 86400
PRIMARY_KEYS_ONLY_FROM_DAY = int(datetime(2026, 11, 20, tzinfo=timezone.utc).timestamp()) // SECONDS_PER_DAY


def with_migrated(public_keys):
    """The configured keys plus the Nostr key each of them migrated to."""
    rows = Identity.query.filter(Identity.user_id.in_([user_id_of(key) for key in public_keys]),
                                 Identity.migrated_to.isnot(None)).all()
    return list(public_keys) + [row.migrated_to for row in rows]


def excluded_user_ids():
    return [user_id_of(key) for key in with_migrated(config.ACTIVITY_EXCLUDED_PUBLIC_KEYS)]


def signed_message():
    query = request.query_string.decode('ascii')
    target = f'{request.path}?{query}' if query else request.path
    return f"{request.method}\n{target}\n{request.headers.get('X-Timestamp', '')}".encode('utf-8')


def is_signed_by(public_keys):
    try:
        timestamp = int(request.headers.get('X-Timestamp', ''))
        signature = b64decode(request.headers.get('X-Signature', ''), validate=True)
    except (ValueError, Base64Error):
        return False
    if abs(time.time() - timestamp) > config.SIGNED_REQUEST_MAX_AGE_SECONDS:
        return False
    message = signed_message()
    return any(verify_signature(key, signature, message) for key in public_keys)


def not_excluded(user_id_column, excluded):
    return or_(user_id_column.is_(None), user_id_column.notin_(excluded))


def is_chart_push(log):
    return and_(log.method == 'POST', log.path.in_(('/api/groups/push', '/api/charts/push', '/api/sync')), log.bytes_uploaded > 0)


def pushes_per_key_per_day(excluded):
    day = (RequestLog.timestamp // SECONDS_PER_DAY).label('day')
    return (db.session.query(RequestLog.user_id, Identity.is_sub, day, func.count())
            .select_from(RequestLog)
            .outerjoin(Identity, Identity.user_id == RequestLog.user_id)
            .filter(RequestLog.user_id.isnot(None), not_excluded(RequestLog.user_id, excluded), is_chart_push(RequestLog))
            .group_by(RequestLog.user_id, Identity.is_sub, day)
            .all())


def chart_rows(excluded):
    """(owner, is_sub, created_at, deleted_at) of every chart; one that became a group keeps the date it was made."""
    charts = {chart.chart_uuid: chart for chart in Chart.query.filter(Chart.created_by.isnot(None), not_excluded(Chart.created_by, excluded))}
    is_sub = dict(db.session.query(Identity.user_id, Identity.is_sub).all())
    rows = []
    for group in Group.query.filter_by(kind='chart'):
        owner = user_id_of(group.owner_key)
        before = charts.pop(group.chart_uuid, None)
        if owner not in excluded:
            rows.append((owner, is_sub.get(owner), before.created_at if before else group.created_at, group.deleted_at))
    return rows + [(chart.created_by, is_sub.get(chart.created_by), chart.created_at, chart.deleted_at) for chart in charts.values()]


def chart_lifespans_by_owner(rows):
    lifespans = defaultdict(list)
    owner_is_sub = {}
    for owner, is_sub, created_at, deleted_at in rows:
        lifespans[owner].append((created_at, deleted_at))
        owner_is_sub[owner] = is_sub
    return lifespans, owner_is_sub


def migrations_of_known_keys(excluded):
    """(migrated_at, is_sub) of every identity that used the server under its old key before migrating."""
    return (db.session.query(Identity.migrated_at, Identity.is_sub)
            .filter(Identity.migrated_at.isnot(None), not_excluded(Identity.user_id, excluded))
            .all())


def charts_owned_at(lifespans, moment):
    return sum(1 for created_at, deleted_at in lifespans
               if (created_at is None or created_at < moment) and (deleted_at is None or deleted_at >= moment))


def counts_key(is_sub, day):
    return day < PRIMARY_KEYS_ONLY_FROM_DAY or is_sub is False


def day_start(day):
    return datetime.fromtimestamp(day * SECONDS_PER_DAY, timezone.utc).date()


PERIODS = {
    'daily': (lambda d: d, 1),
    'weekly': (lambda d: d - timedelta(days=d.weekday()), 2),
    'monthly': (lambda d: d.replace(day=1), 4),
}
USER_MIN_CHARTS = 2


def period_table(period_start, min_pushes, activity, since_date):
    now = int(time.time())
    periods = {}
    for day in range(activity['first_day'], now // SECONDS_PER_DAY + 1):
        start = period_start(day_start(day))
        row = periods.setdefault(start, {'new_charts': 0, 'pushes': defaultdict(int), 'end': 0, 'migrations': 0})
        row['new_charts'] += activity['new_charts'].get(day, 0)
        row['end'] = min((day + 1) * SECONDS_PER_DAY, now)
    for user_id, is_sub, day, pushes in activity['push_days']:
        if counts_key(is_sub, day):
            periods[period_start(day_start(int(day)))]['pushes'][user_id] += pushes
    migration_periods = [period_start(day_start(migrated_at // SECONDS_PER_DAY))
                         for migrated_at, is_sub in activity['migrations']
                         if counts_key(is_sub, migrated_at // SECONDS_PER_DAY)]
    for start in migration_periods:
        if start in periods:
            periods[start]['migrations'] += 1
    lifespans, owner_is_sub = activity['chart_lifespans']
    return [{'start': start.isoformat(),
             'users': sum(1 for user_id, owned in lifespans.items()
                          if counts_key(owner_is_sub[user_id], (row['end'] - 1) // SECONDS_PER_DAY)
                          and charts_owned_at(owned, row['end']) >= USER_MIN_CHARTS),
             'active_users': sum(1 for user_id, pushes in row['pushes'].items()
                                 if pushes >= min_pushes
                                 and charts_owned_at(lifespans.get(user_id, ()), row['end']) >= USER_MIN_CHARTS),
             'new_charts': row['new_charts'],
             'total_charts': sum(charts_owned_at(owned, row['end']) for owned in lifespans.values()),
             'migrations': row['migrations'],
             'total_migrated': sum(1 for migrated_in in migration_periods if migrated_in <= start)}
            for start, row in sorted(periods.items())
            if period_start(since_date) <= start]


@activity_bp.get('/api/activity')
@limiter.limit(config.RATELIMIT_ACTIVITY)
def daily_activity():
    if not is_signed_by(with_migrated(config.ACTIVITY_API_PUBLIC_KEYS)):
        return jsonify({'error': 'Unauthorized'}), 401

    since = request.args.get('since')
    try:
        since_date = date.fromisoformat(since) if since else date(1970, 1, 1)
    except ValueError:
        return jsonify({'error': 'since must be YYYY-MM-DD'}), 400

    excluded = excluded_user_ids()
    charts = chart_rows(excluded)
    new_charts = Counter(created_at // SECONDS_PER_DAY for _, _, created_at, _ in charts if created_at is not None)
    push_days = pushes_per_key_per_day(excluded)
    today = int(time.time()) // SECONDS_PER_DAY
    activity = {
        'first_day': min(set(new_charts) | {int(row[2]) for row in push_days}, default=today),
        'new_charts': new_charts,
        'push_days': push_days,
        'chart_lifespans': chart_lifespans_by_owner(charts),
        'migrations': migrations_of_known_keys(excluded),
    }
    return jsonify({name: period_table(period_start, min_pushes, activity, since_date)
                    for name, (period_start, min_pushes) in PERIODS.items()})
