import type { LlmSampling } from './config.ts';
import type { LlmFlavor } from './config.ts';
import { AppError } from './errors.ts';
import type { ChatMessage } from './sessions.ts';

/**
 * OpenAI-compatible chat-completions adapter with Qwen4 thinking disabled
 * (plan §6 — llama.cpp issues #33743/#33760, Qwen4 model card).
 *
 * Hard rules implemented here:
 *  1. `chat_template_kwargs: {"enable_thinking": false}` is sent ALONE —
 *     never combined with `reasoning_effort` (→ "Conflicting thinking
 *     settings" → HTTP 500 on Qwen4's Jinja template).
 *  2. Sampling params are Qwen's official non-thinking-mode recommendations
 *     (.env-overridable via config.llmSampling).
 *  3. Flavor mapping: ollama uses top-level `"think": false`; llamacpp /
 *     vllm / sglang use chat_template_kwargs.
 *  4. Defensive strip: `reasoning_content` deltas are ignored and ``…``
 *     blocks are stripped from `content` before it reaches the UI or TTS.
 */

export interface LlmSettings {
  baseUrl: string;
  model: string;
  flavor: LlmFlavor;
  /** Bearer token ("" / undefined = none). */
  apiKey?: string;
}

function authHeaders(apiKey?: string): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

/** Generous overall cap for one streamed answer (2–4 sentences expected). */
const STREAM_TIMEOUT_MS = 180_000;

// ── Thinking-tag stripper ────────────────────────────────────────────────

// Built from char codes so the literals survive any tooling that strips
// raw tag-like tokens. These are the "think" / "/think" angle-bracket tags.
const LT = String.fromCharCode(0x3c);
const GT = String.fromCharCode(0x3e);
const THINK_OPEN = `${LT}think${GT}`;
/** Some servers emit an unclosed variant; treat it as an open tag too. */
const THINK_OPEN_UNCLOSED = `${LT}think`;
const THINK_CLOSE = `${LT}/think${GT}`;
const OPEN_TAGS = [THINK_OPEN, THINK_OPEN_UNCLOSED];
const CLOSE_TAGS = [THINK_CLOSE];

/** Longest suffix of `s` that is a proper prefix of any tag in `tags`. */
function partialTagSuffixLen(s: string, tags: string[]): number {
  let best = 0;
  const max = Math.min(s.length, Math.max(...tags.map((t) => t.length)) - 1);
  for (let len = 1; len <= max; len++) {
    const suffix = s.slice(s.length - len);
    if (tags.some((t) => t.startsWith(suffix))) best = len;
  }
  return best;
}

/**
 * Incrementally removes `` (and any stray ``) blocks
 * from a token stream, holding back bytes that could still turn out to be
 * part of a tag. Reasoning must never reach the UI or TTS.
 */
export class ThinkTagStripper {
  private buf = '';
  private inThink = false;

  feed(chunk: string): string {
    this.buf += chunk;
    let out = '';
    for (;;) {
      if (this.inThink) {
        let end = -1;
        let endLen = 0;
        for (const tag of CLOSE_TAGS) {
          const i = this.buf.indexOf(tag);
          if (i !== -1 && (end === -1 || i < end)) {
            end = i;
            endLen = tag.length;
          }
        }
        if (end === -1) break; // wait for the closing tag
        this.buf = this.buf.slice(end + endLen);
        this.inThink = false;
        continue;
      }
      // Outside a think block: drop any tag we find. Open tags enter think
      // mode; STRAY CLOSE TAGS (servers emit a lone `` when thinking is
      // disabled — no matching open) are dropped and we stay outside.
      let start = -1;
      let startLen = 0;
      let opensThink = false;
      for (const tag of OPEN_TAGS) {
        const i = this.buf.indexOf(tag);
        if (i !== -1 && (start === -1 || i < start)) {
          start = i;
          startLen = tag.length;
          opensThink = true;
        }
      }
      for (const tag of CLOSE_TAGS) {
        const i = this.buf.indexOf(tag);
        if (i !== -1 && (start === -1 || i < start)) {
          start = i;
          startLen = tag.length;
          opensThink = false;
        }
      }
      if (start !== -1) {
        out += this.buf.slice(0, start);
        this.buf = this.buf.slice(start + startLen);
        this.inThink = opensThink;
        continue;
      }
      // No complete tag: hold back a suffix that could still become one.
      const hold = partialTagSuffixLen(this.buf, [...OPEN_TAGS, ...CLOSE_TAGS]);
      out += this.buf.slice(0, this.buf.length - hold);
      this.buf = this.buf.slice(this.buf.length - hold);
      break;
    }
    return out;
  }

  /** End of stream: anything still inside a think block is dropped. */
  flush(): string {
    const rest = this.inThink ? '' : this.buf;
    this.buf = '';
    this.inThink = false;
    return rest;
  }
}

// ── Request payload ──────────────────────────────────────────────────────

function buildBody(
  llm: LlmSettings,
  messages: ChatMessage[],
  sampling: LlmSampling,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: llm.model,
    messages,
    stream: true,
    temperature: sampling.temperature,
    top_p: sampling.topP,
    top_k: sampling.topK,
    min_p: sampling.minP,
    presence_penalty: sampling.presencePenalty,
    repetition_penalty: sampling.repetitionPenalty,
  };
  if (llm.flavor === 'ollama') {
    body.think = false;
  } else {
    // llamacpp | vllm | sglang — sent ALONE, never with reasoning_effort.
    body.chat_template_kwargs = { enable_thinking: false };
  }
  return body;
}

// ── Streaming chat ───────────────────────────────────────────────────────

/**
 * Stream assistant tokens (thinking stripped). Throws AppError on failure;
 * yields nothing for ignored reasoning_content.
 */
export async function* streamChatCompletion(
  llm: LlmSettings,
  messages: ChatMessage[],
  sampling: LlmSampling,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const timeout = AbortSignal.timeout(STREAM_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

  let res: Response;
  try {
    res = await fetch(`${llm.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(llm.apiKey) },
      body: JSON.stringify(buildBody(llm, messages, sampling)),
      signal: combined,
    });
  } catch (e) {
    if (signal?.aborted) throw new AppError('Turn cancelled.', false);
    if (timeout.aborted) {
      throw new AppError('The LLM took too long to respond — try again.', true);
    }
    throw new AppError(
      `Cannot reach the LLM at ${llm.baseUrl} — check the address in Settings.`,
      true,
    );
  }

  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {
      /* ignore */
    }
    if (res.status === 401 || res.status === 403) {
      throw new AppError(
        `The LLM server rejected the credentials (HTTP ${res.status}) — ` +
          'set the API key in Settings (or LLM_API_KEY in .env).',
        false,
      );
    }
    if (/conflicting thinking settings/i.test(detail)) {
      // Plan §6 rule 5: do not hack around this in code — tell the user.
      throw new AppError(
        `The LLM server rejected the thinking settings (HTTP ${res.status}). ` +
          'If your llama-server was started with a default --reasoning-effort, restart it with: --reasoning off',
        false,
      );
    }
    throw new AppError(
      `LLM request failed (HTTP ${res.status})${detail ? `: ${detail}` : ''}`,
      res.status >= 500,
    );
  }
  if (!res.body) throw new AppError('LLM returned an empty response.', true);

  const stripper = new ThinkTagStripper();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      let sep: number;
      while ((sep = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, sep).trim();
        buf = buf.slice(sep + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') {
          const rest = stripper.flush();
          if (rest) yield rest;
          return;
        }
        let parsed: { choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }> };
        try {
          parsed = JSON.parse(data);
        } catch {
          continue; // skip malformed keep-alive fragments
        }
        const delta = parsed.choices?.[0]?.delta;
        if (!delta) continue;
        // Defensive strip (rule 4): reasoning_content is never emitted.
        if (delta.reasoning_content) continue;
        if (delta.content) {
          const clean = stripper.feed(delta.content);
          if (clean) yield clean;
        }
      }
    }
    const rest = stripper.flush();
    if (rest) yield rest;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// ── Connection probe (Settings drawer "Test connection") ─────────────────

export async function testLlmConnection(
  baseUrl: string,
  apiKey?: string,
): Promise<{ ok: boolean; error?: string }> {
  const url = baseUrl.replace(/\/+$/, '');
  try {
    const res = await fetch(`${url}/models`, {
      headers: authHeaders(apiKey),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          error: `Server responded with HTTP ${res.status} — this endpoint requires an API key. Set it below and test again.`,
        };
      }
      return { ok: false, error: `Server responded with HTTP ${res.status}. Is ${url} the right base URL?` };
    }
    return { ok: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: `Cannot reach ${url} (${msg}).` };
  }
}
