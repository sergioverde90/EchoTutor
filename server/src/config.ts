import { existsSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

/** Project root (…/english-chat). Scripts may run from anywhere; this is stable. */
const here = dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = resolve(here, '..', '..');

dotenv.config({ path: resolve(PROJECT_ROOT, '.env') });

export type LlmFlavor = 'llamacpp' | 'ollama' | 'vllm' | 'sglang';

export interface LlmSampling {
  temperature: number;
  topP: number;
  topK: number;
  minP: number;
  presencePenalty: number;
  repetitionPenalty: number;
}

export interface Config {
  llmBaseUrl: string;
  llmModel: string;
  llmFlavor: LlmFlavor;
  /** Bearer token for the LLM endpoint ("" = none). Editable at runtime. */
  llmApiKey: string;
  llmSampling: LlmSampling;
  whisperServerBin: string;
  /** Absolute path to the ggml model file. */
  whisperModelPath: string;
  whisperUrl: string;
  piperBin: string;
  /** Absolute path to the directory holding <voice>.onnx files. */
  ttsVoiceDir: string;
  ttsVoice: string;
  /** TTS engine: 'piper' (per-sentence subprocess) or 'kokoro' (persistent worker). */
  ttsEngine: 'piper' | 'kokoro';
  /** Kokoro install dir: .venv/ + kokoro-v1.0.onnx + voices-v1.0.bin. */
  kokoroDir: string;
  /** Kokoro voice preset name (e.g. af_heart). Only used when engine=kokoro. */
  kokoroVoice: string;
  /** Kokoro speech-rate multiplier (1.0 = native pace). */
  kokoroSpeed: number;
  webPort: number;
  apiPort: number;
  bindHost: string;
  /** server/data/settings.json — runtime settings edited via the UI. */
  settingsFile: string;
  /** server/data/sessions/<id>/ — persisted user utterance audio. */
  sessionsDataDir: string;
  /** eng-tutor recordings dir that exports are written into. */
  transcriberRecordingsDir: string;
  /** Utterance audio older than this many days is pruned on boot. */
  audioRetentionDays: number;
}

function envStr(name: string, fallback: string): string {
  const v = process.env[name];
  return v !== undefined && v.trim() !== '' ? v.trim() : fallback;
}

function envNum(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) ? v : fallback;
}

function abs(p: string): string {
  return p.startsWith('/') ? p : resolve(PROJECT_ROOT, p);
}

/** If `bin` is a bare name, resolve it against PATH (so defaults keep working). */
function resolveBin(bin: string): string {
  if (bin.includes('/')) return bin;
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const candidate = join(dir, bin);
    if (existsSync(candidate)) return candidate;
  }
  return bin;
}

export function loadConfig(): Config {
  const flavorRaw = envStr('LLM_FLAVOR', 'llamacpp').toLowerCase();
  const flavor: LlmFlavor =
    flavorRaw === 'ollama' || flavorRaw === 'vllm' || flavorRaw === 'sglang'
      ? flavorRaw
      : 'llamacpp';

  return {
    llmBaseUrl: envStr('LLM_BASE_URL', 'http://127.0.0.1:8080/v1').replace(/\/+$/, ''),
    llmModel: envStr('LLM_MODEL', 'qwen4-35b-a3b'),
    llmFlavor: flavor,
    llmApiKey: envStr('LLM_API_KEY', ''),
    // Qwen4 official non-thinking-mode samplers (plan §6). Thinking-mode
    // samplers with thinking off cause rambling/repetitive output.
    llmSampling: {
      temperature: envNum('LLM_TEMPERATURE', 0.7),
      topP: envNum('LLM_TOP_P', 0.8),
      topK: envNum('LLM_TOP_K', 20),
      minP: envNum('LLM_MIN_P', 0.0),
      presencePenalty: envNum('LLM_PRESENCE_PENALTY', 1.5),
      repetitionPenalty: envNum('LLM_REPETITION_PENALTY', 1.0),
    },
    whisperServerBin: resolveBin(envStr('WHISPER_SERVER_BIN', 'whisper-server')),
    whisperModelPath: abs(envStr('WHISPER_MODEL', 'models/ggml-small.en.bin')),
    whisperUrl: `http://127.0.0.1:${envNum('WHISPER_PORT', 8081)}`,
    piperBin: resolveBin(envStr('TTS_PIPER_BIN', 'piper')),
    ttsVoiceDir: abs(envStr('TTS_VOICE_DIR', 'models/tts')),
    ttsVoice: envStr('TTS_VOICE', 'en_US-lessac-medium'),
    ttsEngine: envStr('TTS_ENGINE', 'piper').toLowerCase() === 'kokoro' ? 'kokoro' : 'piper',
    kokoroDir: abs(envStr('TTS_KOKORO_DIR', 'models/kokoro')),
    kokoroVoice: envStr('TTS_KOKORO_VOICE', 'af_heart'),
    kokoroSpeed: envNum('TTS_KOKORO_SPEED', 1.0),
    webPort: envNum('WEB_PORT', 3000),
    apiPort: envNum('API_PORT', 3001),
    bindHost: envStr('BIND_HOST', '127.0.0.1'),
    settingsFile: resolve(PROJECT_ROOT, 'server', 'data', 'settings.json'),
    sessionsDataDir: resolve(PROJECT_ROOT, 'server', 'data', 'sessions'),
    transcriberRecordingsDir: abs(
      envStr('TRANSCRIBER_RECORDINGS_DIR', '../transcriber/data/recordings'),
    ),
    audioRetentionDays: envNum('AUDIO_RETENTION_DAYS', 30),
  };
}
