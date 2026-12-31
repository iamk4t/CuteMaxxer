import { chunks } from './sse';

interface ServiceEndpoint {
  url: string;
  auth?: { type: 'basic'; username: string; password: string };
}

// Bundled separately so the packaged CommonJS main process can use the official ESM client.
const { Service } = require('./opencode-service.cjs') as {
  Service: {
    discover(): Promise<ServiceEndpoint | undefined>;
    headers(endpoint: ServiceEndpoint): Record<string, string>;
  };
};

export class OpenCodeError extends Error {}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function discoverOpenCode(): Promise<OpenCodeApi> {
  const endpoint = await Service.discover().catch(() => undefined);
  if (!endpoint) throw new OpenCodeError('Start or update OpenCode V2. Make sure its local service is running, then try again.');
  const url = new URL(endpoint.url);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || url.username || url.password) {
    throw new OpenCodeError('OpenCode must be running as a local service on this computer.');
  }
  return new OpenCodeApi(endpoint);
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  body?: string;
  stream?: boolean;
  ticket?: boolean;
}

export class OpenCodeApi {
  constructor(private readonly endpoint: ServiceEndpoint) {}

  url(path: string): URL {
    return new URL(path, this.endpoint.url);
  }

  async request(path: string, signal: AbortSignal, options: RequestOptions = {}): Promise<Response> {
    const { method = 'GET', body, stream, ticket } = options;
    const response = await fetch(this.url(path), {
      method, body, signal, redirect: 'error',
      headers: {
        ...Service.headers(this.endpoint), Accept: stream ? 'text/event-stream' : 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...(ticket && { 'x-opencode-ticket': '1' }),
      },
    });
    if (response.ok) return response;
    await response.body?.cancel();
    if (response.status === 404 || response.status === 405) throw new OpenCodeError('Update OpenCode V2 to a version with the required model and session APIs.');
    if (response.status === 401 || response.status === 403) throw new OpenCodeError('OpenCode could not authorize the request. Check the service and provider sign-in.');
    if (response.status === 429 || response.status === 502) throw new OpenCodeError('OpenCode could not get a reply from this provider. Check its usage limits or try another model.');
    throw new OpenCodeError(`OpenCode returned HTTP ${response.status}.`);
  }

  async json(path: string, signal: AbortSignal, options?: RequestOptions): Promise<unknown> {
    const response = await this.request(path, signal, options);
    if (!response.body) return null;
    let text = '';
    for await (const chunk of chunks(response.body)) {
      text += chunk;
      if (text.length > 2_000_000) throw new OpenCodeError('The OpenCode response is too large.');
    }
    return text ? JSON.parse(text) : null;
  }
}
