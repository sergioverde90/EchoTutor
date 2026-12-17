#!/usr/bin/env python3
"""Persistent Kokoro TTS worker for english-chat.

Contract (JSON-lines over stdio, one request → one response):

  request:  {"id": 1, "text": "...", "voice": "af_heart", "speed": 1.0}
  response: {"id": 1, "ok": true,  "wavBase64": "<16-bit PCM WAV>"}
        or: {"id": 1, "ok": false, "error": "..."}

On startup the worker prints {"ready": true} once the model is loaded.
The server keeps this process alive across a session so the ~0.5 s model
load is paid once instead of per sentence (unlike the piper bridge, which
spawns a fresh process per sentence).

Usage:
  .venv/bin/python tts_kokoro_worker.py <kokoro.onnx> <voices.bin>
"""

import base64
import io
import json
import sys


def main() -> None:
    if len(sys.argv) != 3:
        print("usage: tts_kokoro_worker.py <model.onnx> <voices.bin>", file=sys.stderr)
        sys.exit(2)
    model_path, voices_path = sys.argv[1], sys.argv[2]

    # Imported here so a bad install fails loudly on stderr, not silently.
    import soundfile as sf
    from kokoro_onnx import Kokoro

    kokoro = Kokoro(model_path, voices_path)

    sys.stdout.write(json.dumps({"ready": True}) + "\n")
    sys.stdout.flush()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            req = json.loads(line)
            rid = req.get("id")
            text = (req.get("text") or "").strip()
            voice = req.get("voice") or "af_heart"
            speed = float(req.get("speed") or 1.0)
            if not text:
                resp = {"id": rid, "ok": False, "error": "empty text"}
            else:
                samples, sr = kokoro.create(text, voice=voice, speed=speed)
                buf = io.BytesIO()
                sf.write(buf, samples, sr, subtype="PCM_16", format="WAV")
                resp = {
                    "id": rid,
                    "ok": True,
                    "wavBase64": base64.b64encode(buf.getvalue()).decode("ascii"),
                }
        except Exception as exc:  # noqa: BLE001 — report anything to the server
            resp = {"id": rid, "ok": False, "error": str(exc)}
        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
