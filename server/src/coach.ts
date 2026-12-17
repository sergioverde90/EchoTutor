/**
 * "Wrap up" coach summaries.
 *
 * Builds the prompt for a language-coach LLM call that reviews the whole
 * session transcript (learner utterances AND the tutor's replies) in two
 * layers: (1) the specific mistakes corrected in-session, each with its
 * underlying grammar rule named, and (2) foundational PATTERNS — recurring
 * habits like filler overuse — backed by occurrence counts from the
 * transcript. Text-only: the model only sees transcripts, so it must not
 * claim pronunciation insights. The result is streamed to the UI as a
 * coach card (never TTS).
 */

import type { ChatMessage } from './sessions.ts';
import type { Session } from './sessions.ts';

const COACH_SYSTEM_PROMPT = `You are a concise, encouraging English-language coach. You are reviewing the TRANSCRIPT of a spoken practice session: the learner's utterances and the tutor's replies. Your job: tell the learner what to improve next time — both the specific mistakes and the fundamental patterns behind them.

The summary has TWO sections.

Section 1 — "Corrections from this session" (at most 4 points):
- Mistakes the tutor corrected during the session are the priority. For each: the learner's phrase in quotes (exactly as in the transcript), a natural corrected version, and ONE short sentence naming the underlying grammar rule — the general principle, not just this instance (e.g. "questions need auxiliary inversion — do/does/did — even when the subject is I", not just "wrong word order").
- Never repeat a point the tutor already covered as if it were new.

Section 2 — "Patterns to work on" (the foundational issues):
- Look BEYOND individual mistakes for recurring habits across the whole transcript: filler/hesitation overuse ("like", "you know", "I mean", "this kind of", "stuff"), repeated syntactic habits (e.g. always present continuous, missing articles, "and ... and ..." chains), avoidance patterns (circumlocuting a word they clearly know), register issues.
- EVIDENCE RULE: only report a pattern if it appears at least 3 times in the transcript — and cite the count and one example (e.g. ""like" as a filler appears ~7 times, e.g. 'it's, like, really big'").
- For each pattern: one line naming the habit + evidence, one short line on why it matters and a concrete way to reduce it.
- If there are no notable patterns, write one line saying the speech was clean of habits — do not invent any.

General rules:
- You only see text — NEVER comment on pronunciation, accent, or fluency of speech.
- Do not invent problems. If something is correct, do not flag it.
- Adapt explanations to the learner's CEFR level: keep them simple for A2/B1.
- Open with one short line "Here's what to work on:" (or, if the sample is strong, one line saying so).
- Stay under 220 words total. Plain text with simple numbering only — no markdown headings, no bold, no emojis.`;

/** Chat messages for the summary call: coach system prompt + full transcript. */
export function buildCoachMessages(session: Session): ChatMessage[] {
  const messages = session.messages.length
    ? session.messages
    : session.userUtterances.map((u) => ({ role: 'user' as const, content: u }));
  const lines = messages
    .map((m, i) => `${i + 1}. ${m.role === 'user' ? 'Learner' : 'Tutor'}: "${m.content}"`)
    .join('\n');
  const user =
    `Conversation practice session.\n` +
    `Topic: ${session.topic.title}${session.topic.id === 'free-talk' ? ' (free talk)' : ''}\n` +
    `Learner CEFR level: ${session.cefr}\n` +
    `Number of learner utterances: ${session.userUtterances.length}\n\n` +
    `Full transcript (Learner = the language learner, Tutor = the AI practice partner):\n${lines}\n\n` +
    `Review this session and summarize the points to improve.`;
  return [
    { role: 'system', content: COACH_SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

/** Minimum utterances before a summary is worth generating. */
export const MIN_UTTERANCES_FOR_SUMMARY = 2;