"""Tables for public galleries."""

from models import db


class Gallery(db.Model):
    __tablename__ = 'galleries'

    gallery_id = db.Column(db.String(16), primary_key=True)
    owner_key = db.Column(db.String(64), nullable=False, index=True)
    name = db.Column(db.String(100), nullable=False)
    created_at = db.Column(db.Integer, nullable=False)


class GalleryChart(db.Model):
    __tablename__ = 'gallery_charts'

    gallery_id = db.Column(db.String(16), primary_key=True)
    chart_uuid = db.Column(db.String(36), primary_key=True)
    position = db.Column(db.Integer, nullable=False)


class PublishedChart(db.Model):
    """The readable copy of a chart in one or more of its owner's galleries"""
    __tablename__ = 'published_charts'

    owner_key = db.Column(db.String(64), primary_key=True)
    chart_uuid = db.Column(db.String(36), primary_key=True)
    content = db.Column(db.Text, nullable=False)
    name = db.Column(db.String(512), nullable=False)
    labels = db.Column(db.Text, nullable=False)  # JSON list
    changed = db.Column(db.BigInteger, nullable=False)  # Unix ms of the chart's newest change
    size = db.Column(db.Integer, nullable=False)


class PublicImage(db.Model):
    """The picture a chart's public link shows, and the one for previews of the link"""
    __tablename__ = 'public_images'

    link_id = db.Column(db.String(16), primary_key=True)
    owner_key = db.Column(db.String(64), nullable=False)
    chart_uuid = db.Column(db.String(36), nullable=False)
    svg = db.Column(db.Text, nullable=False)
    png = db.Column(db.LargeBinary)
    changed = db.Column(db.BigInteger, nullable=False)  # Unix ms of the chart's newest change
    size = db.Column(db.Integer, nullable=False)

    __table_args__ = (db.UniqueConstraint('owner_key', 'chart_uuid'),)
