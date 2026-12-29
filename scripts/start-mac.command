#!/usr/bin/env bash
# Keybow Wonder Studio — Double-clickable macOS Launcher (Apple Silicon & Intel).
# Starts the zero-dependency local Python bridge on http://127.0.0.1:4173
# and opens Chrome (or Safari/default browser — both work over the local WebSocket bridge!).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

HOST="${KEYBOW_HOST:-127.0.0.1}"
PORT="${KEYBOW_PORT:-4173}"
STUDIO_URL="http://${HOST}:${PORT}/?bridge=1"

echo "=================================================="
echo "  Keybow Wonder Studio — Mac Portable Launcher"
echo "=================================================="

if ! command -v python3 >/dev/null 2>&1; then
  echo "Error: python3 was not found on this Mac." >&2
  echo "Install Apple Command Line Tools by running: xcode-select --install" >&2
  exit 1
fi

if [[ ! -f "$REPO_ROOT/dist/index.html" ]]; then
  if command -v npm >/dev/null 2>&1 && [[ -f "$REPO_ROOT/package.json" ]]; then
    echo "dist/ not built yet — building Keybow Wonder Studio..."
    npm run build
  else
    echo "Error: Built studio files not found at $REPO_ROOT/dist/index.html" >&2
    exit 1
  fi
fi

BRIDGE_ARGS=(
  "$REPO_ROOT/bridge/keybow_bridge.py"
  "--host" "$HOST"
  "--http-port" "$PORT"
  "--dist" "$REPO_ROOT/dist"
)

if [[ -n "${KEYBOW_SERIAL_PORT:-}" ]]; then
  BRIDGE_ARGS+=("--port" "$KEYBOW_SERIAL_PORT")
fi

BRIDGE_PID=""
cleanup() {
  if [[ -n "$BRIDGE_PID" ]] && kill -0 "$BRIDGE_PID" 2>/dev/null; then
    kill "$BRIDGE_PID" 2>/dev/null || true
    wait "$BRIDGE_PID" 2>/dev/null || true
  fi
}
trap cleanup INT TERM EXIT

python3 "${BRIDGE_ARGS[@]}" &
BRIDGE_PID=$!

# Wait briefly for the local bridge server to accept HTTP connections
READY=0
for _ in $(seq 1 40); do
  if ! kill -0 "$BRIDGE_PID" 2>/dev/null; then
    echo "Bridge exited unexpectedly. Check if port $PORT is already in use." >&2
    exit 1
  fi
  if python3 -c "import urllib.request; urllib.request.urlopen('http://${HOST}:${PORT}/api/status', timeout=0.4)" >/dev/null 2>&1; then
    READY=1
    break
  fi
  sleep 0.15
done

if [[ "$READY" -eq 1 ]]; then
  echo ""
  echo "Opening Keybow Wonder Studio at $STUDIO_URL ..."
  if [[ "$(uname -s)" == "Darwin" ]]; then
    if [[ -d "/Applications/Google Chrome.app" ]]; then
      open -a "Google Chrome" "$STUDIO_URL" || open "$STUDIO_URL"
    else
      open "$STUDIO_URL"
    fi
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$STUDIO_URL" >/dev/null 2>&1 || true
  fi
else
  echo "Warning: Bridge took longer than expected to respond; try opening $STUDIO_URL manually."
fi

echo ""
echo "Keep this window open while playing! Press Ctrl+C (or close window) to stop."
wait "$BRIDGE_PID"
