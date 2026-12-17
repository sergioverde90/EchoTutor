import { useCallback, useEffect, useRef, useState } from 'react';
import { createSession, exportSession, streamOpening, streamSummary, streamTurn } from '../api';
import { player } from '../audio/player';
import { warmUpMic } from '../audio/recorder';
import type { ChatMessage, CefrLevel, PersonaId, Topic } from '../types';
import { MicButton } from './MicButton';
import { VocabularyPanel } from './VocabularyPanel';

const PERSONA_LABELS: Record<PersonaId, string> = {
  companion: 'Companion',
  gentle: 'Gentle tutor',
  strict: 'Strict tutor',
};

interface Props {
  topic: Topic;
  persona: PersonaId;
  cefr: CefrLevel;
  styleSuggestions: boolean;
  onExit: () => void;
  onOpenSettings: () => void;
}

export function ChatView({
  topic,
  persona,
  cefr,
  styleSuggestions,
  onExit,
  onOpenSettings,
}: Props) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const [turnError, setTurnError] = useState<{ message: string; retryable: boolean } | null>(
    null,
  );
  const [speaking, setSpeaking] = useState(false);
  const [vocabOpen, setVocabOpen] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [summarizing, setSummarizing] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Speaking indicator follows the player state.
  useEffect(() => {
    player.onChange = () => setSpeaking(player.isSpeaking);
    return () => {
      player.onChange = null;
    };
  }, []);

  // Create the session and stream the spoken opening line.
  useEffect(() => {
    let cancelled = false;
    const ac = new AbortController();

    // Front-load audio-device init: the first spoken sentence then starts
    // immediately, and the mic (plus any Bluetooth profile switch) is
    // ready before the learner presses talk.
    player.warmUp();
    void warmUpMic();

    void (async () => {
      try {
        const created = await createSession(topic.id, persona, cefr, styleSuggestions);
        if (cancelled) return;
        setSessionId(created.sessionId);
        setMessages([{ role: 'assistant', text: created.openingLine, streaming: true }]);

        const finishOpening = (): void => {
          if (cancelled) return;
          setMessages((ms) =>
            ms.map((m, i) => (i === 0 ? { ...m, streaming: false } : m)),
          );
        };

        await streamOpening(
          created.sessionId,
          {
            onToken: () => {
              /* opening text already known from createSession */
            },
            onAudio: (_seq, b64) => {
              if (!cancelled) player.enqueueWavBase64(b64);
            },
            onDone: () => finishOpening(),
            onError: (message) => {
              finishOpening();
              if (!cancelled) setTurnError({ message, retryable: false });
            },
          },
          ac.signal,
        );
        finishOpening();
      } catch (e) {
        if (!cancelled && !ac.signal.aborted) {
          setFatal(
            `Could not start the session: ${e instanceof Error ? e.message : String(e)}. Is the backend running?`,
          );
        }
      }
    })();

    return () => {
      cancelled = true;
      ac.abort();
      player.cancel();
    };
  }, [topic.id, persona, cefr, styleSuggestions]);

  // Keep the newest message in view.
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, speaking, turnError]);

  /** Barge-in: cancel playback and abort any in-flight turn. */
  const handleBargeIn = useCallback((): void => {
    player.cancel();
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const handleMicAudio = useCallback(
    async (wav: Blob): Promise<void> => {
      if (!sessionId) return;
      setTurnError(null);

      const ac = new AbortController();
      abortRef.current = ac;
      setBusy(true);

      let assistantAdded = false;
      const addAssistant = (text: string): void => {
        assistantAdded = true;
        setMessages((ms) => [...ms, { role: 'assistant', text, streaming: true }]);
      };
      const appendToken = (tok: string): void => {
        if (!assistantAdded) {
          addAssistant(tok);
          return;
        }
        setMessages((ms) => {
          const next = [...ms];
          const last = next[next.length - 1];
          if (last && last.role === 'assistant' && last.streaming) {
            next[next.length - 1] = { ...last, text: last.text + tok };
          }
          return next;
        });
      };
      const finalizeAssistant = (): void => {
        setMessages((ms) => {
          const next = [...ms];
          const last = next[next.length - 1];
          if (last && last.role === 'assistant' && last.streaming) {
            next[next.length - 1] = { ...last, streaming: false };
          }
          return next;
        });
      };

      try {
        await streamTurn(
          sessionId,
          wav,
          {
            onTranscript: (text) => {
              setMessages((ms) => [...ms, { role: 'user', text }]);
            },
            onToken: appendToken,
            onAudio: (_seq, b64) => player.enqueueWavBase64(b64),
            onDone: (_full, warning) => {
              finalizeAssistant();
              if (warning) setTurnError({ message: warning, retryable: false });
            },
            onError: (message, retryable) => {
              if (!assistantAdded) {
                // e.g. empty transcript / STT failure — no bubbles to fix up
              } else {
                finalizeAssistant();
              }
              setTurnError({ message, retryable });
            },
          },
          ac.signal,
        );
      } catch (e) {
        if (!ac.signal.aborted) {
          setTurnError({
            message: e instanceof Error ? e.message : String(e),
            retryable: true,
          });
        }
        setMessages((ms) => ms.map((m) => ({ ...m, streaming: false })));
      } finally {
        setBusy(false);
        if (abortRef.current === ac) abortRef.current = null;
      }
    },
    [sessionId],
  );

  const exit = useCallback((): void => {
    handleBargeIn();
    onExit();
  }, [handleBargeIn, onExit]);

  /**
   * "Wrap up": stream a coach summary of what the learner said into a
   * dedicated coach card. Text-only; the conversation continues afterwards.
   * Shares abortRef, so barge-in (recording again) cancels it like a turn.
   */
  const handleWrapUp = useCallback((): void => {
    if (!sessionId || summarizing) return;
    handleBargeIn();
    setTurnError(null);

    const ac = new AbortController();
    abortRef.current = ac;
    setSummarizing(true);
    setMessages((ms) => [...ms, { role: 'coach', text: '', streaming: true }]);

    const updateCoach = (fn: (m: ChatMessage) => ChatMessage): void => {
      setMessages((ms) => {
        const next = [...ms];
        const last = next[next.length - 1];
        if (last && last.role === 'coach') next[next.length - 1] = fn(last);
        return next;
      });
    };
    const dropEmptyCoach = (): void => {
      setMessages((ms) => {
        const last = ms[ms.length - 1];
        if (last && last.role === 'coach' && !last.text) return ms.slice(0, -1);
        return ms;
      });
    };

    void streamSummary(
      sessionId,
      {
        onToken: (tok) => updateCoach((m) => ({ ...m, text: m.text + tok })),
        onAudio: () => {
          /* summaries are text-only */
        },
        onDone: () => updateCoach((m) => ({ ...m, streaming: false })),
        onError: (message, retryable) => {
          dropEmptyCoach();
          updateCoach((m) => ({ ...m, streaming: false }));
          setTurnError({ message, retryable });
        },
      },
      ac.signal,
    ).catch((e) => {
      if (!ac.signal.aborted) {
        dropEmptyCoach();
        setTurnError({
          message: e instanceof Error ? e.message : String(e),
          retryable: true,
        });
      }
    }).finally(() => {
      setSummarizing(false);
      if (abortRef.current === ac) abortRef.current = null;
    });
  }, [sessionId, summarizing, handleBargeIn]);

  /** Export this conversation for offline eng-tutor analysis. */
  const handleExport = useCallback((): void => {
    if (!sessionId || exporting) return;
    setExporting(true);
    setExportNote(null);
    void exportSession(sessionId)
      .then((r) =>
        setExportNote({
          ok: true,
          text:
            `Exported ${r.utteranceCount} utterance${r.utteranceCount === 1 ? '' : 's'} ` +
            `(${r.durationSec}s) as “${r.sessionName}”. Analyze it with: ` +
            `cd ../transcriber && uv run eng-tutor analyze ${r.sessionName}`,
        }),
      )
      .catch((e) =>
        setExportNote({
          ok: false,
          text: e instanceof Error ? e.message : String(e),
        }),
      )
      .finally(() => setExporting(false));
  }, [sessionId, exporting]);

  return (
    <div className="chat">
      <header className="chat-header">
        <button type="button" className="icon-button" onClick={exit} title="Change topic">
          ←
        </button>
        <div className="chat-topic">
          <span className="topic-emoji">{topic.emoji}</span>
          <div>
            <strong>{topic.title}</strong>
            <small>
              {topic.category} · {PERSONA_LABELS[persona]} · {cefr}
            </small>
          </div>
        </div>
        <button
          type="button"
          className="icon-button"
          onClick={handleWrapUp}
          disabled={summarizing || busy || sessionId === null}
          title="Wrap up — summarize what to improve"
        >
          {summarizing ? '…' : '📋'}
        </button>
        <button
          type="button"
          className="icon-button"
          onClick={handleExport}
          disabled={exporting || sessionId === null}
          title="Export this conversation for eng-tutor analysis"
        >
          {exporting ? '…' : '📊'}
        </button>
        <button
          type="button"
          className={`icon-button${vocabOpen ? ' active' : ''}`}
          onClick={() => setVocabOpen((v) => !v)}
          title="Vocabulary panel"
        >
          📖
        </button>
        <button type="button" className="icon-button" onClick={onOpenSettings} title="Settings">
          ⚙️
        </button>
      </header>

      <div className="chat-body">
        <div className="messages" ref={listRef}>
          {fatal ? (
            <div className="fatal">{fatal}</div>
          ) : (
            messages.map((m, i) => (
              <div key={i} className={`message ${m.role}`}>
                <div className="bubble">
                  {m.role === 'coach' && <div className="coach-label">📋 Coach summary</div>}
                  {m.text}
                  {m.streaming && !m.text && <span className="typing">…</span>}
                </div>
              </div>
            ))
          )}
          {turnError && (
            <div className={`turn-error${turnError.retryable ? '' : ' soft'}`}>
              {turnError.message}
              {turnError.retryable && <em> — try again when ready</em>}
            </div>
          )}
        </div>
        <VocabularyPanel
          topic={topic}
          open={vocabOpen}
          onToggle={() => setVocabOpen((v) => !v)}
        />
      </div>

      {exportNote && (
        <div className={`export-note${exportNote.ok ? '' : ' error'}`}>
          <span>{exportNote.text}</span>
          <button
            type="button"
            className="export-note-close"
            onClick={() => setExportNote(null)}
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      )}

      <footer className="chat-footer">
        {speaking && <div className="speaking-indicator">🔊 Speaking…</div>}
        {busy && !speaking && <div className="thinking-indicator">Thinking…</div>}
        <MicButton
          onAudio={(wav) => void handleMicAudio(wav)}
          onBeforeRecord={handleBargeIn}
          disabled={fatal !== null || sessionId === null}
        />
      </footer>
    </div>
  );
}
