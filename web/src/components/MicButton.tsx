import { useCallback, useEffect, useRef, useState } from 'react';
import { Recorder } from '../audio/recorder';

interface Props {
  /** Called with the recorded 16 kHz WAV when recording stops. */
  onAudio: (wav: Blob) => void;
  /** Called right before recording starts (barge-in hook). */
  onBeforeRecord?: () => void;
  disabled?: boolean;
}

type MicState = 'idle' | 'starting' | 'recording' | 'error';

/** Spacebar holds shorter than this count as accidental taps: the recording
 *  is cancelled instead of sent (the backend energy gate would reject the
 *  clip anyway). */
const MIN_HOLD_MS = 250;

export function MicButton({ onAudio, onBeforeRecord, disabled }: Props) {
  const recorderRef = useRef<Recorder | null>(null);
  const [state, setState] = useState<MicState>('idle');
  const [error, setError] = useState<string | null>(null);
  /** When the current recording actually started (after getUserMedia). */
  const startedAtRef = useRef(0);
  /** True while the current recording was initiated by the spacebar. */
  const spaceHoldRef = useRef(false);
  /** Monotonic token: a start captures it and bails if it changes while
   *  awaiting getUserMedia (superseded by a newer start, or released). */
  const startTokenRef = useRef(0);
  /** True while a start is awaiting getUserMedia. */
  const startingRef = useRef(false);

  // Cleanup on unmount.
  useEffect(() => () => recorderRef.current?.cancel(), []);

  const startRecording = useCallback(async (): Promise<void> => {
    if (recorderRef.current || startingRef.current) return;
    startingRef.current = true;
    const token = ++startTokenRef.current;
    // Barge-in first: cancel playback / in-flight turn.
    onBeforeRecord?.();
    setError(null);
    setState('starting');
    const rec = new Recorder();
    try {
      await rec.start();
      // Released (or superseded) while getUserMedia was still pending.
      if (token !== startTokenRef.current) {
        rec.cancel();
        setState('idle');
        return;
      }
      recorderRef.current = rec;
      startedAtRef.current = Date.now();
      setState('recording');
    } catch (e) {
      if (token !== startTokenRef.current) {
        setState('idle');
        return;
      }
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
    } finally {
      startingRef.current = false;
    }
  }, [onBeforeRecord]);

  const stopRecording = useCallback(async (): Promise<void> => {
    const rec = recorderRef.current;
    recorderRef.current = null;
    const accidentalTap =
      spaceHoldRef.current && Date.now() - startedAtRef.current < MIN_HOLD_MS;
    spaceHoldRef.current = false;
    setState('idle');
    if (!rec) return;
    if (accidentalTap) {
      rec.cancel();
      return;
    }
    try {
      const wav = await rec.stop();
      onAudio(wav);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setState('error');
    }
  }, [onAudio]);

  async function handleClick(): Promise<void> {
    if (disabled || state === 'starting') return;
    if (state === 'recording') {
      await stopRecording();
      return;
    }
    await startRecording();
  }

  // Esc cancels the current recording.
  useEffect(() => {
    if (state !== 'recording') return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        recorderRef.current?.cancel();
        recorderRef.current = null;
        spaceHoldRef.current = false;
        setState('idle');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state]);

  // Spacebar hold-to-talk: press to record, release to send.
  useEffect(() => {
    if (disabled) return;
    const isTyping = (t: EventTarget | null): boolean => {
      const el = t as HTMLElement | null;
      return (
        !!el &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable)
      );
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.code !== 'Space' || e.repeat || isTyping(e.target)) return;
      // Own the key: no page scroll, no phantom click on a focused button.
      e.preventDefault();
      if (recorderRef.current || startingRef.current) return; // already handling a press
      spaceHoldRef.current = true;
      void startRecording();
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.code !== 'Space' || isTyping(e.target)) return;
      e.preventDefault();
      if (recorderRef.current) {
        void stopRecording();
        return;
      }
      // Released while the start was still pending: cancel it.
      if (spaceHoldRef.current) {
        spaceHoldRef.current = false;
        startTokenRef.current++;
      }
    };
    // Alt-tab & friends can swallow the keyup — treat losing focus as a
    // release so the mic can't stay on in the background.
    const onBlur = (): void => {
      if (recorderRef.current) void stopRecording();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [disabled, startRecording, stopRecording]);

  return (
    <div className="mic-area">
      <button
        type="button"
        className={`mic-button${state === 'recording' ? ' recording' : ''}`}
        onClick={() => void handleClick()}
        disabled={disabled}
        aria-label={state === 'recording' ? 'Stop recording' : 'Start recording'}
        title={
          state === 'recording'
            ? 'Stop recording (Esc cancels)'
            : state === 'starting'
              ? 'Starting microphone…'
              : 'Click to talk, or hold Spacebar'
        }
      >
        {state === 'recording' ? <span className="mic-stop-square" /> : '🎙️'}
      </button>
      <div className={`mic-label${state === 'error' ? ' error' : ''}`}>
        {state === 'recording'
          ? 'Listening… release Space or click to stop · Esc to cancel'
          : state === 'starting'
            ? 'Starting microphone…'
            : state === 'error'
              ? error
              : disabled
                ? ''
                : 'Click to talk · hold Space'}
      </div>
    </div>
  );
}