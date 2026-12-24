import os

DEVELOPER_MODE = True
APP_VERSION = '0.14.17'
APP_NAME = 'Standard Change Chart'
SOURCE_URL = 'https://github.com/SJV-S/StandardChangeChart'  # the AGPL asks a changed version to link to its own source

# --- Load .env file ---
_env_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.env')
if os.path.exists(_env_path):
    with open(_env_path) as _f:
        for _line in _f:
            _line = _line.strip()
            if _line and not _line.startswith('#') and '=' in _line:
                _key, _val = _line.split('=', 1)
                os.environ.setdefault(_key.strip(), _val.strip())


def env_list(name):
    return [item.strip() for item in os.environ.get(name, '').split(',') if item.strip()]


# --- Telemetry ---
if DEVELOPER_MODE:
    IP_HASH_SECRET = os.environ.get('IP_HASH_SECRET', 'dev-insecure-key')
else:
    IP_HASH_SECRET = os.environ.get('IP_HASH_SECRET')
    if not IP_HASH_SECRET:
        raise RuntimeError('IP_HASH_SECRET must be set in .env for production')

# --- Agent keys ---
# Comma-separated public keys. With none, nobody can read activity or feedback over the API.
ACTIVITY_API_PUBLIC_KEYS = env_list('ACTIVITY_API_PUBLIC_KEYS')
ACTIVITY_EXCLUDED_PUBLIC_KEYS = env_list('ACTIVITY_EXCLUDED_PUBLIC_KEYS')
FEEDBACK_API_PUBLIC_KEYS = env_list('FEEDBACK_API_PUBLIC_KEYS')
SIGNED_REQUEST_MAX_AGE_SECONDS = 60
IDENTITY_REQUEST_MAX_AGE_SECONDS = 300

# --- Database ---
DATABASE_URL = os.environ.get('DATABASE_URL', 'sqlite:///scc_charts.db')
# Handle postgres:// URLs that need postgresql:// prefix
if DATABASE_URL.startswith('postgres://'):
    DATABASE_URL = DATABASE_URL.replace('postgres://', 'postgresql://', 1)

SQLALCHEMY_TRACK_MODIFICATIONS = False

# --- Secret Link (generic dead-drop: account link, temp login, shared-identity) ---
MAX_SECRET_LINK_TTL_SECONDS = 3600  # ceiling; clients request a shorter ttl_seconds per purpose
MAX_SECRET_LINK_BLOB_SIZE_BYTES = 32 * 1024
SECRET_LINK_MAX_PENDING_PER_KEY = 20  # un-expired rows per signing key

# --- Per-Key Limits ---
MAX_CHART_SIZE_BYTES = 2 * 1024 * 1024  # per encrypted chart blob
PROTOCOL_7_RETENTION_SECONDS = 365 * 24 * 3600  # content of charts deleted under protocol 7, or moved to a group
PER_KEY_STORAGE_LIMIT_BYTES = 50 * 1024 * 1024
PER_KEY_STORAGE_RATE_BYTES = 5 * 1024 * 1024  # per day since the key was first seen
PER_KEY_STORAGE_RESERVE_BYTES = 4 * 1024 * 1024  # what a full account can still use to remove people and compact
PER_KEY_CHART_LIMIT = 2500
PER_KEY_WRITE_LIMIT_PER_MINUTE = 30
PER_KEY_READ_LIMIT_PER_MINUTE = 120
PER_KEY_SECRET_LINK_LIMIT_PER_MINUTE = 5
NEW_KEYS_PER_IP_PER_HOUR = 60  # a whole team can join from one school


# --- Service Worker ---
SW_CACHE_HEADERS = {'Cache-Control': 'no-store'}

# --- WebSocket ---
CORS_ALLOWED_ORIGINS = '*'

# --- AI manual ---
MANUAL_ORIGIN = 'https://scc.pigeondev.net'  # as written in scc-manual-ai-prompt.md; each server puts its own address there

# --- Secret links (share, account and identity invite links) ---
# Comma-separated link.host=https://website pairs.
SECRET_LINK_HOSTS = dict(pair.split('=', 1) for pair in env_list('SECRET_LINK_HOSTS'))
if DEVELOPER_MODE:
    SECRET_LINK_HOSTS['link.localhost:5002'] = 'http://localhost:5002'

# --- Embed Mode (Mode 4: host app iframes /embed/chart, owns persistence) ---
# Comma-separated scheme://host[:port] origins, no path.
EMBED_ALLOWED_ORIGINS = env_list('EMBED_ALLOWED_ORIGINS')

# --- IP Rate Limiting ---
# A school shares one address, so these are far above what one person needs; the per-key limits count each identity.
RATELIMIT_DEFAULT = '600/minute'
RATELIMIT_GROUP_WRITE = '300/minute'
RATELIMIT_GROUP_JOIN = '30/minute'
RATELIMIT_API_DELETE = '10/minute'
RATELIMIT_SECRET_LINK = '5/minute'
RATELIMIT_SECRET_LINK_REDEEM = '20/minute'
RATELIMIT_VERIFY_FAIL = '20/minute'
RATELIMIT_IDENTITY_MIGRATE = '20/minute'
RATELIMIT_FEEDBACK = '10/hour'
RATELIMIT_ACTIVITY = '30/minute'
RATELIMIT_GALLERY_READ = '300/minute'
RATELIMIT_STORAGE_URI = 'memory://'
MAX_CONTENT_LENGTH = 16 * 1024 * 1024  # 16 MB

# --- Groups (protocol 8) ---
CURRENT_SCHEMA_VERSION = 34  # as in jsonBackwardsCompatibility.js; bump_version.sh refuses to run when they differ
MAX_TEAM_MEMBERS = 200
MAX_CHART_MEMBERS = 200  # people listed one by one; a team counts as one of MAX_CHART_TEAMS
MAX_CHART_TEAMS = 50
MAX_LINKS = 50
MAX_JOIN_REQUESTS_PER_LINK = 100
MAX_TEAMS_PER_KEY = 100  # that someone is an admin of
MAX_OWNER_ENTRIES_PER_DAY = 300  # by one person in one group
MAX_CONTACT_REQUESTS = 100  # by one account: those declined, and those unanswered for less than CONTACT_REQUEST_DAYS
CONTACT_REQUEST_DAYS = 90
MAX_CONTACT_REQUESTS_LISTED = 100
MAX_INVITES_LISTED = 500  # unanswered ones, taking turns between the people who sent them

# --- Public galleries ---
MAX_GALLERY_CHARTS = 200
MAX_GALLERIES_PER_KEY = 100

# --- Dev server ---
DEV_HOST = '0.0.0.0'
DEV_PORT = 5002
