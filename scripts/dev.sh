#!/usr/bin/env bash
# Development stack: whisper-server (:8081) + backend with --watch (:3001)
# + Vite dev server (:3000). Detached; stop with `npm run stop`.
set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"
load_env

require_free_ports "$WEB_PORT" "$API_PORT"

# ── whisper-server ────────────────────────────────────────────────────────
if port_busy "$WHISPER_PORT"; then
  echo "whisper-server already listening on :$WHISPER_PORT — reusing it."
elif [ ! -f "$WHISPER_MODEL_ABS" ]; then
  echo "WARNING: whisper model missing ($WHISPER_MODEL_ABS) — run: npm run setup" >&2
  echo "         Voice input will not work until then." >&2
elif [ ! -x "$WHISPER_SERVER_BIN" ]; then
  echo "WARNING: whisper-server binary missing ($WHISPER_SERVER_BIN) — voice input disabled." >&2
else
  echo "Starting whisper-server on :$WHISPER_PORT ..."
  start_bg whisper "$ROOT/logs/whisper.log" \
    "$WHISPER_SERVER_BIN" -m "$WHISPER_MODEL_ABS" -l en \
    --host 127.0.0.1 --port "$WHISPER_PORT" --no-timestamps
  if wait_for_http "http://127.0.0.1:$WHISPER_PORT/health" 60; then
    echo "whisper-server ready."
  else
    echo "WARNING: whisper-server did not become healthy — see logs/whisper.log" >&2
  fi
fi

# ── backend (Node 24 native TypeScript, watch mode) ───────────────────────
echo "Starting backend on :$API_PORT ..."
start_bg server "$ROOT/logs/server.log" node --watch "$ROOT/server/src/index.ts"
if wait_for_http "http://127.0.0.1:$API_PORT/api/health" 20; then
  echo "backend ready."
else
  echo "WARNING: backend did not become healthy — see logs/server.log" >&2
fi

# ── web (Vite dev server, proxies /api → :3001) ───────────────────────────
echo "Starting web dev server on :$WEB_PORT ..."
start_bg web "$ROOT/logs/web.log" npm --prefix "$ROOT/web" run dev

echo
echo "english-chat dev stack:"
echo "  App: http://localhost:$WEB_PORT"
echo "  API: http://127.0.0.1:$API_PORT"
echo "  Logs: logs/   ·   Stop with: npm run stop"
open_browser "http://localhost:$WEB_PORT"
