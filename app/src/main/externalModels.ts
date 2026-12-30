interface Endpoint {
  id: string;
  name: string;
  baseUrl: string;
  model?: string;
  apiKeyEnv?: string;
  context: number;
}

interface ModelStatus {
  id: string;
  name: string;
  context: number;
  online: boolean;
  local: boolean;
}

type Event = { type: string; id: string; [key: string]: unknown };
const MAX_BODY = 2_000_000;
const loopback = (hostname: string) => hostname === '127.0.0.1' || hostname === '[::1]';

export function parseEndpoints(value: unknown): Endpoint[] {
  if (!Array.isArray(value) || value.length > 32) throw new Error('Expected up to 32 external model entries.');
  const seen = new Set<string>();
  return value.map((entry: unknown, index) => {
    const invalid = () => new Error(`Invalid external model entry ${index + 1}.`);
    if (!entry || typeof entry !== 'object') throw invalid();
    const { id, name, baseUrl, model, apiKeyEnv, context = 32768 } = entry as Partial<Endpoint>;
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id) || seen.has(id)
      || typeof name !== 'string' || !name.trim() || name.length > 100
      || typeof baseUrl !== 'string' || baseUrl.length > 512
      || (model !== undefined && (typeof model !== 'string' || !model.trim() || model.length > 256))
      || (apiKeyEnv !== undefined && (typeof apiKeyEnv !== 'string' || !/^[A-Z_][A-Z0-9_]{0,63}$/.test(apiKeyEnv)))
      || !Number.isInteger(context) || context < 2048 || context > 2_000_000) throw invalid();
    let url: URL;
    try { url = new URL(baseUrl); } catch { throw invalid(); }
    if ((url.protocol !== 'https:' && !(loopback(url.hostname) && url.protocol === 'http:'))
      || url.username || url.password || url.search || url.hash) throw invalid();
    seen.add(id);
    return { id: `external:${id}`, name: name.trim(), baseUrl: url.href.replace(/\/+$/, ''), model, apiKeyEnv, context };
  });
}

function headers(endpoint: Endpoint): Record<string, string> {
  const key = endpoint.apiKeyEnv && process.env[endpoint.apiKeyEnv];
  if (endpoint.apiKeyEnv && !key) throw new Error('The configured API key environment variable is missing.');
  return key ? { Authorization: `Bearer ${key}` } : {};
}

async function* chunks(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function modelId(endpoint: Endpoint, signal: AbortSignal): Promise<string> {
  const response = await fetch(`${endpoint.baseUrl}/models`, { headers: headers(endpoint), redirect: 'error', signal });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Model listing failed (HTTP ${response.status}).`);
  }
  let text = '';
  for await (const chunk of chunks(response.body)) {
    text += chunk;
    if (text.length > MAX_BODY) throw new Error('External model listing is too large.');
  }
  const data = (JSON.parse(text) as { data?: { id?: unknown }[] }).data;
  if (!Array.isArray(data)) throw new Error('Invalid external model listing.');
  const ids = data.map((item) => item?.id).filter((id): id is string => typeof id === 'string' && id.length > 0);
  const id = endpoint.model ? ids.find((id) => id === endpoint.model) : ids[0];
  if (!id) throw new Error('The configured model was not found on the server.');
  return id;
}

async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let pending = '';
  for await (const chunk of chunks(body)) {
    pending += chunk;
    let end: RegExpExecArray | null;
    while ((end = /\r?\n\r?\n/.exec(pending))) {
      if (end.index > MAX_BODY) throw new Error('External model stream event is too large.');
      const data = pending.slice(0, end.index).split(/\r?\n/).filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, '')).join('\n');
      pending = pending.slice(end.index + end[0].length);
      if (data) yield data;
    }
    if (pending.length > MAX_BODY) throw new Error('External model stream event is too large.');
  }
  if (pending.trim()) throw new Error('External model sent an incomplete stream event.');
}

export class ExternalModels {
  private readonly active = new Map<string, AbortController>();
  private checking?: Promise<ModelStatus[]>;

  constructor(private readonly endpoints: Endpoint[], private readonly emit: (event: Event) => void) {}

  status(): Promise<ModelStatus[]> {
    this.checking ??= Promise.all(this.endpoints.map(async (endpoint) => ({
      id: endpoint.id, name: endpoint.name, context: endpoint.context, local: loopback(new URL(endpoint.baseUrl).hostname),
      online: await modelId(endpoint, AbortSignal.timeout(2500)).then(() => true, () => false),
    }))).finally(() => { this.checking = undefined; });
    return this.checking;
  }

  cancel(id: string): boolean {
    const current = this.active.get(id);
    current?.abort();
    return !!current;
  }

  async generate(msg: Record<string, unknown>): Promise<void> {
    const { id, model, messages, agent, max_tokens } = msg;
    if (typeof id !== 'string' || this.active.has(id)) return;
    const send = (type: string, fields: Record<string, unknown> = {}) => this.emit({ ...fields, type, id });
    const endpoint = this.endpoints.find((item) => item.id === model);
    if (!endpoint) {
      send('error', { message: 'This external model is no longer configured.' });
      return;
    }
    const controller = new AbortController();
    this.active.set(id, controller);
    try {
      if (agent || !Array.isArray(messages) || !messages.length || messages.some((m) =>
        !m || !['system', 'assistant', 'user'].includes(m.role) || typeof m.content !== 'string' || m.images || m.tool_calls)) {
        send('error', { message: 'External models support text messages only. Start a new chat for conversations that use tools or images.' });
        return;
      }
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
      const selected = await modelId(endpoint, AbortSignal.any([signal, AbortSignal.timeout(2500)])).catch(() => null);
      if (!selected) {
        signal.throwIfAborted();
        send('error', { message: `${endpoint.name} is offline or its model is unavailable. Check the server and external model configuration.` });
        return;
      }
      const response = await fetch(`${endpoint.baseUrl}/chat/completions`, {
        method: 'POST', redirect: 'error', signal,
        headers: { ...headers(endpoint), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
          model: selected, stream: true,
          messages: messages.map(({ role, content }) => ({ role, content })),
          ...(typeof max_tokens === 'number' && Number.isSafeInteger(max_tokens) && max_tokens > 0 ? { max_tokens } : {}),
        }),
      });
      if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
        await response.body?.cancel();
        send('error', { message: `${endpoint.name} did not return a streaming reply (HTTP ${response.status}).` });
        return;
      }
      send('gen_start');
      let finished = false;
      let clipped = false;
      for await (const data of events(response.body)) {
        if (data === '[DONE]') {
          finished = true;
          break;
        }
        const event = JSON.parse(data);
        const choice = event.choices?.[0];
        if (event.error || choice?.delta?.tool_calls || choice?.finish_reason === 'tool_calls') throw new Error('Invalid reply.');
        if (typeof choice?.delta?.reasoning_content === 'string' && choice.delta.reasoning_content) send('tokens', { text: choice.delta.reasoning_content, think: true, count: 0 });
        if (typeof choice?.delta?.content === 'string' && choice.delta.content) send('tokens', { text: choice.delta.content, count: 0 });
        if (choice?.finish_reason) {
          finished = true;
          clipped = choice.finish_reason === 'length';
        }
      }
      if (!finished) throw new Error('Incomplete reply.');
      signal.throwIfAborted();
      send('done', { cancelled: false, ...(clipped ? { context_full: true } : {}) });
    } catch {
      if (controller.signal.aborted) send('done', { cancelled: true });
      else send('error', { message: `${endpoint.name} could not complete its streaming reply.` });
    } finally {
      this.active.delete(id);
    }
  }
}
