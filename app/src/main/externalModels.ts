import { externalTool, externalToolSpecs, type ExternalToolCall, type ExternalToolResult } from './externalTools';
import { isOpenCodeModel, type OpenCodeModels } from './openCodeModels';
import { OpenCodeError } from './openCodeApi';
import { chunks, sseEvents } from './sse';

export interface Endpoint {
  id: string;
  name: string;
  baseUrl: string;
  model?: string;
  apiKeyEnv?: string;
  context: number;
  tools: boolean;
  vision: boolean;
  pc: boolean;
  video: boolean;
}

export interface ModelStatus {
  id: string;
  name: string;
  context: number;
  online: boolean;
  local: boolean;
  tools: boolean;
  vision: boolean;
  pc: boolean;
  video: boolean;
  source?: 'opencode';
  provider?: string;
}

export type ExternalProbeResult =
  | { ok: true; baseUrl: string; models: string[]; local: boolean }
  | { ok: false; error: string };

export interface LocalScanHit {
  label: string;
  baseUrl: string;
  models: string[];
}

const LOCAL_SCAN_TARGETS: Array<{ label: string; baseUrl: string }> = [
  { label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
  { label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
  { label: 'llama.cpp', baseUrl: 'http://127.0.0.1:8080/v1' },
  { label: 'vLLM', baseUrl: 'http://127.0.0.1:8000/v1' },
];

type Event = { type: string; id: string; [key: string]: unknown };
const MAX_BODY = 2_000_000;
const MAX_TOOL_ROUNDS = 12;
const loopback = (hostname: string) => hostname === '127.0.0.1' || hostname === '[::1]' || hostname === 'localhost';
type Fields = Record<string, unknown>;
type ExecuteTool = (call: ExternalToolCall, signal: AbortSignal) => Promise<ExternalToolResult>;
type EmitTurn = (type: string, fields?: Fields) => void;
interface WireCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

function addModeInstructions(history: Fields[], config: Fields | null): void {
  if (config?.pc) history.unshift({
    role: 'system',
    content: 'You are PC Maxxer. Use only the supplied tools: pc_look, pc_find, pc_open, pc_click, pc_double_click, pc_right_click, pc_type, pc_type_enter, pc_key, pc_scroll, pc_drag, pc_move, pc_focus, pc_close, and pc_wait. Ask for the active window with pc_look first, unless the user asked to open an app or website. Never enter passwords or payment information. Review the window after each action and report only what succeeded.',
  });
  if (config?.video) history.unshift({
    role: 'system',
    content: 'Create a silent canvas animation using render_animation. Pass the full plain JavaScript source in content. Define const video = { width: 1080, height: 1920, fps: 24, duration: 5, background: "#141413" }; and function draw(ctx, t, W, H) { /* paint every frame based on t in seconds */ }. Follow the requested size and duration instead of the example values. Use standard Canvas 2D calls, no imports, network, audio, timers or state between frames. Call the tool to render the video before reporting completion. The user must approve the render.',
  });
}

export function parseEndpoints(value: unknown): Endpoint[] {
  if (!Array.isArray(value) || value.length > 32) throw new Error('Expected up to 32 external model entries.');
  const seen = new Set<string>();
  return value.map((entry: unknown, index) => {
    const invalid = () => new Error(`Invalid external model entry ${index + 1}.`);
    if (!entry || typeof entry !== 'object') throw invalid();
    const { id, name, baseUrl, model, apiKeyEnv, context = 32768, tools = false, vision = false, pc = false, video = false } = entry as Partial<Endpoint>;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id) || seen.has(id)
      || typeof name !== 'string' || !name.trim() || name.length > 100
      || typeof baseUrl !== 'string' || baseUrl.length > 512
      || (model !== undefined && (typeof model !== 'string' || !model.trim() || model.length > 256))
      || (apiKeyEnv !== undefined && (typeof apiKeyEnv !== 'string' || !/^[A-Z_][A-Z0-9_]{0,63}$/.test(apiKeyEnv)))
      || !Number.isInteger(context) || context < 2048 || context > 2_000_000
      || typeof tools !== 'boolean' || typeof vision !== 'boolean' || typeof pc !== 'boolean' || typeof video !== 'boolean'
      || (video && !tools)) throw invalid();
    let url: URL;
    try { url = new URL(baseUrl); } catch { throw invalid(); }
    if ((url.protocol !== 'https:' && !(loopback(url.hostname) && url.protocol === 'http:'))
      || url.username || url.password || url.search || url.hash || (pc && (!tools || !loopback(url.hostname)))) throw invalid();
    seen.add(id);
    return { id: `external:${id}`, name: name.trim(), baseUrl: url.href.replace(/\/+$/, ''), model, apiKeyEnv, context, tools, vision, pc, video };
  });
}

function headers(endpoint: Endpoint): Record<string, string> {
  const key = endpoint.apiKeyEnv && process.env[endpoint.apiKeyEnv];
  if (endpoint.apiKeyEnv && !key) throw new Error('The configured API key environment variable is missing.');
  return key ? { Authorization: `Bearer ${key}` } : {};
}

async function fetchModelIds(baseUrl: string, hdrs: Record<string, string>, signal: AbortSignal): Promise<string[]> {
  const response = await fetch(`${baseUrl}/models`, { headers: hdrs, redirect: 'error', signal });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    const err = new Error(`Model listing failed (HTTP ${response.status}).`) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }
  let text = '';
  for await (const chunk of chunks(response.body)) {
    text += chunk;
    if (text.length > MAX_BODY) throw new Error('External model listing is too large.');
  }
  const data = (JSON.parse(text) as { data?: { id?: unknown }[] }).data;
  if (!Array.isArray(data)) throw new Error('Invalid external model listing.');
  return data.map((item) => item?.id).filter((id): id is string => typeof id === 'string' && id.length > 0);
}

async function modelId(endpoint: Endpoint, signal: AbortSignal): Promise<string> {
  const ids = await fetchModelIds(endpoint.baseUrl, headers(endpoint), signal);
  const id = endpoint.model ? ids.find((item) => item === endpoint.model) : ids[0];
  if (!id) throw new Error('The configured model was not found on the server.');
  return id;
}

export async function probeExternalEndpoint(rawUrl: string, apiKeyEnv?: string, timeoutMs = 3000): Promise<ExternalProbeResult> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 512) {
    return { ok: false, error: 'Enter a valid server URL.' };
  }
  const envName = typeof apiKeyEnv === 'string' && apiKeyEnv.trim() ? apiKeyEnv.trim() : undefined;
  if (envName && !/^[A-Z_][A-Z0-9_]{0,63}$/.test(envName)) {
    return { ok: false, error: 'API key env var must use uppercase letters, numbers, and underscores.' };
  }
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'Enter a full URL such as http://127.0.0.1:11434/v1.' };
  }
  const local = loopback(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    return { ok: false, error: 'Use http:// for localhost/127.0.0.1/[::1] or https:// for remote servers.' };
  }
  if (url.username || url.password || url.search || url.hash) {
    return { ok: false, error: 'URL must not include credentials, query strings, or fragments.' };
  }
  const base = url.href.replace(/\/+$/, '');
  const key = envName ? process.env[envName] : undefined;
  if (envName && !key) {
    return { ok: false, error: `Environment variable ${envName} is not set.` };
  }
  const hdrs: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
  try {
    const models = await fetchModelIds(base, hdrs, AbortSignal.timeout(timeoutMs));
    return { ok: true, baseUrl: base, models, local };
  } catch (err) {
    const status = (err as { status?: number } | null)?.status;
    if (status === 404 && !/\/v1$/i.test(base)) {
      const withV1 = `${base}/v1`;
      try {
        const models = await fetchModelIds(withV1, hdrs, AbortSignal.timeout(timeoutMs));
        return { ok: true, baseUrl: withV1, models, local };
      } catch {
        // Fall through to report original error.
      }
    }
    const msg = err instanceof Error ? err.message : 'Could not reach the server.';
    return { ok: false, error: /fetch failed|ECONNREFUSED|ENOTFOUND/i.test(msg) ? 'Could not reach the server. Make sure it is running.' : msg };
  }
}

export async function scanLocalEndpoints(timeoutMs = 900): Promise<LocalScanHit[]> {
  const results = await Promise.all(LOCAL_SCAN_TARGETS.map(async (target) => {
    const res = await probeExternalEndpoint(target.baseUrl, undefined, timeoutMs);
    return res.ok ? { label: target.label, baseUrl: res.baseUrl, models: res.models } : null;
  }));
  return results.filter((hit): hit is LocalScanHit => hit !== null);
}

function wireMessages(messages: unknown, vision: boolean): Fields[] | null {
  if (!Array.isArray(messages) || messages.length > 2000) return null;
  const out: Fields[] = [];
  for (const msg of messages) {
    if (!msg || typeof msg.content !== 'string') return null;
    // Older turns may have used different tools or providers. Keep their visible text,
    // without replaying previous local tool results or fabricating API tool-call IDs.
    if (msg.role === 'tool') continue;
    if (!['system', 'assistant', 'user'].includes(msg.role)) return null;
    if (msg.role === 'assistant' && !msg.content) continue;
    if (!msg.images) {
      out.push({ role: msg.role, content: msg.content });
      continue;
    }
    if (!vision || msg.role !== 'user' || !Array.isArray(msg.images) || msg.images.length > 8) return null;
    if (!msg.images.every((url: unknown) => typeof url === 'string' && url.length <= 8_000_000
      && /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url))) return null;
    out.push({ role: 'user', content: [
      { type: 'text', text: msg.content },
      ...msg.images.map((url: string) => ({ type: 'image_url', image_url: { url } })),
    ] });
  }
  return out.length ? out : null;
}

function appendCalls(calls: Map<number, WireCall>, delta: unknown): void {
  if (!Array.isArray(delta) || delta.length > 8) throw new Error('Invalid tool call.');
  for (const part of delta) {
    const index = part?.index;
    if (!Number.isInteger(index) || index < 0 || index >= 8) throw new Error('Invalid tool call index.');
    const call = calls.get(index) ?? { id: '', type: 'function', function: { name: '', arguments: '' } };
    if (typeof part.id === 'string') call.id += part.id;
    if (typeof part.function?.name === 'string') call.function.name += part.function.name;
    if (typeof part.function?.arguments === 'string') call.function.arguments += part.function.arguments;
    if (call.id.length > 128 || call.function.name.length > 64 || call.function.arguments.length > 300_000) throw new Error('Tool call exceeds the size limit.');
    calls.set(index, call);
  }
}

async function streamTurn(body: ReadableStream<Uint8Array>, send: EmitTurn) {
  const calls = new Map<number, WireCall>();
  let text = '';
  let reason = '';
  let done = false;
  for await (const data of sseEvents(body, MAX_BODY)) {
    if (data === '[DONE]') {
      done = true;
      break;
    }
    const event = JSON.parse(data);
    if (event.error) throw new Error('Invalid reply.');
    const { delta, finish_reason } = event.choices?.[0] ?? {};
    if (delta?.tool_calls) appendCalls(calls, delta.tool_calls);
    if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content) send('tokens', { text: delta.reasoning_content, think: true, count: 0 });
    if (typeof delta?.content === 'string' && delta.content) {
      text += delta.content;
      if (text.length > MAX_BODY) throw new Error('Generated text exceeds the size limit.');
      send('tokens', { text: delta.content, count: 0 });
    }
    if (typeof finish_reason === 'string' && finish_reason) reason = finish_reason;
  }
  if (!done && !reason) throw new Error('Incomplete reply.');
  const ordered = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
  if (ordered.some((call) => !/^[\w.-]+$/.test(call.id)) || new Set(ordered.map((call) => call.id)).size !== ordered.length
    || (ordered.length && reason !== 'tool_calls') || (!ordered.length && reason === 'tool_calls')) throw new Error('Incomplete tool call.');
  return { text, calls: ordered, clipped: reason === 'length' };
}

export class ExternalModels {
  private readonly active = new Map<string, AbortController>();
  private readonly pending = new Map<string, { call: string; finish: (allow: boolean) => void }>();
  private checking?: Promise<ModelStatus[]>;

  constructor(private endpoints: Endpoint[], private readonly emit: (event: Event) => void, private readonly executeTool?: ExecuteTool,
    private readonly openCode?: OpenCodeModels) {}

  reload(endpoints: Endpoint[]): void {
    this.endpoints = endpoints;
    this.checking = undefined;
  }

  async status(): Promise<ModelStatus[]> {
    const snapshot = this.endpoints;
    this.checking ??= Promise.all(snapshot.map(async (endpoint) => ({
      id: endpoint.id, name: endpoint.name, context: endpoint.context, local: loopback(new URL(endpoint.baseUrl).hostname),
      tools: endpoint.tools, vision: endpoint.vision, pc: endpoint.pc, video: endpoint.video,
      online: await modelId(endpoint, AbortSignal.timeout(2500)).then(() => true, () => false),
    }))).finally(() => { this.checking = undefined; });
    const [external, openCode] = await Promise.all([this.checking, this.openCode?.status()]);
    return openCode ? [...external, ...openCode] : external;
  }

  cancel(id: string): boolean {
    const current = this.active.get(id);
    current?.abort();
    return !!current;
  }

  decide(id: string, call: string, allow: boolean): boolean {
    const entry = this.pending.get(id);
    if (!entry || entry.call !== call) return false;
    entry.finish(allow);
    return true;
  }

  owns(id: string): boolean {
    return this.active.has(id);
  }

  private async invoke(id: string, call: string, proposal: WireCall['function'], agent: Fields, send: EmitTurn, signal: AbortSignal): Promise<string> {
    const workspace = typeof agent.workspace === 'string' ? agent.workspace : undefined;
    const browser = typeof agent.browser === 'string' && /^[\w-]{1,40}$/.test(agent.browser) ? agent.browser : undefined;
    const tool = externalTool(proposal.name, proposal.arguments, workspace, agent.pc === true, agent.video === true);
    if (!tool || !this.executeTool) return 'That tool or its arguments are not available. Do not retry the same request.';
    const bypass = agent.bypass === true;
    const allowed = bypass ? true : await new Promise<boolean>((resolve) => {
      const abort = () => finish(false);
      const finish = (allow: boolean) => {
        this.pending.delete(id);
        signal.removeEventListener('abort', abort);
        resolve(allow);
      };
      if (signal.aborted) return resolve(false);
      this.pending.set(id, { call, finish });
      signal.addEventListener('abort', abort, { once: true });
      send('tool_call', { call, ...tool, external: true });
      send('tool_ask', { call, preview: JSON.stringify({ ...(workspace && tool.kind !== 'web' && tool.kind !== 'pc' ? { workspace } : {}), ...tool.args }, null, 2) });
    });
    signal.throwIfAborted();
    if (bypass) send('tool_call', { call, ...tool, external: true });
    if (!allowed) {
      const text = 'The user denied this tool request. Do not repeat it.';
      send('tool_result', { call, ok: false, denied: true, title: 'Denied', model: text });
      return text;
    }
    send('tool_start', { call });
    const start = Date.now();
    const result = await this.executeTool({ id, call, name: tool.name, args: tool.args, workspace, browser }, signal)
      .catch(() => ({ ok: false, title: 'Tool failed', text: 'The tool could not complete its action. Check the workspace or use a different input.' }));
    signal.throwIfAborted();
    const text = result.text.slice(0, 48_000);
    send('tool_result', { call, ok: result.ok, title: result.title, detail: text, model: text, ms: Date.now() - start });
    return text;
  }

  async generate(msg: Record<string, unknown>): Promise<void> {
    const { id, model, messages, agent, max_tokens } = msg;
    if (typeof id !== 'string' || this.active.has(id)) return;
    const send = (type: string, fields: Record<string, unknown> = {}) => this.emit({ ...fields, type, id });
    if (isOpenCodeModel(model) && this.openCode) {
      const controller = new AbortController();
      this.active.set(id, controller);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
      try {
        const selected = await this.openCode.model(model);
        signal.throwIfAborted();
        const history = wireMessages(messages, selected.status.vision);
        const config = agent && typeof agent === 'object' && selected.status.tools && this.executeTool ? agent as Fields : null;
        if (!history || (agent && !config) || (config?.pc && config.video)) {
          throw new OpenCodeError('This OpenCode model cannot handle these messages or this mode.');
        }
        addModeInstructions(history, config);
        const tools = config ? externalToolSpecs(typeof config.workspace === 'string' ? config.workspace : undefined,
          config.pc === true, config.video === true).map(({ function: tool }) => ({
          name: tool.name, description: tool.description, inputSchema: tool.parameters,
        })) : [];
        let nextCall = 0;
        send('gen_start');
        await this.openCode.stream(selected.ref, {
          history, tools,
          invoke: (name, args, toolSignal) => {
            if (!config) return Promise.resolve('Tools are disabled.');
            send('turn_end', { calls: 1 });
            return this.invoke(id, `opencode-${++nextCall}`, { name, arguments: args }, config, send, toolSignal);
          },
          token: (text, think, thinkDone) => send('tokens', { text, count: 0, think, think_done: thinkDone }),
        }, signal);
        signal.throwIfAborted();
        send('done', { cancelled: false });
      } catch (error) {
        if (controller.signal.aborted) send('done', { cancelled: true });
        else send('error', { message: error instanceof OpenCodeError ? error.message : 'OpenCode could not complete its reply. Check the service and provider, then try again.' });
      } finally {
        this.active.delete(id);
      }
      return;
    }
    const endpoint = this.endpoints.find((item) => item.id === model);
    if (!endpoint) {
      send('error', { message: 'This external model is no longer configured.' });
      return;
    }
    const controller = new AbortController();
    this.active.set(id, controller);
    try {
      const history = wireMessages(messages, endpoint.vision);
      const config = agent && typeof agent === 'object' && endpoint.tools && this.executeTool ? agent as Fields : null;
      if (!history || (agent && !config) || (config?.pc && !endpoint.pc) || (config?.video && !endpoint.video) || (config?.pc && config.video)) {
        send('error', { message: 'This external model configuration cannot handle these messages or this mode.' });
        return;
      }
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
      const selected = await modelId(endpoint, AbortSignal.any([signal, AbortSignal.timeout(2500)])).catch(() => null);
      if (!selected) {
        signal.throwIfAborted();
        send('error', { message: `${endpoint.name} is offline or its model is unavailable. Check the server and external model configuration.` });
        return;
      }
      const tools = config ? externalToolSpecs(typeof config.workspace === 'string' ? config.workspace : undefined, config.pc === true, config.video === true) : undefined;
      addModeInstructions(history, config);
      for (let turn = 0; turn <= MAX_TOOL_ROUNDS; turn++) {
        const body = JSON.stringify({
          model: selected, stream: true, messages: history, ...(tools && { tools }),
          ...(typeof max_tokens === 'number' && Number.isSafeInteger(max_tokens) && max_tokens > 0 ? { max_tokens } : {}),
        });
        if (body.length > 24_000_000) throw new Error('External model request is too large.');
        const response = await fetch(`${endpoint.baseUrl}/chat/completions`, {
          method: 'POST', redirect: 'error', signal, body,
          headers: { ...headers(endpoint), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        });
        if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
          await response.body?.cancel();
          send('error', { message: `${endpoint.name} did not return a streaming reply (HTTP ${response.status}).` });
          return;
        }
        send('gen_start');
        const { text, calls, clipped } = await streamTurn(response.body, send);
        signal.throwIfAborted();
        if (!calls.length) {
          send('done', { cancelled: false, ...(clipped ? { context_full: true } : {}) });
          return;
        }
        if (!config || turn === MAX_TOOL_ROUNDS) break;
        send('turn_end', { calls: calls.length });
        history.push({ role: 'assistant', content: text || null, tool_calls: calls });
        for (const [index, call] of calls.entries()) {
          const result = await this.invoke(id, `external-${turn}-${index}`, call.function, config, send, signal);
          history.push({ role: 'tool', tool_call_id: call.id, content: result });
        }
      }
      send('error', { message: config ? 'The external model reached the tool round limit.' : 'The external model requested tools while tools were disabled.' });
    } catch {
      if (controller.signal.aborted) send('done', { cancelled: true });
      else send('error', { message: `${endpoint.name} could not complete its streaming reply.` });
    } finally {
      this.active.delete(id);
    }
  }
}
