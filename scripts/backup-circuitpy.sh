#!/usr/bin/env bash
# Keybow Wonder Studio — Safely back up /Volumes/CIRCUITPY before touching the board.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

SOURCE_DIR="${CIRCUITPY_DIR:-/Volumes/CIRCUITPY}"
BACKUP_ROOT="${BACKUP_ROOT:-$REPO_ROOT/backups}"
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: backup-circuitpy.sh [--source <path>] [--dest <dir>] [--dry-run]

Safely archives your Keybow 2040 CIRCUITPY drive to a timestamped backup folder
and .tar.gz archive before installing new firmware.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --source)
      SOURCE_DIR="$2"
      shift 2
      ;;
    --dest)
      BACKUP_ROOT="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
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

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="$BACKUP_ROOT/circuitpy-backup-$TIMESTAMP"
BACKUP_ARCHIVE="$BACKUP_ROOT/circuitpy-backup-$TIMESTAMP.tar.gz"

if [[ ! -d "$SOURCE_DIR" ]]; then
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "[dry-run] CIRCUITPY drive not currently mounted at: $SOURCE_DIR"
    echo "[dry-run] Would create backup folder: $BACKUP_DIR"
    echo "[dry-run] Would create backup archive: $BACKUP_ARCHIVE"
    exit 0
  fi
  echo "Error: CIRCUITPY drive not found at: $SOURCE_DIR" >&2
  echo "Troubleshooting:" >&2
  echo "  1. Plug in your Keybow 2040 with a USB-C DATA cable (many cables are charge-only)." >&2
  echo "  2. Wait 3 seconds for CIRCUITPY to appear in Finder (/Volumes/CIRCUITPY)." >&2
  echo "  3. Or pass --source /path/to/CIRCUITPY if mounted elsewhere." >&2
  exit 1
fi

echo "Backing up CIRCUITPY from: $SOURCE_DIR"
if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "[dry-run] Would mkdir -p \"$BACKUP_DIR\""
  echo "[dry-run] Would copy contents of \"$SOURCE_DIR\" -> \"$BACKUP_DIR\""
  echo "[dry-run] Would archive \"$BACKUP_DIR\" -> \"$BACKUP_ARCHIVE\""
  exit 0
fi

mkdir -p "$BACKUP_DIR"
cp -Rp "$SOURCE_DIR/." "$BACKUP_DIR/"
tar -czf "$BACKUP_ARCHIVE" -C "$BACKUP_ROOT" "$(basename "$BACKUP_DIR")"

echo "Backup complete!"
echo "  Folder : $BACKUP_DIR"
echo "  Archive: $BACKUP_ARCHIVE"
