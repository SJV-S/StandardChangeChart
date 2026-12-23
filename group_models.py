"""Tables for protocol 8: Docs/marmot-state-sync.md, The server."""

import secrets

from models import db, ServerMeta

EPOCH_KEY = 'epoch'


class Group(db.Model):
    """A chart, contacts or team group, with its newest state"""
    __tablename__ = 'groups'

    group_id = db.Column(db.String(32), primary_key=True)
    kind = db.Column(db.String(8), nullable=False)
    chart_uuid = db.Column(db.String(36), nullable=False, default='', index=True)
    owner_key = db.Column(db.String(64), nullable=True, index=True)  # null for a team
    state = db.Column(db.Text, nullable=False)
    state_hash = db.Column(db.String(64), nullable=False)
    gv = db.Column(db.Integer, nullable=False)
    key_id = db.Column(db.String(32), nullable=False)
    deleted = db.Column(db.Boolean, nullable=False, default=False)
    last_entry = db.Column(db.Integer, nullable=False, default=0)
    answers = db.Column(db.Integer, nullable=False, default=0)
    full_entry = db.Column(db.Integer, nullable=False, default=0)  # holds the newest full state
    full_covers = db.Column(db.Integer, nullable=False, default=0)
    compacted = db.Column(db.Integer, nullable=False, default=0)  # sealed content up to this entry is gone
    created_at = db.Column(db.Integer, nullable=False)
    deleted_at = db.Column(db.Integer, nullable=True)


class GroupEntry(db.Model):
    """One entry of a group's stream"""
    __tablename__ = 'group_entries'
    __table_args__ = (
        db.Index('idx_group_entries_sender', 'sender', 'size'),
    )

    group_id = db.Column(db.String(32), primary_key=True)
    entry_id = db.Column(db.Integer, primary_key=True, autoincrement=False)
    kind = db.Column(db.String(8), nullable=False)  # owner | pieces | leave
    sender = db.Column(db.String(64), nullable=False)
    created_at = db.Column(db.BigInteger, nullable=False)  # Unix ms
    gv = db.Column(db.Integer, nullable=True)
    state = db.Column(db.Text, nullable=True)
    state_sig = db.Column(db.Text, nullable=True)
    state_hash = db.Column(db.String(64), nullable=True)
    key_id = db.Column(db.String(32), nullable=True)
    keys = db.Column(db.Text, nullable=True)
    keys_sig = db.Column(db.Text, nullable=True)
    text = db.Column(db.Text, nullable=True)  # a sealed entry's head, or a leave
    data = db.Column(db.LargeBinary, nullable=True)
    sig = db.Column(db.Text, nullable=True)
    size = db.Column(db.Integer, nullable=False, default=0)


class GroupAccess(db.Model):
    """Who a group's newest state lists: people by npub, teams by ID"""
    __tablename__ = 'group_access'

    group_id = db.Column(db.String(32), primary_key=True)
    member = db.Column(db.String(64), primary_key=True, index=True)
    is_team = db.Column(db.Boolean, nullable=False, default=False)
    role = db.Column(db.String(8), nullable=False)
    since = db.Column(db.Integer, nullable=False)
    left = db.Column(db.Boolean, nullable=False, default=False)
    team_key = db.Column(db.String(32), nullable=True)  # the team key the chart's current key is wrapped under


class GroupGone(db.Model):
    """The entry that moved someone, or a team, out of a group"""
    __tablename__ = 'group_gone'

    group_id = db.Column(db.String(32), primary_key=True)
    member = db.Column(db.String(64), primary_key=True, index=True)
    entry_id = db.Column(db.Integer, nullable=False)


class InviteAnswer(db.Model):
    """The newest accept of each member"""
    __tablename__ = 'invite_answers'

    group_id = db.Column(db.String(32), primary_key=True)
    npub = db.Column(db.String(64), primary_key=True, index=True)
    since = db.Column(db.Integer, nullable=False)
    text = db.Column(db.Text, nullable=False)
    sig = db.Column(db.Text, nullable=False)


class JoinRequest(db.Model):
    """Someone asking to join by link"""
    __tablename__ = 'join_requests'

    group_id = db.Column(db.String(32), primary_key=True)
    npub = db.Column(db.String(64), primary_key=True, index=True)
    link_id = db.Column(db.String(16), nullable=False)
    text = db.Column(db.Text, nullable=False)
    sig = db.Column(db.Text, nullable=False)
    proof = db.Column(db.String(64), nullable=False)
    created_at = db.Column(db.Integer, nullable=False)


class ContactRequest(db.Model):
    """Someone who added someone else as a contact. Goes with the answer, but for a decline, which stays without its text"""
    __tablename__ = 'contact_requests'

    recipient = db.Column(db.String(64), primary_key=True)
    sender = db.Column(db.String(64), primary_key=True, index=True)
    text = db.Column(db.Text, nullable=True)
    sig = db.Column(db.Text, nullable=True)
    declined = db.Column(db.Boolean, nullable=False, default=False)
    created_at = db.Column(db.Integer, nullable=False)


def server_epoch():
    """Changes whenever the database is restored, so that browsers know to send what it lost."""
    row = db.session.get(ServerMeta, EPOCH_KEY)
    if row is None:
        row = ServerMeta(key=EPOCH_KEY, value=secrets.token_hex(16))
        db.session.add(row)
        db.session.flush()
    return row.value
