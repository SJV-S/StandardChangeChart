#!/bin/bash
# Put back a backup made by backup_db.sh, and tell every browser so: they send what the backup lacks.
# Usage: restore_db.sh /srv/StandardChangeChart/backups/scc_charts_YYYYMMDD.db
set -euo pipefail

DB="${SCC_DB:-/srv/StandardChangeChart/instance/scc_charts.db}"
SERVICE="${SCC_SERVICE-scc}"
BACKUP="${1:?Usage: $0 BACKUP_FILE}"

[ "$(sqlite3 "$BACKUP" 'PRAGMA integrity_check')" = "ok" ] || { echo "Not a sound database: $BACKUP" >&2; exit 1; }

[ -z "$SERVICE" ] || sudo systemctl stop "$SERVICE"
if [ -f "$DB" ]; then
    sqlite3 "$DB" ".backup '$DB.before-restore'"
    rm -f "$DB" "$DB-wal" "$DB-shm"
fi
cp "$BACKUP" "$DB"
sqlite3 "$DB" "INSERT INTO server_meta (key, value) VALUES ('epoch', lower(hex(randomblob(16))))
    ON CONFLICT (key) DO UPDATE SET value = excluded.value"
[ -z "$SERVICE" ] || sudo systemctl start "$SERVICE"

echo "Restored $BACKUP. What was there before is in $DB.before-restore"
