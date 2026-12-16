import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { PROJECT_ROOT } from './config.ts';

export interface Topic {
  id: string;
  title: string;
  category: string;
  /** CEFR level, or "any" for free talk (never level-filtered). */
  level: string;
  emoji: string;
  /** The assistant's first spoken message for a session on this topic. */
  openingLine: string;
  /** Steering injected into the system prompt. */
  guidance: string;
  /** 5–8 useful words/phrases for the cheat-sheet panel. */
  vocabulary: string[];
}

const TOPICS_FILE = resolve(PROJECT_ROOT, 'server', 'data', 'topics.json');

let cache: Topic[] | null = null;
let cacheMtimeMs = 0;

/** Load topics.json, re-reading only when the file changed on disk. */
export function loadTopics(): Topic[] {
  const mtimeMs = statSync(TOPICS_FILE).mtimeMs;
  if (cache && mtimeMs === cacheMtimeMs) return cache;

  const raw = readFileSync(TOPICS_FILE, 'utf8');
  const parsed = JSON.parse(raw) as { topics?: Topic[] } | Topic[];
  const topics = Array.isArray(parsed) ? parsed : (parsed.topics ?? []);
  if (!Array.isArray(topics) || topics.length === 0) {
    throw new Error(`topics.json contains no topics: ${TOPICS_FILE}`);
  }
  cache = topics;
  cacheMtimeMs = mtimeMs;
  return topics;
}

export function getTopic(id: string): Topic | undefined {
  return loadTopics().find((t) => t.id === id);
}
