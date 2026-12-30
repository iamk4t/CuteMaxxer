const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { ExternalModels, parseEndpoints } = require('../dist/main/externalModels.js');

test('only accepts configured loopback HTTP or HTTPS endpoints with unique IDs', () => {
  const endpoint = { id: 'example', name: 'Example', baseUrl: 'http://127.0.0.1:8894/v1/' };
  assert.equal(parseEndpoints([endpoint])[0].baseUrl, 'http://127.0.0.1:8894/v1');
  assert.throws(() => parseEndpoints([endpoint, endpoint]));
  assert.throws(() => parseEndpoints([{ ...endpoint, baseUrl: 'http://example.org/v1' }]));
  assert.throws(() => parseEndpoints([{ ...endpoint, baseUrl: 'https://pass@example.org/v1' }]));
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
