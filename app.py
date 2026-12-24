import os
import time

from flask import Flask, render_template, request, jsonify, send_from_directory, make_response, g, redirect
from flask_limiter.errors import RateLimitExceeded
from flask_socketio import join_room, leave_room
from werkzeug.middleware.proxy_fix import ProxyFix

import gallery_models  # noqa: F401  its tables are created with the others
import group_models  # noqa: F401
from cors import init_cors
from models import init_db
from extensions import limiter, socketio
from telemetry import log_request
from routes.helpers import valid_user_id, decode_blob, require_signature, ACCEPTED_CLIENT_VERSIONS, TC2_VERSION
import config

app = Flask(__name__)

app.config['SQLALCHEMY_DATABASE_URI'] = config.DATABASE_URL
app.config['SQLALCHEMY_TRACK_MODIFICATIONS'] = config.SQLALCHEMY_TRACK_MODIFICATIONS
app.config['MAX_CONTENT_LENGTH'] = config.MAX_CONTENT_LENGTH
app.config['RATELIMIT_DEFAULT'] = config.RATELIMIT_DEFAULT
app.config['RATELIMIT_STORAGE_URI'] = config.RATELIMIT_STORAGE_URI
app.config['APP_VERSION'] = config.APP_VERSION
app.config['APP_NAME'] = config.APP_NAME


@app.context_processor
def inject_app_name():
    return dict(app_name=config.APP_NAME, app_version=config.APP_VERSION, source_url=config.SOURCE_URL)


def may_connect(origin):
    """An extension's pages have an origin of their own, another one in every browser. Joining a room takes a signature anyway."""
    allowed = config.CORS_ALLOWED_ORIGINS
    return '*' in allowed or origin in allowed or (origin or '').startswith(('chrome-extension://', 'moz-extension://'))


socketio.init_app(app, cors_allowed_origins=may_connect)
# Before the limiter, so that preflights don't count towards the rate limits.
init_cors(app)
limiter.init_app(app)

# Must wrap after socketio.init_app so Socket.IO requests also get the client IP.
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1)

# Initialize database
init_db(app)

# Register blueprints
from routes.groups import groups_bp
from routes.protocol7 import protocol7_bp
from routes.secret_links import secret_links_bp
from routes.feedback import feedback_bp
from routes.embed import embed_bp
from routes.agent_info import agent_info_bp
from routes.activity import activity_bp
from routes.identity import identity_bp
from routes.galleries import galleries_bp
from routes.public_links import public_links_bp

app.register_blueprint(groups_bp)
app.register_blueprint(protocol7_bp)
app.register_blueprint(secret_links_bp)
app.register_blueprint(feedback_bp)
app.register_blueprint(embed_bp)
app.register_blueprint(activity_bp)
app.register_blueprint(identity_bp)
app.register_blueprint(galleries_bp)
app.register_blueprint(public_links_bp)
app.register_blueprint(agent_info_bp)


@app.before_request
def redirect_secret_link_host():
    website = config.SECRET_LINK_HOSTS.get(request.host)
    if website:
        return redirect(website + (request.full_path if request.query_string else request.path), code=302)


@app.before_request
def reject_old_protocol():
    """Old clients get the upgrade hint even from endpoints that no longer exist."""
    version = request.headers.get('X-TC2-Version')
    if version is not None and request.path.startswith('/api/') and \
            (not version.isdigit() or int(version) not in ACCEPTED_CLIENT_VERSIONS):
        g.log_comment = f'old_protocol: {version[:8]}'
        return jsonify({'error': f'Client upgrade required (expected version {TC2_VERSION}). '
                                 f'Agents: re-download /api/agent-skill and read /api/agent-info'}), 426


@app.after_request
def set_headers(response):
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['X-SCC-Version'] = config.APP_VERSION
    if request.path == '/embed/chart' and config.EMBED_ALLOWED_ORIGINS:
        response.headers['Content-Security-Policy'] = (
            "frame-ancestors " + ' '.join(config.EMBED_ALLOWED_ORIGINS)
        )
        # No X-Frame-Options here: SAMEORIGIN would contradict the frame-ancestors allowlist.
    else:
        response.headers['X-Frame-Options'] = 'SAMEORIGIN'
    if request.path.startswith('/static/'):
        # Asset URLs are unversioned, so force revalidation (cheap 304) or stale JS survives deploys.
        response.headers['Cache-Control'] = 'no-cache'
    return response

app.after_request(log_request)


@app.errorhandler(RateLimitExceeded)
def handle_rate_limit(e):
    g.log_comment = f'rate_limit: {e.description}'
    return jsonify({'error': 'Too many requests'}), 429


# Served from root so its scope covers the whole site.
@app.route('/service-worker.js')
def service_worker():
    response = make_response(send_from_directory(app.root_path, 'service-worker.js'))
    for header, value in config.SW_CACHE_HEADERS.items():
        response.headers[header] = value
    return response


@app.route('/static/SCC/scc-manual-ai-prompt.md')
def ai_manual():
    with open(os.path.join(app.static_folder, 'SCC', 'scc-manual-ai-prompt.md'), encoding='utf-8') as manual:
        text = manual.read().replace(config.MANUAL_ORIGIN, request.host_url.rstrip('/'))
    response = make_response(text)
    response.mimetype = 'text/markdown'
    response.add_etag()
    return response.make_conditional(request)


@app.route('/api/health')
@limiter.exempt
def health():
    return jsonify(v=config.APP_VERSION), 200


@app.route('/version.json')
@limiter.exempt
def version():
    return jsonify(v=config.APP_VERSION)


@app.route('/')
def index():
    return render_template('SCC/chart_explorer.html')


@app.route('/welcome')
def welcome():
    return render_template('SCC/welcome.html')


@app.route('/phone')
def phone():
    return render_template('SCC/phone.html')


@app.route('/new')
def new_chart():
    return render_template('SCC/new_chart.html')


@app.route('/chart/_shell')
@app.route('/chart/<chart_id>')
def chart(chart_id=None):
    return render_template('SCC/view_chart.html')


@app.route('/join/<group_id>/<link_id>')
def join_link_page(group_id, link_id):
    """The chart list, where the page asks whether to join; the link's secret follows the # and stays in the browser."""
    return render_template('SCC/chart_explorer.html')


@app.route('/sync/<link_id>')
def sync_link_page(link_id):
    """Render the receiver page for account link redemption."""
    return render_template('SCC/sync_link.html')


# Requires a fresh signature: user_id is public, and an identity room broadcasts all of that identity's activity.
IDENTITY_JOIN_WINDOW_SECONDS = 60


@socketio.on('join_identity')
def handle_join_identity(data):
    """Client subscribes to updates for every group an identity is in"""
    user_id = data.get('user_id')
    timestamp = data.get('timestamp')
    signature = data.get('signature')

    if not valid_user_id(user_id) or not isinstance(timestamp, (int, float)):
        return
    if abs(time.time() - timestamp) > IDENTITY_JOIN_WINDOW_SECONDS:
        return

    signature_bytes = decode_blob(signature) if signature else None
    message = f'join-identity:{user_id}:{timestamp}'.encode('utf-8')
    ok, _err = require_signature(user_id, signature_bytes, message)
    if not ok:
        return

    join_room(f'identity:{user_id}')


@socketio.on('leave_identity')
def handle_leave_identity(data):
    """Client unsubscribes from identity updates"""
    user_id = data.get('user_id')
    if valid_user_id(user_id):
        leave_room(f'identity:{user_id}')


if __name__ == '__main__':
    root = os.path.dirname(os.path.abspath(__file__))
    not_the_app = [os.path.join(root, folder, '*') for folder in ('Agents', 'ai-tutorials', 'extension', 'StartOSDeploy')]
    socketio.run(app, debug=True, host=config.DEV_HOST, port=config.DEV_PORT, allow_unsafe_werkzeug=True,
                 reloader_options={'exclude_patterns': not_the_app})
