import json
from pathlib import Path
import sys
import unittest
from unittest import mock
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'scripts'))

import config  # noqa: E402
from models import db  # noqa: E402
from gallery_models import GalleryChart, PublishedChart  # noqa: E402
from routes import galleries  # noqa: E402
import telemetry  # noqa: E402
from test_groups import Person, make_app  # noqa: E402


def chart(name='Measles', tags=('Health',)):
    return {'chartName': name, 'tags': list(tags), 'series': {'xValues': []}}


class GalleryTestCase(unittest.TestCase):
    def setUp(self):
        self.app = make_app()
        self.app.register_blueprint(galleries.galleries_bp)
        self.context = self.app.app_context()
        self.context.push()
        db.create_all()
        self.client = self.app.test_client()
        self.ana, self.leo = Person(self.client), Person(self.client)
        self.charts = [str(uuid.uuid4()) for _ in range(3)]

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.context.pop()

    def copy(self, chart_id, changed=1000, content=None):
        return {'chart': chart_id, 'changed': changed, 'content': content or chart()}

    def publish(self, person=None, charts=None, name='Health', copies=None):
        charts = self.charts[:2] if charts is None else charts
        copies = [self.copy(chart_id) for chart_id in charts] if copies is None else copies
        return (person or self.ana).call('POST', '/api/galleries', {'name': name, 'charts': charts, 'copies': copies})

    def public(self, path):
        return self.client.get(path)


class Publishing(GalleryTestCase):
    def test_publish_lists_the_gallery_and_shows_it_to_anyone(self):
        answer = self.publish().json
        gallery = answer['id']
        self.assertEqual(answer['galleries'], [{'id': gallery, 'name': 'Health', 'charts': self.charts[:2], 'created': answer['galleries'][0]['created']}])
        self.assertEqual(answer['copies'], {chart_id: 1000 for chart_id in self.charts[:2]})
        listed = self.public(f'/api/galleries/{gallery}/charts').json['charts']
        self.assertEqual([(c['chart'], c['name'], c['labels']) for c in listed], [(c, 'Measles', ['Health']) for c in self.charts[:2]])
        content = self.public(f'/api/galleries/{gallery}/charts/{self.charts[0]}')
        self.assertEqual(content.json, chart())
        self.assertEqual(self.client.get(f'/api/galleries/{gallery}/charts/{self.charts[0]}', headers={'If-None-Match': content.headers['ETag']}).status_code, 304)

    def test_a_chart_not_in_the_gallery_is_not_shown(self):
        gallery = self.publish().json['id']
        self.assertEqual(self.public(f'/api/galleries/{gallery}/charts/{self.charts[2]}').status_code, 404)
        self.assertEqual(self.public('/api/galleries/nothing/charts').status_code, 404)

    def test_unsigned_requests_change_nothing(self):
        self.assertEqual(self.client.post('/api/galleries', json={'name': 'x', 'charts': self.charts}).status_code, 426)
        self.assertEqual(self.client.post('/api/galleries', json={}, headers={'X-TC2-Version': '8'}).status_code, 401)

    def test_bad_requests_are_refused_and_store_nothing(self):
        for body in ({'name': '', 'charts': self.charts}, {'name': 'x' * 101, 'charts': self.charts}, {'name': 'x', 'charts': []},
                     {'name': 'x', 'charts': ['nope']}, {'name': 'x', 'charts': [self.charts[0]] * 2},
                     {'name': 'x', 'charts': self.charts, 'copies': [{'chart': self.charts[0], 'changed': 1, 'content': []}]},
                     {'name': 'x', 'charts': self.charts, 'copies': [{'chart': self.charts[0], 'changed': True, 'content': chart()}]},
                     {'name': 'x', 'charts': self.charts, 'copies': [self.copy(self.charts[0], content={'chartName': 3})]},
                     {'name': 'x', 'charts': self.charts[:1], 'copies': [self.copy(self.charts[1])]}):
            self.assertIn(self.ana.call('POST', '/api/galleries', body).status_code, (400, 403), body)
        self.assertEqual(self.ana.call('GET', '/api/galleries').json, {'galleries': [], 'copies': {}})


class Changing(GalleryTestCase):
    def test_only_a_newer_copy_replaces_the_stored_one(self):
        gallery = self.publish().json['id']
        older = self.copy(self.charts[0], 900, chart('Older'))
        newer = self.copy(self.charts[0], 2000, chart('Newer'))
        self.assertEqual(self.ana.call('POST', '/api/galleries/copies', {'copies': [older]}).json['copies'][self.charts[0]], 1000)
        self.assertEqual(self.ana.call('POST', '/api/galleries/copies', {'copies': [newer]}).json['copies'][self.charts[0]], 2000)
        self.assertEqual(self.public(f'/api/galleries/{gallery}/charts/{self.charts[0]}').json['chartName'], 'Newer')

    def test_charts_are_added_and_removed_under_the_same_link(self):
        gallery = self.publish().json['id']
        answer = self.ana.call('POST', f'/api/galleries/{gallery}', {'charts': [self.charts[2], self.charts[0]], 'copies': [self.copy(self.charts[2])]}).json
        self.assertEqual(answer['galleries'][0]['charts'], [self.charts[2], self.charts[0]])
        self.assertEqual(set(answer['copies']), {self.charts[0], self.charts[2]})
        self.assertEqual([c['chart'] for c in self.public(f'/api/galleries/{gallery}/charts').json['charts']], [self.charts[2], self.charts[0]])

    def test_a_chart_in_two_galleries_keeps_its_copy_until_both_drop_it(self):
        first = self.publish().json['id']
        second = self.publish(charts=self.charts[:1], name='Other', copies=[]).json['id']
        self.ana.call('POST', f'/api/galleries/{first}', {'charts': [self.charts[1]]})
        self.assertIn(self.charts[0], self.ana.call('GET', '/api/galleries').json['copies'])
        answer = self.ana.call('DELETE', f'/api/galleries/{second}').json
        self.assertEqual(answer['copies'], {self.charts[1]: 1000})
        self.assertEqual(self.public(f'/api/galleries/{second}/charts').status_code, 404)

    def test_someone_else_can_not_change_or_unpublish_a_gallery(self):
        gallery = self.publish().json['id']
        self.assertEqual(self.leo.call('POST', f'/api/galleries/{gallery}', {'charts': self.charts}).status_code, 404)
        self.assertEqual(self.leo.call('DELETE', f'/api/galleries/{gallery}').status_code, 404)
        self.assertEqual(self.leo.call('POST', '/api/galleries/copies', {'copies': [self.copy(self.charts[0], 5000, chart('Forged'))]}).status_code, 403)
        self.assertEqual(self.public(f'/api/galleries/{gallery}/charts/{self.charts[0]}').json['chartName'], 'Measles')
        self.assertEqual(self.leo.call('GET', '/api/galleries').json['galleries'], [])

    def test_the_same_chart_id_of_two_people_is_two_copies(self):
        mine = self.publish().json['id']
        theirs = self.publish(self.leo, copies=[self.copy(c, 3000, chart('Leo')) for c in self.charts[:2]]).json['id']
        self.assertEqual(self.public(f'/api/galleries/{mine}/charts/{self.charts[0]}').json['chartName'], 'Measles')
        self.assertEqual(self.public(f'/api/galleries/{theirs}/charts/{self.charts[0]}').json['chartName'], 'Leo')


class Limits(GalleryTestCase):
    def test_a_chart_is_copied_once_in_a_request(self):
        twice = [self.copy(self.charts[0]), self.copy(self.charts[0].upper(), 2000)]
        self.assertEqual(self.publish(copies=twice).status_code, 400)
        self.assertEqual(PublishedChart.query.count(), 0)
        self.publish()
        self.assertEqual(self.ana.call('POST', '/api/galleries/copies', {'copies': twice}).status_code, 400)

    def test_gallery_requests_count_towards_the_rate_limits(self):
        self.app.after_request(telemetry.log_request)
        charts = [str(uuid.uuid4()) for _ in range(200)]
        gallery = self.publish(charts=charts).json['id']
        answers = [self.ana.call('POST', '/api/galleries/copies', {'copies': [self.copy(charts[0], 2000 + i)]}).status_code
                   for i in range(config.PER_KEY_WRITE_LIMIT_PER_MINUTE)]
        self.assertEqual(answers, [200] * (config.PER_KEY_WRITE_LIMIT_PER_MINUTE - 1) + [429])
        self.assertEqual({self.public(f'/api/galleries/{gallery}/charts').status_code for _ in range(config.PER_KEY_READ_LIMIT_PER_MINUTE + 5)}, {200})

    def test_a_copy_too_large_is_refused(self):
        big = chart(tags=())
        big['blob'] = 'x' * config.MAX_CHART_SIZE_BYTES
        self.assertEqual(self.publish(copies=[self.copy(self.charts[0], content=big)]).status_code, 413)

    def test_copies_count_towards_the_storage_quota(self):
        self.publish()
        stored = db.session.query(db.func.sum(PublishedChart.size)).scalar()
        self.assertEqual(stored, 2 * len(json.dumps(chart(), separators=(',', ':'))))
        with mock.patch.object(config, 'PER_KEY_STORAGE_RATE_BYTES', 10), mock.patch.object(config, 'PER_KEY_STORAGE_LIMIT_BYTES', 10):
            gallery = self.ana.call('GET', '/api/galleries').json['galleries'][0]['id']
            answer = self.ana.call('POST', '/api/galleries/copies', {'copies': [self.copy(self.charts[0], 9000, chart('A longer name ' * 20))]})
            self.assertEqual(answer.status_code, 413)
        self.assertEqual(GalleryChart.query.filter_by(gallery_id=gallery).count(), 2)


if __name__ == '__main__':
    unittest.main()
