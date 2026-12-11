#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="$ROOT_DIR/dist"
mkdir -p "$DIST_DIR"

for dir in "$ROOT_DIR"/plugins/*; do
  [ -d "$dir" ] || continue
  [ -f "$dir/manifest.json" ] || continue
  id="$(basename "$dir")"
  out="$DIST_DIR/$id.nexapp"
  rm -f "$out"
  (cd "$dir" && zip -qr "$out" .)
  echo "Packed $out"
done
