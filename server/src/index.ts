import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import Busboy from 'busboy';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, PROJECT_ROOT } from './config.ts';
import { AppError, errMessage, errRetryable } from './errors.ts';
import { getTopic, loadTopics } from './topics.ts';
import {
  addSummary,
  appendMessages,
  createSession,
  getSession,
  historyFor,
  recordUserUtterance,
  type Session,
} from './sessions.ts';
import { CEFR_LEVELS, PERSONA_IDS, type CefrLevel, type PersonaId } from './prompts.ts';
import { buildCoachMessages, MIN_UTTERANCES_FOR_SUMMARY } from './coach.ts';
import {
  normalizeSettingsPatch,
  resolveSettings,
  saveRuntimeSettings,
  voicePathFor,
} from './settings.ts';
import { streamChatCompletion, testLlmConnection } from './llm.ts';
import {
  analyzeWavEnergy,
  MIN_UTTERANCE_RMS,
  MIN_UTTERANCE_SEC,
  transcribeWav,
  whisperStatus,
} from './stt.ts';
import {
  sanitizeForSpeech,
  SentenceSplitter,
  speedFactorForSentence,
  synthesizeToWav,
} from './tts.ts';
import { KokoroWorker, kokoroAvailable } from './kokoro.ts';
import {
  exportSessionAudio,
  pruneOldSessionAudio,
  saveUtteranceTranscript,
  saveUtteranceWav,
} from './archive.ts';

const config = loadConfig();
const kokoro = new KokoroWorker(config);

/**
 * Synthesize one sentence to WAV bytes with the configured engine.
 * Throws AppError when TTS is unavailable — callers fall back to text-only.
 */
async function synthesizeSpeech(text: string, signal?: AbortSignal): Promise<Buffer> {
  const settings = resolveSettings(config);
  if (config.ttsEngine === 'kokoro') {
    return kokoro.synthesize(text, {
      signal,
      voice: settings.ttsVoice,
      speed: settings.ttsSpeed * speedFactorForSentence(text),
    });
  }
  return synthesizeToWav(text, {
    piperBin: config.piperBin,
    voicePath: voicePathFor(config, settings.ttsVoice),
    signal,
  });
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

// ── SSE helpers ──────────────────────────────────────────────────────────

function sseSetup(res: Response): void {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
}

function sseSend(res: Response, event: string, data: unknown): void {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// ── Health ───────────────────────────────────────────────────────────────

interface HealthSnapshot {
  whisper: boolean;
  llm: boolean;
  tts: boolean;
}

let healthCache: { at: number; value: HealthSnapshot } | null = null;

app.get('/api/health', async (_req, res) => {
  if (healthCache && Date.now() - healthCache.at < 5_000) {
    res.json(healthCache.value);
    return;
  }
  const settings = resolveSettings(config);
  const [whisper, llm] = await Promise.all([
    whisperStatus(config),
    testLlmConnection(settings.llmBaseUrl, settings.llmApiKey),
  ]);
  const tts =
    config.ttsEngine === 'kokoro'
      ? kokoroAvailable(config)
      : existsSync(config.piperBin) && existsSync(voicePathFor(config, settings.ttsVoice));
  const value: HealthSnapshot = { whisper: whisper.up, llm: llm.ok, tts };
  healthCache = { at: Date.now(), value };
  res.json(value);
});

// ── Topics ───────────────────────────────────────────────────────────────

app.get('/api/topics', (_req, res) => {
  try {
    res.json(loadTopics());
  } catch (e) {
    res.status(500).json({ error: errMessage(e) });
  }
});

// ── Settings (runtime-editable; win over .env) ───────────────────────────

app.get('/api/settings', (_req, res) => {
  res.json(resolveSettings(config));
});

app.put('/api/settings', (req, res) => {
  try {
    const patch = normalizeSettingsPatch(req.body);
    saveRuntimeSettings(config, patch);
    healthCache = null;
    res.json(resolveSettings(config));
  } catch (e) {
    res.status(400).json({ error: errMessage(e) });
  }
});

app.post('/api/settings/test-llm', async (req, res) => {
  const body = (req.body ?? {}) as { baseUrl?: unknown; apiKey?: unknown };
  const current = resolveSettings(config);
  const baseUrl =
    typeof body.baseUrl === 'string' && body.baseUrl.trim() !== ''
      ? body.baseUrl.trim()
      : current.llmBaseUrl;
  // Use the key from the request (drawer input); fall back to the stored one.
  const apiKey =
    typeof body.apiKey === 'string' && body.apiKey.trim() !== ''
      ? body.apiKey.trim()
      : current.llmApiKey;
  res.json(await testLlmConnection(baseUrl, apiKey));
});

// ── Sessions ─────────────────────────────────────────────────────────────

app.post('/api/sessions', (req, res) => {
  const body = (req.body ?? {}) as {
    topicId?: unknown;
    persona?: unknown;
    cefr?: unknown;
    styleSuggestions?: unknown;
  };
  const topic = typeof body.topicId === 'string' ? getTopic(body.topicId) : undefined;
  if (!topic) {
    res.status(400).json({ error: `Unknown topicId: ${String(body.topicId)}` });
    return;
  }
  const persona = (body.persona ?? 'companion') as PersonaId;
  if (!PERSONA_IDS.includes(persona)) {
    res.status(400).json({ error: `Invalid persona. Use one of: ${PERSONA_IDS.join(', ')}` });
    return;
  }
  const cefr = (body.cefr ?? 'B1') as CefrLevel;
  if (!CEFR_LEVELS.includes(cefr)) {
    res.status(400).json({ error: `Invalid cefr. Use one of: ${CEFR_LEVELS.join(', ')}` });
    return;
  }

  const styleSuggestions = body.styleSuggestions === true;
  const session = createSession(topic, persona, cefr, styleSuggestions);
  // The opening line is conceptually always spoken — remember it in history
  // even if the client never plays the audio.
  appendMessages(session.id, [{ role: 'assistant', content: topic.openingLine }]);
  res.json({ sessionId: session.id, openingLine: topic.openingLine });
});

/** Spoken opening line for a fresh session (SSE: token → audio → done). */
app.get('/api/sessions/:id/opening', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }
  sseSetup(res);
  const abort = new AbortController();
  // Detect client disconnect via the RESPONSE: (modern Node fires
  // req 'close' as soon as the request body is consumed, which would abort
  // every turn immediately). req.destroy() unblocks a half-finished upload.
  res.on('close', () => {
    if (!res.writableEnded) {
      abort.abort();
      req.destroy();
    }
  });

  void (async () => {
    try {
      const line = session.topic.openingLine;
      sseSend(res, 'token', { text: line });
      try {
        const wav = await synthesizeSpeech(sanitizeForSpeech(line), abort.signal);
        if (!abort.signal.aborted) {
          sseSend(res, 'audio', { seq: 0, wavBase64: wav.toString('base64') });
        }
      } catch (e) {
        // TTS failure → text-only fallback with a visible warning.
        if (!abort.signal.aborted) {
          sseSend(res, 'done', { fullText: line, warning: errMessage(e) });
          return;
        }
      }
      if (!abort.signal.aborted && !res.writableEnded) {
        sseSend(res, 'done', { fullText: line });
      }
    } finally {
      res.end();
    }
  })();
});

/** Text-only message (used for validation/debugging; no audio). */
app.post('/api/sessions/:id/message', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }
  const text =
    typeof (req.body as { text?: unknown })?.text === 'string'
      ? ((req.body as { text: string }).text ?? '').trim()
      : '';
  if (!text) {
    res.status(400).json({ error: 'Body must include a non-empty "text" field.' });
    return;
  }

  sseSetup(res);
  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abort.abort();
      req.destroy();
    }
  });

  void (async () => {
    try {
      appendMessages(session.id, [{ role: 'user', content: text }]);
      // Text turns are learner utterances too — the wrap-up coach and the
      // min-utterances guard must see them, same as voice turns.
      recordUserUtterance(session.id, text);
      const settings = resolveSettings(config);
      let fullText = '';
      for await (const token of streamChatCompletion(
        {
          baseUrl: settings.llmBaseUrl,
          model: settings.llmModel,
          flavor: settings.llmFlavor,
          apiKey: settings.llmApiKey,
        },
        historyFor(session),
        config.llmSampling,
        abort.signal,
      )) {
        fullText += token;
        sseSend(res, 'token', { text: token });
      }
      if (!abort.signal.aborted && !res.writableEnded) {
        if (fullText.trim()) {
          appendMessages(session.id, [{ role: 'assistant', content: fullText.trim() }]);
        }
        sseSend(res, 'done', { fullText: fullText.trim() });
      }
    } catch (e) {
      if (!abort.signal.aborted && !res.writableEnded) {
        sseSend(res, 'error', { message: errMessage(e), retryable: errRetryable(e) });
      }
    } finally {
      res.end();
    }
  })();
});

// ── Voice turn: WAV upload → whisper → LLM → Piper (SSE) ────────────────

const MAX_WAV_BYTES = 30 * 1024 * 1024;

function readWavUpload(req: Request, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const bb = Busboy({
      headers: req.headers,
      limits: { fileSize: MAX_WAV_BYTES, files: 1 },
    });
    const chunks: Buffer[] = [];
    let received = false;
    let failed = false;
    let settled = false;

    const done = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = (): void => {
      bb.destroy();
      done(() => reject(new AppError('Turn cancelled.', false)));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });

    bb.on('file', (_field, file) => {
      received = true;
      file.on('data', (c: Buffer) => chunks.push(c));
      file.on('limit', () => {
        failed = true;
        bb.destroy(new AppError('Recording is too large.', false));
      });
    });
    bb.on('finish', () => {
      if (failed) return;
      done(() => {
        if (!received) {
          reject(new AppError('No audio uploaded (expected multipart field "file").', false));
          return;
        }
        resolve(Buffer.concat(chunks));
      });
    });
    bb.on('error', (e: Error) => {
      done(() =>
        reject(e instanceof AppError ? e : new AppError(`Upload error: ${errMessage(e)}`, false)),
      );
    });

    req.on('error', (e: Error) => {
      bb.destroy(e);
    });
    req.pipe(bb);
  });
}

function assertWav(buf: Buffer): void {
  if (
    buf.length < 44 ||
    buf.toString('ascii', 0, 4) !== 'RIFF' ||
    buf.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new AppError('Expected a 16-bit PCM WAV recording.', false);
  }
}

/**
 * Full turn pipeline:
 *   WAV → whisper /inference → `transcript` → LLM stream → `token`s
 *   → sentence split → pipelined Piper synthesis → ordered `audio`
 *   → `done`. Barge-in aborts everything via the shared AbortSignal.
 */
async function runTurn(
  req: Request,
  res: Response,
  session: Session,
  signal: AbortSignal,
): Promise<void> {
  const settings = resolveSettings(config);

  // 1) Upload
  let wav: Buffer;
  try {
    wav = await readWavUpload(req, signal);
    assertWav(wav);
  } catch (e) {
    if (!signal.aborted) {
      sseSend(res, 'error', { message: errMessage(e), retryable: errRetryable(e) });
    }
    return;
  }
  if (signal.aborted) return;

  // Energy gate: pure/near silence and micro-clips are rejected before
  // whisper — whisper hallucinates words out of silence, and the plan's
  // error matrix wants a friendly "didn't catch that" with no LLM call.
  const energy = analyzeWavEnergy(wav);
  if (
    energy !== null &&
    (energy.durationSec < MIN_UTTERANCE_SEC || energy.rms < MIN_UTTERANCE_RMS)
  ) {
    sseSend(res, 'error', {
      message: "I didn't catch that — could you try saying it again?",
      retryable: true,
    });
    return;
  }

  // Persist the raw utterance for later eng-tutor export (best-effort —
  // archive problems must never break the conversation).
  const utteranceIndex = await saveUtteranceWav(config, session.id, wav);

  // 2) Speech-to-text
  let transcript = '';
  try {
    transcript = await transcribeWav(config, wav, signal);
  } catch (e) {
    if (!signal.aborted) {
      sseSend(res, 'error', { message: errMessage(e), retryable: errRetryable(e) });
    }
    return;
  }
  if (signal.aborted) return;

  // 3) Empty/garbage transcript → friendly hint, no LLM call
  if (!transcript) {
    sseSend(res, 'error', {
      message: "I didn't catch that — could you try saying it again?",
      retryable: true,
    });
    return;
  }
  if (utteranceIndex !== null) {
    void saveUtteranceTranscript(config, session.id, utteranceIndex, transcript);
  }
  sseSend(res, 'transcript', { text: transcript });
  appendMessages(session.id, [{ role: 'user', content: transcript }]);
  recordUserUtterance(session.id, transcript);

  // 4) LLM + pipelined TTS
  let ttsWarning: string | null = null;
  if (config.ttsEngine === 'kokoro') {
    if (!kokoroAvailable(config)) {
      ttsWarning =
        'Text-to-speech is unavailable (Kokoro not provisioned — run scripts/setup-kokoro.sh, or set TTS_ENGINE=piper) — showing text only.';
    }
  } else {
    const voicePath = voicePathFor(config, resolveSettings(config).ttsVoice);
    if (!existsSync(config.piperBin) || !existsSync(voicePath)) {
      ttsWarning =
        'Text-to-speech is unavailable (piper or voice missing) — showing text only.';
    }
  }

  const splitter = new SentenceSplitter();
  let fullText = '';
  let audioSeq = 0;
  let emitChain: Promise<void> = Promise.resolve();

  const enqueueSpeech = (sentence: string): void => {
    const clean = sanitizeForSpeech(sentence);
    if (!clean) return;
    // Start synthesis immediately (pipelined with ongoing generation)…
    const synth: Promise<Buffer | null> = ttsWarning
      ? Promise.resolve(null)
      : synthesizeSpeech(clean, signal).catch((e) => {
          if (!signal.aborted && ttsWarning === null) {
            ttsWarning = `Speech synthesis failed: ${errMessage(e)} — showing text only.`;
          }
          return null;
        });
    // …but emit `audio` events strictly in order.
    emitChain = emitChain.then(async () => {
      const wavBytes = await synth;
      if (wavBytes && !signal.aborted && !res.writableEnded) {
        sseSend(res, 'audio', { seq: audioSeq++, wavBase64: wavBytes.toString('base64') });
      }
    });
  };

  try {
    for await (const token of streamChatCompletion(
      {
        baseUrl: settings.llmBaseUrl,
        model: settings.llmModel,
        flavor: settings.llmFlavor,
        apiKey: settings.llmApiKey,
      },
      historyFor(session),
      config.llmSampling,
      signal,
    )) {
      if (signal.aborted) break;
      fullText += token;
      sseSend(res, 'token', { text: token });
      for (const sentence of splitter.feed(token)) enqueueSpeech(sentence);
    }
    const tail = splitter.flush();
    if (tail) enqueueSpeech(tail);
    await emitChain;
  } catch (e) {
    if (!signal.aborted && !res.writableEnded) {
      sseSend(res, 'error', { message: errMessage(e), retryable: errRetryable(e) });
    }
    return;
  }

  if (signal.aborted || res.writableEnded) return;
  if (fullText.trim()) {
    appendMessages(session.id, [{ role: 'assistant', content: fullText.trim() }]);
  }
  sseSend(res, 'done', {
    fullText: fullText.trim(),
    ...(ttsWarning !== null ? { warning: ttsWarning } : {}),
  });
}

app.post('/api/sessions/:id/turn', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }
  sseSetup(res);
  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abort.abort();
      req.destroy();
    }
  });
  void runTurn(req, res, session, abort.signal).finally(() => res.end());
});

/** Merge this session's stored utterances into an eng-tutor-ready session. */
app.post('/api/sessions/:id/export', async (req, res) => {
  const session = getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }
  try {
    const result = await exportSessionAudio(config, session);
    res.json(result);
  } catch (e) {
    res.status(400).json({ error: errMessage(e) });
  }
});

/**
 * "Wrap up": coach summary of everything the learner said (SSE:
 * token → done). Text-only — no TTS. The conversation continues afterwards.
 */
app.post('/api/sessions/:id/summary', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }
  if (session.userUtterances.length < MIN_UTTERANCES_FOR_SUMMARY) {
    res.status(400).json({
      error:
        'Not enough to summarize yet — say at least a couple of sentences first, then hit Wrap up.',
    });
    return;
  }

  sseSetup(res);
  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abort.abort();
      req.destroy();
    }
  });

  void (async () => {
    const settings = resolveSettings(config);
    let fullText = '';
    try {
      for await (const token of streamChatCompletion(
        {
          baseUrl: settings.llmBaseUrl,
          model: settings.llmModel,
          flavor: settings.llmFlavor,
          apiKey: settings.llmApiKey,
        },
        buildCoachMessages(session),
        config.llmSampling,
        abort.signal,
      )) {
        if (abort.signal.aborted) break;
        fullText += token;
        sseSend(res, 'token', { text: token });
      }
      if (abort.signal.aborted || res.writableEnded) return;
      const text = fullText.trim();
      if (text) {
        addSummary(session.id, text, session.userUtterances.length);
      }
      sseSend(res, 'done', { fullText: text });
    } catch (e) {
      if (!abort.signal.aborted && !res.writableEnded) {
        sseSend(res, 'error', { message: errMessage(e), retryable: errRetryable(e) });
      }
    } finally {
      res.end();
    }
  })();
});

// ── Unknown API routes, static serving, errors ───────────────────────────

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

const distDir = join(PROJECT_ROOT, 'web', 'dist');
if (existsSync(distDir)) {
  app.use(express.static(distDir));
  app.use((_req, res) => {
    res.sendFile(join(distDir, 'index.html'));
  });
}

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  const parseFailed = (err as { type?: string }).type === 'entity.parse.failed';
  console.error('[english-chat] unhandled error:', err);
  if (!res.headersSent) {
    res.status(parseFailed ? 400 : 500).json({ error: parseFailed ? 'Invalid JSON body.' : 'Internal server error.' });
  } else {
    res.end();
  }
});

// ── Listen ───────────────────────────────────────────────────────────────

const server = app.listen(config.apiPort, config.bindHost, () => {
  const s = resolveSettings(config);
  console.log(`[english-chat] API listening on http://${config.bindHost}:${config.apiPort}`);
  console.log(`[english-chat] LLM: ${s.llmBaseUrl} (model: ${s.llmModel}, flavor: ${s.llmFlavor})`);
  console.log(`[english-chat] whisper: ${config.whisperUrl} (${config.whisperModelPath})`);
  console.log(
    config.ttsEngine === 'kokoro'
      ? `[english-chat] tts: kokoro (${s.ttsVoice}, speed ${s.ttsSpeed}) via ${config.kokoroDir}`
      : `[english-chat] tts: ${config.ttsVoice} via ${config.piperBin}`,
  );
  void pruneOldSessionAudio(config).then((n) => {
    if (n > 0) console.log(`[english-chat] pruned ${n} session-audio folder(s) older than ${config.audioRetentionDays} days`);
  });
});

function shutdown(): void {
  kokoro.kill();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1_500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
