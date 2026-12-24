from flask import request

import config

ALLOWED_HEADERS = 'Content-Type, X-TC2-Version, X-TC2-Key, X-TC2-Sub-Key, X-Timestamp, X-Signature'
PREFLIGHT_MAX_AGE_SECONDS = 7200


def _allowed_origin():
    origin = request.headers.get('Origin')
    if not origin or not request.path.startswith('/api/'):
        return None
    # '*' only opens the socket: any website could otherwise read a server on its visitor's own network.
    return origin if origin != '*' and origin in config.CORS_ALLOWED_ORIGINS else None


def _answer_preflight():
    if request.method == 'OPTIONS' and 'Access-Control-Request-Method' in request.headers and _allowed_origin():
        return '', 204


def _allow_website(response):
    if request.path.startswith('/api/'):
        response.vary.add('Origin')
    origin = _allowed_origin()
    if origin:
        response.headers['Access-Control-Allow-Origin'] = origin
        if request.method == 'OPTIONS':
            response.headers['Access-Control-Allow-Methods'] = 'GET, POST, DELETE'
            response.headers['Access-Control-Allow-Headers'] = ALLOWED_HEADERS
            response.headers['Access-Control-Max-Age'] = str(PREFLIGHT_MAX_AGE_SECONDS)
    return response


def init_cors(app):
    app.before_request(_answer_preflight)
    app.after_request(_allow_website)
