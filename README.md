# english-chat — local English speaking practice

A local-first webapp for practicing English speaking: pick a discussion topic,
then have a voice conversation with an AI tutor.

```
push-to-talk mic → speech-to-text (whisper.cpp) → LLM answer (local,
OpenAI-compatible, thinking disabled) → text-to-speech (Piper) → spoken answer
```

Everything runs on your machine. No cloud services. The assistant opens each
session with the topic's opening line (spoken), your transcript is always
visible, and a collapsible vocabulary panel shows useful words for the topic.

## Requirements

- **Node.js 24+** (the backend runs TypeScript natively — no build step)
- **whisper.cpp** with a built `whisper-server` binary
  (default: `/Users/sergio/projects/ai/whisper.cpp/build/bin/whisper-server`,
  override with `WHISPER_SERVER_BIN` in `.env`)
- **Piper TTS** (`piper` CLI; default path
  `/Users/sergio/Library/Python/3.9/bin/piper`, override with `TTS_PIPER_BIN`)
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
| `npm run dev` | Dev stack with hot reload (whisper-server + backend + Vite) |
| `npm run start` | Production-style: builds the web app, serves it on :3000 |
| `npm run stop` | Stops everything `dev`/`start` launched |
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
3. **Talk**: click the mic to record, click again to stop (`Esc` cancels).
   Your transcript appears in the chat; the answer streams as text and is
   spoken sentence-by-sentence as it generates.
4. **Barge in**: just click the mic while the tutor is speaking — playback and
   the in-flight turn are cancelled immediately.
5. **📖 Vocabulary panel**: collapsible cheat-sheet of useful words/phrases
   for the topic. **← button** changes topic (fresh session).

## Troubleshooting

| Symptom | Fix |
|---|---|
| Health dot for whisper red | `npm run stop && npm run dev`; check `logs/whisper.log` |
| "Cannot reach the LLM at …" | Start your LLM server, or fix the URL in the settings drawer |
| HTTP 500 "Conflicting thinking settings" | Restart llama-server with `--reasoning off` |
| "I didn't catch that" | Very short/quiet recordings are rejected before STT — speak a bit longer |
| TTS warning, text-only answers | Check `TTS_PIPER_BIN` / run `npm run setup` (voice missing) |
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

## Architecture

```
Browser (React SPA, Vite)
  └─ SSE client: transcript → token(s) → audio → done / error
Backend (Express, Node 24 native TS, :3001)
  ├─ /api/health, /api/topics, /api/settings(+test-llm)
  ├─ POST /api/sessions → { sessionId, openingLine }
  ├─ GET  /api/sessions/:id/opening   (SSE: spoken opening line)
  ├─ POST /api/sessions/:id/turn      (multipart WAV → SSE turn pipeline)
  └─ serves web/dist (production)
External: whisper-server :8081 (this repo starts it) · your LLM server (yours)
```

Sessions are in-memory only (no database). Sentence-level TTS is pipelined:
sentence *N* is synthesized while the LLM keeps generating *N+1*.
