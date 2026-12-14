#!/usr/bin/env bash
# Zip the extension for the Chrome Web Store: exactly the files listed by
# scripts/package_files.py, with the store manifest. No network access.
# Usage: scripts/package_extension.sh <out.zip>
set -euo pipefail

OUT="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
cd "$(dirname "$0")/.."
BUILD_DIR="build_tmp"
rm -rf "$BUILD_DIR" "$OUT"
mkdir -p "$BUILD_DIR/src"
trap 'rm -rf "$BUILD_DIR"' EXIT

python3 scripts/package_files.py > "$BUILD_DIR/files.txt"

# zip follows the src/rltk symlinks, so it stores real files.
grep -vx 'src/manifest.json' "$BUILD_DIR/files.txt" | zip -q -X "$OUT" -@

# Strip dev-only manifest fields (host_permissions, the dev-ID "key", local origins)
cp src/manifest.json "$BUILD_DIR/src/manifest.json"
python3 scripts/prepare_store_manifest.py "$BUILD_DIR/src/manifest.json"
(cd "$BUILD_DIR" && zip -q -X "$OUT" src/manifest.json)

# The zip must hold exactly the listed files.
if ! unzip -Z1 "$OUT" | grep -v '/$' | sort | diff - <(sort "$BUILD_DIR/files.txt"); then
    echo "Zip contents differ from scripts/package_files.py (diff above)." >&2
    rm -f "$OUT"
    exit 1
fi
echo "Packaged $(wc -l < "$BUILD_DIR/files.txt" | tr -d ' ') files into $OUT"
