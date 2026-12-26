import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { keepEverything } from '../dist/core/store.js';
import { ERROR_CODES } from '../dist/core/types.js';
import { CAPABILITIES, closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { otherDevice } from './fixtures/other-device.mjs';

// A phone that lost an answer sends the same change again. With the same Idempotency-Key it gets the first answer, so
// nothing is done twice, and a question isn't answered twice on the person's plan. Everything here is synthetic.

const TOKEN = 'a'.repeat(43);
const TAIL_HOST = 'reader.tailtest.ts.net:8444';
const TAILNET = { host: TAIL_HOST, 'x-forwarded-for': '100.64.0.2' };
const spec = JSON.parse(readFileSync(fileURLToPath(new URL('../server-assets/openapi.json', import.meta.url)), 'utf8'));

async function setup(t, { scripts = [], gate } = {}) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-keys-'))));
  const clock = { now: Date.parse('2026-11-14T12:00:00.000Z') };
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => { await gate?.promise; return { items: [] }; } };
  const service = new InternetService(dir, [connector], { now: () => clock.now });
  const runtime = new ScriptedRuntime(scripts);
  const agent = new Agent(service, { runtimes: [runtime] });
  let instance;
  const start = async () => {
    instance = createWebServer(service, { tailscaleOrigin: `https://${TAIL_HOST}`, agent: { service: agent, token: TOKEN } });
    await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  };
  await start();
  t.after(async () => { if (instance.listening) await closeWebServer(instance); try { service.close(); } catch { /* Closed already. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const call = (path, { method = 'GET', here = true, headers = {}, body, key } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: instance.address().port, path, method, headers: {
      ...(here ? { 'x-fn-internet-agent': TOKEN } : TAILNET),
      ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-fn-internet': '1' }),
      ...(key === undefined ? {} : { 'idempotency-key': key }),
      ...headers,
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString();
        let json; try { json = JSON.parse(text); } catch { /* A stream. */ }
        const lines = text.split('\n').filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
        resolve({ status: response.statusCode, headers: response.headers, json, lines });
      });
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const restart = async () => { await closeWebServer(instance); await start(); };
  return { call, clock, service, runtime, dir, restart };
}

// The library must never keep what these carry: a secret, a one-use ticket or code, or a device's sign-in.
const UNKEYED = /^\/(?:credentials(?:\/.+)?|accounts\/[^/]+\/(?:client|built-in|authorize)|agent\/sending\/mastodon|agent\/local-model(?:\/test)?|agent\/devices(?:\/.+)?|agent\/chats\/import|podcasts\/episodes\/[^/]+\/clip|speech\/(?:preview|synthesize))$/;

test('every change in the contract takes a key, but those that carry a secret, an import, and sign-in', () => {
  const missing = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const verb of ['post', 'put', 'patch', 'delete']) {
      const operation = item[verb];
      if (!operation) continue;
      const names = (operation.parameters ?? []).map(parameter => parameter.name);
      const keyed = names.includes('Idempotency-Key');
      const marked = names.includes('X-Fn-Internet');
      if (marked && !UNKEYED.test(path) && !keyed) missing.push(`${verb} ${path}`);
      if (keyed && (!marked || UNKEYED.test(path))) missing.push(`not ${verb} ${path}`);
    }
  }
  assert.deepEqual(missing, []);
  assert.ok(CAPABILITIES.includes('idempotency-key'));
  assert.ok(ERROR_CODES.includes('key_reused'));
});

test('a chat made again with the same key is the same chat', async t => {
  const { call } = await setup(t);
  const first = await call('/api/v1/agent/chats', { method: 'POST', body: { title: 'Morning' }, key: 'chat-1' });
  assert.equal(first.status, 201);
  assert.equal(first.headers['idempotent-replayed'], undefined);
  const again = await call('/api/v1/agent/chats', { method: 'POST', body: { title: 'Morning' }, key: 'chat-1' });
  assert.equal(again.status, 201);
  assert.equal(again.headers['idempotent-replayed'], 'true');
  assert.deepEqual(again.json, first.json);
  // Keys in another order are the same body.
  const reordered = await call('/api/v1/agent/chats', { method: 'POST', body: { runtime: 'scripted', title: 'Evening' }, key: 'chat-2' });
  const same = await call('/api/v1/agent/chats', { method: 'POST', body: { title: 'Evening', runtime: 'scripted' }, key: 'chat-2' });
  assert.equal(same.json.id, reordered.json.id);
  const chats = await call('/api/v1/agent/chats');
  assert.equal(chats.json.items.length, 2);
  // With no key, each is a new chat, as before.
  await call('/api/v1/agent/chats', { method: 'POST', body: { title: 'Morning' } });
  assert.equal((await call('/api/v1/agent/chats')).json.items.length, 3);
});

test('a question sent again with the same key is answered once', async t => {
  const { call, runtime } = await setup(t, { scripts: [[{ say: 'Here is the answer.' }], [{ say: 'A second answer.' }]] });
  const chat = (await call('/api/v1/agent/chats', { method: 'POST', body: {} })).json;
  const first = await call(`/api/v1/agent/chats/${chat.id}/messages`, { method: 'POST', body: { question: 'What is new?' }, key: 'ask-1' });
  assert.equal(first.status, 200);
  const started = first.lines.find(line => line.type === 'started');
  assert.ok(started);
  const again = await call(`/api/v1/agent/chats/${chat.id}/messages`, { method: 'POST', body: { question: 'What is new?' }, key: 'ask-1' });
  assert.equal(again.status, 200);
  assert.equal(again.headers['idempotent-replayed'], 'true');
  assert.deepEqual(again.lines, [{ type: 'repeated', chatId: chat.id, messageId: started.messageId }]);
  assert.equal(runtime.inputs.length, 1, 'the runtime was asked once');
  const read = await call(`/api/v1/agent/chats/${chat.id}`);
  assert.equal(read.json.messages.items.filter(message => message.role === 'user').length, 1);
  // A new key is a new question.
  await call(`/api/v1/agent/chats/${chat.id}/messages`, { method: 'POST', body: { question: 'What is new?' }, key: 'ask-2' });
  assert.equal(runtime.inputs.length, 2);
});

test('a key sent with a different request is refused, and a bad key is named', async t => {
  const { call } = await setup(t);
  await call('/api/v1/agent/chats', { method: 'POST', body: { title: 'Morning' }, key: 'chat-1' });
  const reused = await call('/api/v1/agent/chats', { method: 'POST', body: { title: 'Evening' }, key: 'chat-1' });
  assert.equal(reused.status, 422);
  assert.equal(reused.json.code, 'key_reused');
  assert.equal(reused.json.field, 'Idempotency-Key');
  const elsewhere = await call('/api/v1/sync', { method: 'POST', body: { title: 'Morning' }, key: 'chat-1' });
  assert.equal(elsewhere.json.code, 'key_reused', 'the same key on another route is another request');
  for (const key of ['', 'has space', 'é', 'x'.repeat(256)]) {
    const bad = await call('/api/v1/agent/chats', { method: 'POST', body: {}, key });
    assert.equal(bad.status, 400, JSON.stringify(key));
    assert.equal(bad.json.field, 'Idempotency-Key');
  }
  const imported = await call('/api/v1/agent/chats/import', { method: 'POST', headers: { 'content-type': 'application/x-ndjson', 'x-fn-internet': '1' }, key: 'import-1' });
  assert.equal(imported.status, 400);
  assert.equal(imported.json.field, 'Idempotency-Key');
  // A key's request is kept in the library, so nothing that carries a secret or binary/large read-aloud takes one.
  for (const [path, method] of [['/api/v1/credentials/youtube.apiKey', 'PUT'], ['/api/v1/accounts/x/client', 'PUT'], ['/api/v1/agent/devices/pairing', 'POST'], ['/api/v1/agent/sending/mastodon', 'POST'], ['/api/v1/agent/local-model', 'PUT'], ['/api/v1/agent/local-model/test', 'POST'], ['/api/v1/speech/preview', 'POST'], ['/api/v1/speech/synthesize', 'POST']]) {
    const secret = await call(path, { method, body: { value: 'synthetic-value' }, key: 'secret-1' });
    assert.equal(secret.status, 400, path);
    assert.equal(secret.json.field, 'Idempotency-Key', path);
  }
  // A read takes no key, and ignores one.
  assert.equal((await call('/api/v1/agent/chats', { key: 'chat-1' })).status, 200);
});

test('a change that failed keeps nothing, so it can be sent again', async t => {
  const { call } = await setup(t);
  const wrong = await call('/api/v1/agent/chats', { method: 'POST', body: { title: 5 }, key: 'chat-1' });
  assert.equal(wrong.status, 400);
  const right = await call('/api/v1/agent/chats', { method: 'POST', body: { title: 'Morning' }, key: 'chat-1' });
  assert.equal(right.status, 201);
  assert.equal(right.headers['idempotent-replayed'], undefined);
});

test('the same key from two devices is two keys', async t => {
  const { call, service } = await setup(t);
  const one = await otherDevice(service);
  const two = await otherDevice(service);
  const a = await call('/api/v1/agent/chats', { method: 'POST', here: false, headers: one, body: { title: 'Morning' }, key: 'chat-1' });
  const b = await call('/api/v1/agent/chats', { method: 'POST', here: false, headers: two, body: { title: 'Morning' }, key: 'chat-1' });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.notEqual(a.json.id, b.json.id);
  assert.equal(b.headers['idempotent-replayed'], undefined);
  const c = await call('/api/v1/agent/chats', { method: 'POST', here: false, headers: one, body: { title: 'Morning' }, key: 'chat-1' });
  assert.equal(c.json.id, a.json.id);
});

test('a retry while the first is running waits, and one after it gets its answer', async t => {
  let open;
  const gate = { promise: new Promise(resolve => { open = resolve; }) };
  const { call, service } = await setup(t, { gate });
  service.sourceAdd({ connectorId: 'rss', name: 'Feed', config: { url: 'https://example.com/feed.xml' } });
  const first = call('/api/v1/sync', { method: 'POST', body: {}, key: 'sync-1' });
  await new Promise(resolve => setTimeout(resolve, 50));
  const meanwhile = await call('/api/v1/sync', { method: 'POST', body: {}, key: 'sync-1' });
  assert.equal(meanwhile.status, 409);
  assert.equal(meanwhile.json.code, 'busy');
  open();
  const done = await first;
  assert.equal(done.status, 200);
  const after = await call('/api/v1/sync', { method: 'POST', body: {}, key: 'sync-1' });
  assert.equal(after.headers['idempotent-replayed'], 'true');
  assert.deepEqual(after.json, done.json);
});

test('a key lasts a day, a restart lets go of what was running, and a restored library forgets them', async t => {
  const { call, clock, service, restart, dir } = await setup(t);
  const first = await call('/api/v1/agent/chats', { method: 'POST', body: { title: 'Morning' }, key: 'chat-1' });
  clock.now += 23 * 3_600_000;
  assert.equal((await call('/api/v1/agent/chats', { method: 'POST', body: { title: 'Morning' }, key: 'chat-1' })).json.id, first.json.id);
  clock.now += 2 * 3_600_000;
  const later = await call('/api/v1/agent/chats', { method: 'POST', body: { title: 'Morning' }, key: 'chat-1' });
  assert.notEqual(later.json.id, first.json.id, 'after a day it is a new request');

  assert.equal(service.requestKeyClaim({ caller: 'here', key: 'left', method: 'POST', path: '/api/sync', body: {} }).state, 'new');
  assert.equal(service.requestKeyClaim({ caller: 'here', key: 'left', method: 'POST', path: '/api/sync', body: {} }).state, 'running');
  await restart();
  assert.equal(service.requestKeyClaim({ caller: 'here', key: 'left', method: 'POST', path: '/api/sync', body: {} }).state, 'new');

  service.close();
  keepEverything(join(dir, 'fn-internet.sqlite'));
  const reopened = new InternetService(dir, []);
  try {
    assert.equal(reopened.requestKeyClaim({ caller: 'here', key: 'chat-1', method: 'POST', path: '/api/agent/chats', body: { title: 'Morning' } }).state, 'new');
  } finally {
    reopened.close();
  }
});
