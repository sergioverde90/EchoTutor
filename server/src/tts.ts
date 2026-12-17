import { spawn } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppError } from './errors.ts';

/**
 * Piper TTS subprocess bridge.
 *
 * CLI contract (piper is NOT on PATH — callers pass the full binary path):
 *   echo "Sentence." | piper -m <voice.onnx> -f <output.wav>
 * Model load happens per invocation (~0.5–1 s) — acceptable for v1.
 */

const SYNTH_TIMEOUT_MS = 30_000;

// ── Sanitization ─────────────────────────────────────────────────────────

const EMOJI_RE =
  /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200D}\u{2190}-\u{21FF}\u{2700}-\u{27BF}\u{1F1E6}-\u{1F1FF}]/gu;

/**
 * Defense in depth (plan §4): the system prompt already forbids markdown /
 * emoji / special characters, but anything non-speakable is stripped before
 * Piper sees the text.
 */
export function sanitizeForSpeech(text: string): string {
  let s = text;
  // Drop think blocks that survived (defensive).
  s = s.replace(/<\s*think>[\s\S]*?(?:<\s*\/\s*think>|$)/gi, ' ');
  s = s.replace(/<\s*\/\s*think\s*>/gi, ' ');
  // Code fences and inline code.
  s = s.replace(/```[\s\S]*?```/g, ' ');
  s = s.replace(/`([^`]*)`/g, '$1');
  // Markdown links → link text; images → alt text.
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  s = s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  // Headings, blockquotes, emphasis markers, horizontal rules, bullets.
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  s = s.replace(/^\s{0,3}>\s?/gm, '');
  s = s.replace(/^\s*[-*+]\s+/gm, '');
  s = s.replace(/(\*\*|__|\*|_|~~)/g, '');
  s = s.replace(/^\s*([-*_]\s*){3,}$/gm, ' ');
  // Emoji & symbol blocks.
  s = s.replace(EMOJI_RE, ' ');
  // Punctuation espeak-ng mangles when read aloud (verified empirically:
  // parentheses cost ~0.5 s of "left parenthesis … right parenthesis",
  // straight quotes ~0.2 s of noise, em-dashes an unnatural glitch,
  // "&" is not spoken as "and"). Translate to speakable equivalents:
  //   em/en dashes (and "--") → comma pause
  s = s.replace(/\s*[—–]+\s*/g, ', ');
  s = s.replace(/\s*--\s*/g, ', ');
  //   ellipses → plain sentence end (not "dot dot dot")
  s = s.replace(/…/g, '. ');
  s = s.replace(/(?:\s*\.\s*){3,}/g, '. ');
  //   parentheses/brackets → keep the content, comma-wrapped
  s = s.replace(/\s*\(([^)]*)\)\s*/g, (_m, inner: string) => {
    const t = inner.trim();
    return t ? `, ${t}, ` : ' ';
  });
  s = s.replace(/\s*\[([^\]]*)\]\s*/g, (_m, inner: string) => {
    const t = inner.trim();
    return t ? `, ${t}, ` : ' ';
  });
  //   ampersand → "and"
  s = s.replace(/(\w)\s*&\s*(\w)/g, '$1 and $2');
  //   percent sign → word
  s = s.replace(/(\d)\s*%/g, '$1 percent');
  // Curly apostrophe inside a word (“don’t”) → ASCII apostrophe…
  s = s.replace(/(\w)\u2019(\w)/gu, "$1'$2");
  // …stray quotation marks → dropped (espeak verbalizes them otherwise).
  s = s.replace(/["\u201C\u201D\u201E\u00AB\u00BB]/g, ' ');
  s = s.replace(/(?<![A-Za-z0-9])['\u2018\u2019\u201B]|[\u2018\u2019\u201B](?![A-Za-z0-9])/g, ' ');
  // Fix punctuation run-ups left by the replacements above
  // (", ,", ", ." → ". ", commas after ?/!, leading/trailing commas).
  s = s.replace(/,\s*,/g, ',');
  s = s.replace(/[,;]\s*(?=[.!?])/g, '');
  s = s.replace(/([.!?])\s*,\s*/g, '$1 ');
  s = s.replace(/\s+,/g, ',');
  s = s.replace(/^[,;]+\s*|[,;]+\s*$/g, '');
  // Collapse whitespace.
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

// ── Sentence splitting ───────────────────────────────────────────────────

/**
 * Sentence-level rhythm: modulate the base speech rate by a few percent
 * according to sentence type, so consecutive sentences have a subtle
 * ebb and flow instead of a metronome pace (questions land a touch
 * slower and more deliberate, short interjections perk up, long
 * explanations settle). Kept within ±5% so adjacent sentences never
 * sound like two different speakers.
 */
export function speedFactorForSentence(sentence: string): number {
  const s = sentence.trim();
  if (s.length < 40) return 1.05; // short interjection — perk up
  if (s.endsWith('?')) return 0.97; // question — deliberate
  if (s.length > 120) return 0.98; // long explanation — settle
  return 1.0;
}

/** Cap so a runaway sentence doesn't delay speech indefinitely. */
const MAX_SENTENCE_LEN = 200;

/**
 * Accumulates streamed text and yields complete sentences, split on
 * `.`, `!`, `?` (followed by whitespace or end) with a ~200-char length cap
 * (cut at the last space when possible).
 */
export class SentenceSplitter {
  private buf = '';

  feed(text: string): string[] {
    this.buf += text;
    const out: string[] = [];
    for (;;) {
      // First sentence end (. ! ? — one or more — before whitespace/end).
      const m = this.buf.match(/^.+?[.!?]+(?=\s|$)/s);
      if (m) {
        const sentence = m[0].trim();
        if (sentence) out.push(sentence);
        this.buf = this.buf.slice(m[0].length).replace(/^\s+/, '');
        continue;
      }
      // Length cap: force a split past MAX_SENTENCE_LEN.
      if (this.buf.length > MAX_SENTENCE_LEN) {
        const cut = this.buf.lastIndexOf(' ', MAX_SENTENCE_LEN);
        const at = cut > 40 ? cut : MAX_SENTENCE_LEN;
        const chunk = this.buf.slice(0, at).trim();
        if (chunk) out.push(chunk);
        this.buf = this.buf.slice(at).replace(/^\s+/, '');
        continue;
      }
      break;
    }
    return out;
  }

  /** Remaining partial sentence at end of stream (may be empty). */
  flush(): string {
    const rest = this.buf.trim();
    this.buf = '';
    return rest;
  }
}

// ── Synthesis ────────────────────────────────────────────────────────────

export interface SynthesizeOptions {
  piperBin: string;
  /** Absolute path to <voice>.onnx */
  voicePath: string;
  signal?: AbortSignal;
}

/** Synthesize one sentence to WAV bytes via a piper subprocess. */
export async function synthesizeToWav(
  text: string,
  opts: SynthesizeOptions,
): Promise<Buffer> {
  if (!existsSync(opts.voicePath)) {
    throw new AppError(
      `TTS voice not found: ${opts.voicePath} — run npm run setup to download voices.`,
      false,
    );
  }
  if (!existsSync(opts.piperBin)) {
    throw new AppError(
      `Piper binary not found: ${opts.piperBin} — check TTS_PIPER_BIN in .env.`,
      false,
    );
  }

  const outPath = join(tmpdir(), `english-chat-piper-${randomUUID()}.wav`);
  const child = spawn(opts.piperBin, ['-m', opts.voicePath, '-f', outPath]);
  let stderr = '';
  child.stderr.on('data', (c: Buffer) => {
    stderr += c.toString();
    if (stderr.length > 2000) stderr = stderr.slice(-2000);
  });

  const cleanup = () => {
    try {
      unlinkSync(outPath);
    } catch {
      /* ignore */
    }
  };

  const kill = () => {
    try {
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  };
  const onAbort = () => kill();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => kill(), SYNTH_TIMEOUT_MS);

  try {
    child.stdin.on('error', () => {
      /* child died before reading stdin — exit handler reports it */
    });
    child.stdin.write(text);
    child.stdin.end();

    const code = await new Promise<number | null>((resolve) => {
      child.on('close', resolve);
      child.on('error', () => resolve(-1));
    });

    if (opts.signal?.aborted) throw new AppError('Turn cancelled.', false);
    if (code !== 0 || !existsSync(outPath)) {
      throw new AppError(
        `Piper failed${code === null ? ' (killed)' : ` (exit ${code})`}${stderr ? `: ${stderr.trim()}` : ''}`,
        true,
      );
    }
    return readFileSync(outPath);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
    cleanup();
  }
}
