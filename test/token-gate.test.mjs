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
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { otherDevice } from './fixtures/other-device.mjs';

// Being on the tailnet is not enough. Every request from another device needs a token for a device the person
// approved, allowed what the route does. Everything here is synthetic.

const TOKEN = 'a'.repeat(43);
const TAIL_HOST = 'reader.tailtest.ts.net:8444';
const TAILNET = { host: TAIL_HOST, 'x-forwarded-for': '100.64.0.2' };
const spec = JSON.parse(readFileSync(fileURLToPath(new URL('../server-assets/openapi.json', import.meta.url)), 'utf8'));

async function setup(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-gate-'))));
  const clock = { now: Date.now() };
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [] }) };
  const service = new InternetService(dir, [connector], { now: () => clock.now });
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([])] });
  const instance = createWebServer(service, { tailscaleOrigin: `https://${TAIL_HOST}`, agent: { service: agent, token: TOKEN } });
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(async () => { if (instance.listening) await closeWebServer(instance); try { service.close(); } catch { /* Closed already. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const { port } = instance.address();
  /** From another device on the tailnet, unless `here`. Use fresh sockets so early 401s never reset pooled keep-alive connections. */
  const call = (path, { method = 'GET', here = false, headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path, method, agent: false, headers: {
      ...(here ? {} : TAILNET),
      ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-fn-internet': '1' }),
      ...headers,
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { const text = Buffer.concat(chunks).toString(); let json; try { json = JSON.parse(text); } catch { /* Not JSON. */ } resolve({ status: response.statusCode, headers: response.headers, text, json }); });
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
  return { call, clock, service };
}

/** Every operation in the contract, with a made-up value for anything in braces. */
const operations = () => Object.entries(spec.paths).flatMap(([path, item]) => ['get', 'post', 'put', 'patch', 'delete'].filter(verb => item[verb]).map(verb => ({
  path, verb, open: item[verb].security.length === 0, scopes: item[verb].security[0]?.device ?? [],
  address: `${item.servers ? '' : '/api/v1'}${path.replace(/\{[^}]+\}/g, 'x')}`,
})));

test('with no token, another device gets nothing the contract lists but the way in', async t => {
  const { call, service } = await setup(t);
  const before = JSON.stringify(service.status());
  const refused = [];
  for (const operation of operations()) {
    const answer = await call(operation.address, { method: operation.verb.toUpperCase(), ...(operation.verb === 'get' ? {} : { body: {} }) });
    if (operation.open) assert.notEqual(answer.status, 401, `${operation.verb} ${operation.path} is part of the way in`);
    else {
      assert.equal(answer.status, 401, `${operation.verb} ${operation.path}`);
      assert.equal(answer.headers['www-authenticate'], 'Bearer');
      refused.push(operation.path);
    }
  }
  assert.ok(refused.length > 140, `only ${refused.length} routes were tried`);
  assert.equal(JSON.stringify(service.status()), before, 'and nothing changed');
  // A wrong token, the agent's own token, and a made-up path are no different.
  // A token that was sent and isn't good says so, so a client knows to refresh it.
  for (const headers of [{ authorization: 'Bearer fna_not-a-token' }, { authorization: `Bearer ${TOKEN}` }, { 'x-fn-internet-agent': TOKEN }, { authorization: 'Basic abc' }]) {
    const answer = await call('/api/v1/status', { headers });
    assert.equal(answer.status, 401, JSON.stringify(Object.keys(headers)));
    assert.equal(answer.headers['www-authenticate'], 'Bearer error="invalid_token"');
  }
  assert.equal((await call('/api/v1/not-a-route')).status, 401, 'not even whether a path exists');
  assert.equal((await call('/api/items')).status, 401, 'the older paths are the same routes');
});

test('the way in is open: the server\'s name, the contract, and the sign-in routes', async t => {
  const { call } = await setup(t);
  const server = await call('/api/v1/server');
  assert.equal(server.status, 200);
  assert.equal(server.json.name, 'fn-internet');
  assert.equal((await call('/.well-known/oauth-authorization-server')).status, 200);
  assert.equal((await call('/api/v1/openapi.json')).status, 200);
  assert.equal((await call('/notice.css')).status, 200, 'the waiting page needs its stylesheet');
  assert.equal((await call('/api/v1/agent/devices/pair', { method: 'POST', body: { code: 'AAAAA-AAAAA' } })).status, 403, 'a wrong code, not a missing token');
});

test('this computer needs no token, as before', async t => {
  const { call } = await setup(t);
  assert.equal((await call('/api/v1/status', { here: true })).status, 200);
  assert.equal((await call('/api/v1/sources', { here: true, method: 'POST', body: { connectorId: 'rss', name: 'Here', config: { url: 'https://example.com/feed' } } })).status, 201);
});

test('a device gets what it was allowed, and the answer names what it lacks', async t => {
  const { call, service } = await setup(t);
  const reader = await otherDevice(service, ['library.read']);
  const writer = await otherDevice(service, ['library.write']);
  const chatter = await otherDevice(service, ['agent']);
  const source = { connectorId: 'rss', name: 'Elsewhere', config: { url: 'https://example.com/feed' } };

  assert.equal((await call('/api/v1/status', { headers: reader })).status, 200);
  const change = await call('/api/v1/sources', { method: 'POST', body: source, headers: reader });
  assert.equal(change.status, 403);
  assert.match(change.headers['www-authenticate'], /insufficient_scope.*library\.write/);
  assert.match(change.json.error, /library\.write/);
  assert.equal(service.status().sourceCount, 0);

  // Each scope stands alone: being allowed to change things isn't being allowed to read them.
  assert.equal((await call('/api/v1/sources', { method: 'POST', body: source, headers: writer })).status, 201);
  assert.equal((await call('/api/v1/status', { headers: writer })).status, 403);

  assert.equal((await call('/api/v1/agent/chats', { headers: chatter })).status, 200);
  assert.equal((await call('/api/v1/status', { headers: chatter })).status, 403);
  assert.equal((await call('/api/v1/agent/chats', { headers: reader })).status, 403);

  // Any signed-in device may ask whether the agent is there for it.
  const told = await call('/api/v1/agent/status', { headers: reader });
  assert.deepEqual([told.status, told.json.available], [200, false]);
  assert.equal((await call('/api/v1/agent/status', { headers: chatter })).json.available, true);
});

test('a route\'s own rule still applies to a device allowed everything', async t => {
  const { call, service } = await setup(t);
  const device = await otherDevice(service);
  assert.equal((await call('/api/v1/agent/devices', { headers: device })).status, 403);
  assert.equal((await call('/api/v1/agent/devices/requests', { headers: device })).status, 403);
  assert.equal((await call('/api/v1/library/backups', { headers: device })).status, 403);
  assert.equal((await call('/api/v1/agent/sharing', { headers: device })).status, 403);
});

test('a token stops working when it expires or its device is removed', async t => {
  const { call, clock, service } = await setup(t);
  const device = await otherDevice(service, ['library.read']);
  assert.equal((await call('/api/v1/status', { headers: device })).status, 200);
  clock.now += 61 * 60_000;
  assert.equal((await call('/api/v1/status', { headers: device })).status, 401);

  const second = await otherDevice(service, ['library.read']);
  assert.equal((await call('/api/v1/status', { headers: second })).status, 200);
  for (const item of service.devices().list().items) await service.devices().remove(item.id);
  assert.equal((await call('/api/v1/status', { headers: second })).status, 401);
});

test('a device paired with a code keeps the library, until those tokens are retired', async t => {
  const { call } = await setup(t);
  const { json: { code } } = await call('/api/v1/agent/devices/pairing', { method: 'POST', here: true, body: {}, headers: { 'x-fn-internet-agent': TOKEN } });
  const { json: { token } } = await call('/api/v1/agent/devices/pair', { method: 'POST', body: { code } });
  const paired = { 'x-fn-internet-agent': token };
  assert.equal((await call('/api/v1/status', { headers: paired })).status, 200);
  assert.equal((await call('/api/v1/sources', { method: 'POST', body: { connectorId: 'rss', name: 'Paired', config: { url: 'https://example.com/feed' } }, headers: paired })).status, 201);
  assert.equal((await call('/api/v1/agent/chats', { headers: paired })).status, 200);
  // It can't approve, so Home stays as it was for it.
  assert.equal((await call('/api/v1/home/use', { method: 'POST', body: { starter: 'cards' }, headers: paired })).status, 403);
});
