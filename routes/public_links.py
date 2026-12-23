"""Public links: a picture of one chart, for anyone with the link."""

from base64 import b64decode
from binascii import Error as Base64Error
import secrets
import struct
from xml.etree import ElementTree

from flask import Blueprint, Response, abort, g, jsonify, make_response, render_template, request

import config
from extensions import limiter
from gallery_models import PublicImage
from models import db
from routes.galleries import Refused, body, is_count, require
from routes.helpers import signed_endpoint, valid_uuid
from routes.key_limits import check_group_quota

public_links_bp = Blueprint('public_links', __name__)

LINK_ID_BYTES = 9
SVG_TAG = '{http://www.w3.org/2000/svg}'
REFUSED_TAGS = {'a', 'foreignObject', 'script'}
IMAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox"
PAGE_POLICY = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"
PAGE_TITLE = 'Standard Change Chart'
PREVIEW_SIZE = (1200, 630)
MAX_PREVIEW_BYTES = 1024 * 1024
PNG_START = b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR'


def read_svg(data):
    svg = data.get('svg')
    require(isinstance(svg, str) and '<!' not in svg, 'svg must be the text of an SVG image, without a doctype or comments')
    require(len(svg.encode('utf-8', 'replace')) <= config.MAX_CHART_SIZE_BYTES, 'the image is too large', 413)
    try:
        root = ElementTree.fromstring(svg)
    except (ElementTree.ParseError, ValueError):
        raise Refused('svg is not well-formed')
    require(root.tag == f'{SVG_TAG}svg', 'svg must be an SVG image')
    require(all(node.tag.startswith(SVG_TAG) and node.tag.removeprefix(SVG_TAG) not in REFUSED_TAGS for node in root.iter()),
            f'svg may not have {", ".join(sorted(REFUSED_TAGS))} or elements that are not SVG')
    return svg


def read_png(data):
    try:
        png = b64decode(data.get('png'), validate=True)
    except (Base64Error, TypeError, ValueError):
        raise Refused('png must be a PNG image in base64')
    require(len(png) <= MAX_PREVIEW_BYTES, 'the preview is too large', 413)
    require(png[:16] == PNG_START and png[16:24] == struct.pack('>II', *PREVIEW_SIZE), f'png must be a PNG image of {PREVIEW_SIZE[0]} by {PREVIEW_SIZE[1]} pixels')
    return png


def image_of(chart_uuid):
    return PublicImage.query.filter_by(owner_key=g.user_key, chart_uuid=chart_uuid.lower()).one_or_none()


def store_image(data):
    require(valid_uuid(data.get('chart')) and is_count(data.get('changed')), 'chart and changed are required')
    svg, png = read_svg(data), read_png(data)
    image = image_of(data['chart'])
    if 'id' in data:
        require(image is not None and image.link_id == data['id'], 'no such link', 404)
    if image is None:
        image = PublicImage(link_id=secrets.token_urlsafe(LINK_ID_BYTES), owner_key=g.user_key, chart_uuid=data['chart'].lower(), size=0, changed=-1)
    if data['changed'] > image.changed or image.png is None:
        size = len(svg.encode('utf-8')) + len(png)
        ok, error = check_group_quota(g.user_key, g.user_id, max(size - image.size, 0))
        require(ok, error, 413)
        image.svg, image.png, image.changed, image.size = svg, png, data['changed'], size
        db.session.add(image)
    return image


@public_links_bp.route('/api/public-links', methods=['GET'])
@signed_endpoint()
def list_links():
    images = db.session.query(PublicImage.link_id, PublicImage.chart_uuid, PublicImage.changed, PublicImage.png.isnot(None).label('has_preview')).filter(PublicImage.owner_key == g.user_key)
    return jsonify({'links': [{'id': row.link_id, 'chart': row.chart_uuid, 'changed': row.changed if row.has_preview else 0} for row in images]})


@public_links_bp.route('/api/public-links', methods=['POST'])
@limiter.limit(config.RATELIMIT_GROUP_WRITE)
@signed_endpoint(write=True)
def put_link():
    try:
        image = store_image(body())
        db.session.commit()
    except Refused as refusal:
        db.session.rollback()
        g.log_comment = f'public link: {refusal}'
        return jsonify({'error': str(refusal)}), refusal.status
    return jsonify({'id': image.link_id, 'chart': image.chart_uuid, 'changed': image.changed})


@public_links_bp.route('/api/public-links/<chart_uuid>', methods=['DELETE'])
@limiter.limit(config.RATELIMIT_GROUP_WRITE)
@signed_endpoint(write=True)
def delete_link(chart_uuid):
    image = image_of(chart_uuid)
    if image:
        db.session.delete(image)
        db.session.commit()
    return jsonify({'deleted': image is not None})


def shown_image(link_id):
    return db.session.get(PublicImage, link_id) or abort(Response('This chart isn\'t public anymore.', status=404, mimetype='text/plain'))


def picture(content, mimetype, changed):
    response = Response(content, mimetype=mimetype)
    response.headers['Content-Security-Policy'] = IMAGE_POLICY
    response.headers['Cache-Control'] = 'no-cache'
    response.set_etag(str(changed))
    return response.make_conditional(request)


@public_links_bp.route('/p/<link_id>')
@limiter.limit(config.RATELIMIT_GALLERY_READ)
def show_page(link_id):
    image = shown_image(link_id)
    # The proxy ends HTTPS, and previews need the address people use.
    scheme = 'https' if request.headers.get('X-Forwarded-Proto') == 'https' else request.scheme
    page_url = f'{scheme}://{request.host}/p/{link_id}'
    response = make_response(render_template(
        'SCC/public_image.html', title=PAGE_TITLE, page_url=page_url, image_url=f'/p/{link_id}.svg',
        preview_url=f'{page_url}.png?v={image.changed}' if image.png else None, preview_width=PREVIEW_SIZE[0], preview_height=PREVIEW_SIZE[1]))
    response.headers['Content-Security-Policy'] = PAGE_POLICY
    response.headers['Cache-Control'] = 'no-cache'
    return response


@public_links_bp.route('/p/<link_id>.svg')
@limiter.limit(config.RATELIMIT_GALLERY_READ)
def show_svg(link_id):
    image = shown_image(link_id)
    return picture(image.svg, 'image/svg+xml', image.changed)


@public_links_bp.route('/p/<link_id>.png')
@limiter.limit(config.RATELIMIT_GALLERY_READ)
def show_preview(link_id):
    image = shown_image(link_id)
    return picture(image.png or abort(404), 'image/png', image.changed)
