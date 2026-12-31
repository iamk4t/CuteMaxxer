import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ModelStatus } from './externalModels';
import { discoverOpenCode, isRecord, OpenCodeError, type OpenCodeApi } from './openCodeApi';
import { streamOpenCodeSession, type OpenCodeTurn } from './openCodeSession';

const PREFIX = 'external:oc.';
type ModelRef = { id: string; providerID: string };
type ChatModel = { ref: ModelRef; status: ModelStatus & { provider: string } };

async function listModels(api: OpenCodeApi): Promise<ChatModel[]> {
  const signal = AbortSignal.timeout(6000);
  const [models, providers] = await Promise.all([
    api.json('/api/model', signal),
    api.json('/api/provider', signal),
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
    const capabilities = isRecord(item.capabilities) ? item.capabilities : {};
    const tools = capabilities.tools === true;
    const vision = Array.isArray(capabilities.input) && capabilities.input.includes('image');
    catalog.set(id, {
      ref,
      status: { id, name, provider, source: 'opencode', context, online: true, local: false, tools, vision, pc: tools, video: tools },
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
    const check = discoverOpenCode().then(listModels).then((models) => {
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

  async model(id: string): Promise<ChatModel> {
    await this.status();
    const model = this.enabled && this.online ? this.models.find(({ status }) => status.id === id) : undefined;
    if (!model) throw new OpenCodeError('This OpenCode model is unavailable. Reconnect or refresh models in Models → Local / API.');
    return model;
  }

  async stream(ref: ModelRef, turn: OpenCodeTurn, signal: AbortSignal): Promise<void> {
    const api = await discoverOpenCode();
    if (!this.enabled) throw new OpenCodeError('OpenCode was disconnected.');
    await streamOpenCodeSession(api, ref, turn, signal);
  }
}

export const isOpenCodeModel = (id: unknown): id is string => typeof id === 'string' && id.startsWith(PREFIX);
