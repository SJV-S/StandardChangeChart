import time
from datetime import date, datetime, timezone

from flask import Blueprint, request, jsonify
from models import db, Identity, Feedback
from extensions import limiter
from routes.activity import is_signed_by, with_migrated
from routes.helpers import (valid_user_id, is_request_signed_by, unsigned_request_response, is_nostr_key,
                            legacy_key_response)
import config

feedback_bp = Blueprint('feedback', __name__)

MAX_ROWS = 50
MAX_TEXT_LENGTH = 5000
TEXT_FIELDS = ('tried', 'experienced', 'suggestion')


@feedback_bp.route('/api/feedback', methods=['POST'])
@limiter.limit(config.RATELIMIT_FEEDBACK)
def submit_feedback():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({'error': 'a JSON object is required'}), 400
    user_id, rows = data.get('user_id'), data.get('rows')

    if not valid_user_id(user_id):
        return jsonify({'error': 'invalid user_id'}), 400

    identity = db.session.get(Identity, user_id)
    if identity and not is_nostr_key(identity.public_key):
        return legacy_key_response(identity.public_key)

    if not is_request_signed_by(user_id, request.headers.get('X-TC2-Key')):
        return unsigned_request_response()
    if not identity:
        return jsonify({'error': 'unknown user'}), 403

    if not isinstance(rows, list) or not rows:
        return jsonify({'error': 'no rows'}), 400
    rows = rows[:MAX_ROWS]
    if not all(isinstance(row, dict) and all(isinstance(row.get(field), (str, type(None))) for field in TEXT_FIELDS) for row in rows):
        return jsonify({'error': f'each row must be an object with text in {", ".join(TEXT_FIELDS)}'}), 400
    texts = [[(row.get(field) or '').strip() for field in TEXT_FIELDS] for row in rows]
    if any(len(text) > MAX_TEXT_LENGTH for row in texts for text in row):
        return jsonify({'error': f'Each box holds at most {MAX_TEXT_LENGTH:,} characters. Please shorten your text and submit again.'}), 400

    now = int(time.time())
    saved = 0
    for tried, experienced, suggestion in texts:
        if not any([tried, experienced, suggestion]):
            continue
        db.session.add(Feedback(
            submitted_at=now,
            tried=tried or None,
            experienced=experienced or None,
            suggestion=suggestion or None,
        ))
        saved += 1

    if saved == 0:
        return jsonify({'error': 'no non-empty rows'}), 400

    db.session.commit()
    return jsonify({'saved': saved}), 200


@feedback_bp.get('/api/feedback')
@limiter.limit(config.RATELIMIT_ACTIVITY)
def list_feedback():
    if not is_signed_by(with_migrated(config.FEEDBACK_API_PUBLIC_KEYS)):
        return jsonify({'error': 'Unauthorized'}), 401

    since = request.args.get('since')
    try:
        since_date = date.fromisoformat(since) if since else None
    except ValueError:
        return jsonify({'error': 'since must be YYYY-MM-DD'}), 400

    query = Feedback.query
    if since_date:
        since_ts = int(datetime.combine(since_date, datetime.min.time(), timezone.utc).timestamp())
        query = query.filter(Feedback.submitted_at >= since_ts)

    rows = query.order_by(Feedback.submitted_at, Feedback.id).all()
    return jsonify({'feedback': [{
        'id': row.id,
        'submitted_at': row.submitted_at,
        'tried': row.tried,
        'experienced': row.experienced,
        'suggestion': row.suggestion,
    } for row in rows]})
