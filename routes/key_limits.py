"""
Per-key enforcement: storage quotas, rate limits, and new-key rate limits.

All functions return (ok: bool, error_message: str | None).
Routes call these before processing writes/reads.
"""

import time

from sqlalchemy import func

from gallery_models import PublicImage, PublishedChart
from group_models import Group, GroupAccess, GroupEntry
from models import db, Identity, Chart, RequestLog
import config


def check_new_key_limits(ip_hash):
    """Enforce per-IP limit when creating a new Identity.

    - Per-IP cap: max NEW_KEYS_PER_IP_PER_HOUR distinct new user_ids from one IP per hour
    """
    one_hour_ago = int(time.time()) - 3600

    # Per-IP new-key rate: count distinct user_ids first seen from this ip_hash in the last hour.
    ip_new_keys = (
        db.session.query(func.count(func.distinct(RequestLog.user_id)))
        .join(Identity, RequestLog.user_id == Identity.user_id)
        .filter(
            RequestLog.ip_hash == ip_hash,
            Identity.created_at > one_hour_ago,
        )
        .scalar()
    )
    if ip_new_keys >= config.NEW_KEYS_PER_IP_PER_HOUR:
        return False, 'Too many new keys from this network; try again later'

    return True, None


def check_group_quota(npub, user_id, size, reserve=False):
    """Whether `size` more bytes fit this identity's storage. Every entry counts, states and keys too, against whoever sent it, and so do published copies and images.

    With `reserve` a full account gets a little more, so that it can still remove people and compact."""
    used = db.session.query(func.coalesce(func.sum(GroupEntry.size), 0)).filter(GroupEntry.sender == npub).scalar()
    used += (db.session.query(func.coalesce(func.sum(func.length(Chart.data)), 0))
             .filter(Chart.created_by == user_id, Chart.chart_uuid.notin_(db.session.query(Group.chart_uuid))).scalar())
    used += db.session.query(func.coalesce(func.sum(PublishedChart.size), 0)).filter(PublishedChart.owner_key == npub).scalar()
    used += db.session.query(func.coalesce(func.sum(PublicImage.size), 0)).filter(PublicImage.owner_key == npub).scalar()
    age_days = max((time.time() - db.session.get(Identity, user_id).created_at) / 86400, 1)
    limit = min(age_days * config.PER_KEY_STORAGE_RATE_BYTES, config.PER_KEY_STORAGE_LIMIT_BYTES)
    if used + size > limit + (config.PER_KEY_STORAGE_RESERVE_BYTES if reserve else 0):
        return False, 'Storage quota exceeded'
    return True, None


def check_chart_limit(npub):
    if Group.query.filter_by(owner_key=npub, kind='chart', deleted=False).count() >= config.PER_KEY_CHART_LIMIT:
        return False, 'Chart limit exceeded'
    return True, None


def check_team_limit(npub):
    if GroupAccess.query.filter_by(member=npub, role='admin', left=False).count() >= config.MAX_TEAMS_PER_KEY:
        return False, 'Team limit exceeded'
    return True, None


def check_owner_entry_rate(group_id, npub):
    """Readers keep every state of a group, so one person can't add them without end."""
    since = int((time.time() - 86400) * 1000)
    today = GroupEntry.query.filter(GroupEntry.group_id == group_id, GroupEntry.kind == 'owner', GroupEntry.sender == npub, GroupEntry.created_at > since).count()
    if today >= config.MAX_OWNER_ENTRIES_PER_DAY:
        return False, 'Too many changes to this group today'
    return True, None


def check_key_rate(user_id, is_write):
    """Enforce per-key request rate limit (writes or reads per minute).

    Writes are identified by bytes_uploaded being set on previous requests.
    Reads count all requests (since the read limit is the overall ceiling).
    """
    one_minute_ago = int(time.time()) - 60

    filters = [RequestLog.user_id == user_id, RequestLog.timestamp > one_minute_ago, RequestLog.status != 429]
    if is_write:
        filters.append(RequestLog.bytes_uploaded.isnot(None))

    count = RequestLog.query.filter(*filters).count()

    limit = config.PER_KEY_WRITE_LIMIT_PER_MINUTE if is_write else config.PER_KEY_READ_LIMIT_PER_MINUTE
    if count >= limit:
        return False, 'Per-key rate limit exceeded'

    return True, None


def check_secret_link_rate(user_id):
    """Enforce per-key rate limit on SecretLink creation (writes only — redemption is unauthenticated).

    Scoped to the /api/secret-link path specifically, so it doesn't share a
    budget with unrelated chart sync activity from the same key.
    """
    one_minute_ago = int(time.time()) - 60

    count = RequestLog.query.filter(
        RequestLog.user_id == user_id,
        RequestLog.timestamp > one_minute_ago,
        RequestLog.path.like('/api/secret-link%'),
        RequestLog.status != 429,
    ).count()

    if count >= config.PER_KEY_SECRET_LINK_LIMIT_PER_MINUTE:
        return False, 'Per-key secret-link rate limit exceeded'

    return True, None
