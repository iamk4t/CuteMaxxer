import { randomBytes } from 'node:crypto';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isRecord, OpenCodeError, type OpenCodeApi } from './openCodeApi';
import { connectOpenCodeTools, type OpenCodeTool } from './openCodeTools';
import { sseEvents } from './sse';

const MAX_REPLY = 2_000_000;
type ToolHandler = (name: string, args: string, signal: AbortSignal) => Promise<string>;

export interface OpenCodeTurn {
  history: Record<string, unknown>[];
  tools: OpenCodeTool[];
  invoke: ToolHandler;
  token: (text: string, think?: boolean, thinkDone?: boolean) => void;
}

function promptBody(history: OpenCodeTurn['history']): string {
  const files: Array<{ uri: string; name: string; source: { type: 'inline' } }> = [];
  let attachmentSize = 0;
  const transcript = history.map(({ role, content }) => ({
    role,
    content: Array.isArray(content) ? content.map((part) => {
      if (part.type === 'text') return part.text;
      const uri: string = part.image_url.url;
      attachmentSize += uri.length;
      if (files.length >= 32 || attachmentSize > 24_000_000) {
        throw new OpenCodeError('The image attachments are too large for one OpenCode turn.');
      }
      const name = `image-${files.length + 1}.${uri.startsWith('data:image/jpeg') ? 'jpg' : uri.startsWith('data:image/png') ? 'png' : 'webp'}`;
      files.push({ uri, name, source: { type: 'inline' } });
      return `[Attached image: ${name}]`;
    }).join('\n') : content,
  }));
  const text = 'Continue the conversation below. Follow the system instructions and answer the latest user request. '
    + 'Use only the tools CuteMaxxer makes available. Image markers refer to the attached files with matching names.\n\n'
    + JSON.stringify(transcript);
  if (text.length > 1_000_000) throw new OpenCodeError('This conversation is too large for OpenCode. Start a new chat or shorten the input.');
  const body = JSON.stringify({ text, files, resume: true });
  if (body.length > 24_000_000) throw new OpenCodeError('The image attachments are too large for one OpenCode turn.');
  return body;
}

export async function streamOpenCodeSession(
  api: OpenCodeApi, model: { id: string; providerID: string }, turn: OpenCodeTurn, signal: AbortSignal,
): Promise<void> {
  const body = promptBody(turn.history);
  const directory = await mkdtemp(join(tmpdir(), 'cutemaxxer-opencode-'));
  const controller = new AbortController();
  const running = AbortSignal.any([signal, controller.signal]);
  const name = `cutemaxxer_${randomBytes(8).toString('hex')}`;
  const permissions = [
    { action: '*', resource: '*', effect: 'deny' },
    ...turn.tools.map((tool) => ({ action: `${name}_${tool.name}`, resource: '*', effect: 'allow' })),
  ];
  let sessionPath: string | undefined;
  let closeTools: (() => void) | undefined;
  let stream: AsyncGenerator<string> | undefined;
  let completed = false;
  try {
    running.throwIfAborted();
    const reply = await api.json('/api/session', AbortSignal.timeout(10_000), {
      method: 'POST', body: JSON.stringify({ title: 'CuteMaxxer turn', model, location: { directory }, permissions }),
    });
    if (!isRecord(reply) || !isRecord(reply.data) || typeof reply.data.id !== 'string' || !/^ses_[A-Za-z0-9_-]+$/.test(reply.data.id)) {
      throw new OpenCodeError('OpenCode could not create a CuteMaxxer session.');
    }
    const id = reply.data.id;
    sessionPath = `/api/session/${id}`;
    const confirmed: unknown = reply.data.permissions;
    if (!Array.isArray(confirmed) || confirmed.length !== permissions.length || permissions.some((rule, index) => {
      const actual: unknown = confirmed[index];
      return !isRecord(actual) || actual.action !== rule.action || actual.resource !== rule.resource || actual.effect !== rule.effect;
    })) {
      throw new OpenCodeError('OpenCode did not confirm CuteMaxxer’s tool permissions.');
    }
    running.throwIfAborted();
    if (turn.tools.length) {
      closeTools = await connectOpenCodeTools(api, directory, name, id, turn.tools, turn.invoke, running, () => controller.abort());
    }
    const handshake = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await api.request('/api/event', running, { stream: true });
      if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
        await response.body?.cancel();
        throw new OpenCodeError('OpenCode did not open a streaming connection.');
      }
      stream = sseEvents(response.body, MAX_REPLY);
      const first = await stream.next();
      if (first.done || JSON.parse(first.value).type !== 'server.connected') throw new OpenCodeError('OpenCode did not confirm its event stream.');
    } finally {
      clearTimeout(handshake);
    }
    await api.json(`${sessionPath}/prompt`, running, { method: 'POST', body });
    let total = 0;
    const streamed = new Map<string, number>();
    for (let frame = await stream.next(); !frame.done; frame = await stream.next()) {
      const event: unknown = JSON.parse(frame.value);
      if (!isRecord(event) || !isRecord(event.data) || event.data.sessionID !== id) continue;
      const { type, data } = event;
      if (type === 'session.execution.failed') {
        throw new OpenCodeError('OpenCode could not get a reply from this provider. Check its usage limits or try another model.');
      }
      if (type === 'session.execution.interrupted') throw new OpenCodeError('The OpenCode session was interrupted.');
      if (type === 'session.execution.succeeded') {
        completed = true;
        return;
      }
      const think = type === 'session.reasoning.delta' || type === 'session.reasoning.ended';
      const delta = type === 'session.text.delta' || type === 'session.reasoning.delta';
      const ended = type === 'session.text.ended' || type === 'session.reasoning.ended';
      if ((!delta && !ended) || typeof data.assistantMessageID !== 'string' || typeof data.ordinal !== 'number') continue;
      const key = `${data.assistantMessageID}:${data.ordinal}:${think}`;
      const seen = streamed.get(key) ?? 0;
      const text = delta && typeof data.delta === 'string' ? data.delta
        : ended && typeof data.text === 'string' ? data.text.slice(seen) : '';
      total += text.length;
      if (total > MAX_REPLY || streamed.size > 2000) throw new OpenCodeError('The OpenCode reply is too large.');
      if (delta) streamed.set(key, seen + text.length);
      else streamed.delete(key);
      if (text || (think && ended)) turn.token(text, think, think && ended);
    }
    throw new OpenCodeError('OpenCode disconnected before the reply finished.');
  } finally {
    closeTools?.();
    controller.abort();
    await stream?.return(undefined).catch(() => undefined);
    if (sessionPath) {
      if (!completed) await api.json(`${sessionPath}/interrupt`, AbortSignal.timeout(2500), { method: 'POST' }).catch(() => undefined);
      await api.json(sessionPath, AbortSignal.timeout(2500), { method: 'DELETE' }).catch(() => undefined);
    }
    await rmdir(directory).catch(() => undefined);
  }
}
