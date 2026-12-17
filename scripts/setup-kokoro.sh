#!/usr/bin/env bash
# Optional: provision Kokoro TTS — dramatically more natural speech than
# Piper (82M-param flow-matching model, Apache 2.0, fully local).
#
# Installs into models/kokoro/: a Python venv (kokoro-onnx + soundfile)
# and the model files (~350 MB total). Afterwards set in .env:
#
#   TTS_ENGINE=kokoro
#   TTS_KOKORO_VOICE=af_heart
#
# Piper remains available as a fallback (TTS_ENGINE=piper).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

KOKORO_DIR="models/kokoro"
MODEL_URL="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/kokoro-v1.0.onnx"
VOICES_URL="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/voices-v1.0.bin"

# ── Python ≥ 3.10 (kokoro-onnx needs 3.10–3.13) ───────────────────────────
PYTHON=""
for cand in python3.12 python3.13 python3.11 python3.10 python3; do
  if command -v "$cand" >/dev/null 2>&1; then
    ver="$("$cand" -c 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")')"
    major="${ver%%.*}"; minor="${ver##*.}"
    if [ "$major" -ge 3 ] && [ "$minor" -ge 10 ]; then PYTHON="$cand"; break; fi
  fi
done
if [ -z "$PYTHON" ]; then
  echo "ERROR: need Python 3.10–3.13 for kokoro-onnx (found none)." >&2
  exit 1
fi
echo "Using $PYTHON ($("$PYTHON" --version 2>&1))"

mkdir -p "$KOKORO_DIR"

# ── venv + packages ────────────────────────────────────────────────────────
if [ ! -x "$KOKORO_DIR/.venv/bin/python" ]; then
  echo "Creating venv in $KOKORO_DIR/.venv ..."
  "$PYTHON" -m venv "$KOKORO_DIR/.venv"
fi
echo "Installing kokoro-onnx + soundfile ..."
"$KOKORO_DIR/.venv/bin/pip" install -q --upgrade pip
"$KOKORO_DIR/.venv/bin/pip" install -q kokoro-onnx soundfile

# ── Model files ────────────────────────────────────────────────────────────
if [ -f "$KOKORO_DIR/kokoro-v1.0.onnx" ]; then
  echo "model already present: $KOKORO_DIR/kokoro-v1.0.onnx"
else
  echo "Downloading Kokoro model (~325 MB) ..."
  curl -fL --progress-bar -o "$KOKORO_DIR/kokoro-v1.0.onnx.part" "$MODEL_URL"
  mv "$KOKORO_DIR/kokoro-v1.0.onnx.part" "$KOKORO_DIR/kokoro-v1.0.onnx"
fi
if [ -f "$KOKORO_DIR/voices-v1.0.bin" ]; then
  echo "voices already present: $KOKORO_DIR/voices-v1.0.bin"
else
  echo "Downloading voice bank (~28 MB) ..."
  curl -fL --progress-bar -o "$KOKORO_DIR/voices-v1.0.bin.part" "$VOICES_URL"
  mv "$KOKORO_DIR/voices-v1.0.bin.part" "$KOKORO_DIR/voices-v1.0.bin"
fi

# ── Smoke test ─────────────────────────────────────────────────────────────
echo "Smoke test ..."
echo '{"id":1,"text":"Kokoro is ready.","voice":"af_heart"}' |
  "$KOKORO_DIR/.venv/bin/python" scripts/tts_kokoro_worker.py \
    "$KOKORO_DIR/kokoro-v1.0.onnx" "$KOKORO_DIR/voices-v1.0.bin" |
  head -2 | tail -1 | grep -q '"ok":true' \
  && echo "worker OK" || { echo "worker smoke test FAILED" >&2; exit 1; }

echo
echo "Setup complete. To use it, add to .env:"
echo "  TTS_ENGINE=kokoro"
echo "  TTS_KOKORO_VOICE=af_heart   # or am_michael, af_bella, … (see VOICES.md of Kokoro-82M)"
echo "then restart the backend."
