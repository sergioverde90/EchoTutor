#!/usr/bin/env bash
# One-time setup: download models + install dependencies. Idempotent.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

mkdir -p models/tts logs

# ── .env ──────────────────────────────────────────────────────────────────
if [ ! -f .env ]; then
  cp .env.example .env
  echo "Created .env from .env.example"
fi

# ── Whisper STT model (ggml-small.en, ~466 MB) ────────────────────────────
# Uses whisper.cpp's own download script, but writes ONLY into
# english-chat/models/ (second argument = target directory).
# Optional: point WHISPER_DIR at your local whisper.cpp checkout.
WHISPER_DL="${WHISPER_DIR:-$HOME/whisper.cpp}/models/download-ggml-model.sh"
if [ -f models/ggml-small.en.bin ]; then
  echo "whisper model already present: models/ggml-small.en.bin"
elif [ -x "$WHISPER_DL" ]; then
  echo "Downloading whisper model ggml-small.en ..."
  "$WHISPER_DL" small.en "$ROOT/models"
else
  echo "Downloading whisper model ggml-small.en (curl fallback) ..."
  curl -sfL -o models/ggml-small.en.bin.part \
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin"
  mv models/ggml-small.en.bin.part models/ggml-small.en.bin
fi

# ── Piper TTS voice (en_US-lessac-medium, ~63 MB) ─────────────────────────
# NOTE: the local piper-voices repo contains Git-LFS pointers, not real
# models — download from HuggingFace directly.
HF_BASE="https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium"
VOICE="en_US-lessac-medium"
if [ -f "models/tts/$VOICE.onnx" ]; then
  echo "piper voice already present: models/tts/$VOICE.onnx"
else
  echo "Downloading piper voice $VOICE ..."
  curl -sfL -o "models/tts/$VOICE.onnx.part" "$HF_BASE/$VOICE.onnx"
  mv "models/tts/$VOICE.onnx.part" "models/tts/$VOICE.onnx"
fi
if [ ! -f "models/tts/$VOICE.onnx.json" ]; then
  curl -sfL -o "models/tts/$VOICE.onnx.json" "$HF_BASE/$VOICE.onnx.json"
fi

# ── npm dependencies ──────────────────────────────────────────────────────
echo "Installing server dependencies ..."
npm --prefix server install
echo "Installing web dependencies ..."
npm --prefix web install

echo
echo "Setup complete. Start with: npm run dev"
