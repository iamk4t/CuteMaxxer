import { execFile } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

export type HexOwner = 'chat' | 'pc';

export interface HexStatus {
  installed: boolean;
  running: boolean;
  ready: boolean;
  recording: boolean;
  pendingJobs: number;
  modelId: string | null;
  modelName: string | null;
  preparing: string | null;
  permissionsReady: boolean;
  error: string | null;
  bin: string | null;
}

export type HexEvent =
  | { type: 'hex_state'; owner: HexOwner; state: 'loading' | 'recording' | 'transcribing' | 'idle' | 'error'; message?: string }
  | { type: 'hex_transcript'; owner: HexOwner; text: string };

interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  json: Record<string, unknown> | null;
  notFound?: boolean;
}

interface HistoryEntry {
  id?: unknown;
  timestamp_ms?: unknown;
  final_text?: unknown;
}

const POLL_MS = 450;
const READY_TIMEOUT_MS = 60_000;
const HISTORY_RETRY_MS = 250;
const HISTORY_RETRIES = 6;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function candidatePaths(): string[] {
  const out: string[] = [];
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA;
    const localAppData = process.env.LOCALAPPDATA;
    if (appData) {
      out.push(path.join(appData, 'hex', 'bin', 'hex.com'));
      out.push(path.join(appData, 'hex', 'bin', 'hex.exe'));
    }
    if (localAppData) {
      out.push(path.join(localAppData, 'hex', 'bin', 'hex.com'));
      out.push(path.join(localAppData, 'hex', 'bin', 'hex.exe'));
    }
  } else {
    const home = process.env.HOME;
    if (home) {
      out.push(path.join(home, '.local', 'bin', 'hex'));
      out.push(path.join(home, 'Applications', 'Hex.app', 'Contents', 'MacOS', 'hex'));
    }
    out.push('/usr/local/bin/hex', '/opt/homebrew/bin/hex');
  }
  return out;
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    const parsed: unknown = JSON.parse(s);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export class HexBridge {
  private bin: string | null = null;
  private activeOwner: HexOwner | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private polling = false;
  private stopping = false;
  private sessionSeq = 0;
  private sessionStartedAt = 0;
  private lastHistoryId = 0;
  private sawRecording = false;
  private startingPromise: Promise<{ ok: boolean; error?: string }> | null = null;

  constructor(private emit: (ev: HexEvent) => void) {}

  isActive(owner?: HexOwner): boolean {
    return owner ? this.activeOwner === owner : this.activeOwner !== null;
  }

  private async resolveBin(): Promise<string | null> {
    if (this.bin && fsSync.existsSync(this.bin)) return this.bin;
    this.bin = null;
    for (const c of candidatePaths()) {
      if (fsSync.existsSync(c)) {
        this.bin = c;
        return c;
      }
    }
    const finder = process.platform === 'win32' ? 'where.exe' : 'which';
    const found = await new Promise<string | null>((resolve) => {
      execFile(finder, ['hex'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
        if (err) return resolve(null);
        const first = String(stdout ?? '')
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.length > 0);
        resolve(first && fsSync.existsSync(first) ? first : null);
      });
    });
    if (found) this.bin = found;
    return found;
  }

  private async runHex(args: string[], timeoutMs = 15_000): Promise<ExecResult> {
    const bin = await this.resolveBin();
    if (!bin) {
      return { code: -1, stdout: '', stderr: 'Hex CLI was not found.', json: null, notFound: true };
    }
    return new Promise<ExecResult>((resolve) => {
      execFile(bin, args, { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        const out = String(stdout ?? '');
        const errText = String(stderr ?? '');
        if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
          this.bin = null;
          return resolve({ code: -1, stdout: out, stderr: errText, json: null, notFound: true });
        }
        const code = err && typeof (err as { code?: unknown }).code === 'number'
          ? ((err as { code: number }).code)
          : err ? 1 : 0;
        resolve({ code, stdout: out, stderr: errText, json: parseJsonObject(out) });
      });
    });
  }

  private parseStatus(r: ExecResult, bin: string | null): HexStatus {
    if (r.notFound) {
      return {
        installed: false,
        running: false,
        ready: false,
        recording: false,
        pendingJobs: 0,
        modelId: null,
        modelName: null,
        preparing: null,
        permissionsReady: false,
        error: 'Hex is not installed or its CLI could not be found.',
        bin: null,
      };
    }
    if (!r.json || r.code === 3) {
      return {
        installed: true,
        running: false,
        ready: false,
        recording: false,
        pendingJobs: 0,
        modelId: null,
        modelName: null,
        preparing: null,
        permissionsReady: false,
        error: r.code === 3 ? null : (String(r.json?.message ?? r.stderr ?? '').trim() || null),
        bin,
      };
    }
    const listener = (r.json.listener ?? {}) as Record<string, unknown>;
    const capture = (r.json.capture ?? {}) as Record<string, unknown>;
    const model = (r.json.model ?? {}) as Record<string, unknown>;
    const permissions = (r.json.permissions ?? {}) as Record<string, unknown>;
    const running = listener.running === true;
    const recording = capture.state === 'recording';
    const pendingJobs = typeof capture.pending_jobs === 'number' ? capture.pending_jobs : 0;
    const modelInstalled = model.installed === true;
    const preparing = typeof model.preparing === 'string' && model.preparing ? model.preparing : null;
    const modelError = typeof model.error === 'string' && model.error ? model.error : null;
    const permissionsReady = permissions.ready === true;
    const ready = running && permissionsReady && modelInstalled && !preparing && !modelError;
    return {
      installed: true,
      running,
      ready,
      recording,
      pendingJobs,
      modelId: typeof model.id === 'string' ? model.id : null,
      modelName: typeof model.name === 'string' ? model.name : null,
      preparing,
      permissionsReady,
      error: modelError,
      bin,
    };
  }

  async status(): Promise<HexStatus> {
    const bin = await this.resolveBin();
    if (!bin) return this.parseStatus({ code: -1, stdout: '', stderr: '', json: null, notFound: true }, null);
    const r = await this.runHex(['status', '--json'], 8000);
    return this.parseStatus(r, bin);
  }

  async ensureReady(onProgress?: (label: string) => void): Promise<{ ok: true; status: HexStatus } | { ok: false; error: string }> {
    const initial = await this.status();
    if (!initial.installed) return { ok: false, error: initial.error ?? 'Hex is not installed.' };
    if (initial.ready) return { ok: true, status: initial };

    onProgress?.(initial.running ? (initial.preparing ? 'Hex is preparing its model...' : 'Hex loading...') : 'Starting Hex...');
    if (!initial.running) {
      const started = await this.runHex(['start', '--json'], 25_000);
      if (started.notFound) return { ok: false, error: 'Hex CLI was not found.' };
      if (started.code !== 0 && started.code !== 1) {
        const msg = String(started.json?.message ?? started.stderr ?? '').trim();
        if (msg) return { ok: false, error: msg };
      }
    }

    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(500);
      const st = await this.status();
      if (st.ready) return { ok: true, status: st };
      if (st.error) return { ok: false, error: st.error };
      if (st.preparing) onProgress?.(`Hex loading (${st.modelName ?? 'model'})...`);
      else if (st.running && !st.permissionsReady) onProgress?.('Hex needs microphone/accessibility permission.');
      else onProgress?.('Hex loading...');
    }
    return { ok: false, error: 'Hex took too long to become ready.' };
  }

  private async latestHistoryId(): Promise<number> {
    const r = await this.runHex(['history', '--json', '--limit', '1'], 8000);
    if (r.code !== 0 || !r.json) return 0;
    const entries = Array.isArray(r.json.entries) ? (r.json.entries as HistoryEntry[]) : [];
    const id = entries[0]?.id;
    return typeof id === 'number' && Number.isFinite(id) ? id : 0;
  }

  private async fetchTranscriptFromHistory(afterId: number, startedAt: number): Promise<string> {
    for (let attempt = 0; attempt < HISTORY_RETRIES; attempt++) {
      const r = await this.runHex(['history', '--json', '--limit', '5'], 8000);
      if (r.code === 0 && r.json) {
        const entries = Array.isArray(r.json.entries) ? (r.json.entries as HistoryEntry[]) : [];
        for (const entry of entries) {
          const id = typeof entry.id === 'number' ? entry.id : 0;
          const ts = typeof entry.timestamp_ms === 'number' ? entry.timestamp_ms : 0;
          const text = typeof entry.final_text === 'string' ? entry.final_text.trim() : '';
          if ((afterId > 0 && id > afterId) || (afterId === 0 && ts >= startedAt - 2000)) {
            if (text) return text;
          }
        }
      }
      if (attempt < HISTORY_RETRIES - 1) await sleep(HISTORY_RETRY_MS);
    }
    return '';
  }

  private clearPoll(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private startPoll(owner: HexOwner, seq: number): void {
    this.clearPoll();
    this.pollTimer = setInterval(() => {
      if (this.polling || this.stopping || this.sessionSeq !== seq || this.activeOwner !== owner) return;
      this.polling = true;
      void (async () => {
        try {
          const st = await this.status();
          if (this.stopping || this.sessionSeq !== seq || this.activeOwner !== owner) return;
          if (!st.installed || !st.running) {
            this.clearPoll();
            this.activeOwner = null;
            this.emit({ type: 'hex_state', owner, state: 'error', message: st.error ?? 'Hex stopped unexpectedly.' });
            return;
          }
          if (st.recording) {
            this.sawRecording = true;
            return;
          }
          if (this.sawRecording) {
            if (st.pendingJobs > 0) {
              this.emit({ type: 'hex_state', owner, state: 'transcribing' });
              return;
            }
            this.clearPoll();
            const afterId = this.lastHistoryId;
            const startedAt = this.sessionStartedAt;
            this.activeOwner = null;
            this.emit({ type: 'hex_state', owner, state: 'transcribing' });
            const text = await this.fetchTranscriptFromHistory(afterId, startedAt);
            if (this.sessionSeq !== seq) return;
            this.emit({ type: 'hex_transcript', owner, text });
            this.emit({ type: 'hex_state', owner, state: 'idle' });
          }
        } finally {
          this.polling = false;
        }
      })();
    }, POLL_MS);
  }

  async start(owner: HexOwner): Promise<{ ok: boolean; error?: string }> {
    if (this.startingPromise) {
      await this.startingPromise.catch(() => {});
    }
    const run = async (): Promise<{ ok: boolean; error?: string }> => {
      if (this.activeOwner && this.activeOwner !== owner) {
        await this.cancel(this.activeOwner);
      }
      this.clearPoll();
      const seq = ++this.sessionSeq;
      this.activeOwner = owner;
      this.stopping = false;
      this.sawRecording = false;
      this.emit({ type: 'hex_state', owner, state: 'loading', message: 'Hex loading...' });

      const ready = await this.ensureReady((label) => {
        if (this.sessionSeq === seq && this.activeOwner === owner) {
          this.emit({ type: 'hex_state', owner, state: 'loading', message: label });
        }
      });
      if (this.sessionSeq !== seq || this.activeOwner !== owner) {
        return { ok: false, error: 'Cancelled.' };
      }
      if (!ready.ok) {
        this.activeOwner = null;
        this.emit({ type: 'hex_state', owner, state: 'error', message: ready.error });
        return { ok: false, error: ready.error };
      }

      this.lastHistoryId = await this.latestHistoryId();
      this.sessionStartedAt = Date.now();
      const started = await this.runHex(['dictation', 'start', '--json'], 15_000);
      if (this.sessionSeq !== seq || this.activeOwner !== owner) {
        return { ok: false, error: 'Cancelled.' };
      }
      if (started.code !== 0) {
        const msg = String(started.json?.message ?? started.stderr ?? 'Could not start Hex dictation.').trim();
        this.activeOwner = null;
        this.emit({ type: 'hex_state', owner, state: 'error', message: msg });
        return { ok: false, error: msg };
      }

      this.sawRecording = true;
      this.emit({ type: 'hex_state', owner, state: 'recording' });
      this.startPoll(owner, seq);
      return { ok: true };
    };
    this.startingPromise = run();
    try {
      return await this.startingPromise;
    } finally {
      this.startingPromise = null;
    }
  }

  async stop(owner?: HexOwner): Promise<{ ok: boolean; text?: string; error?: string }> {
    if (owner && this.activeOwner && this.activeOwner !== owner) {
      return { ok: false, error: 'Hex is busy with another voice input.' };
    }
    const target = owner ?? this.activeOwner;
    const seq = this.sessionSeq;
    const afterId = this.lastHistoryId;
    const startedAt = this.sessionStartedAt;
    this.stopping = true;
    this.clearPoll();
    this.activeOwner = null;
    if (target) this.emit({ type: 'hex_state', owner: target, state: 'transcribing' });

    const r = await this.runHex(['dictation', 'stop', '--print', '--json'], 30_000);
    this.stopping = false;
    if (this.sessionSeq !== seq) return { ok: false, error: 'Cancelled.' };

    let text = '';
    let error: string | undefined;
    if (r.code === 0 && r.json?.status === 'transcript') {
      text = String(r.json.text ?? '').trim();
    } else if (r.code === 4) {
      text = '';
    } else if (r.code === 1 && r.json?.code === 'not-recording') {
      text = await this.fetchTranscriptFromHistory(afterId, startedAt);
    } else {
      error = String(r.json?.message ?? r.stderr ?? 'Could not stop Hex dictation.').trim() || 'Could not stop Hex dictation.';
    }

    if (target) this.emit({ type: 'hex_state', owner: target, state: error ? 'error' : 'idle', ...(error ? { message: error } : {}) });
    if (error) return { ok: false, error };
    return { ok: true, text };
  }

  async cancel(owner?: HexOwner): Promise<boolean> {
    if (owner && this.activeOwner && this.activeOwner !== owner) return false;
    const target = owner ?? this.activeOwner;
    this.sessionSeq++;
    this.stopping = false;
    this.clearPoll();
    this.activeOwner = null;
    await this.runHex(['dictation', 'cancel', '--json'], 10_000);
    if (target) this.emit({ type: 'hex_state', owner: target, state: 'idle' });
    return true;
  }

  async transcribePcm(pcmBase64: string, sampleRate = 16000): Promise<string> {
    const pcm = Buffer.from(pcmBase64, 'base64');
    if (pcm.length < 3200) return '';
    const wav = Buffer.alloc(44 + pcm.length);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + pcm.length, 4);
    wav.write('WAVE', 8);
    wav.write('fmt ', 12);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(sampleRate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(pcm.length, 40);
    pcm.copy(wav, 44);
    const tmp = path.join(os.tmpdir(), `lmx-hex-${crypto.randomBytes(6).toString('hex')}.wav`);
    try {
      await fs.writeFile(tmp, wav);
      const r = await this.runHex(['transcribe', tmp, '--json'], 60_000);
      if (r.code === 4) return '';
      if (r.code !== 0) return '';
      if (r.json && typeof r.json.text === 'string') return r.json.text.trim();
      return r.json ? '' : r.stdout.trim();
    } catch {
      return '';
    } finally {
      await fs.unlink(tmp).catch(() => {});
    }
  }

  dispose(): void {
    this.sessionSeq++;
    this.clearPoll();
    this.activeOwner = null;
  }
}
