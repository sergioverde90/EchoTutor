#!/usr/bin/env bash
# Shared helpers for dev.sh / start.sh / stop.sh. Source this file.

load_env() {
  ROOT="$(cd "$(dirname "${BASH_SOURCE[1]}")/.." && pwd)"
  cd "$ROOT"

  # Node 24+ required (native TypeScript execution).
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ "$major" -lt 24 ]; then
    echo "Node.js 24+ is required (found $(node -v 2>/dev/null || echo 'none'))." >&2
    exit 1
  fi

  if [ -f "$ROOT/.env" ]; then
    set -a
    # shellcheck disable=SC1091
    source "$ROOT/.env"
    set +a
  fi

  WHISPER_MODEL="${WHISPER_MODEL:-models/ggml-small.en.bin}"
  WHISPER_PORT="${WHISPER_PORT:-8081}"
  API_PORT="${API_PORT:-3001}"
  WEB_PORT="${WEB_PORT:-3000}"
  # Fall back to whisper-server on PATH; if still empty, the start scripts
  # warn and run without voice input.
  WHISPER_SERVER_BIN="${WHISPER_SERVER_BIN:-$(command -v whisper-server 2>/dev/null || true)}"

  case "$WHISPER_MODEL" in
    /*) WHISPER_MODEL_ABS="$WHISPER_MODEL" ;;
    *)  WHISPER_MODEL_ABS="$ROOT/$WHISPER_MODEL" ;;
  esac

  mkdir -p "$ROOT/.run" "$ROOT/logs"
}

port_busy() {
  lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

# wait_for_http <url> <timeout-seconds>
wait_for_http() {
  local url="$1" timeout="${2:-30}" i=0
  local limit=$((timeout * 2))
  while [ "$i" -lt "$limit" ]; do
    if curl -sf -o /dev/null "$url" 2>/dev/null; then
      return 0
    fi
    sleep 0.5
    i=$((i + 1))
  done
  return 1
}

# start_bg <name> <logfile> <command...>
# Launches a detached background process, records its PID in .run/<name>.pid.
start_bg() {
  local name="$1" logfile="$2"
  shift 2
  nohup "$@" >"$logfile" 2>&1 &
  echo $! >"$ROOT/.run/$name.pid"
}

require_free_ports() {
  local failed=0
  for p in "$@"; do
    if port_busy "$p"; then
      echo "Port $p is already in use. Run: npm run stop" >&2
      failed=1
    fi
  done
  return $failed
}

open_browser() {
  if command -v open >/dev/null 2>&1; then
    open "$1" >/dev/null 2>&1 || true
  fi
}
