#!/bin/bash
# Usage on the server: scripts/remove_gallery.sh <gallery id, as in /g/<id>>
set -euo pipefail
DB="${DB:-/srv/StandardChangeChart/instance/scc_charts.db}"
ID="${1:-}"

if [[ ! "$ID" =~ ^[A-Za-z0-9_-]{1,16}$ ]]; then
    echo "Give the gallery's ID, the part after /g/ in its link." >&2
    exit 1
fi

sqlite3 "$DB" <<SQL
BEGIN;
SELECT 'Removing "' || name || '" with ' || (SELECT count(*) FROM gallery_charts WHERE gallery_id = '$ID') || ' charts'
    FROM galleries WHERE gallery_id = '$ID';
DELETE FROM gallery_charts WHERE gallery_id = '$ID';
DELETE FROM galleries WHERE gallery_id = '$ID';
DELETE FROM published_charts WHERE NOT EXISTS (
    SELECT 1 FROM gallery_charts JOIN galleries ON galleries.gallery_id = gallery_charts.gallery_id
    WHERE galleries.owner_key = published_charts.owner_key AND gallery_charts.chart_uuid = published_charts.chart_uuid);
COMMIT;
SQL
