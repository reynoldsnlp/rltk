#!/bin/bash
set -e

# Embed the manifest version in the zip name (e.g. rltk-0.0.0.10.zip).
VERSION=$(python3 -c "import json; print(json.load(open('src/manifest.json'))['version'])")
ZIP_NAME="rltk-${VERSION}.zip"

# Clean up previous builds (including any older versioned zips and the legacy name).
rm -f rltk.zip rltk-*.zip

# Check version against Chrome Web Store
echo "Checking version..."
python3 scripts/check_version.py
if [ $? -ne 0 ]; then
    echo "Version check failed. Aborting build."
    exit 1
fi

# Sync bundled L2 explanations, then refuse to build from uncommitted files (so
# the zip, the website, and the commit all match). The zip holds only tracked
# files, so `git status` also catches new files that would be left out.
./scripts/sync-explanations.sh
if [ -n "$(git status --porcelain -- src docs/rltk)" ]; then
    echo "Uncommitted changes under src/ or docs/rltk/; commit them before building."
    exit 1
fi

./scripts/package_extension.sh "$ZIP_NAME"

echo "Done! Created $ZIP_NAME."
