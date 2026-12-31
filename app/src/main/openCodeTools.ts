import { isRecord, OpenCodeError, type OpenCodeApi } from './openCodeApi';

const CLIENT_MCP = '/api/experimental/client-mcp';
const MAX_TOOL_REQUEST = 300_000;
const MAX_TOOL_CALLS = 96;

export interface OpenCodeTool {
  name: string;
  description: string;
  inputSchema: unknown;
}

type Invoke = (name: string, args: string, signal: AbortSignal) => Promise<string>;

/** Hosts this turn's CuteMaxxer tools on OpenCode's client MCP connection. */
export async function connectOpenCodeTools(
  api: OpenCodeApi, directory: string, name: string, sessionID: string,
  tools: OpenCodeTool[], invoke: Invoke, signal: AbortSignal, onClose: () => void,
): Promise<() => void> {
  const query = new URLSearchParams({ name, 'location[directory]': directory });
  const setupSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const result = await api.json(`${CLIENT_MCP}/token?${query}`, setupSignal, { method: 'POST', ticket: true });
  if (!isRecord(result) || !isRecord(result.data) || typeof result.data.ticket !== 'string') {
    throw new OpenCodeError('OpenCode could not authorize CuteMaxxer’s tool connection.');
  }
  query.set('ticket', result.data.ticket);
  const url = api.url(`${CLIENT_MCP}?${query}`);
  url.protocol = 'ws:';
  const socket = new WebSocket(url);
  const byName = new Set(tools.map((tool) => tool.name));
  const pending = new Map<string | number, AbortController>();
  let queue = Promise.resolve();
  let calls = 0;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener('abort', dispose);
    for (const controller of pending.values()) controller.abort();
    socket.close();
  };
  signal.addEventListener('abort', dispose, { once: true });
  const send = (id: string | number, fields: Record<string, unknown>) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ jsonrpc: '2.0', id, ...fields }));
  };
  const error = (id: string | number, code: number, message: string) => send(id, { error: { code, message } });

  try {
    await new Promise<void>((ready, reject) => {
      const disconnected = () => {
        reject(new OpenCodeError('OpenCode’s tool connection closed. Update OpenCode V2 or reconnect, then try again.'));
        if (!disposed) onClose();
        dispose();
      };
      socket.addEventListener('error', disconnected, { once: true });
      socket.addEventListener('close', disconnected, { once: true });
      const stopSetup = () => reject(new OpenCodeError('OpenCode did not finish connecting to CuteMaxxer’s tools.'));
      setupSignal.addEventListener('abort', stopSetup, { once: true });
      if (setupSignal.aborted) stopSetup();

      socket.addEventListener('message', ({ data }) => {
        if (typeof data !== 'string' || data.length > MAX_TOOL_REQUEST) {
          disconnected();
          return;
        }
        let rpc: unknown;
        try { rpc = JSON.parse(data); } catch { disconnected(); return; }
        if (!isRecord(rpc) || rpc.jsonrpc !== '2.0') return;
        const params = isRecord(rpc.params) ? rpc.params : {};
        if (rpc.method === 'notifications/cancelled') {
          const requestID = params.requestId;
          if (typeof requestID === 'string' || typeof requestID === 'number') pending.get(requestID)?.abort();
          return;
        }
        const id = rpc.id;
        if (typeof id !== 'string' && typeof id !== 'number') return;
        if (rpc.method === 'initialize') {
          send(id, { result: { protocolVersion: '2025-11-25', serverInfo: { name: 'CuteMaxxer', version: '1' }, capabilities: { tools: {} } } });
        } else if (rpc.method === 'tools/list') {
          send(id, { result: { tools } });
          setupSignal.removeEventListener('abort', stopSetup);
          ready();
        } else if (rpc.method === 'ping') {
          send(id, { result: {} });
        } else if (rpc.method === 'tools/call') {
          const toolName = params.name;
          if (typeof toolName !== 'string' || !byName.has(toolName) || !isRecord(params._meta)
            || params._meta['ai.opencode/sessionID'] !== sessionID || pending.has(id)) {
            error(id, -32602, 'This tool is not available to the requesting session.');
            return;
          }
          if (calls >= MAX_TOOL_CALLS) {
            error(id, -32000, 'CuteMaxxer reached its tool call limit for this turn.');
            return;
          }
          calls++;
          const controller = new AbortController();
          pending.set(id, controller);
          const toolSignal = AbortSignal.any([signal, controller.signal]);
          const args = JSON.stringify(params.arguments ?? {});
          // CuteMaxxer displays one approval at a time for a generation.
          queue = queue.then(async () => {
            try {
              toolSignal.throwIfAborted();
              const text = await invoke(toolName, args, toolSignal);
              toolSignal.throwIfAborted();
              send(id, { result: { content: [{ type: 'text', text }] } });
            } catch {
              error(id, -32000, 'CuteMaxxer could not complete this tool call.');
            } finally {
              pending.delete(id);
            }
          });
        } else {
          error(id, -32601, 'Method not supported.');
        }
      });
    });
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
