#!/usr/bin/env bash
# Pack the Manifest V3 Chrome extension into the static download served by web-ui.
# Usage: bash scripts/pack_extension.sh (from privacy-intents-mvp/)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/extension"
OUT_DIR="$ROOT/web-ui/public/downloads"
OUT_FILE="$OUT_DIR/confidential-intents-guard-ext.zip"

for required in manifest.json popup.html popup.css popup.js; do
  if [[ ! -f "$SRC/$required" ]]; then
    echo "pack_extension.sh: missing extension file: $SRC/$required" >&2
    exit 1
  fi
done

if ! command -v zip >/dev/null 2>&1; then
  echo "pack_extension.sh: 'zip' is required to build the extension archive." >&2
  exit 1
fi

# Fail fast on an invalid manifest or missing popup references.
python3 - "$SRC/manifest.json" <<'PY'
import json
import sys
from pathlib import Path

manifest_path = Path(sys.argv[1])
try:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
except Exception as exc:  # noqa: BLE001 — CLI validation
    print(f"pack_extension.sh: invalid manifest.json: {exc}", file=sys.stderr)
    raise SystemExit(1)

if manifest.get("manifest_version") != 3:
    print("pack_extension.sh: manifest_version must be 3", file=sys.stderr)
    raise SystemExit(1)
if manifest.get("action", {}).get("default_popup") != "popup.html":
    print("pack_extension.sh: action.default_popup must be popup.html", file=sys.stderr)
    raise SystemExit(1)
if not (manifest.get("name") and manifest.get("version")):
    print("pack_extension.sh: manifest name and version are required", file=sys.stderr)
    raise SystemExit(1)
PY

mkdir -p "$OUT_DIR"
rm -f "$OUT_FILE"

files=(manifest.json popup.html popup.css popup.js)
if [[ -d "$SRC/icons" ]]; then
  while IFS= read -r rel; do
    [[ -n "$rel" ]] && files+=("$rel")
  done < <(cd "$SRC" && find icons -type f -name '*.png' | LC_ALL=C sort)
fi

(
  cd "$SRC"
  zip -X -q "$OUT_FILE" "${files[@]}"
)

if command -v unzip >/dev/null 2>&1; then
  unzip -tq "$OUT_FILE" >/dev/null
  entries="$(unzip -Z1 "$OUT_FILE")"
  for required in manifest.json popup.html popup.css popup.js; do
    if ! printf '%s\n' "$entries" | grep -Fxq "$required"; then
      echo "pack_extension.sh: archive missing $required" >&2
      exit 1
    fi
  done
fi

bytes="$(wc -c < "$OUT_FILE" | tr -d ' ')"
echo "Packed extension → $OUT_FILE (${bytes} bytes)"
