import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ModelStatus } from './externalModels';

interface ServiceEndpoint {
  url: string;
  auth?: { type: 'basic'; username: string; password: string };
}

// Bundled separately so the packaged app can load the official ESM client from its CommonJS main process.
const { Service } = require('./opencode-service.cjs') as {
  Service: {
    discover(): Promise<ServiceEndpoint | undefined>;
    headers(endpoint: ServiceEndpoint): Record<string, string>;
  };
};

const PREFIX = 'external:oc.';
const MAX_REPLY_BYTES = 2_000_000;
const MAX_PROMPT_CHARS = 1_000_000;
type ModelRef = { id: string; providerID: string };
type ChatModel = { ref: ModelRef; status: ModelStatus & { provider: string } };

export class OpenCodeError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function request(endpoint: ServiceEndpoint, path: string, signal: AbortSignal, body?: string): Promise<unknown> {
  const response = await fetch(new URL(path, endpoint.url), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...Service.headers(endpoint), Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
    body, redirect: 'error', signal,
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (response.status === 404 || response.status === 405) throw new OpenCodeError('Update OpenCode V2 to a version with the model and text generation APIs.');
    if (response.status === 401 || response.status === 403) throw new OpenCodeError('OpenCode could not authorize the request. Check the local service and provider sign-in.');
    if (response.status === 429 || (body !== undefined && response.status === 502)) {
      throw new OpenCodeError('OpenCode could not get a reply from this provider. Check the provider’s usage limits or try another model.');
    }
    throw new OpenCodeError(`OpenCode returned HTTP ${response.status}.`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_REPLY_BYTES) throw new OpenCodeError('The OpenCode response is too large.');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function discover(): Promise<ServiceEndpoint> {
  const endpoint = await Service.discover().catch(() => undefined);
  if (!endpoint) throw new OpenCodeError('Start or update OpenCode V2. Make sure its local service is running, then try again.');
  const url = new URL(endpoint.url);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || url.username || url.password) {
    throw new OpenCodeError('OpenCode must be running as a local service on this computer.');
  }
  return endpoint;
}

async function listModels(endpoint: ServiceEndpoint): Promise<ChatModel[]> {
  const signal = AbortSignal.timeout(6000);
  const [models, providers] = await Promise.all([
    request(endpoint, '/api/model', signal),
    request(endpoint, '/api/provider', signal),
  ]);
  if (!isRecord(models) || !Array.isArray(models.data) || !isRecord(providers) || !Array.isArray(providers.data)) {
    throw new OpenCodeError('OpenCode returned an invalid model catalog.');
  }
  const providerNames = new Map<string, string>();
  for (const provider of providers.data) {
    if (isRecord(provider) && typeof provider.id === 'string' && typeof provider.name === 'string') {
      providerNames.set(provider.id, provider.name);
    }
  }
  const catalog = new Map<string, ChatModel>();
  for (const item of models.data) {
    if (!isRecord(item) || typeof item.id !== 'string' || !item.id || item.id.length > 256
      || typeof item.providerID !== 'string' || !item.providerID || item.providerID.length > 256
      || (item.type !== undefined && item.type !== 'chat')) continue;
    const ref = { id: item.id, providerID: item.providerID };
    const id = PREFIX + createHash('sha256').update(JSON.stringify(ref)).digest('hex').slice(0, 40);
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.slice(0, 100) : item.id;
    const provider = (providerNames.get(item.providerID) || item.providerID).slice(0, 100);
    const context = isRecord(item.limit) && typeof item.limit.context === 'number' && item.limit.context >= 2048
      ? Math.min(item.limit.context, 2_000_000) : 32768;
    catalog.set(id, {
      ref,
      status: { id, name, provider, source: 'opencode', context, online: true, local: false, tools: false, vision: false, pc: false, video: false },
    });
  }
  return [...catalog.values()].sort((a, b) => a.status.provider.localeCompare(b.status.provider) || a.status.name.localeCompare(b.status.name));
}

export class OpenCodeModels {
  private enabled: boolean;
  private online = false;
  private error: string | null = null;
  private models: ChatModel[] = [];
  private checkedAt = 0;
  private checking?: Promise<void>;
  private changing = false;

  constructor(private readonly file: string) {
    this.enabled = existsSync(file);
  }

  private async check(): Promise<void> {
    if (this.checking) return this.checking;
    const check = discover().then(listModels).then((models) => {
      if (this.checking !== check) return;
      this.models = models;
      this.online = true;
      this.error = null;
    }, (error: unknown) => {
      if (this.checking !== check) return;
      this.online = false;
      this.error = error instanceof OpenCodeError
        ? error.message : 'Could not load models from the local OpenCode service. Check that it is running and try again.';
    });
    this.checking = check;
    await check;
    if (this.checking === check) {
      this.checking = undefined;
      this.checkedAt = Date.now();
    }
  }

  state() {
    return { enabled: this.enabled, online: this.online, error: this.error };
  }

  async change(action: 'connect' | 'refresh' | 'disconnect'): Promise<void> {
    if (this.changing) return;
    this.changing = true;
    try {
      if (action === 'disconnect') {
        await unlink(this.file).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== 'ENOENT') throw err;
        });
        this.enabled = false;
        this.online = false;
        this.error = null;
        this.models = [];
        this.checking = undefined;
        this.checkedAt = 0;
        return;
      }
      await this.check();
      if (action === 'connect' && this.online && !this.enabled) {
        await mkdir(dirname(this.file), { recursive: true });
        await writeFile(this.file, 'enabled\n');
        this.enabled = true;
      }
    } finally {
      this.changing = false;
    }
  }

  async status(): Promise<ModelStatus[]> {
    if (!this.enabled) return [];
    if (Date.now() - this.checkedAt >= 30_000) await this.check();
    if (!this.enabled) return [];
    return this.models.map(({ status }) => ({ ...status, online: this.online }));
  }

  async generate(id: string, history: Record<string, unknown>[], signal: AbortSignal): Promise<string> {
    await this.status();
    signal.throwIfAborted();
    const model = this.enabled && this.online ? this.models.find(({ status }) => status.id === id) : undefined;
    if (!model) throw new OpenCodeError('This OpenCode model is unavailable. Reconnect or refresh models in Models → Local / API.');
    // The one-shot API accepts a single string; preserve role boundaries as data.
    const transcript = JSON.stringify(history);
    if (transcript.length > MAX_PROMPT_CHARS) throw new OpenCodeError('This chat is too large for OpenCode. Start a new chat or shorten the input.');
    const prompt = `Continue the chat below as the assistant. The JSON array contains the conversation in order; use the role fields to interpret it. Reply to the latest user request with only the assistant's reply.\n\n${transcript}`;
    const endpoint = await discover();
    if (!this.enabled) throw new OpenCodeError('OpenCode was disconnected.');
    const result = await request(endpoint, '/api/experimental/generate/text', signal, JSON.stringify({ model: model.ref, prompt }));
    if (!isRecord(result) || !isRecord(result.data) || typeof result.data.text !== 'string' || !result.data.text.trim()) {
      throw new OpenCodeError('OpenCode did not return a text reply.');
    }
    return result.data.text;
  }
}

export const isOpenCodeModel = (id: unknown): id is string => typeof id === 'string' && id.startsWith(PREFIX);
