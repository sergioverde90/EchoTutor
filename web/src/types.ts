export interface Topic {
  id: string;
  title: string;
  category: string;
  /** CEFR level, or "any" for free talk. */
  level: string;
  emoji: string;
  openingLine: string;
  guidance: string;
  vocabulary: string[];
}

export type PersonaId = 'companion' | 'gentle' | 'strict';
export type CefrLevel = 'A2' | 'B1' | 'B2' | 'C1';

export interface AppSettings {
  llmBaseUrl: string;
  llmModel: string;
  llmFlavor: string;
  llmApiKey: string;
  ttsVoice: string;
  /** Active TTS engine — decides what `voices` contains. */
  ttsEngine: 'piper' | 'kokoro';
  /** Selectable voices for the active engine. */
  voices: string[];
  /** Kokoro speech-rate multiplier (0.5–2.0). */
  ttsSpeed: number;
}

export interface Health {
  whisper: boolean;
  llm: boolean;
  tts: boolean;
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'coach';
  text: string;
  streaming?: boolean;
}

/** Handlers for the turn/opening SSE streams. */
export interface TurnEvents {
  onTranscript?: (text: string) => void;
  onToken: (text: string) => void;
  onAudio: (seq: number, wavBase64: string) => void;
  onDone: (fullText: string, warning?: string) => void;
  onError: (message: string, retryable: boolean) => void;
}
