#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST_DIR="${DIST_DIR:-$ROOT_DIR/dist}"
RAW_SUFFIX="${1:-${PACK_SUFFIX:-}}"
SUFFIX="${RAW_SUFFIX#-}"

mkdir -p "$DIST_DIR"
rm -f "$DIST_DIR"/*.nexapp "$DIST_DIR/checksums.txt" "$DIST_DIR/catalog.json"

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@"
  else
    shasum -a 256 "$@"
  fi
}

packed_files=()
catalog_entries=()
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
  # Exclude dev-only build sources/deps (ui/vendor is the committed bundle).
  (cd "$dir" && zip -qr "$out" . \
    -x "node_modules/*" -x "*/node_modules/*" \
    -x "package-lock.json" \
    -x "src/*" -x "scripts/*")
  packed_files+=("$filename")
  digest="$(sha256_file "$out" | awk '{print $1}')"
  catalog_entries+=("${dir}/manifest.json|${filename}|${digest}")
  echo "Packed $out"
done

if [ "${#packed_files[@]}" -gt 0 ]; then
  (cd "$DIST_DIR" && sha256_file "${packed_files[@]}" > checksums.txt)
  echo "Wrote $DIST_DIR/checksums.txt"

  python3 - "$DIST_DIR/catalog.json" "${catalog_entries[@]}" <<'PYEOF'
import json
import sys
import time

out_path = sys.argv[1]
items = []
for entry in sys.argv[2:]:
    manifest_path, filename, digest = entry.split("|", 2)
    with open(manifest_path, "r", encoding="utf-8") as f:
        m = json.load(f)
    items.append({
        "id": m.get("id", ""),
        "name": m.get("name", m.get("id", "")),
        "version": m.get("version", "0.1.0"),
        "description": m.get("description", ""),
        "icon": m.get("icon", ""),
        "runtime": m.get("runtime", "js"),
        "targets": m.get("targets", []),
        "provides": m.get("provides", []),
        "permissions": m.get("permissions", []),
        "provider": m.get("provider"),
        "workflows": m.get("workflows", []),
        "skills": m.get("skills", []),
        "ui": m.get("ui"),
        "filename": filename,
        "sha256": digest,
        "official": True,
        "author": "Nex Official",
    })

catalog = {
    "version": 1,
    "generated_at": int(time.time()),
    "plugins": items,
}
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(catalog, f, ensure_ascii=False, indent=2)
    f.write("\n")
print(f"Wrote {out_path} ({len(items)} plugins)")
PYEOF
fi
