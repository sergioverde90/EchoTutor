import { useEffect, useRef, useState } from 'react';
import { Recorder } from '../audio/recorder';

interface Props {
  /** Called with the recorded 16 kHz WAV when recording stops. */
  onAudio: (wav: Blob) => void;
  /** Called right before recording starts (barge-in hook). */
  onBeforeRecord?: () => void;
  disabled?: boolean;
}

type MicState = 'idle' | 'recording' | 'error';

export function MicButton({ onAudio, onBeforeRecord, disabled }: Props) {
  const recorderRef = useRef<Recorder | null>(null);
  const [state, setState] = useState<MicState>('idle');
  const [error, setError] = useState<string | null>(null);

  // Cleanup on unmount.
  useEffect(() => () => recorderRef.current?.cancel(), []);

  // Esc cancels the current recording.
  useEffect(() => {
    if (state !== 'recording') return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        recorderRef.current?.cancel();
        recorderRef.current = null;
        setState('idle');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state]);

  async function handleClick(): Promise<void> {
    if (disabled) return;

    if (state === 'recording') {
      const rec = recorderRef.current;
      recorderRef.current = null;
      setState('idle');
      if (!rec) return;
      try {
        const wav = await rec.stop();
        onAudio(wav);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setState('error');
      }
      return;
    }

    // Start recording (barge-in first: cancel playback / in-flight turn).
    onBeforeRecord?.();
    setError(null);
    const rec = new Recorder();
    try {
      await rec.start();
      recorderRef.current = rec;
      setState('recording');
    } catch (e) {
      const name = e instanceof DOMException ? e.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setError(
          'Microphone access was denied. Allow the microphone for this site in your browser settings, then try again.',
        );
      } else if (name === 'NotFoundError') {
        setError('No microphone found on this device.');
      } else {
        setError(
          `Could not start the microphone: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      setState('error');
    }
  }

  return (
    <div className="mic-area">
      <button
        type="button"
        className={`mic-button${state === 'recording' ? ' recording' : ''}`}
        onClick={() => void handleClick()}
        disabled={disabled}
        aria-label={state === 'recording' ? 'Stop recording' : 'Start recording'}
        title={state === 'recording' ? 'Stop recording (Esc cancels)' : 'Click to talk'}
      >
        {state === 'recording' ? <span className="mic-stop-square" /> : '🎙️'}
      </button>
      <div className={`mic-label${state === 'error' ? ' error' : ''}`}>
        {state === 'recording'
          ? 'Listening… click to stop · Esc to cancel'
          : state === 'error'
            ? error
            : disabled
              ? ''
              : 'Click to talk'}
      </div>
    </div>
  );
}
