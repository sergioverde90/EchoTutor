/**
 * User-utterance audio archive + eng-tutor export.
 *
 * Every turn's uploaded WAV (16 kHz mono 16-bit PCM — exactly what the
 * browser recorder produces) is persisted to
 * `server/data/sessions/<sessionId>/utterance-NNN.wav` so conversations can
 * later be exported to the eng-tutor analysis pipeline:
 *
 *   POST /api/sessions/:id/export  →
 *     <TRANSCRIBER_RECORDINGS_DIR>/chat-<topic>-<timestamp>/audio.wav
 *
 * The export merges the utterances into ONE file with silence padding
 * between them (eng-tutor's unit of work is a single recording; its Silero
 * VAD re-segments it, and the padding exceeds its 500 ms split threshold,
 * so utterances come back as separate segments). A `source.json` sidecar
 * maps utterances/offsets back to chat turns — eng-tutor ignores unknown
 * files in a session dir.
 */

import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Config } from './config.ts';
import { AppError } from './errors.ts';
import type { Session } from './sessions.ts';

const SAMPLE_RATE = 16_000;
const BYTES_PER_SAMPLE = 2; // 16-bit
/** Silence inserted between merged utterances (eng-tutor splits at 500 ms). */
const GAP_SEC = 0.8;
/** Small lead/tail so VAD never clips the first/last utterance. */
const LEAD_SEC = 0.3;
const TAIL_SEC = 0.6;

// ── WAV plumbing ─────────────────────────────────────────────────────────

interface Pcm16Wav {
  /** Raw little-endian PCM16 samples (no header). */
  pcm: Buffer;
  sampleRate: number;
  channels: number;
}

/** Walk the RIFF chunks of a WAV; returns null if it isn't plain PCM. */
function parsePcm16Wav(buf: Buffer): Pcm16Wav | null {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return null;
  let offset = 12;
  let fmt: { audioFormat: number; channels: number; sampleRate: number; bits: number } | null =
    null;
  let data: Buffer | null = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ' && offset + 8 + 16 <= buf.length) {
      fmt = {
        audioFormat: buf.readUInt16LE(offset + 8),
        channels: buf.readUInt16LE(offset + 10),
        sampleRate: buf.readUInt32LE(offset + 12),
        bits: buf.readUInt16LE(offset + 22),
      };
    } else if (id === 'data') {
      const start = offset + 8;
      data = buf.subarray(start, Math.min(start + size, buf.length));
    }
    offset += 8 + size + (size % 2);
  }
  if (!fmt || data === null) return null;
  if (fmt.audioFormat !== 1 || fmt.bits !== 16 || fmt.channels < 1) return null;
  return { pcm: data, sampleRate: fmt.sampleRate, channels: fmt.channels };
}

/** Canonical 44-byte WAV header for 16 kHz mono 16-bit PCM. */
function wavHeader(pcmBytes: number): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcmBytes, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); // fmt chunk size
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(SAMPLE_RATE, 24);
  h.writeUInt32LE(SAMPLE_RATE * BYTES_PER_SAMPLE, 28); // byte rate
  h.writeUInt16LE(BYTES_PER_SAMPLE, 32); // block align
  h.writeUInt16LE(16, 34); // bits per sample
  h.write('data', 36);
  h.writeUInt32LE(pcmBytes, 40);
  return h;
}

function pad(sec: number): Buffer {
  return Buffer.alloc(Math.round(sec * SAMPLE_RATE) * BYTES_PER_SAMPLE); // zeros = silence
}

// ── Persistence (best-effort: never breaks a turn) ───────────────────────

export function utteranceDir(config: Config, sessionId: string): string {
  return join(config.sessionsDataDir, sessionId);
}

async function nextUtteranceIndex(dir: string): Promise<number> {
  let max = 0;
  try {
    for (const f of await readdir(dir)) {
      const m = /^utterance-(\d+)\.wav$/.exec(f);
      if (m) max = Math.max(max, Number(m[1]));
    }
  } catch {
    /* dir doesn't exist yet */
  }
  return max + 1;
}

/**
 * Persist one turn's raw WAV as `utterance-NNN.wav`. Returns the index, or
 * null if saving failed (disk issues must not break the conversation).
 */
export async function saveUtteranceWav(
  config: Config,
  sessionId: string,
  wav: Buffer,
): Promise<number | null> {
  try {
    const dir = utteranceDir(config, sessionId);
    await mkdir(dir, { recursive: true });
    const idx = await nextUtteranceIndex(dir);
    await writeFile(join(dir, `utterance-${String(idx).padStart(3, '0')}.wav`), wav);
    return idx;
  } catch (e) {
    console.warn('[english-chat] could not save utterance audio:', e);
    return null;
  }
}

/** Record the whisper transcript next to the audio (survives memory trim). */
export async function saveUtteranceTranscript(
  config: Config,
  sessionId: string,
  index: number,
  transcript: string,
): Promise<void> {
  try {
    const dir = utteranceDir(config, sessionId);
    await writeFile(
      join(dir, `utterance-${String(index).padStart(3, '0')}.json`),
      JSON.stringify({ index, transcript, savedAt: new Date().toISOString() }),
    );
  } catch (e) {
    console.warn('[english-chat] could not save utterance transcript:', e);
  }
}

/** Delete session-audio folders older than the retention window. */
export async function pruneOldSessionAudio(config: Config): Promise<number> {
  const cutoff = Date.now() - config.audioRetentionDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  let entries: string[];
  try {
    entries = await readdir(config.sessionsDataDir);
  } catch {
    return 0; // nothing stored yet
  }
  for (const name of entries) {
    const dir = join(config.sessionsDataDir, name);
    try {
      const s = await stat(dir);
      if (s.mtimeMs < cutoff) {
        await rm(dir, { recursive: true, force: true });
        removed++;
      }
    } catch {
      /* skip unreadable entries */
    }
  }
  return removed;
}

// ── Export to eng-tutor ──────────────────────────────────────────────────

export interface ExportResult {
  sessionName: string;
  path: string;
  durationSec: number;
  utteranceCount: number;
}

interface UtteranceMeta {
  file: string;
  offsetSec: number;
  durationSec: number;
  transcript?: string;
}

function localTimestamp(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

/**
 * Merge a session's utterances into one 16 kHz mono WAV inside the
 * transcriber's recordings dir, ready for `uv run eng-tutor analyze <name>`.
 */
export async function exportSessionAudio(
  config: Config,
  session: Session,
): Promise<ExportResult> {
  const dir = utteranceDir(config, session.id);
  let files: string[] = [];
  try {
    files = (await readdir(dir))
      .filter((f) => /^utterance-\d+\.wav$/.test(f))
      .sort();
  } catch {
    /* no audio stored for this session */
  }
  if (files.length === 0) {
    throw new AppError(
      'Nothing to export yet — record at least one utterance first.',
      false,
    );
  }

  // Read + validate every utterance, remembering its transcript if present.
  const chunks: Buffer[] = [pad(LEAD_SEC)];
  const metas: UtteranceMeta[] = [];
  let cursor = LEAD_SEC;
  for (const file of files) {
    let wavBuf: Buffer;
    try {
      wavBuf = await readFile(join(dir, file));
    } catch (e) {
      throw new AppError(`Could not read ${file}: ${String(e)}`, false);
    }
    const parsed = parsePcm16Wav(wavBuf);
    if (parsed === null || parsed.sampleRate !== SAMPLE_RATE || parsed.channels !== 1) {
      throw new AppError(
        `${file} is not 16 kHz mono PCM — cannot merge it into the export.`,
        false,
      );
    }
    const durSec = parsed.pcm.length / (SAMPLE_RATE * BYTES_PER_SAMPLE);
    chunks.push(parsed.pcm, pad(GAP_SEC));
    cursor += durSec + GAP_SEC;

    const meta: UtteranceMeta = {
      file,
      offsetSec: Number((cursor - durSec - GAP_SEC).toFixed(3)),
      durationSec: Number(durSec.toFixed(3)),
    };
    // Transcript sidecar (written after whisper) — best effort.
    try {
      const t = JSON.parse(
        await readFile(join(dir, file.replace(/\.wav$/, '.json')), 'utf-8'),
      ) as { transcript?: string };
      if (typeof t.transcript === 'string' && t.transcript) meta.transcript = t.transcript;
    } catch {
      /* no sidecar — fine */
    }
    metas.push(meta);
  }
  chunks.push(pad(TAIL_SEC));

  const pcm = Buffer.concat(chunks);
  const name = `chat-${session.topicId}-${localTimestamp(new Date())}`;
  const targetDir = join(config.transcriberRecordingsDir, name);

  try {
    await mkdir(targetDir, { recursive: true });
    await writeFile(join(targetDir, 'audio.wav'), Buffer.concat([wavHeader(pcm.length), pcm]));
  } catch (e) {
    throw new AppError(
      `Could not write the export to ${targetDir} (${String(e)}). ` +
        'Check TRANSCRIBER_RECORDINGS_DIR in .env (does the transcriber project exist next door?).',
      false,
    );
  }

  const source = {
    source: 'english-chat',
    exportedAt: new Date().toISOString(),
    sessionId: session.id,
    topicId: session.topicId,
    topicTitle: session.topic.title,
    persona: session.persona,
    cefr: session.cefr,
    sampleRate: SAMPLE_RATE,
    gapSec: GAP_SEC,
    utterances: metas,
    ...(session.summaries.length > 0
      ? {
          coachSummaries: session.summaries.map((s) => ({
            text: s.text,
            utteranceCount: s.utteranceCount,
            createdAt: new Date(s.createdAt).toISOString(),
          })),
        }
      : {}),
    messages: session.messages.map((m) => ({ role: m.role, text: m.content })),
  };
  await writeFile(join(targetDir, 'source.json'), JSON.stringify(source, null, 2)).catch(
    (e) => console.warn('[english-chat] source.json not written:', e),
  );

  return {
    sessionName: name,
    path: targetDir,
    durationSec: Number(((pcm.length / 2) / SAMPLE_RATE).toFixed(1)),
    utteranceCount: metas.length,
  };
}