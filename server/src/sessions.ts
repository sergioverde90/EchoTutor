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

export interface Session {
  id: string;
  topicId: string;
  topic: Topic;
  persona: PersonaId;
  cefr: CefrLevel;
  systemPrompt: string;
  /** User/assistant turns only (the system prompt is stored separately). */
  messages: ChatMessage[];
  createdAt: number;
}

/** Keep only the last N conversation messages when sending to the LLM. */
const HISTORY_LIMIT = 20;
/** Drop sessions untouched for longer than this (in-memory only, v1). */
const SESSION_TTL_MS = 4 * 60 * 60 * 1000;

const store = new Map<string, Session>();

function sweepStale(): void {
  const cutoff = Date.now() - SESSION_TTL_MS;
  for (const [id, s] of store) {
    if (s.createdAt < cutoff) store.delete(id);
  }
}

export function createSession(topic: Topic, persona: PersonaId, cefr: CefrLevel): Session {
  sweepStale();
  const session: Session = {
    id: randomUUID(),
    topicId: topic.id,
    topic,
    persona,
    cefr,
    systemPrompt: composeSystemPrompt(topic, persona, cefr),
    messages: [],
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

/** System prompt + last ~20 messages, ready for the LLM. */
export function historyFor(session: Session): ChatMessage[] {
  return [{ role: 'system', content: session.systemPrompt }, ...session.messages.slice(-HISTORY_LIMIT)];
}
