"""Public galleries: readable copies of charts their owner published."""

import json
import secrets
import time

from flask import Blueprint, Response, g, jsonify, render_template, request

import config
from extensions import limiter
from gallery_models import Gallery, GalleryChart, PublishedChart
from models import db
from routes.helpers import signed_endpoint, valid_uuid
from routes.key_limits import check_group_quota

galleries_bp = Blueprint('galleries', __name__)

MAX_GALLERY_NAME_LENGTH = 100
MAX_CHART_NAME_LENGTH = 512
MAX_LABELS = 200
MAX_LABEL_LENGTH = 100
GALLERY_ID_BYTES = 9


class Refused(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def require(condition, message, status=400):
    if not condition:
        raise Refused(message, status)


def is_count(value):
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 2 ** 53


def body():
    data = request.get_json(silent=True)
    require(isinstance(data, dict), 'a JSON object is required')
    g.bytes_uploaded = len(request.get_data())
    return data


def read_name(data):
    name = data.get('name')
    require(isinstance(name, str) and name.strip() and len(name) <= MAX_GALLERY_NAME_LENGTH,
            f'name must be text of 1 to {MAX_GALLERY_NAME_LENGTH} characters')
    return name.strip()


def read_charts(data):
    charts = data.get('charts')
    require(isinstance(charts, list) and 0 < len(charts) <= config.MAX_GALLERY_CHARTS
            and all(valid_uuid(chart) for chart in charts) and len(set(charts)) == len(charts),
            f'charts must be a list of 1 to {config.MAX_GALLERY_CHARTS} different chart IDs')
    return [chart.lower() for chart in charts]


def read_copy(item):
    require(isinstance(item, dict) and valid_uuid(item.get('chart')) and is_count(item.get('changed')), 'a copy needs chart and changed')
    content = item.get('content')
    require(isinstance(content, dict), 'a copy needs its content as an object')
    text = json.dumps(content, separators=(',', ':'), ensure_ascii=False)
    require(len(text.encode('utf-8')) <= config.MAX_CHART_SIZE_BYTES, 'the chart is too large', 413)
    name = content.get('chartName')
    labels = content.get('tags', [])
    require(isinstance(name, str) and len(name) <= MAX_CHART_NAME_LENGTH, 'the chart needs chartName as text')
    require(isinstance(labels, list) and len(labels) <= MAX_LABELS and all(isinstance(label, str) and len(label) <= MAX_LABEL_LENGTH for label in labels),
            'tags must be a list of labels')
    return item['chart'].lower(), item['changed'], text, name, labels


def charts_of(gallery_id):
    return [row.chart_uuid for row in GalleryChart.query.filter_by(gallery_id=gallery_id).order_by(GalleryChart.position)]


def owned_gallery(gallery_id):
    gallery = db.session.get(Gallery, gallery_id) if isinstance(gallery_id, str) else None
    require(gallery is not None and gallery.owner_key == g.user_key, 'no such gallery', 404)
    return gallery


def set_charts(gallery, charts):
    GalleryChart.query.filter_by(gallery_id=gallery.gallery_id).delete()
    db.session.add_all(GalleryChart(gallery_id=gallery.gallery_id, chart_uuid=chart, position=position)
                       for position, chart in enumerate(charts))


def published_by_owner():
    galleries = db.session.query(Gallery.gallery_id).filter(Gallery.owner_key == g.user_key)
    return {row.chart_uuid for row in GalleryChart.query.filter(GalleryChart.gallery_id.in_(galleries))}


def drop_unlisted_copies():
    listed = published_by_owner()
    for copy in PublishedChart.query.filter_by(owner_key=g.user_key):
        if copy.chart_uuid not in listed:
            db.session.delete(copy)


def store_copies(items):
    require(isinstance(items, list) and len(items) <= config.MAX_GALLERY_CHARTS, 'copies must be a list')
    listed = published_by_owner()
    copies = [read_copy(item) for item in items]
    require(all(chart in listed for chart, *_ in copies), 'a copy is of a chart in none of your galleries', 403)
    require(len({chart for chart, *_ in copies}) == len(copies), 'copies must be of different charts')
    stored = {copy.chart_uuid: copy for copy in PublishedChart.query.filter(
        PublishedChart.owner_key == g.user_key, PublishedChart.chart_uuid.in_([chart for chart, *_ in copies]))}
    newer = [copy for copy in copies if copy[0] not in stored or copy[1] > stored[copy[0]].changed]
    growth = sum(len(text.encode('utf-8')) - (stored[chart].size if chart in stored else 0) for chart, _, text, *_ in newer)
    ok, error = check_group_quota(g.user_key, g.user_id, max(growth, 0))
    require(ok, error, 413)
    for chart, changed, text, name, labels in newer:
        row = stored.get(chart) or PublishedChart(owner_key=g.user_key, chart_uuid=chart)
        row.content, row.changed, row.name, row.labels, row.size = text, changed, name, json.dumps(labels), len(text.encode('utf-8'))
        db.session.add(row)


def mine(**more):
    galleries = Gallery.query.filter_by(owner_key=g.user_key).order_by(Gallery.created_at).all()
    copies = db.session.query(PublishedChart.chart_uuid, PublishedChart.changed).filter(PublishedChart.owner_key == g.user_key)
    return jsonify({**more,
        'galleries': [{'id': gallery.gallery_id, 'name': gallery.name, 'charts': charts_of(gallery.gallery_id), 'created': gallery.created_at}
                      for gallery in galleries],
        'copies': {row.chart_uuid: row.changed for row in copies},
    })


def changing(change, with_body=True):
    try:
        more = change(body() if with_body else {}) or {}
        db.session.commit()
    except Refused as refusal:
        db.session.rollback()
        g.log_comment = f'gallery: {refusal}'
        return jsonify({'error': str(refusal)}), refusal.status
    return mine(**more)


@galleries_bp.route('/api/galleries', methods=['GET'])
@signed_endpoint()
def list_mine():
    return mine()


@galleries_bp.route('/api/galleries', methods=['POST'])
@limiter.limit(config.RATELIMIT_GROUP_WRITE)
@signed_endpoint(write=True)
def publish():
    def create(data):
        require(Gallery.query.filter_by(owner_key=g.user_key).count() < config.MAX_GALLERIES_PER_KEY, 'too many galleries', 429)
        gallery = Gallery(gallery_id=secrets.token_urlsafe(GALLERY_ID_BYTES), owner_key=g.user_key, name=read_name(data), created_at=int(time.time()))
        db.session.add(gallery)
        set_charts(gallery, read_charts(data))
        db.session.flush()
        store_copies(data.get('copies', []))
        return {'id': gallery.gallery_id}
    return changing(create)


@galleries_bp.route('/api/galleries/<gallery_id>', methods=['POST'])
@limiter.limit(config.RATELIMIT_GROUP_WRITE)
@signed_endpoint(write=True)
def change(gallery_id):
    def apply(data):
        gallery = owned_gallery(gallery_id)
        if 'name' in data:
            gallery.name = read_name(data)
        if 'charts' in data:
            set_charts(gallery, read_charts(data))
        db.session.flush()
        store_copies(data.get('copies', []))
        drop_unlisted_copies()
    return changing(apply)


@galleries_bp.route('/api/galleries/<gallery_id>', methods=['DELETE'])
@limiter.limit(config.RATELIMIT_GROUP_WRITE)
@signed_endpoint(write=True)
def unpublish(gallery_id):
    def apply(_data):
        gallery = owned_gallery(gallery_id)
        GalleryChart.query.filter_by(gallery_id=gallery.gallery_id).delete()
        db.session.delete(gallery)
        db.session.flush()
        drop_unlisted_copies()
    return changing(apply, with_body=False)


@galleries_bp.route('/api/galleries/copies', methods=['POST'])
@limiter.limit(config.RATELIMIT_GROUP_WRITE)
@signed_endpoint(write=True)
def send_copies():
    return changing(lambda data: store_copies(data.get('copies')))


def shown_gallery(gallery_id):
    return db.session.get(Gallery, gallery_id) if isinstance(gallery_id, str) and len(gallery_id) <= 16 else None


@galleries_bp.route('/api/galleries/<gallery_id>/charts', methods=['GET'])
@limiter.limit(config.RATELIMIT_GALLERY_READ)
def public_list(gallery_id):
    gallery = shown_gallery(gallery_id)
    if gallery is None:
        return jsonify({'error': 'no such gallery'}), 404
    copies = {row.chart_uuid: row for row in PublishedChart.query.filter(
        PublishedChart.owner_key == gallery.owner_key, PublishedChart.chart_uuid.in_(charts_of(gallery.gallery_id)))}
    charts = [{'chart': chart, 'name': copies[chart].name, 'labels': json.loads(copies[chart].labels), 'changed': copies[chart].changed}
              for chart in charts_of(gallery.gallery_id) if chart in copies]
    return jsonify({'charts': charts})


@galleries_bp.route('/api/galleries/<gallery_id>/charts/<chart_uuid>', methods=['GET'])
@limiter.limit(config.RATELIMIT_GALLERY_READ)
def public_chart(gallery_id, chart_uuid):
    gallery = shown_gallery(gallery_id)
    listed = gallery is not None and valid_uuid(chart_uuid) and db.session.get(GalleryChart, (gallery.gallery_id, chart_uuid.lower()))
    copy = db.session.get(PublishedChart, (gallery.owner_key, chart_uuid.lower())) if listed else None
    if copy is None:
        return jsonify({'error': 'no such chart'}), 404
    g.bytes_downloaded = copy.size
    response = Response(copy.content, mimetype='application/json')
    response.headers['Cache-Control'] = 'no-cache'
    response.set_etag(str(copy.changed))
    return response.make_conditional(request)


@galleries_bp.route('/g/<gallery_id>')
def gallery_page(gallery_id):
    return render_template('SCC/gallery.html')
