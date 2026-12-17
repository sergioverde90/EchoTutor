import { useEffect, useState } from 'react';
import { fetchSettings, fetchTopics } from './api';
import { ChatView } from './components/ChatView';
import { SessionSetup } from './components/SessionSetup';
import { SettingsDrawer } from './components/SettingsDrawer';
import { TopicGrid } from './components/TopicGrid';
import type { AppSettings, CefrLevel, PersonaId, Topic } from './types';

type View =
  | { name: 'home' }
  | { name: 'setup'; topic: Topic }
  | {
      name: 'chat';
      topic: Topic;
      persona: PersonaId;
      cefr: CefrLevel;
      styleSuggestions: boolean;
    };

export default function App() {
  const [topics, setTopics] = useState<Topic[] | null>(null);
  const [topicsError, setTopicsError] = useState<string | null>(null);
  const [view, setView] = useState<View>({ name: 'home' });
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    void fetchTopics()
      .then(setTopics)
      .catch((e) => setTopicsError(e instanceof Error ? e.message : String(e)));
    void fetchSettings()
      .then(setSettings)
      .catch(() => {
        /* settings drawer simply won't open without the backend */
      });
  }, []);

  return (
    <div className="app">
      {view.name !== 'chat' && settings && (
        <button
          type="button"
          className="icon-button global-settings"
          onClick={() => setSettingsOpen(true)}
          title="Settings"
          aria-label="Settings"
        >
          ⚙️
        </button>
      )}
      {view.name === 'home' &&
        (topicsError ? (
          <div className="fatal">
            Could not load topics: {topicsError}. Is the backend running?
          </div>
        ) : !topics ? (
          <div className="loading">Loading…</div>
        ) : (
          <TopicGrid topics={topics} onPick={(topic) => setView({ name: 'setup', topic })} />
        ))}

      {view.name === 'setup' && (
        <SessionSetup
          topic={view.topic}
          onBack={() => setView({ name: 'home' })}
          onStart={(persona, cefr, styleSuggestions) =>
            setView({ name: 'chat', topic: view.topic, persona, cefr, styleSuggestions })
          }
        />
      )}

      {view.name === 'chat' && (
        <ChatView
          key={`${view.topic.id}-${view.persona}-${view.cefr}-${view.styleSuggestions}`}
          topic={view.topic}
          persona={view.persona}
          cefr={view.cefr}
          styleSuggestions={view.styleSuggestions}
          onExit={() => setView({ name: 'home' })}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}

      {settings && (
        <SettingsDrawer
          open={settingsOpen}
          settings={settings}
          onClose={() => setSettingsOpen(false)}
          onSaved={setSettings}
        />
      )}
    </div>
  );
}
