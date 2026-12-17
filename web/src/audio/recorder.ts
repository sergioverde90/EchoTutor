/**
 * Push-to-talk microphone recorder.
 *
 * getUserMedia → AudioContext → AudioWorklet collecting Float32 chunks
 * → downsample to 16 kHz (linear interpolation) → 16-bit PCM WAV blob.
 * The worklet is injected via a Blob URL so no separate file is needed.
 */

const WORKLET_CODE = `
class PcmRecorderProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length > 0) {
      this.port.postMessage(new Float32Array(ch));
    }
    return true;
  }
}
registerProcessor('pcm-recorder', PcmRecorderProcessor);
`;

export const TARGET_SAMPLE_RATE = 16000;

/** Mic-request timeout: a stalled permission prompt shouldn't leave the
 *  button unresponsive forever. */
const MEDIA_TIMEOUT_MS = 8_000;

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function downsample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const s0 = input[i0] ?? 0;
    const s1 = input[i0 + 1] ?? s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

/** Minimal 16-bit PCM mono WAV encoder (44-byte RIFF header). */
export function encodeWav16(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string): void => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // format = PCM
  view.setUint16(22, 1, true); // channels = mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export class Recorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private chunks: Float32Array[] = [];
  private sampleRate = 0;

  get isRecording(): boolean {
    return this.node !== null;
  }

  async start(): Promise<void> {
    if (this.node) return;
    const mediaPromise = navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    let stream: MediaStream;
    try {
      stream = await withTimeout(
        mediaPromise,
        MEDIA_TIMEOUT_MS,
        'The microphone request timed out — check whether the browser is waiting for a permission prompt, then try again.',
      );
    } catch (e) {
      // If the request resolves after the timeout, release the mic right away.
      void mediaPromise.then(
        (s) => s.getTracks().forEach((t) => t.stop()),
        () => {},
      );
      throw e;
    }
    this.stream = stream;
    this.ctx = new AudioContext();
    this.sampleRate = this.ctx.sampleRate;

    const url = URL.createObjectURL(new Blob([WORKLET_CODE], { type: 'application/javascript' }));
    try {
      await this.ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }

    this.chunks = [];
    this.node = new AudioWorkletNode(this.ctx, 'pcm-recorder');
    this.node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      this.chunks.push(e.data);
    };
    const source = this.ctx.createMediaStreamSource(this.stream);
    source.connect(this.node);
    // The worklet node is deliberately NOT connected to the destination
    // (no speaker monitoring / feedback).
  }

  /** Stop recording and return the 16 kHz mono WAV blob. */
  async stop(): Promise<Blob> {
    if (!this.node || !this.ctx) throw new Error('Recorder is not running.');
    // Give the worklet a moment to deliver its last queued chunks.
    await new Promise((r) => setTimeout(r, 120));
    const chunks = this.chunks;
    const sampleRate = this.sampleRate;
    this.teardown();

    const total = chunks.reduce((n, c) => n + c.length, 0);
    const merged = new Float32Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return encodeWav16(downsample(merged, sampleRate, TARGET_SAMPLE_RATE), TARGET_SAMPLE_RATE);
  }

  /** Abort without producing audio (Esc). */
  cancel(): void {
    this.teardown();
  }

  private teardown(): void {
    if (this.node) {
      this.node.port.onmessage = null;
      this.node.port.close();
      this.node.disconnect();
      this.node = null;
    }
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      void ctx.close().catch(() => {});
    }
    this.chunks = [];
  }
}

/**
 * One-shot mic warm-up: open the input and close it right away so the
 * OS/browser is ready when the learner actually presses talk — and
 * Bluetooth headsets have already switched profiles. Called at session
 * start; failures are ignored (the real attempt surfaces any error).
 */
export async function warmUpMic(): Promise<void> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const t of stream.getTracks()) t.stop();
  } catch {
    /* no mic / denied — the real attempt will show the error */
  }
}
