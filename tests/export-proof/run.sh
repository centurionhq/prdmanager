#!/bin/sh
# WO-1351: Node's outputs, Rust's outputs, and the comparison. Needs `npm ci && npm run build`, bubblewrap,
# `systemd-run --user`, Playwright's chromium_headless_shell-1243 and ffmpeg-1011; pdftoppm and LibreOffice to compare.
set -eu
cd "$(dirname "$0")"
tsx=../../node_modules/.bin/tsx
cargo build -j 3 --release
rm -rf out
"$tsx" --conditions=@prdm/source node/reference.mjs
for mode in sanitize preview export network limits bounds idle; do
  ./target/release/export-proof "$mode"
done
node node/compare.mjs
