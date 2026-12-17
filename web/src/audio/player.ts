/**
 * Sequential WAV playback (Web Audio API) with barge-in cancel.
 * Audio chunks are enqueued as base64 WAV strings and played one after
 * another; cancel() stops everything immediately.
 */

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export class AudioPlayer {
  private ctx: AudioContext | null = null;
  private queue: AudioBuffer[] = [];
  /** Serializes decodeAudioData so chunks are enqueued in arrival order. */
  private decodeChain: Promise<void> = Promise.resolve();
  private current: AudioBufferSourceNode | null = null;
  private active = false;
  private generation = 0;

  /** Called when the speaking state changes (for UI indicators). */
  onChange: (() => void) | null = null;

  get isSpeaking(): boolean {
    return this.active;
  }

  private ensureCtx(): AudioContext {
    if (!this.ctx) this.ctx = new AudioContext();
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  /**
   * Create/resume the context and wake the output path with a silent
   * buffer. Call from a user gesture (session start) so the first spoken
   * chunk plays immediately instead of paying context-creation, decoder
   * init and device wake-up costs mid-sentence.
   */
  warmUp(): void {
    const ctx = this.ensureCtx();
    const silent = ctx.createBuffer(1, 1, ctx.sampleRate);
    const src = ctx.createBufferSource();
    src.buffer = silent;
    src.connect(ctx.destination);
    src.start();
  }

  enqueueWavBase64(b64: string): void {
    if (!b64) return;
    const bytes = base64ToBytes(b64);
    // Copy into a fresh ArrayBuffer (decodeAudioData detaches the buffer).
    const copy = bytes.slice().buffer;
    const ctx = this.ensureCtx();
    const gen = this.generation;
    // Decodes are serialized so chunks enter the queue in arrival order
    // (= sentence order). In parallel, a later sentence could overtake an
    // earlier one: the first decode pays a decoder-init cost, so speech
    // used to start "in the middle of a sentence".
    this.decodeChain = this.decodeChain
      .then(async () => {
        const audio = await ctx.decodeAudioData(copy);
        if (gen !== this.generation) return; // barge-in while decoding
        this.queue.push(audio);
        void this.pump();
      })
      .catch(() => {
        /* skip undecodable chunk */
      });
  }

  private async pump(): Promise<void> {
    if (this.active) return;
    this.active = true;
    this.notify();
    const gen = this.generation;
    while (this.queue.length > 0 && gen === this.generation) {
      const audio = this.queue.shift();
      if (!audio) break;
      try {
        await this.play(audio, gen);
      } catch {
        /* ignore playback errors, keep going */
      }
    }
    if (gen === this.generation) {
      this.active = false;
      this.notify();
    }
  }

  private play(audio: AudioBuffer, gen: number): Promise<void> {
    return new Promise((resolve) => {
      if (gen !== this.generation) {
        resolve();
        return;
      }
      const ctx = this.ensureCtx();
      const src = ctx.createBufferSource();
      this.current = src;
      src.buffer = audio;
      src.connect(ctx.destination);
      src.onended = () => {
        if (this.current === src) this.current = null;
        resolve();
      };
      try {
        src.start();
      } catch {
        if (this.current === src) this.current = null;
        resolve();
      }
    });
  }

  /** Barge-in: stop current speech and drop everything queued. */
  cancel(): void {
    this.generation++;
    this.queue = [];
    this.decodeChain = Promise.resolve(); // don't queue behind stale decodes
    const cur = this.current;
    this.current = null;
    if (cur) {
      try {
        cur.stop();
      } catch {
        /* already stopped */
      }
    }
    this.active = false;
    this.notify();
  }

  private notify(): void {
    if (this.onChange) this.onChange();
  }
}

/** App-wide singleton. */
export const player = new AudioPlayer();
