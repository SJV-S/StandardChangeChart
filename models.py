"""
Database Models for SCC Server Storage

SQLAlchemy models supporting both SQLite and PostgreSQL.
Schema based on PWA_SYNC_PROPOSAL.md
"""

from flask_sqlalchemy import SQLAlchemy

db = SQLAlchemy()


class Chart(db.Model):
    """Encrypted chart data storage"""
    __tablename__ = 'charts'

    chart_uuid = db.Column(db.String(36), primary_key=True)
    data = db.Column(db.LargeBinary, nullable=False)  # Encrypted chart JSON
    last_modified = db.Column(db.Integer, nullable=False)  # Client timestamp (unencrypted metadata)
    signature = db.Column(db.LargeBinary, nullable=True)  # ECDSA signature of encrypted data
    created_by = db.Column(db.String(64), nullable=True, index=True)  # owner's user_id (quota attribution)
    rev = db.Column(db.Integer, nullable=False, default=1)
    hv = db.Column(db.Integer, nullable=False, default=0)
    mode = db.Column(db.String(8), nullable=True)  # private | view | edit | deleted; null until the owner signs a header
    owner_key = db.Column(db.Text, nullable=True)
    header_sig = db.Column(db.LargeBinary, nullable=True)
    author_key = db.Column(db.Text, nullable=True)
    legacy_content = db.Column(db.Boolean, nullable=False, default=False)  # pre-v6 blob: no AAD, signature over the raw ciphertext
    deleted_at = db.Column(db.Integer, nullable=True)
    created_at = db.Column(db.Integer, nullable=True)  # server time of first push; null for charts created before this column

    # Relationships
    access_entries = db.relationship('ChartAccess', back_populates='chart', cascade='all, delete-orphan')
    share_link = db.relationship('ShareLink', back_populates='chart', cascade='all, delete-orphan', uselist=False)



class ChartAccess(db.Model):
    """Access control - who can decrypt which charts"""
    __tablename__ = 'chart_access'

    chart_uuid = db.Column(db.String(36), db.ForeignKey('charts.chart_uuid'), primary_key=True)
    user_id = db.Column(db.String(64), primary_key=True, index=True)  # SHA256 of user's public key
    wrapped_key = db.Column(db.LargeBinary, nullable=False)  # chart_key wrapped with user's key
    scope = db.Column(db.String(64), nullable=True)           # null = owner or pre-v6 member, else 'view' / 'edit'
    left_at = db.Column(db.Integer, nullable=True)
    left_sig = db.Column(db.LargeBinary, nullable=True)

    chart = db.relationship('Chart', back_populates='access_entries')



class Identity(db.Model):
    """Maps user_id (SHA-256 of public key) to the public key: 64-hex Nostr, or base64 SPKI P-256 for old rows"""
    __tablename__ = 'identities'
    __table_args__ = (
        db.Index('idx_identities_migrated_to', 'migrated_to'),
    )

    user_id = db.Column(db.String(64), primary_key=True)
    public_key = db.Column(db.Text, nullable=False)
    ecdh_public_key = db.Column(db.Text, nullable=True)
    created_at = db.Column(db.Integer, nullable=False)
    is_sub = db.Column(db.Boolean, nullable=True)  # client's unverifiable claim; metrics only
    migrated_to = db.Column(db.Text, nullable=True)
    migration_old_sig = db.Column(db.LargeBinary, nullable=True)
    migration_nostr_sig = db.Column(db.LargeBinary, nullable=True)
    migrated_at = db.Column(db.Integer, nullable=True)  # null on a row created already migrated


class ShareLink(db.Model):
    """Wrapped key for share-link access (anyone with the URL)"""
    __tablename__ = 'share_links'

    chart_uuid = db.Column(db.String(36), db.ForeignKey('charts.chart_uuid'), primary_key=True)
    wrapped_key = db.Column(db.LargeBinary, nullable=False)  # chart_key wrapped with share-derived key
    created_at = db.Column(db.Integer, nullable=False)  # Unix seconds
    join_token_hash = db.Column(db.String(64), nullable=True)  # SHA-256 hex of shareSecret
    scope = db.Column(db.String(8), nullable=True)  # 'view' or 'edit'

    chart = db.relationship('Chart', back_populates='share_link')


class RequestLog(db.Model):
    """Telemetry: one row per HTTP request"""
    __tablename__ = 'request_logs'
    __table_args__ = (
        db.Index('idx_request_logs_user_timestamp', 'user_id', 'timestamp'),
    )

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    timestamp = db.Column(db.Integer, nullable=False)
    ip_hash = db.Column(db.String(64), nullable=False)
    method = db.Column(db.String(8), nullable=False)
    path = db.Column(db.String(256), nullable=False)
    status = db.Column(db.Integer, nullable=False)
    user_id = db.Column(db.String(64), nullable=True)
    chart_uuid = db.Column(db.String(36), nullable=True)
    bytes_uploaded = db.Column(db.Integer, nullable=True)  # total encrypted bytes written in this request
    bytes_downloaded = db.Column(db.Integer, nullable=True)  # total encrypted bytes sent in this request
    comment = db.Column(db.String(256), nullable=True)


class SecretLink(db.Model):
    """Generic one-time-use encrypted dead-drop, keyed by link_id.

    Used by account link (transfer identity to a new device) and
    shared-identity (share a sub-identity like a shared folder) — both share the same crypto
    shape: random link_id + link_secret, HKDF-derived key, encrypted payload
    the server can't decrypt. `purpose` distinguishes them for domain
    separation in key derivation. `created_by_user_id` records who minted the
    row (needed to enforce a per-key pending-row cap) — this does not weaken
    the zero-knowledge property, since the server still never sees the payload
    contents or who will redeem it; redemption itself stays unauthenticated.
    """
    __tablename__ = 'secret_links'
    __table_args__ = (
        db.Index('idx_secret_links_creator', 'created_by_user_id'),
    )

    link_id = db.Column(db.String(36), primary_key=True)
    purpose = db.Column(db.String(32), nullable=False)
    encrypted_blob = db.Column(db.LargeBinary, nullable=True)
    created_at = db.Column(db.Integer, nullable=False)  # Unix seconds
    ttl_seconds = db.Column(db.Integer, nullable=False)
    created_by_user_id = db.Column(db.String(64), nullable=False)




class Feedback(db.Model):
    """User feedback submissions — one row per table entry in the feedback form"""
    __tablename__ = 'feedback'

    id = db.Column(db.Integer, primary_key=True, autoincrement=True)
    submitted_at = db.Column(db.Integer, nullable=False)  # Unix seconds, server-generated
    tried = db.Column(db.Text, nullable=True)
    experienced = db.Column(db.Text, nullable=True)
    suggestion = db.Column(db.Text, nullable=True)


class ServerMeta(db.Model):
    """Key-value store for server-side metadata (schema version, etc.)"""
    __tablename__ = 'server_meta'

    key = db.Column(db.String(64), primary_key=True)
    value = db.Column(db.String(256), nullable=False)


# Bump this when the data schema is incompatible with old stored data.
# init_db() wipes all user data tables and resets to this version automatically.
SERVER_SCHEMA_VERSION = 2

# Tables that hold user data derived from the crypto scheme.
# Wiped on schema version bump. Preserved: request_logs, feedback, server_meta.
_DATA_TABLES = [
    'join_requests',
    'invite_answers',
    'group_gone',
    'group_access',
    'group_entries',
    'groups',
    'chart_access',
    'share_links',
    'secret_links',
    'charts',
    'identities',
]


def _migrate_columns(app):
    """Add columns that may be missing from older schemas."""
    migrations = [
        ('request_logs', 'comment', 'VARCHAR(256)'),
        ('request_logs', 'chart_uuid', 'VARCHAR(36)'),
        ('request_logs', 'bytes_downloaded', 'INTEGER'),
        ('request_logs', 'bytes_uploaded', 'INTEGER'),
        ('share_links', 'join_token_hash', 'VARCHAR(64)'),
        ('charts', 'created_by', 'VARCHAR(64)'),
        ('charts', 'signature', 'BLOB'),
        # v2 identity redesign
        ('identities', 'ecdh_public_key', 'TEXT'),
        ('identities', 'is_sub', 'BOOLEAN'),
        ('chart_access', 'scope', 'VARCHAR(64)'),
        ('secret_links', 'created_by_user_id', 'VARCHAR(64)'),
        ('charts', 'rev', 'INTEGER NOT NULL DEFAULT 1'),
        ('charts', 'hv', 'INTEGER NOT NULL DEFAULT 0'),
        ('charts', 'mode', 'VARCHAR(8)'),
        ('charts', 'owner_key', 'TEXT'),
        ('charts', 'header_sig', 'BLOB'),
        ('charts', 'author_key', 'TEXT'),
        ('charts', 'legacy_content', 'BOOLEAN NOT NULL DEFAULT TRUE'),
        ('charts', 'deleted_at', 'INTEGER'),
        ('chart_access', 'left_at', 'INTEGER'),
        ('chart_access', 'left_sig', 'BLOB'),
        ('share_links', 'scope', 'VARCHAR(8)'),
        ('charts', 'created_at', 'INTEGER'),
        ('identities', 'migrated_to', 'TEXT'),
        ('identities', 'migration_old_sig', 'BLOB'),
        ('identities', 'migration_nostr_sig', 'BLOB'),
        ('identities', 'migrated_at', 'INTEGER'),
        ('public_images', 'png', 'BLOB'),
    ]
    blob = 'BYTEA' if db.engine.dialect.name == 'postgresql' else 'BLOB'
    for table, column, col_type in migrations:
        col_type = col_type.replace('BLOB', blob)
        try:
            db.session.execute(db.text(f'ALTER TABLE {table} ADD COLUMN {column} {col_type}'))
            db.session.commit()
            app.logger.info(f'Added column {table}.{column}')
        except Exception:
            db.session.rollback()  # already exists
    db.session.execute(db.text('CREATE INDEX IF NOT EXISTS idx_identities_migrated_to ON identities (migrated_to)'))
    db.session.commit()


def _drop_feedback_author(app):
    """Feedback is anonymous: older databases kept the sender's user_id with it."""
    with db.engine.connect() as connection:
        if all(column['name'] != 'user_id' for column in db.inspect(connection).get_columns('feedback')):
            return
        if db.engine.dialect.name == 'postgresql':
            connection.execute(db.text('ALTER TABLE feedback DROP COLUMN IF EXISTS user_id'))
        else:
            kept = ', '.join(Feedback.__table__.columns.keys())
            connection.exec_driver_sql('PRAGMA secure_delete = ON')
            connection.exec_driver_sql('BEGIN IMMEDIATE')
            Feedback.__table__.to_metadata(db.MetaData(), name='feedback_new').create(connection)
            connection.exec_driver_sql(f'INSERT INTO feedback_new ({kept}) SELECT {kept} FROM feedback')
            connection.exec_driver_sql('DROP TABLE feedback')
            connection.exec_driver_sql('ALTER TABLE feedback_new RENAME TO feedback')
        connection.commit()
        app.logger.info('Dropped column feedback.user_id')


def _check_schema_version(app):
    """Auto-wipe user data tables when SERVER_SCHEMA_VERSION has been bumped."""
    row = db.session.get(ServerMeta, 'schema_version')

    if row is None:
        # No version row yet. Could be a fresh DB or a legacy DB that predates server_meta.
        # Distinguish by checking whether identities already has rows.
        try:
            legacy_count = db.session.execute(db.text('SELECT COUNT(*) FROM identities')).scalar()
        except Exception:
            legacy_count = 0

        if legacy_count == 0:
            # Truly fresh DB — stamp and return.
            db.session.add(ServerMeta(key='schema_version', value=str(SERVER_SCHEMA_VERSION)))
            db.session.commit()
            app.logger.info(f'[DB] Schema version initialized to {SERVER_SCHEMA_VERSION}')
            return

        # Legacy DB (predates server_meta) — treat as version 1 and fall through to wipe.
        stored = 1
        app.logger.warning(f'[DB] Legacy DB detected (no server_meta row, {legacy_count} identities)')
    else:
        stored = int(row.value)

    app.logger.info(f'[DB] Schema version: stored={stored}, expected={SERVER_SCHEMA_VERSION}')

    if stored < SERVER_SCHEMA_VERSION:
        app.logger.warning(
            f'[DB] Schema version mismatch ({stored} → {SERVER_SCHEMA_VERSION}): '
            'wiping user data tables'
        )
        for table in _DATA_TABLES:
            try:
                db.session.execute(db.text(f'DELETE FROM {table}'))
            except Exception as e:
                app.logger.warning(f'[DB] Could not clear {table}: {e}')
        if row is None:
            db.session.add(ServerMeta(key='schema_version', value=str(SERVER_SCHEMA_VERSION)))
        else:
            row.value = str(SERVER_SCHEMA_VERSION)
        db.session.commit()
        app.logger.info(f'[DB] Data tables cleared. Schema version → {SERVER_SCHEMA_VERSION}')


def _verifying_user(candidates, signature, message):
    from routes.helpers import verify_signature
    for user_id in candidates:
        identity = db.session.get(Identity, user_id)
        if identity and signature and verify_signature(identity.public_key, signature, message):
            return identity
    return None


def _migrate_sync_v6(app):
    """Pre-v6 rows: record each blob's author, and turn signed tombstones into deleted chart rows."""
    from base64 import b64decode
    for chart in Chart.query.filter(Chart.legacy_content.is_(True), Chart.author_key.is_(None)).all():
        candidates = [chart.created_by] + [a.user_id for a in chart.access_entries]
        author = _verifying_user(candidates, chart.signature, chart.data)
        if author:
            chart.author_key = author.public_key
    db.session.commit()

    try:
        rows = db.session.execute(db.text(
            'SELECT chart_uuid, user_id, deleted_at, signature FROM chart_tombstones')).fetchall()
    except Exception:
        db.session.rollback()
        return
    by_chart = {}
    for chart_uuid, user_id, deleted_at, signature in rows:
        if signature:
            by_chart.setdefault((chart_uuid, deleted_at, signature), []).append(user_id)
    converted = 0
    for (chart_uuid, deleted_at, signature), user_ids in by_chart.items():
        if db.session.get(Chart, chart_uuid):
            continue
        message = f'tombstone\n{chart_uuid}\n{deleted_at}'.encode('utf-8')
        try:
            signature_bytes = b64decode(signature)
        except ValueError:
            continue
        owner = _verifying_user(user_ids, signature_bytes, message)
        if not owner:
            continue
        db.session.add(Chart(chart_uuid=chart_uuid, data=b'', last_modified=deleted_at, created_by=owner.user_id,
                             rev=0, hv=0, mode='deleted', deleted_at=deleted_at, header_sig=signature_bytes,
                             legacy_content=False))
        db.session.add(ChartAccess(chart_uuid=chart_uuid, user_id=owner.user_id, wrapped_key=b''))
        converted += 1
    db.session.execute(db.text('DROP TABLE chart_tombstones'))
    db.session.commit()
    app.logger.info(f'[DB] Converted {converted} signed tombstones to deleted chart rows')


def init_db(app):
    """Initialize database with app context"""
    db.init_app(app)
    with app.app_context():
        db.create_all()
        _migrate_columns(app)
        _drop_feedback_author(app)
        _check_schema_version(app)
        _migrate_sync_v6(app)

        if 'sqlite' in app.config['SQLALCHEMY_DATABASE_URI']:
            db.session.execute(db.text('PRAGMA journal_mode=WAL'))
            db.session.commit()