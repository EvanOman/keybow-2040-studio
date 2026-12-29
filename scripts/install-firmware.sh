#!/usr/bin/env bash
# Keybow Wonder Studio — Safe CircuitPython firmware installer for Keybow 2040.
# Always backs up CIRCUITPY first and verifies adafruit_is31fl3731 is present.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
FW_DIR="$REPO_ROOT/firmware/keybow-studio-bridge"

TARGET_DIR="${CIRCUITPY_DIR:-/Volumes/CIRCUITPY}"
DRY_RUN=0
SKIP_BACKUP=0

usage() {
  cat <<'EOF'
Usage: install-firmware.sh [--target <path>] [--dry-run] [--skip-backup]

Safely installs Keybow Wonder Studio firmware (boot.py + code.py) to CIRCUITPY:
  1. Runs backup-circuitpy.sh first (unless --skip-backup)
  2. Verifies lib/adafruit_is31fl3731 is installed on CIRCUITPY
  3. Copies boot.py and code.py (keeping CIRCUITPY drive + REPL console enabled)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)
      TARGET_DIR="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --skip-backup)
      SKIP_BACKUP=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ ! -f "$FW_DIR/boot.py" || ! -f "$FW_DIR/code.py" ]]; then
  echo "Error: Firmware source files missing in $FW_DIR" >&2
  exit 1
fi

echo "Keybow Wonder Studio — Firmware Installer"
echo "  Source: $FW_DIR"
echo "  Target: $TARGET_DIR"

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "  Mode  : DRY RUN (no files will be modified)"
fi

if [[ ! -d "$TARGET_DIR" ]]; then
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[dry-run] Target drive not currently mounted at $TARGET_DIR"
    echo "[dry-run] Step 1: Would run $SCRIPT_DIR/backup-circuitpy.sh --source \"$TARGET_DIR\""
    echo "[dry-run] Step 2: Would verify $TARGET_DIR/lib/adafruit_is31fl3731 exists"
    echo "[dry-run] Step 3: Would copy boot.py and code.py to $TARGET_DIR/"
    exit 0
  fi
  echo "Error: CIRCUITPY drive not found at $TARGET_DIR" >&2
  echo "Plug in your Keybow 2040 with a USB-C DATA cable and wait for CIRCUITPY to mount." >&2
  exit 1
fi

# Step 1: Mandatory safety backup
if [[ "$SKIP_BACKUP" -eq 0 ]]; then
  if [[ "$DRY_RUN" -eq 1 ]]; then
    "$SCRIPT_DIR/backup-circuitpy.sh" --source "$TARGET_DIR" --dry-run
  else
    "$SCRIPT_DIR/backup-circuitpy.sh" --source "$TARGET_DIR"
  fi
else
  echo "Warning: Skipping CIRCUITPY backup (--skip-backup)."
fi

# Step 2: Verify adafruit_is31fl3731 library is present
if [[ ! -d "$TARGET_DIR/lib/adafruit_is31fl3731" && ! -f "$TARGET_DIR/lib/adafruit_is31fl3731.mpy" ]]; then
  echo "" >&2
  echo "Missing required CircuitPython library: adafruit_is31fl3731" >&2
  echo "  1. Download the Adafruit CircuitPython Library Bundle matching your CircuitPython version:" >&2
  echo "     https://circuitpython.org/libraries" >&2
  echo "  2. Copy the bundle's lib/adafruit_is31fl3731 folder into:" >&2
  echo "     $TARGET_DIR/lib/adafruit_is31fl3731" >&2
  echo "  3. Re-run ./scripts/install-firmware.sh" >&2
  if [[ "$DRY_RUN" -eq 0 ]]; then
    exit 1
  fi
else
  echo "Verified: adafruit_is31fl3731 library found in $TARGET_DIR/lib/"
fi

# Step 3: Copy boot.py and code.py
if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[dry-run] Would copy $FW_DIR/boot.py -> $TARGET_DIR/boot.py"
  echo "[dry-run] Would copy $FW_DIR/code.py -> $TARGET_DIR/code.py"
  exit 0
fi

cp -f "$FW_DIR/boot.py" "$TARGET_DIR/boot.py"
cp -f "$FW_DIR/code.py" "$TARGET_DIR/code.py"
sync

echo ""
echo "Firmware installed cleanly to $TARGET_DIR!"
echo "IMPORTANT: Unplug and replug your Keybow 2040 ONCE (or press RESET) so boot.py"
echo "activates the dedicated USB-CDC data port."
echo "(Hold SW0 while plugging in at any time to enter safe mode.)"
