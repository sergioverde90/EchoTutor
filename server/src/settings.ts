import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Config, LlmFlavor } from './config.ts';
import { AppError } from './errors.ts';
import { KOKORO_VOICES } from './kokoro.ts';

/** Runtime-editable settings (server/data/settings.json). Win over .env. */
export interface RuntimeSettings {
  llmBaseUrl?: string;
  llmModel?: string;
  llmFlavor?: LlmFlavor;
  llmApiKey?: string;
  ttsVoice?: string;
  /** Kokoro speech-rate multiplier (0.5–2.0). */
  ttsSpeed?: number;
}

export interface EffectiveSettings {
  llmBaseUrl: string;
  llmModel: string;
  llmFlavor: LlmFlavor;
  llmApiKey: string;
  ttsVoice: string;
  /** Active TTS engine ('piper' | 'kokoro') — decides what `voices` means. */
  ttsEngine: 'piper' | 'kokoro';
  /** Selectable voices for the active engine: Kokoro presets, or
   *  voices shipped on disk (models/tts/*.onnx) for Piper. */
  voices: string[];
  /** Kokoro speech-rate multiplier (ignored by the Piper engine). */
  ttsSpeed: number;
}

const FLAVORS: LlmFlavor[] = ['llamacpp', 'ollama', 'vllm', 'sglang'];

export function loadRuntimeSettings(config: Config): RuntimeSettings {
  try {
    const raw = readFileSync(config.settingsFile, 'utf8');
    const parsed = JSON.parse(raw) as RuntimeSettings;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveRuntimeSettings(
  config: Config,
  patch: RuntimeSettings,
): RuntimeSettings {
  const merged = { ...loadRuntimeSettings(config), ...patch };
  mkdirSync(dirname(config.settingsFile), { recursive: true });
  writeFileSync(config.settingsFile, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  return merged;
}

/** Validate + normalize a PUT /api/settings body. */
export function normalizeSettingsPatch(body: unknown): RuntimeSettings {
  if (!body || typeof body !== 'object') {
    throw new AppError('Request body must be a JSON object.');
  }
  const b = body as Record<string, unknown>;
  const patch: RuntimeSettings = {};

  if (b.llmBaseUrl !== undefined) {
    if (typeof b.llmBaseUrl !== 'string') throw new AppError('llmBaseUrl must be a string.');
    const url = b.llmBaseUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/.+/i.test(url)) {
      throw new AppError('llmBaseUrl must be an http(s) URL, e.g. http://127.0.0.1:8080/v1');
    }
    patch.llmBaseUrl = url;
  }
  if (b.llmModel !== undefined) {
    if (typeof b.llmModel !== 'string' || !b.llmModel.trim()) {
      throw new AppError('llmModel must be a non-empty string.');
    }
    patch.llmModel = b.llmModel.trim();
  }
  if (b.llmApiKey !== undefined) {
    if (typeof b.llmApiKey !== 'string') throw new AppError('llmApiKey must be a string.');
    // Empty string is valid: clears the key.
    patch.llmApiKey = b.llmApiKey.trim();
  }
  if (b.llmFlavor !== undefined) {
    if (typeof b.llmFlavor !== 'string' || !FLAVORS.includes(b.llmFlavor as LlmFlavor)) {
      throw new AppError(`llmFlavor must be one of: ${FLAVORS.join(', ')}`);
    }
    patch.llmFlavor = b.llmFlavor as LlmFlavor;
  }
  if (b.ttsVoice !== undefined) {
    if (typeof b.ttsVoice !== 'string' || !b.ttsVoice.trim()) {
      throw new AppError('ttsVoice must be a non-empty string.');
    }
    patch.ttsVoice = b.ttsVoice.trim();
  }
  if (b.ttsSpeed !== undefined) {
    if (
      typeof b.ttsSpeed !== 'number' ||
      !Number.isFinite(b.ttsSpeed) ||
      b.ttsSpeed < 0.5 ||
      b.ttsSpeed > 2
    ) {
      throw new AppError('ttsSpeed must be a number between 0.5 and 2.');
    }
    patch.ttsSpeed = b.ttsSpeed;
  }
  return patch;
}

/** Voices shipped in the TTS voice directory. */
export function listTtsVoices(config: Config): string[] {
  try {
    return readdirSync(config.ttsVoiceDir)
      .filter((f) => f.endsWith('.onnx'))
      .map((f) => f.slice(0, -'.onnx'.length))
      .sort();
  } catch {
    return [];
  }
}

export function resolveSettings(config: Config): EffectiveSettings {
  const rt = loadRuntimeSettings(config);
  if (config.ttsEngine === 'kokoro') {
    // A stored selection only applies if it is a real Kokoro preset —
    // otherwise (e.g. left over from Piper) fall back to .env.
    const stored = rt.ttsVoice;
    const ttsVoice =
      stored && KOKORO_VOICES.includes(stored)
        ? stored
        : KOKORO_VOICES.includes(config.kokoroVoice)
          ? config.kokoroVoice
          : 'af_heart';
    return {
      llmBaseUrl: (rt.llmBaseUrl ?? config.llmBaseUrl).replace(/\/+$/, ''),
      llmModel: rt.llmModel ?? config.llmModel,
      llmFlavor: rt.llmFlavor ?? config.llmFlavor,
      llmApiKey: rt.llmApiKey ?? config.llmApiKey,
      ttsVoice,
      ttsEngine: 'kokoro',
      voices: KOKORO_VOICES,
      ttsSpeed: rt.ttsSpeed ?? config.kokoroSpeed,
    };
  }
  return {
    llmBaseUrl: (rt.llmBaseUrl ?? config.llmBaseUrl).replace(/\/+$/, ''),
    llmModel: rt.llmModel ?? config.llmModel,
    llmFlavor: rt.llmFlavor ?? config.llmFlavor,
    llmApiKey: rt.llmApiKey ?? config.llmApiKey,
    ttsVoice: rt.ttsVoice ?? config.ttsVoice,
    ttsEngine: 'piper',
    voices: listTtsVoices(config),
    ttsSpeed: rt.ttsSpeed ?? config.kokoroSpeed,
  };
}

export function voicePathFor(config: Config, voice: string): string {
  return join(config.ttsVoiceDir, `${voice}.onnx`);
}
