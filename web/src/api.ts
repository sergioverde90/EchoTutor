import type { AppSettings, Health, Topic, TurnEvents } from './types';

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const b = (await res.json()) as { error?: string };
      if (b.error) msg = b.error;
    } catch {
      /* non-JSON error body */
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export function fetchTopics(): Promise<Topic[]> {
  return json('/api/topics');
}

export function fetchSettings(): Promise<AppSettings> {
  return json('/api/settings');
}

export function saveSettings(
  patch: Partial<
    Pick<
      AppSettings,
      'llmBaseUrl' | 'llmModel' | 'llmFlavor' | 'llmApiKey' | 'ttsVoice' | 'ttsSpeed'
    >
  >,
): Promise<AppSettings> {
  return json('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
}

export function testLlm(
  baseUrl: string,
  apiKey?: string,
): Promise<{ ok: boolean; error?: string }> {
  return json('/api/settings/test-llm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseUrl, apiKey: apiKey ?? '' }),
  });
}

export function fetchHealth(): Promise<Health> {
  return json('/api/health');
}

export interface ExportResult {
  sessionName: string;
  path: string;
  durationSec: number;
  utteranceCount: number;
}

/** Merge this session's utterances into an eng-tutor-ready recording. */
export function exportSession(sessionId: string): Promise<ExportResult> {
  return json(`/api/sessions/${sessionId}/export`, { method: 'POST' });
}

export function createSession(
  topicId: string,
  persona: string,
  cefr: string,
  styleSuggestions: boolean,
): Promise<{ sessionId: string; openingLine: string }> {
  return json('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topicId, persona, cefr, styleSuggestions }),
  });
}

type SseHandler = (event: string, data: Record<string, unknown>) => void;

/** POST/GET a URL and consume a `text/event-stream` response. */
async function sseStream(
  url: string,
  init: RequestInit,
  onEvent: SseHandler,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(url, { ...init, signal });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const b = (await res.json()) as { error?: string };
      if (b.error) msg = b.error;
    } catch {
      /* non-JSON error body */
    }
    throw new Error(msg);
  }
  if (!res.body) throw new Error('Empty response from server.');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) !== -1) {
      const frame = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      let event = 'message';
      let data = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (data) {
        try {
          onEvent(event, JSON.parse(data) as Record<string, unknown>);
        } catch {
          /* skip malformed frame */
        }
      }
    }
  }
}

function dispatchTurnEvents(ev: TurnEvents): SseHandler {
  return (event, data) => {
    if (event === 'transcript') ev.onTranscript?.(String(data.text ?? ''));
    else if (event === 'token') ev.onToken(String(data.text ?? ''));
    else if (event === 'audio') {
      ev.onAudio(Number(data.seq ?? 0), String(data.wavBase64 ?? ''));
    } else if (event === 'done') {
      ev.onDone(String(data.fullText ?? ''), data.warning ? String(data.warning) : undefined);
    } else if (event === 'error') {
      ev.onError(String(data.message ?? 'Unknown error.'), Boolean(data.retryable));
    }
  };
}

/** Push-to-talk turn: WAV upload → transcript → tokens → audio → done. */
export async function streamTurn(
  sessionId: string,
  wav: Blob,
  ev: TurnEvents,
  signal?: AbortSignal,
): Promise<void> {
  const form = new FormData();
  form.append('file', wav, 'audio.wav');
  await sseStream(
    `/api/sessions/${sessionId}/turn`,
    { method: 'POST', body: form },
    dispatchTurnEvents(ev),
    signal,
  );
}

/** Spoken opening line of a fresh session. */
export async function streamOpening(
  sessionId: string,
  ev: TurnEvents,
  signal?: AbortSignal,
): Promise<void> {
  await sseStream(
    `/api/sessions/${sessionId}/opening`,
    { method: 'GET' },
    dispatchTurnEvents(ev),
    signal,
  );
}

/**
 * "Wrap up" coach summary (SSE: token → done). Text-only; the same
 * TurnEvents handlers work — onAudio is simply never called.
 */
export async function streamSummary(
  sessionId: string,
  ev: TurnEvents,
  signal?: AbortSignal,
): Promise<void> {
  await sseStream(
    `/api/sessions/${sessionId}/summary`,
    { method: 'POST' },
    dispatchTurnEvents(ev),
    signal,
  );
}
