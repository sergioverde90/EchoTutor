#!/usr/bin/env bash
# Production-style local stack: whisper-server (:8081) + backend (:3001)
# + built web app served by `vite preview` (:3000). Stop: `npm run stop`.
set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"
load_env

if [ ! -f "$WHISPER_MODEL_ABS" ]; then
  echo "Whisper model missing: $WHISPER_MODEL_ABS" >&2
  echo "Run: npm run setup" >&2
  exit 1
fi
if [ ! -x "$WHISPER_SERVER_BIN" ]; then
  echo "whisper-server binary missing: $WHISPER_SERVER_BIN (check WHISPER_SERVER_BIN in .env)" >&2
  exit 1
fi

require_free_ports "$WEB_PORT" "$API_PORT" "$WHISPER_PORT"

# ── build web ─────────────────────────────────────────────────────────────
echo "Building web app ..."
npm --prefix "$ROOT/web" run build

# ── whisper-server ────────────────────────────────────────────────────────
echo "Starting whisper-server on :$WHISPER_PORT ..."
start_bg whisper "$ROOT/logs/whisper.log" \
  "$WHISPER_SERVER_BIN" -m "$WHISPER_MODEL_ABS" -l en \
  --host 127.0.0.1 --port "$WHISPER_PORT" --no-timestamps
if wait_for_http "http://127.0.0.1:$WHISPER_PORT/health" 60; then
  echo "whisper-server ready."
else
  echo "WARNING: whisper-server did not become healthy — see logs/whisper.log" >&2
fi

# ── backend ───────────────────────────────────────────────────────────────
echo "Starting backend on :$API_PORT ..."
start_bg server "$ROOT/logs/server.log" node "$ROOT/server/src/index.ts"
if wait_for_http "http://127.0.0.1:$API_PORT/api/health" 20; then
  echo "backend ready."
else
  echo "WARNING: backend did not become healthy — see logs/server.log" >&2
fi

# ── web (serves web/dist, proxies /api → :3001) ───────────────────────────
echo "Starting web server on :$WEB_PORT ..."
start_bg web "$ROOT/logs/web.log" npm --prefix "$ROOT/web" run preview

echo
echo "english-chat running:"
echo "  App: http://localhost:$WEB_PORT  (backend also serves the app on :$API_PORT)"
echo "  Logs: logs/   ·   Stop with: npm run stop"
open_browser "http://localhost:$WEB_PORT"
