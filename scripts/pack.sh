#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${DIST_DIR:-$ROOT_DIR/dist}"
RAW_SUFFIX="${1:-${PACK_SUFFIX:-}}"
SUFFIX="${RAW_SUFFIX#-}"

mkdir -p "$DIST_DIR"
rm -f "$DIST_DIR"/*.nexapp "$DIST_DIR/checksums.txt"

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@"
  else
    shasum -a 256 "$@"
  fi
}

packed_files=()
for dir in "$ROOT_DIR"/plugins/*; do
  [ -d "$dir" ] || continue
  [ -f "$dir/manifest.json" ] || continue
  id="$(basename "$dir")"
  if [ -n "$SUFFIX" ]; then
    filename="${id}-${SUFFIX}.nexapp"
  else
    filename="${id}.nexapp"
  fi
  out="$DIST_DIR/$filename"
  (cd "$dir" && zip -qr "$out" .)
  packed_files+=("$filename")
  echo "Packed $out"
done

if [ "${#packed_files[@]}" -gt 0 ]; then
  (cd "$DIST_DIR" && sha256_file "${packed_files[@]}" > checksums.txt)
  echo "Wrote $DIST_DIR/checksums.txt"
fi
