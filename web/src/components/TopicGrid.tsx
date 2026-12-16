import { useMemo, useState } from 'react';
import type { Topic } from '../types';

const CATEGORY_ORDER = [
  'Everyday small talk',
  'Travel & food',
  'Work & study',
  'Life & opinions',
  'Hypotheticals',
];

const LEVELS = ['A2', 'B1', 'B2', 'C1'];

interface Props {
  topics: Topic[];
  onPick: (topic: Topic) => void;
}

export function TopicGrid({ topics, onPick }: Props) {
  const [level, setLevel] = useState<string | null>(null);

  const freeTalk = topics.find((t) => t.category === 'Free talk');

  const grouped = useMemo(() => {
    const filtered = topics.filter(
      (t) => t.category !== 'Free talk' && (level === null || t.level === level),
    );
    const map = new Map<string, Topic[]>();
    for (const t of filtered) {
      const list = map.get(t.category);
      if (list) list.push(t);
      else map.set(t.category, [t]);
    }
    return [...map.entries()].sort((a, b) => {
      const ai = CATEGORY_ORDER.indexOf(a[0]);
      const bi = CATEGORY_ORDER.indexOf(b[0]);
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
    });
  }, [topics, level]);

  return (
    <div className="home">
      <h1>What would you like to talk about?</h1>
      <p className="subtitle">
        Pick a topic and have a voice conversation with your AI tutor. Everything runs locally
        on your machine.
      </p>

      <div className="level-filter">
        <span className="filter-label">Level:</span>
        <button
          type="button"
          className={`chip${level === null ? ' active' : ''}`}
          onClick={() => setLevel(null)}
        >
          All
        </button>
        {LEVELS.map((l) => (
          <button
            key={l}
            type="button"
            className={`chip${level === l ? ' active' : ''}`}
            onClick={() => setLevel(l)}
          >
            {l}
          </button>
        ))}
      </div>

      {freeTalk && (
        <button type="button" className="topic-card free-talk" onClick={() => onPick(freeTalk)}>
          <span className="topic-emoji">{freeTalk.emoji}</span>
          <span className="topic-title">Free talk</span>
          <span className="topic-desc">Chat about anything you like</span>
        </button>
      )}

      {grouped.map(([category, list]) => (
        <section key={category} className="topic-section">
          <h2>{category}</h2>
          <div className="topic-grid">
            {list.map((t) => (
              <button key={t.id} type="button" className="topic-card" onClick={() => onPick(t)}>
                <span className="topic-emoji">{t.emoji}</span>
                <span className="topic-title">{t.title}</span>
                <span className="topic-level">{t.level}</span>
              </button>
            ))}
          </div>
        </section>
      ))}

      {grouped.length === 0 && !freeTalk && (
        <p className="subtitle">No topics found for this level.</p>
      )}
    </div>
  );
}
