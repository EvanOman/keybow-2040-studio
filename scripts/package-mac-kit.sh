#!/usr/bin/env bash
# Keybow Wonder Studio — Package a self-contained portable kit for Apple Silicon MacBook Air.
# Outputs:
#   release/keybow-wonder-studio-mac-kit.tar.gz
#   release/keybow-wonder-studio-mac-kit.zip
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

SKIP_BUILD=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    -h|--help)
      echo "Usage: package-mac-kit.sh [--skip-build]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "Building fresh production bundle (npm run build)..."
  npm run build
fi

if [[ ! -f "$REPO_ROOT/dist/index.html" ]]; then
  echo "Error: dist/index.html missing. Run npm run build first." >&2
  exit 1
fi

KIT_NAME="keybow-wonder-studio-mac-kit"
RELEASE_DIR="$REPO_ROOT/release"
STAGE_PARENT="$(mktemp -d)"
STAGE_DIR="$STAGE_PARENT/$KIT_NAME"
trap 'rm -rf "$STAGE_PARENT"' EXIT

mkdir -p "$RELEASE_DIR" "$STAGE_DIR"

# Copy portable runtime payload (strictly excluding node_modules, .git, caches)
cp -R "$REPO_ROOT/dist" "$STAGE_DIR/dist"
cp -R "$REPO_ROOT/bridge" "$STAGE_DIR/bridge"
cp -R "$REPO_ROOT/firmware" "$STAGE_DIR/firmware"
cp -R "$REPO_ROOT/scripts" "$STAGE_DIR/scripts"
if [[ -d "$REPO_ROOT/emulator/keybow_emu" ]]; then
  mkdir -p "$STAGE_DIR/emulator"
  cp -R "$REPO_ROOT/emulator/keybow_emu" "$STAGE_DIR/emulator/keybow_emu"
  [[ -f "$REPO_ROOT/emulator/CONTRACT.md" ]] && cp "$REPO_ROOT/emulator/CONTRACT.md" "$STAGE_DIR/emulator/CONTRACT.md"
fi
for extra_dir in examples diff_harness optical_hil keybowctl docs; do
  if [[ -d "$REPO_ROOT/$extra_dir" ]]; then
    cp -R "$REPO_ROOT/$extra_dir" "$STAGE_DIR/$extra_dir"
  fi
done
[[ -f "$REPO_ROOT/pyproject.toml" ]] && cp "$REPO_ROOT/pyproject.toml" "$STAGE_DIR/pyproject.toml"
cp "$REPO_ROOT/README.md" "$STAGE_DIR/README.md"
cp "$REPO_ROOT/LICENSE" "$STAGE_DIR/LICENSE"

# Strip any Python bytecode caches, temporary HIL runs, or macOS metadata files
find "$STAGE_DIR" \( -name "__pycache__" -o -name "*.pyc" -o -name ".DS_Store" -o -name ".optical-hil-runs" -o -name ".uf2-cache" \) -exec rm -rf {} + 2>/dev/null || true

# Ensure launcher and helper scripts are executable inside the archive
chmod +x "$STAGE_DIR"/scripts/*.sh "$STAGE_DIR"/scripts/start-mac.command "$STAGE_DIR"/bridge/keybow_bridge.py

TAR_OUT="$RELEASE_DIR/${KIT_NAME}.tar.gz"
ZIP_OUT="$RELEASE_DIR/${KIT_NAME}.zip"

rm -f "$TAR_OUT" "$ZIP_OUT"
tar -czf "$TAR_OUT" -C "$STAGE_PARENT" "$KIT_NAME"

if command -v zip >/dev/null 2>&1; then
  (cd "$STAGE_PARENT" && zip -qr "$ZIP_OUT" "$KIT_NAME")
else
  python3 - "$STAGE_PARENT" "$KIT_NAME" "$ZIP_OUT" <<'PY'
import os
import stat
import sys
import zipfile

stage_parent, kit_name, zip_out = sys.argv[1], sys.argv[2], sys.argv[3]
root_dir = os.path.join(stage_parent, kit_name)
with zipfile.ZipFile(zip_out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for dirpath, _, filenames in os.walk(root_dir):
        for fname in sorted(filenames):
            full = os.path.join(dirpath, fname)
            arcname = os.path.relpath(full, stage_parent)
            st = os.stat(full)
            zi = zipfile.ZipInfo(arcname)
            zi.external_attr = (stat.S_IMODE(st.st_mode) & 0xFFFF) << 16
            with open(full, "rb") as f:
                zf.writestr(zi, f.read(), compress_type=zipfile.ZIP_DEFLATED)
PY
fi

echo ""
echo "Portable Mac Kit built cleanly:"
ls -lh "$TAR_OUT" "$ZIP_OUT"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$TAR_OUT" "$ZIP_OUT"
elif command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$TAR_OUT" "$ZIP_OUT"
fi
