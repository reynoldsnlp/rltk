#!/usr/bin/env bash
# Rebuilds the vendored hfst-rs runtime (docs/rltk/resources/js/hfst-rs/) and the
# DHFST tokeniser from an hfst-rs checkout (https://github.com/divvun/hfst-rs).
# Run it where the checkout builds: Rust, Node and wasm-opt on PATH (see the
# checkout's js/build.mjs). The checkout is left untouched; the build runs in a
# copy, with the WebAssembly built for speed (opt-level 3, wasm-opt -O3) rather
# than size.
#
# Usage: scripts/update-hfst-rs.sh <hfst-rs checkout> [tokeniser.pmhfst]
# Without a .pmhfst, the GiellaLT tokeniser is downloaded.
set -euo pipefail

SRC="$(cd "$1" && pwd)"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/docs/rltk/resources/js/hfst-rs"
MODELS="$ROOT/docs/rltk/resources/models"
TOKENISER_URL="https://pkg.pjj.cc/f/n/gs/giella-rus/usr/share/giella/rus/tokeniser-disamb-gt-desc.pmhfst"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
tar -C "$SRC" --exclude=./target --exclude=./.git -cf - . | tar -C "$WORK" -xf -
COMMIT="$(git -C "$SRC" rev-parse HEAD 2>/dev/null || echo unknown)"

cd "$WORK"
sed -i.bak '/\[profile.wasm-release\]/,/^\[/ s/^opt-level = .*/opt-level = 3/' Cargo.toml
sed -i.bak 's/"wasm-opt", \["-Oz"/"wasm-opt", ["-O3"/' js/build.mjs
grep -q '^opt-level = 3' Cargo.toml && grep -q '"-O3"' js/build.mjs || { echo "Could not set -O3 in the copy." >&2; exit 1; }
node js/build.mjs
cargo build --release -p hfst-cli

# Only the modules the runtime entry point (index.js) loads, and its .wasm.
DIST="$WORK/js/hfst/dist"
rm -rf "$OUT"
mkdir -p "$OUT"
(cd "$DIST" && cp --parents index.js binding.js core.js dhfst.js errors.js handle.js logging.js \
    lookup.js optimised.js tokenise.js transducer.js pkg/hfst_wasm.js pkg/hfst_wasm_bg.wasm \
    pkg/snippets/*/src/sink.js COPYING COPYING.LESSER "$OUT/")
cat > "$OUT/README.md" <<EOF
The hfst-rs runtime (\`@divvun/hfst\`, ES modules), built from
https://github.com/divvun/hfst-rs at $COMMIT by \`scripts/update-hfst-rs.sh\`.
offscreen.js loads it with \`import()\`. Don't edit these files; rerun the script.
EOF

PMHFST="${2:-}"
if [ -z "$PMHFST" ]; then
    PMHFST="$WORK/tokeniser.pmhfst"
    curl -fsSL "$TOKENISER_URL" -o "$PMHFST"
fi
target/release/hfst fst2fst -f dhfst --dhfst-type tokeniser -i "$PMHFST" \
    -o "$MODELS/tokeniser-disamb-gt-desc.dhfst"
echo "Updated $OUT and $MODELS/tokeniser-disamb-gt-desc.dhfst from hfst-rs $COMMIT."
