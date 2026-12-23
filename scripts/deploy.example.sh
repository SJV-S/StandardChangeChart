#!/usr/bin/env bash
# Usage: deploy.example.sh user@server /srv/StandardChangeChart https://charts.example.org [https://link.example.org]
set -euo pipefail

SERVER="$1"
SERVER_PATH="$2"
SITE_URL="$3"
LINK_URL="${4:-}"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

git -C "$REPO_ROOT" archive HEAD | tar xf - -C "$TMP"

sed -i 's/const DEVELOPER_MODE = true/const DEVELOPER_MODE = false/' "$TMP/service-worker.js" "$TMP/static/SCC/config.js"
sed -i 's/DEVELOPER_MODE = True/DEVELOPER_MODE = False/' "$TMP/config.py"
sed -i "s|CORS_ALLOWED_ORIGINS = '\*'|CORS_ALLOWED_ORIGINS = ['$SITE_URL']|" "$TMP/config.py"
sed -i 's/0.0.0.0:5002/127.0.0.1:5002/' "$TMP/scripts/run_production.sh"
if [ -n "$LINK_URL" ]; then
  sed -i "s|const LINK_ORIGIN = SERVER_ORIGIN;|const LINK_ORIGIN = '$LINK_URL';|" "$TMP/static/SCC/util/pages.js"
fi

tar czf - -C "$TMP" . | ssh "$SERVER" "mkdir -p '$SERVER_PATH' && tar xzf - -C '$SERVER_PATH'"
ssh -t "$SERVER" "cd '$SERVER_PATH' && ./scripts/run_production.sh"
