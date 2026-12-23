#!/usr/bin/env bash
# Usage: bump_version.sh [patch|minor|major|X.Y.Z]   (default: patch)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

CONFIG_PY="$REPO_ROOT/config.py"
CONFIG_JS="$REPO_ROOT/static/SCC/config.js"
SW_JS="$REPO_ROOT/service-worker.js"

python3 "$REPO_ROOT/scripts/check_precache.py"
python3 "$REPO_ROOT/scripts/check_chart_state.py"

SCHEMA='(?<=CURRENT_SCHEMA_VERSION = )\d+'
SCHEMA_JS=$(grep -oP "$SCHEMA" "$REPO_ROOT/static/SCC/import/jsonBackwardsCompatibility.js")
SCHEMA_PY=$(grep -oP "$SCHEMA" "$CONFIG_PY")
if [[ -z "$SCHEMA_JS" || "$SCHEMA_JS" != "$SCHEMA_PY" ]]; then
    echo "ERROR: CURRENT_SCHEMA_VERSION is '$SCHEMA_PY' in config.py and '$SCHEMA_JS' in jsonBackwardsCompatibility.js; the server would refuse every chart" >&2
    exit 1
fi

CURRENT=$(grep -oP "(?<=APP_VERSION = ')[\d.]+" "$CONFIG_PY")
if [[ -z "$CURRENT" ]]; then
    echo "ERROR: Could not read APP_VERSION from config.py" >&2
    exit 1
fi

IFS='.' read -r MAJOR MINOR PATCH <<< "$CURRENT"

case "${1:-patch}" in
    patch) NEW_VERSION="$MAJOR.$MINOR.$(( PATCH + 1 ))" ;;
    minor) NEW_VERSION="$MAJOR.$(( MINOR + 1 )).0" ;;
    major) NEW_VERSION="$(( MAJOR + 1 )).0.0" ;;
    *)
        if [[ ! "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
            echo "ERROR: expected patch, minor, major or X.Y.Z, got '$1'" >&2
            exit 1
        fi
        NEW_VERSION="$1"
        ;;
esac

echo "Bumping $CURRENT → $NEW_VERSION"

sed -i "s/APP_VERSION = '$CURRENT'/APP_VERSION = '$NEW_VERSION'/" "$CONFIG_PY"
sed -i "s/APP_VERSION = '$CURRENT'/APP_VERSION = '$NEW_VERSION'/" "$CONFIG_JS"
sed -i "s/SW_VERSION = '$CURRENT'/SW_VERSION = '$NEW_VERSION'/" "$SW_JS"

echo "config.py:         $(grep -oP "(?<=APP_VERSION = ')[\d.]+" "$CONFIG_PY")"
echo "config.js:         $(grep -oP "(?<=APP_VERSION = ')[\d.]+" "$CONFIG_JS")"
echo "service-worker.js: $(grep -oP "(?<=SW_VERSION = ')[\d.]+" "$SW_JS")"
