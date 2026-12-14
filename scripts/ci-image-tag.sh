#!/usr/bin/env bash
# Prints the tag of the CI container image: a hash of everything baked into it.
# Changing any of these files means a new image is built (see
# .github/workflows/ci-image.yml and playwright.yml).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
cat package-lock.json .github/ci/Dockerfile .github/workflows/ci-image.yml \
  scripts/preflight-offscreen-resources.sh \
  | git hash-object --stdin | cut -c1-16
