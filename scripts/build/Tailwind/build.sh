#!/usr/bin/env bash
# Build Tailwind CSS from input file
# Usage:
#   ./scripts/build/Tailwind/build.sh          # one-time build (minified)
#   ./scripts/build/Tailwind/build.sh --watch   # watch mode for development

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$(dirname "$(dirname "$SCRIPT_DIR")")")"
CLI="$SCRIPT_DIR/tailwindcss"
INPUT="$SCRIPT_DIR/input.css"
OUTPUT="$PROJECT_DIR/static/SCC/css/tailwind.css"

if [ ! -x "$CLI" ]; then
    echo "Error: Tailwind CLI not found at $CLI"
    echo "Download it from https://github.com/tailwindlabs/tailwindcss/releases"
    exit 1
fi

cd "$PROJECT_DIR"

if [ "${1:-}" = "--watch" ]; then
    echo "Watching for changes..."
    "$CLI" -i "$INPUT" -o "$OUTPUT" --config "$SCRIPT_DIR/tailwind.config.js" --watch
else
    "$CLI" -i "$INPUT" -o "$OUTPUT" --config "$SCRIPT_DIR/tailwind.config.js" --minify
    echo "Built $(wc -c < "$OUTPUT" | tr -d ' ') bytes -> $OUTPUT"
fi
