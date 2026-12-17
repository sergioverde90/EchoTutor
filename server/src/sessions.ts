import { randomUUID } from 'node:crypto';
import type { Topic } from './topics.ts';
import {
  composeSystemPrompt,
  type CefrLevel,
  type PersonaId,
} from './prompts.ts';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CoachSummary {
  text: string;
  createdAt: number;
  /** How many user utterances the summary was based on. */
  utteranceCount: number;
}

export interface Session {
  id: string;
  topicId: string;
  topic: Topic;
  persona: PersonaId;
  cefr: CefrLevel;
  /** Opt-in: tutor may offer alternative phrasings (framed as suggestions). */
  styleSuggestions: boolean;
  systemPrompt: string;
  /** User/assistant turns only (the system prompt is stored separately). */
  messages: ChatMessage[];
  /** Every user transcript, in order (the messages list is trimmed). */
  userUtterances: string[];
  /** Coach summaries produced by "Wrap up" (in-memory, like messages). */
  summaries: CoachSummary[];
  createdAt: number;
}

/** Keep only the last N conversation messages when sending to the LLM. */
const HISTORY_LIMIT = 20;
/** Cap for the full transcript list used by coach summaries (utterances are short). */
const UTTERANCE_LIMIT = 300;
/** Drop sessions untouched for longer than this (in-memory only, v1). */
const SESSION_TTL_MS = 4 * 60 * 60 * 1000;

const store = new Map<string, Session>();

function sweepStale(): void {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [id, s] of store) {
    if (s.createdAt < cutoff) store.delete(id);
  }
}

export function createSession(
  topic: Topic,
  persona: PersonaId,
  cefr: CefrLevel,
  styleSuggestions: boolean,
): Session {
  sweepStale();
  const session: Session = {
    id: randomUUID(),
    topicId: topic.id,
    topic,
    persona,
    cefr,
    styleSuggestions,
    systemPrompt: composeSystemPrompt(topic, persona, cefr, styleSuggestions),
    messages: [],
    userUtterances: [],
    summaries: [],
    createdAt: Date.now(),
  };
  store.set(session.id, session);
  return session;
}

export function getSession(id: string): Session | undefined {
  const s = store.get(id);
  if (s) s.createdAt = Date.now();
  return s;
}

export function appendMessages(id: string, msgs: ChatMessage[]): void {
  const s = store.get(id);
  if (!s) return;
  s.messages.push(...msgs);
  if (s.messages.length > HISTORY_LIMIT * 2) {
    s.messages = s.messages.slice(-HISTORY_LIMIT * 2);
  }
}

/** Remember one user transcript for coach summaries (never trims the list). */
export function recordUserUtterance(id: string, transcript: string): void {
  const s = store.get(id);
  if (!s) return;
  s.userUtterances.push(transcript);
  if (s.userUtterances.length > UTTERANCE_LIMIT) {
    s.userUtterances = s.userUtterances.slice(-UTTERANCE_LIMIT);
  }
}

/** Store a coach summary and inject it into the LLM history so the persona can follow up on it. */
export function addSummary(id: string, text: string, utteranceCount: number): void {
  const s = store.get(id);
  if (!s) return;
  s.summaries.push({ text, createdAt: Date.now(), utteranceCount });
  // Marked as meta-feedback so the character can reference it without
  // mistaking it for roleplay dialogue it should repeat verbatim.
  s.messages.push({
    role: 'assistant',
    content: `[Coach summary — meta-feedback for the learner, not part of the roleplay]:\n${text}`,
  });
  if (s.messages.length > HISTORY_LIMIT * 2) {
    s.messages = s.messages.slice(-HISTORY_LIMIT * 2);
  }
}

/** System prompt + last ~20 messages, ready for the LLM. */
export function historyFor(session: Session): ChatMessage[] {
  return [{ role: 'system', content: session.systemPrompt }, ...session.messages.slice(-HISTORY_LIMIT)];
}
