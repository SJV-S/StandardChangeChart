#!/bin/bash
# Usage on the server: scripts/remove_public_link.sh <link id, as in /p/<id>>
set -euo pipefail
DB="${DB:-/srv/StandardChangeChart/instance/scc_charts.db}"
ID="${1:-}"

if [[ ! "$ID" =~ ^[A-Za-z0-9_-]{1,16}$ ]]; then
    echo "Give the link's ID, the part after /p/." >&2
    exit 1
fi

sqlite3 "$DB" "DELETE FROM public_images WHERE link_id = '$ID'; SELECT changes() || ' removed';"
