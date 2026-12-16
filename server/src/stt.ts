import type { Config } from './config.ts';
import { AppError } from './errors.ts';

/**
 * whisper.cpp `whisper-server` client.
 *
 * Contract (verified against examples/server/server.cpp):
 *  - GET  /health    → {"status":"ok"} | {"status":"loading model"}
 *  - POST /inference → multipart/form-data, field "file" = raw WAV bytes
 *    (no --ffmpeg flag ⇒ client must send 16 kHz mono 16-bit PCM WAV)
 *    → {"text": "transcript"}; errors: 400/500 {"error":"…"}, 499 client gone.
 */

const INFERENCE_TIMEOUT_MS = 60_000;
const HEALTH_TIMEOUT_MS = 3_000;

export interface WhisperStatus {
  up: boolean;
  status: string;
}

export interface WavEnergy {
  durationSec: number;
  /** RMS of 16-bit samples (0–32767 scale). */
  rms: number;
}

/**
 * Cheap energy analysis of a 16-bit PCM WAV (walks the RIFF chunks).
 * Returns null for anything that isn't PCM16 (gate is best-effort then).
 */
export function analyzeWavEnergy(buf: Buffer): WavEnergy | null {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') return null;
  let offset = 12;
  let fmt: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number } | null = null;
  let dataOffset = -1;
  let dataLength = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ' && offset + 8 + 16 <= buf.length) {
      fmt = {
        audioFormat: buf.readUInt16LE(offset + 8),
        channels: buf.readUInt16LE(offset + 10),
        sampleRate: buf.readUInt32LE(offset + 12),
        bitsPerSample: buf.readUInt16LE(offset + 22),
      };
    } else if (id === 'data') {
      dataOffset = offset + 8;
      dataLength = size;
    }
    offset += 8 + size + (size % 2);
  }
  if (!fmt || dataOffset < 0) return null;
  if (fmt.audioFormat !== 1 || fmt.bitsPerSample !== 16 || fmt.channels < 1) return null;

  const samples = Math.min(
    Math.floor(dataLength / 2),
    Math.floor((buf.length - dataOffset) / 2),
  );
  if (samples <= 0) return null;
  // Subsample very long buffers to bound the work.
  const step = Math.max(1, Math.floor(samples / 200_000));
  let sumSquares = 0;
  let counted = 0;
  for (let i = 0; i < samples; i += step) {
    const v = buf.readInt16LE(dataOffset + i * 2);
    sumSquares += v * v;
    counted++;
  }
  return {
    rms: Math.sqrt(sumSquares / Math.max(1, counted)),
    durationSec: samples / (fmt.channels * fmt.sampleRate),
  };
}

/** Utterances shorter/quieter than this are rejected before whisper
 *  (whisper hallucinates words like "you" out of pure silence). */
export const MIN_UTTERANCE_SEC = 0.3;
export const MIN_UTTERANCE_RMS = 500;

export async function whisperStatus(config: Config): Promise<WhisperStatus> {
  try {
    const res = await fetch(`${config.whisperUrl}/health`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    if (!res.ok) return { up: false, status: `http ${res.status}` };
    const body = (await res.json()) as { status?: string };
    const s = body.status ?? 'unknown';
    // "loading model" means the server is up but still warming the model.
    return { up: true, status: s };
  } catch (e) {
    return { up: false, status: e instanceof Error ? e.message : String(e) };
  }
}

export async function transcribeWav(
  config: Config,
  wav: Buffer,
  signal?: AbortSignal,
): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'audio.wav');

  const timeout = AbortSignal.timeout(INFERENCE_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res: Response;
  try {
    res = await fetch(`${config.whisperUrl}/inference`, {
      method: 'POST',
      body: form,
      signal: combined,
    });
  } catch (e) {
    if (signal?.aborted) throw new AppError('Turn cancelled.', false);
    throw new AppError(
      `Cannot reach whisper-server at ${config.whisperUrl} — is it running? (npm run stop && npm run dev)`,
      true,
    );
  }

  if (res.status === 499) throw new AppError('Transcription cancelled.', false);
  if (!res.ok) {
    let detail = '';
    try {
      const body = (await res.json()) as { error?: string };
      detail = body.error ?? '';
    } catch {
      /* ignore */
    }
    throw new AppError(
      `whisper-server error (HTTP ${res.status})${detail ? `: ${detail}` : ''}`,
      res.status >= 500,
    );
  }

  const body = (await res.json()) as { text?: string };
  return (body.text ?? '').trim();
}
