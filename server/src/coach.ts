/**
 * "Wrap up" coach summaries.
 *
 * Builds the prompt for a language-coach LLM call that reviews everything
 * the learner said in a session and lists concrete improvement points
 * ("misused 'used to'", "wrong verb form", "awkward phrasing"). Text-only:
 * the model only sees transcripts, so it must not claim pronunciation
 * insights. The result is streamed to the UI as a coach card (never TTS).
 */

import type { ChatMessage } from './sessions.ts';
import type { Session } from './sessions.ts';

const COACH_SYSTEM_PROMPT = `You are a concise, encouraging English-language coach. You are reviewing the TRANSCRIPTS of a learner's spoken utterances from a conversation practice session. Your job: point out what to improve next time.

Rules:
- Give at most 5 concrete improvement points, most impactful first.
- Format each point as a numbered item with three parts:
  1) the learner's phrase, in quotes, exactly as transcribed;
  2) a natural corrected or improved version;
  3) one short sentence explaining why (name the grammar point or usage issue, e.g. "used to + base verb for past habits", "wrong preposition", "unnatural collocation").
- Focus on what is visible in text: grammar, verb forms, word choice, collocations, awkward phrasing, filler-word overuse, repeated structures.
- You only see text — NEVER comment on pronunciation, accent, or fluency of speech.
- Do not invent problems. If something is correct, do not flag it.
- Adapt your explanations to the learner's CEFR level: keep them simple for A2/B1.
- Open with one short line "Here's what to work on:" (or, if the sample is strong, one line saying so), then the points.
- Stay under 150 words total — be terse. Plain text with simple numbering only — no markdown headings, no bold, no emojis.`;

/** Chat messages for the summary call: coach system prompt + all user utterances. */
export function buildCoachMessages(session: Session): ChatMessage[] {
  const utts = session.userUtterances;
  const lines = utts.map((u, i) => `${i + 1}. "${u}"`).join('\n');
  const user =
    `Conversation practice session.\n` +
    `Topic: ${session.topic.title}${session.topic.id === 'free-talk' ? ' (free talk)' : ''}\n` +
    `Learner CEFR level: ${session.cefr}\n` +
    `Number of utterances: ${utts.length}\n\n` +
    `The learner said:\n${lines}\n\n` +
    `Summarize the points to improve.`;
  return [
    { role: 'system', content: COACH_SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

/** Minimum utterances before a summary is worth generating. */
export const MIN_UTTERANCES_FOR_SUMMARY = 2;