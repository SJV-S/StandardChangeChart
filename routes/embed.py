from flask import Blueprint, g, render_template, request
import config

embed_bp = Blueprint('embed', __name__)


@embed_bp.route('/embed/chart')
def embed_chart():
    origin = request.args.get('origin')
    if request.headers.get('X-SCC-Precache'):
        g.log_comment = 'embed_precache'
    elif origin:
        g.log_comment = f'embed_origin: {origin}'[:256]
    else:
        g.log_comment = 'embed_no_origin'
    return render_template('SCC/embed_chart.html', embed_allowed_origins=config.EMBED_ALLOWED_ORIGINS)
