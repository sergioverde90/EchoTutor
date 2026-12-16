import type { Topic } from '../types';

interface Props {
  topic: Topic;
  open: boolean;
  onToggle: () => void;
}

/** Collapsible cheat-sheet panel with useful words/phrases for the topic. */
export function VocabularyPanel({ topic, open, onToggle }: Props) {
  return (
    <aside className={`vocab-panel${open ? ' open' : ''}`}>
      <button
        type="button"
        className="vocab-toggle"
        onClick={onToggle}
        title={open ? 'Hide vocabulary' : 'Show vocabulary'}
        aria-expanded={open}
      >
        {open ? '›' : '📖'}
      </button>
      {open && (
        <div className="vocab-content">
          <h3>Useful words &amp; phrases</h3>
          <p className="vocab-topic">
            {topic.emoji} {topic.title}
          </p>
          <ul>
            {topic.vocabulary.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
    </aside>
  );
}
