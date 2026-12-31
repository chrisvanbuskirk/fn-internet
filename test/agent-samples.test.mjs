import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { CHAT_SAMPLES, deviceSamples } from '../dist/core/sample-requests.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';

const TOKEN = 'b'.repeat(43);
const TAIL_HOST = 'reader.tailtest.ts.net:8444';
const TAILNET = { host: TAIL_HOST, 'x-forwarded-for': '100.64.0.2' };

const KINDS = ['rss', 'podcast', 'youtube', 'x'];
const connector = id => ({ id, name: id, description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [] }) });

/** A library following one of each kind, so every family of sample has something to be about. */
function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'li-samples-'))));
  const service = new InternetService(dir, KINDS.map(connector));
  for (const kind of KINDS) service.sourceAdd({ connectorId: kind, name: `A ${kind} source`, config: {} });
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return service;
}

async function serve(t, runtimes = [new ScriptedRuntime([])]) {
  const service = library(t);
  const agent = new Agent(service, { runtimes, readable: KINDS });
  const server = createWebServer(service, { tailscaleOrigin: `https://${TAIL_HOST}`, agent: { service: agent, token: TOKEN } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.listening ? closeWebServer(server) : undefined);
  const call = (path, { method = 'GET', body, as } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: server.address().port, path: `/api/v1${path}`, method, headers: {
      ...(as === undefined ? { 'x-fn-internet-agent': TOKEN } : { ...TAILNET, ...(as ? { 'x-fn-internet-agent': as } : {}) }),
      ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-fn-internet': '1' }),
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { const text = Buffer.concat(chunks).toString(); let json; try { json = JSON.parse(text); } catch { /* Not JSON. */ } resolve({ status: response.statusCode, json }); });
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const pair = async canApprove => {
    const { json: { code } } = await call('/agent/devices/pairing', { method: 'POST', body: { canApprove } });
    return (await call('/agent/devices/pair', { method: 'POST', body: { code }, as: null })).json.token;
  };
  return { service, agent, call, pair };
}

const ids = response => response.json.items.map(item => item.id);

test('a paired phone gets a handful it can send, the same for the same seed, and rotated by what it showed', async t => {
  const { call, pair } = await serve(t);
  const phone = await pair(true);
  const first = await call('/agent/samples?seed=7', { as: phone });
  assert.equal(first.status, 200);
  assert.equal(first.json.items.length, 4);
  const allowed = new Map(deviceSamples(true).map(sample => [sample.id, sample.text]));
  for (const item of first.json.items) {
    assert.deepEqual(Object.keys(item).sort(), ['id', 'text']);
    assert.equal(item.text, allowed.get(item.id), `${item.id} is one a phone can do`);
  }
  assert.deepEqual(ids(await call('/agent/samples?seed=7', { as: phone })), ids(first), 'the same seed gives the same few');
  const next = await call(`/agent/samples?seed=7&shown=${ids(first).join(',')}`, { as: phone });
  assert.equal(next.json.items.filter(item => ids(first).includes(item.id)).length, 0, 'what was just shown waits its turn');
  assert.equal((await call('/agent/samples?seed=7&limit=2', { as: phone })).json.items.length, 2);
  assert.equal((await call('/agent/samples', { as: null })).status, 401, 'not without pairing');
});

test('a device that can\'t approve gets nothing whose words must be the person\'s, and nothing only the window can do', async t => {
  const { call, pair } = await serve(t);
  const program = await pair(false);
  const allowed = new Set(deviceSamples(false).map(sample => sample.id));
  const windowOnly = new Set(CHAT_SAMPLES.filter(sample => sample.needsWindow).map(sample => sample.id));
  const person = new Set(CHAT_SAMPLES.filter(sample => sample.needsPerson).map(sample => sample.id));
  let shown = [];
  for (let seed = 0; seed < 12; seed += 1) {
    const got = ids(await call(`/agent/samples?seed=${seed}&shown=${shown.join(',')}`, { as: program }));
    assert.equal(got.length, 4);
    for (const id of got) {
      assert.ok(allowed.has(id) && !windowOnly.has(id) && !person.has(id), id);
    }
    shown = [...got, ...shown].slice(0, 40);
  }
});

test('the request says which agent will answer, and only a web search on its plan offers the web', async t => {
  const plan = new ScriptedRuntime([], { id: 'claude-code', name: 'Claude Code' });
  const key = new ScriptedRuntime([], { id: 'codex', name: 'Codex', method: 'api-key' });
  const { call, pair } = await serve(t, [plan, key]);
  const phone = await pair(true);
  const web = id => CHAT_SAMPLES.find(sample => sample.id === id).kind === 'web';
  const seen = async runtime => {
    const found = new Set();
    let shown = [];
    for (let seed = 0; seed < 16; seed += 1) {
      const got = ids(await call(`/agent/samples?runtime=${runtime}&seed=${seed}&shown=${shown.join(',')}&limit=6`, { as: phone }));
      got.forEach(id => found.add(id));
      shown = [...got, ...shown].slice(0, 40);
    }
    return [...found];
  };
  assert.ok((await seen('claude-code')).some(web), 'a plan that pays for its own searches');
  assert.ok(!(await seen('codex')).some(web), 'not where each search is charged');
});

test('bad requests are refused', async t => {
  const { call } = await serve(t);
  for (const path of ['runtime=nope', 'seed=-1', 'seed=4294967296', 'seed=x', 'limit=0', 'limit=7', 'shown=Not%20an%20id', `shown=${Array.from({ length: 61 }, (_, i) => `a${i}`).join(',')}`, 'other=1']) {
    assert.equal((await call(`/agent/samples?${path}`)).status, 400, path);
  }
  assert.equal((await call('/agent/samples', { method: 'POST', body: {} })).status, 405);
  assert.equal((await call('/agent/samples')).status, 200, 'this computer may ask too');
});
