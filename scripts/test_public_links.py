from base64 import b64encode
from pathlib import Path
import struct
import sys
import unittest
from unittest import mock
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / 'scripts'))

import config  # noqa: E402
from gallery_models import PublicImage  # noqa: E402
from models import db  # noqa: E402
from routes import public_links  # noqa: E402
from test_groups import Owned, Person, make_app  # noqa: E402


def png(width=1200, height=630):
    return public_links.PNG_START + struct.pack('>II', width, height)


PNG = b64encode(png()).decode()


def svg(inner='<path d="M0,0"/>'):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9">{inner}</svg>'


class PublicLinks(unittest.TestCase):
    def setUp(self):
        self.app = make_app()
        self.app.template_folder = str(ROOT / 'templates')
        self.app.register_blueprint(public_links.public_links_bp)
        self.context = self.app.app_context()
        self.context.push()
        db.create_all()
        self.client = self.app.test_client()
        self.ana, self.leo = Person(self.client), Person(self.client)
        self.chart = str(uuid.uuid4())

    def tearDown(self):
        db.session.remove()
        db.drop_all()
        self.context.pop()

    def put(self, person=None, chart=None, changed=1000, image=None, **more):
        return (person or self.ana).call('POST', '/api/public-links', {'chart': chart or self.chart, 'changed': changed, 'svg': image or svg(), 'png': PNG, **more})

    def test_anyone_with_the_link_sees_the_image_and_nothing_in_it_can_run(self):
        link = self.put().json['id']
        shown = self.client.get(f'/p/{link}.svg')
        self.assertEqual((shown.status_code, shown.mimetype, shown.get_data(as_text=True)), (200, 'image/svg+xml', svg()))
        self.assertIn('sandbox', shown.headers['Content-Security-Policy'])
        self.assertIn("default-src 'none'", shown.headers['Content-Security-Policy'])
        self.assertEqual(self.client.get(f'/p/{link}.svg', headers={'If-None-Match': shown.headers['ETag']}).status_code, 304)
        self.assertEqual(self.client.get('/p/nothing').status_code, 404)

    def test_the_page_names_a_picture_that_previews_can_show(self):
        link = self.put().json['id']
        page = self.client.get(f'/p/{link}', headers={'X-Forwarded-Proto': 'https'})
        self.assertEqual((page.status_code, page.mimetype), (200, 'text/html'))
        text = page.get_data(as_text=True)
        self.assertIn(f'<meta property="og:image" content="https://localhost/p/{link}.png?v=1000">', text)
        self.assertIn(f'<img src="/p/{link}.svg"', text)
        preview = self.client.get(f'/p/{link}.png?v=1000')
        self.assertEqual((preview.mimetype, preview.get_data()), ('image/png', png()))
        for ending in ('', '.svg', '.png'):
            self.assertEqual(self.client.get(f'/p/nothing{ending}').status_code, 404)

    def test_a_link_from_before_previews_gets_one_when_sent_again(self):
        link = self.put().json['id']
        PublicImage.query.update({'png': None})
        db.session.commit()
        self.assertNotIn('og:image', self.client.get(f'/p/{link}').get_data(as_text=True))
        self.assertEqual(self.ana.call('GET', '/api/public-links').json['links'][0]['changed'], 0)
        self.assertEqual(self.put().json['id'], link)
        self.assertIn('og:image', self.client.get(f'/p/{link}').get_data(as_text=True))

    def test_a_preview_of_another_size_or_kind_is_refused(self):
        for bad in (None, 'x', b64encode(b'GIF89a').decode(), b64encode(png(100, 100)).decode()):
            self.assertEqual(self.put(png=bad).status_code, 400, bad)

    def test_a_chart_has_one_link_and_only_a_newer_image_replaces_its_image(self):
        link = self.put().json['id']
        self.assertEqual(self.put(changed=900, image=svg('<g/>')).json, {'id': link, 'chart': self.chart, 'changed': 1000})
        self.assertEqual(self.client.get(f'/p/{link}.svg').get_data(as_text=True), svg())
        self.assertEqual(self.put(changed=2000, image=svg('<g/>'), id=link).json['id'], link)
        self.assertEqual(self.client.get(f'/p/{link}.svg').get_data(as_text=True), svg('<g/>'))
        self.assertEqual(self.ana.call('GET', '/api/public-links').json, {'links': [{'id': link, 'chart': self.chart, 'changed': 2000}]})

    def test_an_update_does_not_bring_back_a_deleted_link(self):
        link = self.put().json['id']
        self.assertTrue(self.ana.call('DELETE', f'/api/public-links/{self.chart}').json['deleted'])
        self.assertEqual(self.client.get(f'/p/{link}').status_code, 404)
        self.assertEqual(self.put(changed=2000, id=link).status_code, 404)
        self.assertEqual(PublicImage.query.count(), 0)
        self.assertFalse(self.ana.call('DELETE', f'/api/public-links/{self.chart}').json['deleted'])

    def test_someone_else_can_not_change_or_delete_it(self):
        link = self.put().json['id']
        self.assertEqual(self.put(self.leo, changed=5000, image=svg('<g/>'), id=link).status_code, 404)
        self.assertNotEqual(self.put(self.leo, changed=5000, image=svg('<g/>')).json['id'], link)
        self.leo.call('DELETE', f'/api/public-links/{self.chart}')
        self.assertEqual(self.client.get(f'/p/{link}.svg').get_data(as_text=True), svg())

    def test_what_is_not_a_plain_image_is_refused(self):
        bad = ['', 'text', '<svg', '<html xmlns="http://www.w3.org/1999/xhtml"/>', '<!DOCTYPE svg>' + svg(), svg('<script>1</script>'), svg('<a href="https://x.test"/>'),
               svg('<foreignObject/>'), svg('<p xmlns="http://www.w3.org/1999/xhtml">x</p>')]
        for image in bad:
            self.assertEqual(self.ana.call('POST', '/api/public-links', {'chart': self.chart, 'changed': 1, 'svg': image, 'png': PNG}).status_code, 400, image)
        self.assertEqual(self.put(chart='nope').status_code, 400)
        self.assertEqual(self.put(changed=-1).status_code, 400)
        self.assertEqual(self.client.post('/api/public-links', json={}).status_code, 426)
        self.assertEqual(PublicImage.query.count(), 0)

    def test_images_count_towards_the_storage_quota(self):
        with mock.patch.object(config, 'MAX_CHART_SIZE_BYTES', 20):
            self.assertEqual(self.put().status_code, 413)
        self.put()
        with mock.patch.object(config, 'PER_KEY_STORAGE_RATE_BYTES', len(svg()) + len(png()) + 10), mock.patch.object(config, 'PER_KEY_STORAGE_LIMIT_BYTES', len(svg()) + len(png()) + 10):
            self.assertEqual(self.put(chart=str(uuid.uuid4())).status_code, 413)
            self.assertEqual(self.put(changed=2000).status_code, 200)

    def test_deleting_the_chart_deletes_the_image(self):
        chart = Owned(self.ana, chart=self.chart)
        self.assertEqual(chart.create()['status'], 'ok')
        link = self.put().json['id']
        other = self.put(chart=str(uuid.uuid4())).json['id']
        self.assertEqual(chart.push(chart.next(deleted=True))['status'], 'ok')
        self.assertEqual(self.client.get(f'/p/{link}').status_code, 404)
        self.assertEqual(self.client.get(f'/p/{other}').status_code, 200)


if __name__ == '__main__':
    unittest.main()
