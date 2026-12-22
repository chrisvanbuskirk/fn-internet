import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { Agent, AgentRequestError } from '../dist/core/agent.js';
import { DeviceError } from '../dist/core/devices.js';
import { InternetService } from '../dist/core/service.js';
import { ERROR_CODES, errorCodeFor } from '../dist/core/types.js';
import { CAPABILITIES, closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { otherDevice } from './fixtures/other-device.mjs';

// Every error carries a code a program can act on and, when it's known, the field that was wrong. The sentence beside
// it is for a person. Everything here is synthetic.

const TOKEN = 'a'.repeat(43);
const TAIL_HOST = 'reader.tailtest.ts.net:8444';
const TAILNET = { host: TAIL_HOST, 'x-forwarded-for': '100.64.0.2' };
const spec = JSON.parse(readFileSync(fileURLToPath(new URL('../server-assets/openapi.json', import.meta.url)), 'utf8'));

async function setup(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-codes-'))));
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [] }) };
  const service = new InternetService(dir, [connector]);
  const agent = new Agent(service, { runtimes: [new ScriptedRuntime([])] });
  const instance = createWebServer(service, { tailscaleOrigin: `https://${TAIL_HOST}`, agent: { service: agent, token: TOKEN } });
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(async () => { if (instance.listening) await closeWebServer(instance); try { service.close(); } catch { /* Closed already. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const { port } = instance.address();
  const call = (path, { method = 'GET', here = true, headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path, method, headers: {
      ...(here ? {} : TAILNET),
      ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-fn-internet': '1' }),
      ...headers,
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { const text = Buffer.concat(chunks).toString(); let json; try { json = JSON.parse(text); } catch { /* Not JSON. */ } resolve({ status: response.statusCode, headers: response.headers, json }); });
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
  return { call, service };
}

const refused = (answer, status, code, field) => {
  assert.equal(answer.status, status, JSON.stringify(answer.json));
  assert.equal(answer.json.code, code);
  assert.equal(typeof answer.json.error, 'string');
  assert.ok(answer.json.error.length > 0);
  assert.equal(answer.json.field, field);
  assert.deepEqual(Object.keys(answer.json).sort(), ['code', 'error', ...(field === undefined ? [] : ['field'])].sort());
};

test('the contract lists the same codes as the core, and says a server has them', () => {
  const error = spec.components.schemas.Error;
  assert.deepEqual(error.properties.code.enum, [...ERROR_CODES]);
  assert.deepEqual(error.required, ['error', 'code']);
  assert.ok(CAPABILITIES.includes('error-codes'));
  assert.equal(new Set(ERROR_CODES).size, ERROR_CODES.length);
  for (const code of ERROR_CODES) assert.match(code, /^[a-z]+(?:_[a-z]+)*$/);
});

test('a new code goes at the end, after every code a client already knows', () => {
  const known = ['invalid_request', 'unknown_parameter', 'sign_in_required', 'invalid_token', 'scope_missing', 'this_computer_only',
    'marker_missing', 'origin_refused', 'not_allowed', 'not_found', 'method_not_allowed', 'busy', 'stale', 'limit_reached',
    'not_set_up', 'conflict', 'too_large', 'unsupported_media_type', 'range_not_satisfiable', 'rate_limited',
    'provider_failed', 'unavailable', 'internal', 'key_reused', 'owner_account_only'];
  assert.deepEqual(ERROR_CODES.slice(0, known.length), known);
});

test('the guide says what a client does with each code', () => {
  const guide = readFileSync(fileURLToPath(new URL('../docs/api.html', import.meta.url)), 'utf8');
  for (const code of ERROR_CODES) assert.ok(guide.includes(`<code>${code}</code>`), `docs/api.html explains ${code}`);
});

test('a status alone gives a code, and a core error keeps a more particular one', () => {
  assert.equal(errorCodeFor(400), 'invalid_request');
  assert.equal(errorCodeFor(404), 'not_found');
  assert.equal(errorCodeFor(429), 'rate_limited');
  assert.equal(errorCodeFor(418), 'internal');
  assert.equal(new AgentRequestError(409, 'Busy.').code, 'conflict');
  assert.equal(new AgentRequestError(409, 'Busy.', 'busy').code, 'busy');
  assert.equal(new DeviceError(503, 'Locked.').code, 'unavailable');
});

test('a wrong body names the field', async t => {
  const { call } = await setup(t);
  refused(await call('/api/v1/sync', { method: 'POST', body: { section: '' } }), 400, 'invalid_request', 'section');
  refused(await call('/api/v1/sync', { method: 'POST', body: { nope: true } }), 400, 'invalid_request', 'nope');
  refused(await call('/api/v1/agent/automations', { method: 'POST', headers: { 'x-fn-internet-agent': TOKEN }, body: { name: 'Morning', instruction: 'Hi', hours: ['nope'] } }), 400, 'invalid_request', 'hours.0');
});

test('a wrong query names the parameter', async t => {
  const { call } = await setup(t);
  refused(await call('/api/v1/items?nope=1'), 400, 'unknown_parameter', 'nope');
  refused(await call('/api/v1/items?limit=1&limit=2'), 400, 'unknown_parameter', 'limit');
  refused(await call('/api/v1/items?limit=many'), 400, 'invalid_request', 'limit');
  refused(await call('/api/v1/items?unread=maybe'), 400, 'invalid_request', 'unread');
  refused(await call('/api/v1/changes?since=c1.nope'), 400, 'invalid_request', 'since');
});

test('each kind of refusal has its own code', async t => {
  const { call, service } = await setup(t);
  refused(await call('/api/v1/items', { here: false }), 401, 'sign_in_required');
  refused(await call('/api/v1/items', { here: false, headers: { authorization: `Bearer ${'b'.repeat(43)}` } }), 401, 'invalid_token');
  const reader = await otherDevice(service, ['library.read']);
  refused(await call('/api/v1/sync', { method: 'POST', here: false, headers: reader, body: {} }), 403, 'scope_missing');
  const device = await otherDevice(service);
  refused(await call('/api/v1/sources/x/remove', { method: 'POST', here: false, headers: device, body: {} }), 403, 'this_computer_only');
  refused(await call('/api/v1/sync', { method: 'POST', headers: { 'content-type': 'application/json' } }), 403, 'marker_missing');
  refused(await call('/api/v1/items', { headers: { origin: 'https://elsewhere.example' } }), 403, 'origin_refused');
  refused(await call('/api/v1/sync', { method: 'POST', headers: { 'content-type': 'text/plain', 'x-fn-internet': '1' } }), 415, 'unsupported_media_type');
});

test('what isn\'t there, and the wrong method', async t => {
  const { call } = await setup(t);
  refused(await call('/api/v1/sources/nope'), 404, 'not_found');
  refused(await call('/api/v1/nowhere'), 404, 'not_found');
  const wrong = await call('/api/v1/server', { method: 'DELETE' });
  refused(wrong, 405, 'method_not_allowed');
  assert.equal(wrong.headers.allow, 'GET');
});

test('the agent\'s own refusals keep their code over HTTP', async t => {
  const { call } = await setup(t);
  refused(await call('/api/v1/agent/chats/nope', { headers: { 'x-fn-internet-agent': TOKEN } }), 404, 'not_found');
  refused(await call('/api/v1/agent/chats/search?query=%20', { headers: { 'x-fn-internet-agent': TOKEN } }), 400, 'invalid_request', 'query');
});
