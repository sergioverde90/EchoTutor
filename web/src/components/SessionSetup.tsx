import { useState } from 'react';
import type { CefrLevel, PersonaId, Topic } from '../types';

const PERSONAS: { id: PersonaId; label: string; desc: string }[] = [
  { id: 'companion', label: 'Companion', desc: 'Natural conversation, no corrections' },
  { id: 'gentle', label: 'Gentle tutor', desc: '1–2 friendly corrections per turn' },
  { id: 'strict', label: 'Strict tutor', desc: 'Thorough corrections every turn' },
];

const LEVELS: CefrLevel[] = ['A2', 'B1', 'B2', 'C1'];

interface Props {
  topic: Topic;
  onStart: (persona: PersonaId, cefr: CefrLevel, styleSuggestions: boolean) => void;
  onBack: () => void;
}

/** Session creation screen: persona preset + CEFR level + feedback style. */
export function SessionSetup({ topic, onStart, onBack }: Props) {
  const [persona, setPersona] = useState<PersonaId>('companion');
  const [cefr, setCefr] = useState<CefrLevel>('B1');
  const [suggestions, setSuggestions] = useState(false);

  return (
    <div className="setup-card">
      <button type="button" className="back-link" onClick={onBack}>
        ← Back to topics
      </button>
      <h1>
        {topic.emoji} {topic.title}
      </h1>
      <p className="subtitle">
        {topic.category}
        {topic.level !== 'any' ? ` · Level ${topic.level}` : ''}
      </p>

      <h2>Your tutor</h2>
      <div className="persona-options">
        {PERSONAS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`persona${persona === p.id ? ' active' : ''}`}
            onClick={() => setPersona(p.id)}
          >
            <strong>{p.label}</strong>
            <span>{p.desc}</span>
          </button>
        ))}
      </div>

      <h2>Your level</h2>
      <div className="level-filter">
        {LEVELS.map((l) => (
          <button
            key={l}
            type="button"
            className={`chip${cefr === l ? ' active' : ''}`}
            onClick={() => setCefr(l)}
          >
            {l}
          </button>
        ))}
      </div>

      <h2>Feedback</h2>
      <div className="level-filter">
        <button
          type="button"
          className={`chip${!suggestions ? ' active' : ''}`}
          onClick={() => setSuggestions(false)}
        >
          Mistakes only
        </button>
        <button
          type="button"
          className={`chip${suggestions ? ' active' : ''}`}
          onClick={() => setSuggestions(true)}
        >
          + style suggestions
        </button>
      </div>
      <p className="subtitle feedback-note">
        {suggestions
          ? 'The tutor corrects real mistakes and occasionally offers optional alternative phrasings.'
          : 'The tutor corrects real mistakes only — correct speech is never "re-suggested".'}
      </p>

      <button
        type="button"
        className="primary-button"
        onClick={() => onStart(persona, cefr, suggestions)}
      >
        Start talking
      </button>
    </div>
  );
}
