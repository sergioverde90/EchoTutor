import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PROJECT_ROOT, type Config } from './config.ts';
import { AppError } from './errors.ts';

/**
 * Kokoro TTS bridge — persistent worker process.
 *
 * Unlike the piper bridge (fresh subprocess per sentence, model loaded
 * every time), one Python worker stays loaded for the server's lifetime
 * and synthesizes sentences near-instantly over a JSON-lines stdio pipe
 * (see scripts/tts_kokoro_worker.py). If the worker dies, pending
 * requests fail and the next request transparently respawns it.
 */

const READY_TIMEOUT_MS = 120_000; // first call pays venv + 325 MB model load
const SYNTH_TIMEOUT_MS = 60_000;

/**
 * English Kokoro voice presets (of 54 in voices-v1.0.bin — the rest are
 * zh/ja/fr/es/it/hi/pt and irrelevant for an English-practice app).
 * Naming: first letter = accent (a = American, b = British), second =
 * gender (f = female, m = male). Static per voices.bin version; refresh
 * from the file (`np.load('voices-v1.0.bin').files`) if the bank changes.
 */
export const KOKORO_VOICES: string[] = [
  'af_alloy', 'af_aoede', 'af_bella', 'af_heart', 'af_jessica', 'af_kore',
  'af_nicole', 'af_nova', 'af_river', 'af_sarah', 'af_sky',
  'am_adam', 'am_echo', 'am_eric', 'am_fenrir', 'am_liam', 'am_michael',
  'am_onyx', 'am_puck', 'am_santa',
  'bf_alice', 'bf_emma', 'bf_isabella', 'bf_lily',
  'bm_daniel', 'bm_fable', 'bm_george', 'bm_lewis',
];

export interface KokoroPaths {
  python: string;
  workerScript: string;
  model: string;
  voices: string;
}

export function kokoroPaths(config: Config): KokoroPaths {
  return {
    python: join(config.kokoroDir, '.venv', 'bin', 'python'),
    workerScript: join(PROJECT_ROOT, 'scripts', 'tts_kokoro_worker.py'),
    model: join(config.kokoroDir, 'kokoro-v1.0.onnx'),
    voices: join(config.kokoroDir, 'voices-v1.0.bin'),
  };
}

/** True when a Kokoro install looks complete (nothing is probed beyond stat). */
export function kokoroAvailable(config: Config): boolean {
  const p = kokoroPaths(config);
  return (
    existsSync(p.python) &&
    existsSync(p.workerScript) &&
    existsSync(p.model) &&
    existsSync(p.voices)
  );
}

interface Pending {
  resolve: (wav: Buffer) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  onAbort?: () => void;
}

export class KokoroWorker {
  private readonly config: Config;
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();

  constructor(config: Config) {
    this.config = config;
  }

  private start(): Promise<void> {
    const p = kokoroPaths(this.config);
    const missing = [
      [`python (${p.python})`, p.python],
      [`worker script (${p.workerScript})`, p.workerScript],
      [`model (${p.model})`, p.model],
      [`voices (${p.voices})`, p.voices],
    ].filter(([, path]) => !existsSync(path));
    if (missing.length > 0) {
      return Promise.reject(
        new AppError(
          `Kokoro TTS is not provisioned — missing ${missing.map(([label]) => label).join(', ')}. ` +
            'Run scripts/setup-kokoro.sh, or set TTS_ENGINE=piper in .env.',
          false,
        ),
      );
    }

    return new Promise<void>((resolve, reject) => {
      const child = spawn(p.python, [p.workerScript, p.model, p.voices], {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.child = child;

      let stderrTail = '';
      child.stderr.on('data', (c: Buffer) => {
        stderrTail += c.toString();
        if (stderrTail.length > 4000) stderrTail = stderrTail.slice(-4000);
      });

      const rl = createInterface({ input: child.stdout });
      const onLine = (line: string): void => {
        let msg: { id?: number; ok?: boolean; wavBase64?: string; error?: string; ready?: boolean };
        try {
          msg = JSON.parse(line);
        } catch {
          return; // stray output — ignore
        }
        if (msg.ready) {
          clearTimeout(readyTimer);
          resolve();
          return;
        }
        const entry = typeof msg.id === 'number' ? this.pending.get(msg.id) : undefined;
        if (!entry) return; // response for an aborted/timed-out request
        this.pending.delete(msg.id as number);
        clearTimeout(entry.timer);
        if (entry.onAbort) entry.onAbort();
        if (msg.ok && msg.wavBase64) {
          entry.resolve(Buffer.from(msg.wavBase64, 'base64'));
        } else {
          entry.reject(new AppError(`Kokoro synthesis failed: ${msg.error ?? 'unknown error'}`, true));
        }
      };
      rl.on('line', onLine);

      const readyTimer = setTimeout(() => {
        rl.off('line', onLine);
        child.kill('SIGKILL');
        this.child = null;
        reject(
          new AppError(
            `Kokoro worker did not become ready in ${READY_TIMEOUT_MS / 1000}s` +
              (stderrTail ? `: ${stderrTail.trim().slice(-500)}` : ''),
            true,
          ),
        );
      }, READY_TIMEOUT_MS);

      child.on('error', (err) => {
        clearTimeout(readyTimer);
        this.child = null;
        this.ready = null;
        this.failAll(new AppError(`Kokoro worker error: ${err.message}`, true));
        reject(new AppError(`Could not start the Kokoro worker: ${err.message}`, true));
      });

      child.on('close', (code) => {
        clearTimeout(readyTimer);
        rl.off('line', onLine);
        this.child = null;
        this.ready = null;
        this.failAll(
          new AppError(
            `Kokoro worker exited (code ${code})` +
              (stderrTail ? `: ${stderrTail.trim().slice(-500)}` : ''),
            true,
          ),
        );
      });
    });
  }

  private failAll(err: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  /** Synthesize one sentence to 16-bit PCM WAV bytes. Respawns if needed.
   *  `voice`/`speed` override the configured defaults (drawer selections). */
  async synthesize(
    text: string,
    opts: { signal?: AbortSignal; voice?: string; speed?: number } = {},
  ): Promise<Buffer> {
    if (!this.ready) this.ready = this.start();
    await this.ready;
    const child = this.child;
    if (!child) throw new AppError('Kokoro worker is not running.', true);

    const id = this.nextId++;
    return new Promise<Buffer>((resolve, reject) => {
      const entry: Pending = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.pending.delete(id);
          if (entry.onAbort) entry.onAbort();
          reject(new AppError('Kokoro synthesis timed out.', true));
        }, SYNTH_TIMEOUT_MS),
      };
      const signal = opts.signal;
      if (signal) {
        entry.onAbort = () => signal.removeEventListener('abort', entry.onAbort!);
        if (signal.aborted) {
          clearTimeout(entry.timer);
          reject(new AppError('Turn cancelled.', false));
          return;
        }
        signal.addEventListener('abort', () => {
          if (this.pending.delete(id)) {
            clearTimeout(entry.timer);
            if (entry.onAbort) entry.onAbort();
            reject(new AppError('Turn cancelled.', false));
          }
        }, { once: true });
      }
      this.pending.set(id, entry);
      const speed =
        opts.speed !== undefined && Number.isFinite(opts.speed) && opts.speed > 0
          ? opts.speed
          : this.config.kokoroSpeed;
      child.stdin.write(
        JSON.stringify({
          id,
          text,
          voice: opts.voice && opts.voice.trim() ? opts.voice.trim() : this.config.kokoroVoice,
          speed,
        }) + '\n',
      );
    });
  }

  kill(): void {
    this.child?.kill('SIGTERM');
    this.child = null;
    this.ready = null;
    this.pending.clear();
  }
}
