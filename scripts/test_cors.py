from pathlib import Path
import re
import sys
import unittest
from unittest import mock

from flask import Flask, jsonify
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
from cors import init_cors  # noqa: E402

WEBSITE = 'https://scc.example'
PREFLIGHT = {'Origin': WEBSITE, 'Access-Control-Request-Method': 'POST'}


class Cors(unittest.TestCase):
    def setUp(self):
        allowed = mock.patch.object(config, 'CORS_ALLOWED_ORIGINS', [WEBSITE])
        allowed.start()
        self.addCleanup(allowed.stop)
        app = Flask(__name__)
        app.config['RATELIMIT_DEFAULT'] = '2/minute'
        init_cors(app)
        limiter = Limiter(get_remote_address, storage_uri='memory://')
        limiter.init_app(app)

        @app.route('/api/thing', methods=['POST'])
        def thing():
            return jsonify(ok=True)

        @app.route('/api/broken')
        @limiter.exempt
        def broken():
            raise RuntimeError

        @app.route('/page')
        def page():
            return 'page'

        self.client = app.test_client()

    def allowed(self, response):
        return response.headers.get('Access-Control-Allow-Origin')

    def test_the_website_may_send_every_header_the_client_uses(self):
        answer = self.client.options('/api/thing', headers=PREFLIGHT)
        self.assertEqual((answer.status_code, self.allowed(answer)), (204, WEBSITE))
        headers = answer.headers['Access-Control-Allow-Headers']
        client = ''.join((ROOT / 'static' / 'Server' / name).read_text() for name in ('client-api.js', 'init.js'))
        sent = set(re.findall(r"'(X-[\w-]+|Content-Type)'", client))
        self.assertIn('X-Signature', sent)
        self.assertEqual(sent, set(headers.split(', ')))
        self.assertNotIn('Access-Control-Allow-Credentials', answer.headers)

    def test_errors_can_be_read_too(self):
        origin = {'Origin': WEBSITE}
        statuses = [self.client.post('/api/thing', headers=origin) for _ in range(3)]
        statuses += [self.client.get('/api/nothing', headers=origin), self.client.get('/api/broken', headers=origin)]
        self.assertEqual([r.status_code for r in statuses], [200, 200, 429, 404, 500])
        self.assertEqual({self.allowed(r) for r in statuses}, {WEBSITE})

    def test_preflights_do_not_use_up_the_rate_limit(self):
        for _ in range(5):
            self.assertEqual(self.client.options('/api/thing', headers=PREFLIGHT).status_code, 204)
        self.assertEqual(self.client.post('/api/thing').status_code, 200)

    def test_a_server_open_to_all_sockets_does_not_open_its_api(self):
        with mock.patch.object(config, 'CORS_ALLOWED_ORIGINS', '*'):
            self.assertIsNone(self.allowed(self.client.post('/api/thing', headers={'Origin': WEBSITE})))

    def test_other_origins_and_pages_get_nothing(self):
        other = {**PREFLIGHT, 'Origin': 'https://other.example'}
        self.assertIsNone(self.allowed(self.client.options('/api/thing', headers=other)))
        self.assertIsNone(self.allowed(self.client.post('/api/thing', headers=other)))
        self.assertIsNone(self.allowed(self.client.get('/page', headers={'Origin': WEBSITE})))
        self.assertIsNone(self.allowed(self.client.post('/api/thing')))
        self.assertIn('Origin', self.client.post('/api/thing').headers['Vary'])


if __name__ == '__main__':
    unittest.main()
