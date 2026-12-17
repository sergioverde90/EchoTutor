import { useEffect, useState } from 'react';
import { fetchHealth, saveSettings, testLlm } from '../api';
import type { AppSettings, Health } from '../types';

interface Props {
  open: boolean;
  settings: AppSettings;
  onClose: () => void;
  onSaved: (s: AppSettings) => void;
}

function dotClass(state: boolean | undefined): string {
  if (state === undefined) return 'dot unknown';
  return state ? 'dot ok' : 'dot bad';
}

/** Settings drawer: LLM host (runtime-configurable), TTS voice, health. */
export function SettingsDrawer({ open, settings, onClose, onSaved }: Props) {
  const [baseUrl, setBaseUrl] = useState(settings.llmBaseUrl);
  const [model, setModel] = useState(settings.llmModel);
  const [flavor, setFlavor] = useState(settings.llmFlavor);
  const [apiKey, setApiKey] = useState(settings.llmApiKey);
  const [voice, setVoice] = useState(settings.ttsVoice);
  const [speed, setSpeed] = useState(settings.ttsSpeed);
  const [testResult, setTestResult] = useState<{ ok: boolean; error?: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [health, setHealth] = useState<Health | null>(null);

  // Prefill fields each time the drawer OPENS. Deliberately not keyed on
  // `settings`: after a save, App updates `settings`, and re-running this
  // effect would wipe the "✓ Saved" confirmation immediately.
  useEffect(() => {
    if (!open) return;
    setBaseUrl(settings.llmBaseUrl);
    setModel(settings.llmModel);
    setFlavor(settings.llmFlavor);
    setApiKey(settings.llmApiKey);
    setVoice(settings.ttsVoice);
    setSpeed(settings.ttsSpeed);
    setTestResult(null);
    setSaved(false);
    void fetchHealth()
      .then(setHealth)
      .catch(() => setHealth(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer">
        <div className="drawer-header">
          <h2>Settings</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close settings">
            ✕
          </button>
        </div>

        <section>
          <h3>Connection status</h3>
          <ul className="health-list">
            <li>
              <span className={dotClass(health?.whisper)} /> Speech-to-text (whisper-server)
            </li>
            <li>
              <span className={dotClass(health?.llm)} /> LLM
            </li>
            <li>
              <span className={dotClass(health?.tts)} /> Text-to-speech (Piper)
            </li>
          </ul>
        </section>

        <section>
          <h3>LLM server</h3>
          <label>
            Base URL
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://127.0.0.1:8080/v1"
              spellCheck={false}
            />
          </label>
          <label>
            Model
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder="qwen4-35b-a3b"
              spellCheck={false}
            />
          </label>
          <label>
            API key (optional)
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="not needed for a plain local llama-server"
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <label>
            Flavor
            <select value={flavor} onChange={(e) => setFlavor(e.target.value)}>
              <option value="llamacpp">llamacpp</option>
              <option value="ollama">ollama</option>
              <option value="vllm">vllm</option>
              <option value="sglang">sglang</option>
            </select>
          </label>
          <p className="hint">
            Can point at a local or LAN machine (e.g. http://192.168.1.50:8080/v1). A remote
            llama-server must be started with --host 0.0.0.0. Changes apply to new turns and
            persist on the server.
          </p>
          <button
            type="button"
            className="secondary-button"
            disabled={testing}
            onClick={() => {
              setTesting(true);
              setTestResult(null);
              void testLlm(baseUrl, apiKey)
                .then(setTestResult)
                .catch((e) =>
                  setTestResult({
                    ok: false,
                    error:
                      e instanceof TypeError
                        ? 'Cannot reach the english-chat backend — is it running? (npm run dev)'
                        : e instanceof Error
                          ? e.message
                          : String(e),
                  }),
                )
                .finally(() => setTesting(false));
            }}
          >
            {testing ? 'Testing…' : 'Test connection'}
          </button>
          {testResult &&
            (testResult.ok ? (
              <p className="ok">✓ Connected</p>
            ) : (
              <p className="fail">✗ {testResult.error}</p>
            ))}
        </section>

        <section>
          <h3>Voice</h3>
          <label>
            TTS voice ({settings.ttsEngine === 'kokoro' ? 'Kokoro' : 'Piper'})
            <select value={voice} onChange={(e) => setVoice(e.target.value)}>
              {settings.voices.length === 0 && (
                <option value={settings.ttsVoice}>{settings.ttsVoice} (not downloaded)</option>
              )}
              {settings.voices.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          {settings.ttsEngine === 'kokoro' && (
            <>
              <label>
                Speech speed (× — 1.0 is native pace)
                <input
                  type="number"
                  min={0.5}
                  max={2}
                  step={0.05}
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                />
              </label>
              <p className="hint">
                English Kokoro voices: a/b = American/British accent, f/m = female/male.
              </p>
            </>
          )}
        </section>

        <button
          type="button"
          className="primary-button"
          disabled={saving}
          onClick={() => {
            setSaving(true);
            setSaved(false);
            void saveSettings({
              llmBaseUrl: baseUrl,
              llmModel: model,
              llmFlavor: flavor,
              llmApiKey: apiKey,
              ttsVoice: voice,
              ...(settings.ttsEngine === 'kokoro' ? { ttsSpeed: speed } : {}),
            })
              .then((s) => {
                onSaved(s);
                setSaved(true);
              })
              .catch((e) => {
                window.alert(e instanceof Error ? e.message : String(e));
              })
              .finally(() => setSaving(false));
          }}
        >
          {saving ? 'Saving…' : 'Save settings'}
        </button>
        {saved && <p className="ok">✓ Saved — applies to new turns immediately</p>}
      </aside>
    </>
  );
}
