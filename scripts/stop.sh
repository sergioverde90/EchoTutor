#!/usr/bin/env bash
# Stop everything started by dev.sh / start.sh (PID files in .run/).
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

stopped=0
for name in web server whisper; do
  pidfile="$ROOT/.run/$name.pid"
  if [ ! -f "$pidfile" ]; then
    continue
  fi
  pid="$(cat "$pidfile" 2>/dev/null || true)"
  rm -f "$pidfile"
  if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then
    continue
  fi
  # children first (e.g. vite → esbuild), then the process itself
  pkill -TERM -P "$pid" 2>/dev/null || true
  kill -TERM "$pid" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.3
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -KILL "$pid" 2>/dev/null || true
  fi
  echo "stopped $name (pid $pid)"
  stopped=1
done

if [ "$stopped" -eq 1 ]; then
  echo "Done."
else
  echo "No managed processes were running."
fi
