const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const { createServer } = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { ExternalModels, parseEndpoints, probeExternalEndpoint } = require('../dist/main/externalModels.js');
const { OpenCodeModels } = require('../dist/main/openCodeModels.js');
const { connectOpenCodeTools } = require('../dist/main/openCodeTools.js');
const { desktopArgs, externalTool, externalToolSpecs, workspaceTool } = require('../dist/main/externalTools.js');

test('streams authenticated OpenCode turns, honors capabilities, and scopes permissions', { timeout: 5000 }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cutemaxxer-opencode-'));
  const state = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = dir;
  t.after(async () => {
    if (state === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = state;
    await fs.rm(dir, { recursive: true, force: true });
  });
  const connected = path.join(dir, 'profile', 'opencode-models.enabled');
  const source = new OpenCodeModels(connected);
  assert.deepEqual(await source.status(), []);
  await source.change('connect');
  assert.equal(source.state().enabled, false);
  assert.match(source.state().error, /Start or update OpenCode/);

  const requests = [];
  const sessions = new Map();
  const stopped = [];
  const deleted = [];
  let eventStream;
  let confirmPermissions = true;
  let listAvailable = true;
  let markWaiting;
  const waiting = new Promise((resolve) => { markWaiting = resolve; });
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Basic ${Buffer.from('opencode:test-service-password').toString('base64')}`) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === '/api/info') return res.end(JSON.stringify({ version: '2.7.0', pid: process.pid }));
    if (req.url === '/api/provider') return res.end(JSON.stringify({ data: [{ id: 'test', name: 'Test Provider' }] }));
    if (req.url === '/api/model') {
      if (!listAvailable) return res.writeHead(404).end();
      return res.end(JSON.stringify({ data: [
        { id: 'chat', modelID: 'upstream-model-name', type: 'chat', providerID: 'test', name: 'Test Chat', limit: { context: 16384 } },
        { id: 'tools', type: 'chat', providerID: 'test', name: 'Test Tool Model', capabilities: { tools: true, input: ['text', 'image'] } },
        { id: 'image', type: 'image', providerID: 'test', name: 'Test Image' },
      ] }));
    }
    if (req.url === '/api/event') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: {"type":"server.connected"}\n\n');
      eventStream = res;
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method === 'POST' && req.url === '/api/session') {
      const session = JSON.parse(body);
      const id = `ses_fixture${sessions.size}`;
      sessions.set(id, session);
      return res.end(JSON.stringify({ data: { id, permissions: confirmPermissions ? session.permissions : [] } }));
    }
    const route = /^\/api\/session\/(ses_\w+)(?:\/(prompt|interrupt))?$/.exec(req.url);
    if (!route) return res.writeHead(404).end();
    const [, id, action] = route;
    if (req.method === 'DELETE' && !action) {
      deleted.push(id);
      return res.writeHead(204).end();
    }
    if (action === 'interrupt') {
      stopped.push(id);
      return res.writeHead(204).end();
    }
    if (action !== 'prompt') return res.writeHead(404).end();
    const prompt = JSON.parse(body);
    requests.push({ ...sessions.get(id), prompt });
    const emit = (type, fields = {}, sessionID = id) => {
      eventStream.write(`data: ${JSON.stringify({ type, data: { sessionID, ...fields } })}\n\n`);
    };
    res.end('{}');
    if (prompt.text.includes('wait for cancellation')) {
      markWaiting();
      return;
    }
    if (prompt.text.includes('simulate provider failure')) return emit('session.execution.failed', { error: 'private upstream error' });
    const block = { assistantMessageID: 'msg_reply', ordinal: 0 };
    emit('session.text.delta', { ...block, delta: 'Not this session' }, 'ses_unrelated');
    emit('session.text.delta', { ...block, delta: 'A streamed ' });
    emit('session.text.delta', { ...block, delta: 'reply' });
    emit('session.text.ended', { ...block, text: 'A streamed reply' });
    emit('session.execution.succeeded');
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const registration = path.join(dir, 'opencode', 'service.json');
  await fs.mkdir(path.dirname(registration));
  await fs.writeFile(registration, JSON.stringify({
    url: `http://127.0.0.1:${server.address().port}`, pid: process.pid, version: '2.7.0', password: 'test-service-password',
  }));
  await source.change('connect');
  assert.deepEqual(source.state(), { enabled: true, online: true, error: null });
  const events = [];
  const external = new ExternalModels([], (event) => events.push(event), undefined, source);
  const [model, toolModel, ...otherModels] = await external.status();
  assert.deepEqual(otherModels, []);
  assert.deepEqual(model, {
    id: model.id, name: 'Test Chat', source: 'opencode', provider: 'Test Provider', context: 16384,
    online: true, local: false, tools: false, vision: false, pc: false, video: false,
  });
  assert.deepEqual([toolModel.tools, toolModel.vision, toolModel.pc, toolModel.video, toolModel.local], [true, true, true, true, false]);
  assert.equal((await new OpenCodeModels(connected).status())[0].id, model.id);

  await external.generate({ id: 'multi-turn', model: model.id, messages: [
    { role: 'user', content: 'My nickname is Plum.' },
    { role: 'assistant', content: 'I’ll remember.' },
    { role: 'user', content: 'What’s my nickname?' },
  ] });
  assert.deepEqual(requests[0].model, { id: 'chat', providerID: 'test' });
  assert.match(requests[0].prompt.text, /My nickname is Plum.*I’ll remember.*What’s my nickname/);
  assert.deepEqual(requests[0].permissions, [{ action: '*', resource: '*', effect: 'deny' }]);
  assert.deepEqual(events.map((e) => e.type), ['gen_start', 'tokens', 'tokens', 'done']);
  assert.equal(events.filter((e) => e.type === 'tokens').map((e) => e.text).join(''), 'A streamed reply');

  await external.generate({ id: 'tools', model: model.id, agent: {}, messages: [{ role: 'user', content: 'Hi' }] });
  assert.match(events.at(-1).message, /cannot handle/);
  assert.equal(requests.length, 1);
  const uri = 'data:image/png;base64,abc=';
  await external.generate({ id: 'image', model: toolModel.id, messages: [{ role: 'user', content: 'Describe this', images: [uri] }] });
  assert.equal(requests[1].prompt.files[0].uri, uri);
  assert.match(requests[1].prompt.text, /Attached image: image-1.png/);
  assert.doesNotMatch(requests[1].prompt.text, /base64/);

  const cancelled = external.generate({ id: 'stop', model: model.id, messages: [{ role: 'user', content: 'wait for cancellation' }] });
  await waiting;
  assert.equal(external.cancel('stop'), true);
  await cancelled;
  assert.deepEqual(events.at(-1), { type: 'done', id: 'stop', cancelled: true });
  assert.deepEqual(stopped, ['ses_fixture2']);
  assert.deepEqual(deleted, ['ses_fixture0', 'ses_fixture1', 'ses_fixture2']);

  await external.generate({ id: 'provider', model: model.id, messages: [{ role: 'user', content: 'simulate provider failure' }] });
  assert.match(events.at(-1).message, /usage limits/);
  assert.doesNotMatch(events.at(-1).message, /private upstream error/);
  confirmPermissions = false;
  await external.generate({ id: 'permissions', model: model.id, messages: [{ role: 'user', content: 'Do not forward this' }] });
  assert.match(events.at(-1).message, /did not confirm/);
  assert.equal(requests.length, 4);

  listAvailable = false;
  await source.change('refresh');
  assert.match(source.state().error, /Update OpenCode V2/);
  assert.equal((await external.status())[0].online, false);
  await source.change('disconnect');
  assert.deepEqual(await external.status(), []);
  assert.equal(new OpenCodeModels(connected).state().enabled, false);
});

test('OpenCode MCP forwards only offered tools from its own session', async (t) => {
  const sent = [];
  const original = globalThis.WebSocket;
  let socket;
  globalThis.WebSocket = class extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    constructor(url) {
      super();
      socket = this;
      assert.equal(url.host, '127.0.0.1:3210');
      assert.equal(url.searchParams.get('ticket'), 'fixture-ticket');
      queueMicrotask(() => {
        this.receive({ id: 1, method: 'initialize' });
        this.receive({ id: 2, method: 'tools/list' });
      });
    }
    receive(request) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', ...request }) }));
    }
    send(message) { sent.push(JSON.parse(message)); }
    close() { this.readyState = 3; }
  };
  t.after(() => { globalThis.WebSocket = original; });
  const tool = { name: 'pc_look', description: 'Read an active window', inputSchema: { type: 'object' } };
  const invocations = [];
  const api = {
    url: (route) => new URL(route, 'http://127.0.0.1:3210'),
    json: async (route, _signal, options) => {
      assert.match(route, /^\/api\/experimental\/client-mcp\/token\?/);
      assert.equal(options.ticket, true);
      return { data: { ticket: 'fixture-ticket' } };
    },
  };
  const stop = await connectOpenCodeTools(api, 'workspace', 'cutemaxxer_test', 'ses_own', [tool],
    async (name, args) => { invocations.push([name, args]); return 'Fixture window'; },
    AbortSignal.timeout(2000), () => assert.fail('Unexpected tool connection loss'));
  t.after(stop);
  assert.deepEqual(sent[1].result.tools, [tool]);
  const call = (id, name, sessionID) => socket.receive({
    id, method: 'tools/call', params: { name, arguments: {}, _meta: { 'ai.opencode/sessionID': sessionID } },
  });
  call(3, 'pc_look', 'ses_other');
  call(4, 'run_shell_command', 'ses_own');
  call(5, 'pc_look', 'ses_own');
  await new Promise(setImmediate);
  assert.deepEqual(invocations, [['pc_look', '{}']]);
  assert.deepEqual(sent.slice(2).map((reply) => [reply.id, reply.error?.code ?? reply.result.content[0].text]), [
    [3, -32602], [4, -32602], [5, 'Fixture window'],
  ]);
});

test('only accepts configured loopback HTTP or HTTPS endpoints with unique IDs', () => {
  const endpoint = { id: 'example', name: 'Example', baseUrl: 'http://127.0.0.1:8894/v1/' };
  assert.equal(parseEndpoints([endpoint])[0].baseUrl, 'http://127.0.0.1:8894/v1');
  assert.throws(() => parseEndpoints([endpoint, endpoint]));
  assert.throws(() => parseEndpoints([{ ...endpoint, baseUrl: 'http://example.org/v1' }]));
  assert.throws(() => parseEndpoints([{ ...endpoint, baseUrl: 'https://pass@example.org/v1' }]));
  assert.throws(() => parseEndpoints([{ ...endpoint, baseUrl: 'https://example.org/v1', tools: true, pc: true }]));
  assert.throws(() => parseEndpoints([{ ...endpoint, pc: true }]));
});

test('detects the API model, streams framed events, and never forwards agent instructions as tools', async (t) => {
  let request;
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'served-model' }] }));
      return;
    }
    if (req.url !== '/v1/chat/completions') {
      res.writeHead(404).end();
      return;
    }
    const body = [];
    for await (const chunk of req) body.push(chunk);
    request = JSON.parse(Buffer.concat(body));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"reasoning_content":"think"}}]}\r\n\r\n');
    res.write('data: {"choices":[{"delta":{"content":"hel');
    res.end('lo"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const events = [];
  const external = new ExternalModels(parseEndpoints([
    { id: 'test', name: 'Test', baseUrl: `http://127.0.0.1:${server.address().port}/v1` },
    { id: 'missing', name: 'Missing', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'not-served' },
  ]), (event) => events.push(event));
  assert.deepEqual((await external.status()).map((entry) => entry.online), [true, false]);
  await external.generate({ id: 'chat', model: 'external:test', messages: [{ role: 'user', content: 'Hi' }] });
  assert.equal(request.model, 'served-model');
  assert.deepEqual(events.map(({ type, text, think }) => [type, text, think]), [
    ['gen_start', undefined, undefined], ['tokens', 'think', true], ['tokens', 'hello', undefined], ['done', undefined, undefined],
  ]);
  await external.generate({ id: 'tool', model: 'external:test', agent: {}, messages: [] });
  assert.equal(events.at(-1).type, 'error');
  assert.equal(events.at(-1).id, 'tool');
});

test('cancelling emits one terminal event even when the endpoint is still responding', async (t) => {
  const server = createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'model' }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const events = [];
  const external = new ExternalModels(parseEndpoints([
    { id: 'test', name: 'Test', baseUrl: `http://127.0.0.1:${server.address().port}/v1` },
  ]), (event) => {
    events.push(event);
    if (event.type === 'tokens') external.cancel('stop');
  });
  await external.generate({ id: 'stop', model: 'external:test', messages: [{ role: 'user', content: 'Hi' }] });
  assert.deepEqual(events.map((event) => event.type), ['gen_start', 'tokens', 'done']);
  assert.deepEqual(events.at(-1), { type: 'done', id: 'stop', cancelled: true });
  assert.equal(external.cancel('stop'), false);
});

test('streams a split tool call, waits for a decision, then sends its result back to the model', async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'tool-model' }] }));
      return;
    }
    const body = [];
    for await (const chunk of req) body.push(chunk);
    requests.push(JSON.parse(Buffer.concat(body)));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (choice) => res.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
    if (requests.length % 2 === 1) {
      event({ delta: { tool_calls: [{ index: 0, id: 'call-1', function: { name: 'read_file', arguments: '{"path":' } }] } });
      event({ delta: { tool_calls: [{ index: 0, function: { arguments: '"note.txt"}' } }] }, finish_reason: 'tool_calls' });
    } else {
      event({ delta: { content: 'Finished' }, finish_reason: 'stop' });
    }
    res.end('data: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const events = [];
  const executed = [];
  let approve = false;
  const external = new ExternalModels(parseEndpoints([
    { id: 'test', name: 'Test', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, tools: true, vision: true },
  ]), (event) => {
    events.push(event);
    if (event.type === 'tool_ask') queueMicrotask(() => {
      assert.equal(external.decide(event.id, 'stale-call', true), false);
      assert.equal(external.decide(event.id, event.call, approve), true);
    });
  }, async (call) => {
    executed.push(call);
    return { ok: true, title: 'Read note.txt', text: 'Approved result' };
  });
  const messages = [{ role: 'user', content: 'Read note.txt', images: ['data:image/png;base64,QQ=='] }];
  const run = (id) => external.generate({ id, model: 'external:test', agent: { workspace: 'test-workspace' }, messages });
  await run('deny');
  assert.equal(executed.length, 0);
  assert.equal(events.find((event) => event.type === 'tool_result').denied, true);
  assert.match(requests[1].messages.at(-1).content, /denied/i);
  approve = true;
  await run('allow');
  assert.equal(executed.length, 1);
  assert.equal(executed[0].args.path, 'note.txt');
  assert.ok(requests[2].tools.some((tool) => tool.function.name === 'read_file'));
  assert.equal(requests[2].messages.at(-1).content[1].type, 'image_url');
  assert.deepEqual(requests[3].messages.at(-1), { role: 'tool', tool_call_id: 'call-1', content: 'Approved result' });
  assert.equal(events.at(-1).type, 'done');
});

test('workspace tools cannot escape the workspace or replace an existing file', async (t) => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'lmx-tools-'));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  const write = (target, content) => workspaceTool({ name: 'write_file', args: { path: target, content }, workspace }, signal);
  assert.equal((await write('../outside.txt', 'outside')).ok, false);
  assert.equal((await write('C:/outside.txt', 'outside')).ok, false);
  assert.equal((await write('note.txt', 'first')).ok, true);
  await assert.rejects(() => write('note.txt', 'second'), { code: 'EEXIST' });
  const read = await workspaceTool({ name: 'read_file', args: { path: 'note.txt' }, workspace }, signal);
  assert.equal(read.text, 'first');
});

test('PC mode exposes only bounded desktop actions and never passes through confirmation flags', () => {
  assert.equal(externalTool('pc_look', '{}', undefined), null);
  assert.equal(externalTool('web_search', '{"query":"test"}', undefined, true), null);
  assert.equal(externalTool('pc_click', '{"id":"1","window":"Notepad","confirmed":"true"}', undefined, true), null);
  assert.equal(desktopArgs({ name: 'pc_open', args: { app: 'PowerShell' } }), null);
  assert.deepEqual(desktopArgs({ name: 'pc_type', args: { id: '1', window: 'Notepad', text: 'one line' } }), [
    'pc', 'look', 'require=Notepad', 'then', 'type', 'require=Notepad', 'id=1', 'text=one line',
  ]);
});

test('scripted video is opt-in and exposes only the renderer in video mode', () => {
  const endpoint = { id: 'test', name: 'Test', baseUrl: 'http://127.0.0.1:8894/v1' };
  assert.throws(() => parseEndpoints([{ ...endpoint, video: true }]));
  assert.equal(parseEndpoints([{ ...endpoint, tools: true, video: true }])[0].video, true);
  assert.deepEqual(externalToolSpecs('workspace', false, true).map((tool) => tool.function.name), ['render_animation']);
  assert.equal(externalTool('render_animation', '{"content":"function draw() {}"}', 'workspace'), null);
});

test('workspace mode exposes shell, edit, list, search and grep tools', () => {
  const names = externalToolSpecs('workspace', false, false).map((tool) => tool.function.name);
  for (const name of ['web_search', 'list_directory', 'read_file', 'write_file', 'edit_file', 'search_files', 'grep', 'run_shell_command']) {
    assert.ok(names.includes(name), `missing ${name}`);
  }
  const edit = externalTool('edit_file', '{"path":"a.txt","old_string":"old","new_string":""}', 'workspace');
  assert.equal(edit.name, 'edit_file');
  assert.equal(externalTool('run_shell_command', '{"command":"echo hi"}', undefined), null);
  assert.equal(externalTool('run_shell_command', '{"command":"echo hi"}', 'workspace').kind, 'shell');
});

test('expanded PC Maxxer actions map to exact engine arguments without confirmation bypass', () => {
  assert.deepEqual(desktopArgs({ name: 'pc_find', args: { text: 'Save' } }), ['pc', 'look', 'text=Save']);
  assert.deepEqual(desktopArgs({ name: 'pc_key', args: { window: 'Notepad', keys: 'ctrl+s' } }), ['pc', 'look', 'require=Notepad', 'then', 'key', 'require=Notepad', 'keys=ctrl+s']);
  assert.deepEqual(desktopArgs({ name: 'pc_scroll', args: { window: 'Browser', amount: '-5' } }), ['pc', 'look', 'require=Browser', 'then', 'scroll', 'require=Browser', 'amount=-5']);
  assert.deepEqual(desktopArgs({ name: 'pc_type_enter', args: { window: 'Search', id: '2', text: 'hello' } }), ['pc', 'look', 'require=Search', 'then', 'type', 'require=Search', 'id=2', 'text=hello', 'enter=true']);
  assert.deepEqual(desktopArgs({ name: 'pc_double_click', args: { window: 'Explorer', id: '4' } }), ['pc', 'look', 'require=Explorer', 'then', 'double_click', 'require=Explorer', 'id=4']);
  assert.deepEqual(desktopArgs({ name: 'pc_drag', args: { window: 'Canvas', id: '1', to_id: '2' } }), ['pc', 'look', 'require=Canvas', 'then', 'drag', 'require=Canvas', 'id=1', 'to_id=2']);
  assert.deepEqual(desktopArgs({ name: 'pc_focus', args: { window: 'Notepad' } }), ['pc', 'focus', 'window=Notepad']);
  assert.deepEqual(desktopArgs({ name: 'pc_close', args: { window: 'Notepad' } }), ['pc', 'close', 'window=Notepad']);
  assert.deepEqual(desktopArgs({ name: 'pc_wait', args: { ms: '250' } }), ['pc', 'wait', 'ms=250']);
  assert.deepEqual(desktopArgs({ name: 'pc_open', args: { app: 'https://example.com' } }), ['pc', 'open', 'app=https://example.com']);
  assert.equal(desktopArgs({ name: 'pc_open', args: { app: 'file:///C:/Windows/System32/cmd.exe' } }), null);
});

test('Bypass permissions runs workspace and PC actions without waiting for tool_ask', async (t) => {
  let count = 0;
  const server = createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'pc-model' }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    count++;
    if (count === 1) {
      res.end('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"pc_look","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
    } else if (count === 2) {
      res.end('data: {"choices":[{"delta":{"content":"Looked"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    } else if (count === 3) {
      res.end('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c2","function":{"name":"run_shell_command","arguments":"{\\"command\\":\\"echo hi\\"}"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n');
    } else {
      res.end('data: {"choices":[{"delta":{"content":"Ran"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const events = [];
  const external = new ExternalModels(parseEndpoints([
    { id: 'test', name: 'Test', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, tools: true, pc: true },
  ]), (event) => events.push(event), async (call) => ({ ok: true, title: call.name, text: 'ok' }));
  await external.generate({ id: 'voice-1', model: 'external:test', agent: { pc: true, voice: true, bypass: true }, messages: [{ role: 'user', content: 'What is open?' }] });
  await external.generate({ id: 'yolo-1', model: 'external:test', agent: { workspace: 'ws', bypass: true }, messages: [{ role: 'user', content: 'Run echo hi' }] });
  assert.ok(!events.some((event) => event.type === 'tool_ask'));
  assert.ok(events.some((event) => event.id === 'voice-1' && event.type === 'tool_call' && event.name === 'pc_look'));
  assert.ok(events.some((event) => event.id === 'yolo-1' && event.type === 'tool_call' && event.name === 'run_shell_command'));
  assert.equal(events.filter((event) => event.type === 'done').length, 2);
});

test('accepts localhost as loopback, reloads endpoints live, and probes with /v1 fallback', async (t) => {
  const local = parseEndpoints([{ id: 'lh', name: 'Localhost', baseUrl: 'http://localhost:11434/v1/', tools: true, pc: true }]);
  assert.equal(local[0].baseUrl, 'http://localhost:11434/v1');

  const server = createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'alpha' }, { id: 'beta' }] }));
      return;
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const port = server.address().port;

  const probe = await probeExternalEndpoint(`http://127.0.0.1:${port}`);
  assert.deepEqual(probe, { ok: true, baseUrl: `http://127.0.0.1:${port}/v1`, models: ['alpha', 'beta'], local: true });

  const badRemote = await probeExternalEndpoint('http://example.org/v1');
  assert.equal(badRemote.ok, false);

  const external = new ExternalModels([], () => {});
  assert.deepEqual(await external.status(), []);
  external.reload(parseEndpoints([{ id: 'live', name: 'Live', baseUrl: `http://127.0.0.1:${port}/v1` }]));
  const status = await external.status();
  assert.equal(status.length, 1);
  assert.equal(status[0].id, 'external:live');
  assert.equal(status[0].online, true);
});
