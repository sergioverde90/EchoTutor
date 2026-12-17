# english-chat — local English speaking practice

A local-first webapp for practicing English speaking: pick a discussion topic,
then have a voice conversation with an AI tutor.

```
push-to-talk mic → speech-to-text (whisper.cpp) → LLM answer (local,
OpenAI-compatible, thinking disabled) → text-to-speech (Kokoro or Piper)
→ spoken answer
```

Everything runs on your machine. No cloud services. The assistant opens each
session with the topic's opening line (spoken), your transcript is always
visible, and a collapsible vocabulary panel shows useful words for the topic.

## Requirements

- **Node.js 24+** (the backend runs TypeScript natively — no build step)
- **whisper.cpp** with a built `whisper-server` binary on your PATH, or set
  its full path with `WHISPER_SERVER_BIN` in `.env`
- **TTS — one of two local engines** (select with `TTS_ENGINE` in `.env`):
  - **Kokoro** (recommended, much more natural speech): provision once with
    `scripts/setup-kokoro.sh` (~350 MB into `models/kokoro/`), then set
    `TTS_ENGINE=kokoro` and pick a voice with `TTS_KOKORO_VOICE`
    (default `af_heart`; ~54 voices, e.g. `am_michael`, `af_bella`)
  - **Piper** (lightweight fallback): `piper` CLI on your PATH, or set its
    full path with `TTS_PIPER_BIN` (pip `--user` installs typically live in
    `~/Library/Python/<version>/bin` on macOS)
- An **OpenAI-compatible LLM server** you run yourself (e.g. llama.cpp with
  Qwen4). The app only *calls* it — it never starts or manages it.

## Quick start

```bash
npm run setup   # one-time: downloads whisper model + Piper voice, npm installs
npm run dev     # starts whisper-server (:8081), backend (:3001), web (:3000)
```

Then open **http://localhost:3000** and pick a topic.

| Command | What it does |
|---|---|
| `npm run setup` | Idempotent: downloads `ggml-small.en.bin` + `en_US-lessac-medium` voice into `models/`, installs server/web deps, creates `.env` |
| `scripts/setup-kokoro.sh` | Optional: provisions Kokoro TTS (Python venv + ~350 MB model) for much more natural speech |
| `npm run dev` | Dev stack with hot reload (whisper-server + backend + Vite) |
| `npm run start` | Production-style: builds the web app, serves it on :3000 |
| `npm run stop` | Stops everything `dev`/`start` launched |
| `npm run prune-audio` | Deletes stored utterance audio older than `AUDIO_RETENTION_DAYS` (also happens on boot) |
| `npm run typecheck` | Type-checks server + web |

Logs go to `logs/`, PID files to `.run/`.

## Configuring the LLM

Defaults live in `.env` (copy of `.env.example`), but the **LLM host is
runtime-configurable**: open the ⚙️ settings drawer in the app, enter the base
URL (e.g. `http://127.0.0.1:8080/v1` or a LAN machine like
`http://192.168.1.50:8080/v1`), the model name, and press **Test connection**.
Changes persist server-side (`server/data/settings.json`, gitignored) and
apply to new turns immediately. All LLM traffic goes server→LLM, so a
LAN-hosted LLM works without any CORS setup — a remote llama.cpp server just
needs `--host 0.0.0.0`.

If your endpoint requires authentication (e.g. a LiteLLM proxy returning
HTTP 401), put the bearer token in the **API key** field of the drawer (or
`LLM_API_KEY` in `.env`). It is sent as `Authorization: Bearer <key>` and is
stored only in the local, gitignored `settings.json`.

### Qwen4 / thinking mode

The app sends `chat_template_kwargs: {"enable_thinking": false}` (never
combined with `reasoning_effort`) plus Qwen's official non-thinking-mode
sampling parameters, and defensively strips any `reasoning_content` or
``…`` blocks — reasoning never reaches the UI or the TTS voice.

If your LLM answers with **HTTP 500 "Conflicting thinking settings"**, your
server was started with a server-side reasoning default; restart it with
`--reasoning off` (llama.cpp) rather than changing app code.

## Using the app

1. **Pick a topic** (or Free talk) — filter by CEFR level if you like.
2. **Choose your tutor**: Companion (no corrections), Gentle (1–2 corrections
   per turn), or Strict (thorough corrections), plus your CEFR level (A2–C1).
   Feedback is **mistakes-only** by default: the tutor corrects real errors but
   never "re-suggests" things you said correctly — opt in to **+ style
   suggestions** if you also want occasional alternative phrasings. On
   discussion topics the tutor follows short tangents but steers back to the
   topic (Free talk has no anchor).
3. **Talk**: click the mic to record and click again to stop — or **hold
   Spacebar** to record and release to send (`Esc` cancels).
   Your transcript appears in the chat; the answer streams as text and is
   spoken sentence-by-sentence as it generates.
4. **Barge in**: just click the mic while the tutor is speaking — playback and
   the in-flight turn are cancelled immediately.
5. **📖 Vocabulary panel**: collapsible cheat-sheet of useful words/phrases
   for the topic. **← button** changes topic (fresh session).
6. **📋 Wrap up**: click anytime for an instant coach summary of what to
   improve (grammar, word usage, phrasing — e.g. "misused 'used to'").
   Text-only card; the conversation continues afterwards. It's also included
   in the 📊 export, and eng-tutor adds phoneme-level pronunciation feedback
   on top (see below).

## Customizing topics

Topics are configured in **[`topics.json`](topics.json)** at the project root
(tracked in git — edit it freely, it's yours). The file is **hot-reloaded**:
save it and refresh the browser; no restart needed. Each topic:

```json
{
  "id": "cooking-and-recipes",   // unique kebab-case key (used in exports)
  "title": "Cooking & recipes",  // shown on the topic card
  "category": "Daily life",      // group label on the card
  "level": "A2",                 // CEFR filter tag, or "any" (like free-talk)
  "emoji": "🍳",                 // card icon
  "openingLine": "…",            // the tutor's first spoken message
  "guidance": "…",               // steering for the system prompt — shape HOW
                                 //   the conversation goes (questions to ask,
                                 //   scenarios, correction style)
  "vocabulary": ["…", "…"]       // 5–8 items for the 📖 cheat-sheet panel
}
```

Keep at least one topic in the file (an empty list makes `/api/topics` fail),
and `id`s must be unique. `free-talk` is special: its `level` is `"any"`, so
it always appears regardless of the level filter.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Health dot for whisper red | `npm run stop && npm run dev`; check `logs/whisper.log` |
| "Cannot reach the LLM at …" | Start your LLM server, or fix the URL in the settings drawer |
| HTTP 500 "Conflicting thinking settings" | Restart llama-server with `--reasoning off` |
| "I didn't catch that" | Very short/quiet recordings are rejected before STT — speak a bit longer |
| TTS warning, text-only answers | `TTS_ENGINE=kokoro`: run `scripts/setup-kokoro.sh`. Piper: check `TTS_PIPER_BIN` / run `npm run setup` (voice missing) |
| Mic slow to start / speech late with Bluetooth headphones | The app pre-warms mic + audio at session start; a brief quality dip when talking is normal macOS Bluetooth profile switching (A2DP↔HFP), not an app bug |
| Port already in use | `npm run stop` |

## LAN access (optional)

Set `BIND_HOST=0.0.0.0` in `.env` to expose the app on your home network.
Two caveats:

- The app is **unauthenticated** — home-network use only.
- Browsers only allow microphone access on **secure contexts**
  (https:// or localhost). Opening `http://<mac-ip>:3000` from another device
  will *block* the mic. Use one of: mkcert self-signed cert, Tailscale Serve
  (automatic HTTPS), or an SSH port-forward (`ssh -L 3000:localhost:3000 …`)
  and browse to localhost on the remote machine.

## Analyzing your conversations with eng-tutor

Every utterance you record is kept (raw 16 kHz WAV, `server/data/sessions/`,
gitignored, pruned after `AUDIO_RETENTION_DAYS` — default 30) so a
conversation can be handed to the [eng-tutor](../transcriber) analysis
pipeline for grammar / filler-word / **phoneme-level pronunciation**
feedback:

1. Click **📊** in the chat header. The utterances are merged into one
   recording (0.8 s silence between them — eng-tutor's VAD re-splits them
   back into per-utterance segments) and written to
   `../transcriber/data/recordings/chat-<topic>-<timestamp>/`, together with
   a `source.json` sidecar mapping utterances/offsets to your chat turns.
2. Analyze it: `cd ../transcriber && uv run eng-tutor analyze <session-name>`
   (the banner shows the exact command). The report lands in
   `transcriber/data/feedback/<session-name>.md` and the session joins
   `eng-tutor sessions` / `digest` alongside your meeting recordings.

Configure the target folder with `TRANSCRIBER_RECORDINGS_DIR` in `.env`.
eng-tutor needs its own LLM settings (`tutor_url` / `tutor_api_key` in its
`config.toml`) — it never shares english-chat's settings.

## Architecture

```
Browser (React SPA, Vite)
  └─ SSE client: transcript → token(s) → audio → done / error
Backend (Express, Node 24 native TS, :3001)
  ├─ /api/health, /api/topics, /api/settings(+test-llm)
  ├─ POST /api/sessions → { sessionId, openingLine }
  ├─ GET  /api/sessions/:id/opening   (SSE: spoken opening line)
  ├─ POST /api/sessions/:id/turn      (multipart WAV → SSE turn pipeline)
  ├─ POST /api/sessions/:id/export    (merge utterances → eng-tutor session)
  └─ serves web/dist (production)
External: whisper-server :8081 (this repo starts it) · your LLM server (yours)
```

Sessions are in-memory only (no database). Sentence-level TTS is pipelined:
sentence *N* is synthesized while the LLM keeps generating *N+1*.
