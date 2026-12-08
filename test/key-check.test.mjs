import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keyedRequest, ProviderBusyError, ProviderRefusedError, ProviderUnavailableError } from '../dist/connectors/api-http.js';
import { InternetService } from '../dist/core/service.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { KEY_PROVIDERS } from '../dist/core/providers.js';
import { KEY_CHECKS } from '../dist/core/key-check.js';
import { otherDevice } from './fixtures/other-device.mjs';

// Every answer here comes from a stand-in, so no test asks a real company about a key.
const keyFor = ({ id }) => `synthetic-${id}-key-123456`;
const tailnet = { 'x-forwarded-for': '100.64.0.1' };

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-key-check-'));
  const service = new InternetService(join(dir, 'data'), [], { now: () => Date.parse('2026-11-25T12:00:00Z') });
  service.credentialUsePrivateFiles?.();
  const asked = [];
  let answer = () => ({});
  service.keyedFetcher = async (provider, url, options) => { asked.push({ provider, url, options }); return answer(provider, url, options); };
  const server = createWebServer(service, {});
  const device = await otherDevice(service);
  t.after(async () => {
    await closeWebServer(server);
    service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  const call = (path, { method = 'POST', json = {}, headers = { 'x-fn-internet': '1' } } = {}) => new Promise((resolve, reject) => {
    const body = JSON.stringify(json);
    const req = http.request({ hostname: '127.0.0.1', port, path: `/api/v1${path}`, method, agent: false, headers: {
      'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers, ...(headers.tailnet ? { ...tailnet, ...device } : {}),
    } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); resolve({ status: res.statusCode, text, data: text ? JSON.parse(text) : undefined }); });
    });
    req.on('error', reject);
    req.end(body);
  });
  for (const provider of KEY_PROVIDERS) service.credentialSet(provider.credentialId, keyFor(provider));
  return { service, call, asked, answer: next => { answer = next; } };
}

const refusal = (status, body) => () => { throw new ProviderRefusedError(`Provider returned HTTP ${status}.`, status, body); };

test('each check goes to its own company\'s free read, and the table lets it', () => {
  const free = { anthropic: 'https://api.anthropic.com/v1/models', brave: 'https://api.search.brave.com/res/v1/web/search', firecrawl: 'https://api.firecrawl.dev/v2/team/credit-usage', perplexity: 'https://api.perplexity.ai/v1/models', elevenlabs: 'https://api.elevenlabs.io/v1/user/subscription', openai: 'https://api.openai.com/v1/models', xai: 'https://api.x.ai/v1/api-key' };
  assert.deepEqual(Object.fromEntries(Object.entries(KEY_CHECKS).map(([id, check]) => [id, check.url])), free);
  for (const provider of KEY_PROVIDERS) {
    const request = keyedRequest(provider.id, free[provider.id], { apiKey: keyFor(provider) });
    assert.equal(request.method, 'GET', provider.id);
    assert.equal(request.body, undefined, provider.id);
    assert.equal(request.url.search, '', 'Brave gets no words, so it has nothing to charge for');
    assert.equal(Object.values(request.headers).filter(value => value.includes(keyFor(provider))).length, 1, provider.id);
    // A check address can't carry a key to another company.
    for (const other of KEY_PROVIDERS.filter(entry => entry.id !== provider.id))
      assert.throws(() => keyedRequest(provider.id, free[other.id], { apiKey: keyFor(provider) }), /not allowed/, `${provider.id} to ${other.id}`);
  }
  assert.equal(keyedRequest('elevenlabs', free.elevenlabs, { apiKey: 'synthetic-eleven-123456' }).headers['xi-api-key'], 'synthetic-eleven-123456');
  const anthropicHeaders = keyedRequest('anthropic', free.anthropic, { apiKey: 'synthetic-anthropic-123456' }).headers;
  assert.equal(anthropicHeaders['x-api-key'], 'synthetic-anthropic-123456');
  assert.equal(anthropicHeaders['anthropic-version'], '2023-06-01');
});

test('a key that works says so, with what is left where the company says', async t => {
  const { call, asked, answer } = await fixture(t);
  answer((provider) => provider === 'firecrawl' ? { success: true, data: { remainingCredits: 1640, planCredits: 3000 } }
    : provider === 'elevenlabs' ? { character_count: 1800, character_limit: 10000, tier: 'free' }
      : provider === 'xai' ? { api_key_blocked: false, api_key_disabled: false, team_blocked: false, name: 'synthetic' }
        : provider === 'brave' ? refusal(422, { error: { code: 'VALIDATION' } })() : { data: [] });
  for (const provider of KEY_PROVIDERS) {
    const result = await call(`/providers/${provider.id}/test`);
    assert.equal(result.status, 200, provider.id);
    assert.equal(result.data.outcome, 'works', provider.id);
    assert.equal(result.data.id, provider.id);
    assert.equal(result.data.checkedAt, '2026-11-25T12:00:00.000Z');
    assert.match(result.data.message, new RegExp(`^${provider.company} accepted the key\\.`));
    assert.equal(result.text.includes(keyFor(provider)), false, 'the key never comes back');
  }
  assert.deepEqual(asked.map(entry => [entry.provider, entry.url]), KEY_PROVIDERS.map(provider => [provider.id, KEY_CHECKS[provider.id].url]));
  for (const entry of asked) {
    assert.equal(entry.options.apiKey, keyFor({ id: entry.provider }));
    assert.equal(entry.options.keepRefusal, true);
    assert.equal(entry.options.body, undefined);
  }
  const firecrawl = await call('/providers/firecrawl/test');
  assert.equal(firecrawl.data.message, 'Firecrawl accepted the key. It has 1,640 of 3,000 credits left.');
  const eleven = await call('/providers/elevenlabs/test');
  assert.equal(eleven.data.message, 'ElevenLabs accepted the key. It has 8,200 of 10,000 characters left this period.');
});

test('each refusal says what it means, and never that a wrong key works', async t => {
  const { service, answer } = await fixture(t);
  const cases = [
    ['brave', refusal(422, { error: { code: 'SUBSCRIPTION_TOKEN_INVALID' } }), 'refused'],
    ['brave', refusal(422, { error: { code: 'SOMETHING_NEW' } }), 'unclear'],
    ['brave', refusal(422, undefined), 'unclear'],
    ['brave', refusal(401, undefined), 'refused'],
    ['xai', refusal(400, { code: 'invalid-argument' }), 'refused'],
    ['xai', () => ({ api_key_disabled: true }), 'refused'],
    ['xai', () => ({ api_key_blocked: true }), 'refused'],
    ['xai', () => ({ team_blocked: true }), 'refused'],
    ['openai', refusal(401, { error: { code: 'invalid_api_key' } }), 'refused'],
    ['elevenlabs', refusal(401, { detail: { status: 'invalid_api_key' } }), 'refused'],
    ['elevenlabs', refusal(401, { detail: { status: 'missing_permissions' } }), 'works'],
    ['firecrawl', refusal(402, undefined), 'no_credit'],
    ['perplexity', refusal(404, undefined), 'unclear'],
    ['perplexity', () => { throw new ProviderBusyError('Provider returned HTTP 429.', 429); }, 'limited'],
    ['openai', () => { throw new ProviderUnavailableError('Provider request failed.'); }, 'unavailable'],
    ['openai', () => { throw new Error('Provider request timed out.'); }, 'unavailable'],
  ];
  for (const [id, reply, outcome] of cases) {
    answer(reply);
    const result = await service.providerKeyTest(id);
    assert.equal(result.outcome, outcome, `${id} ${reply}`);
    assert.equal(JSON.stringify(result).includes(keyFor({ id })), false);
  }
  answer(refusal(401, undefined));
  assert.match((await service.providerKeyTest('openai')).message, /restricted key also needs permission to read models/);
  answer(refusal(401, { detail: { status: 'missing_permissions' } }));
  assert.match((await service.providerKeyTest('elevenlabs')).message, /isn't allowed to read your subscription/);
});

test('only this computer tests a key, one at a time, and only a saved one', async t => {
  const { service, call, asked, answer } = await fixture(t);
  const before = asked.length;
  const elsewhere = await call('/providers/openai/test', { headers: { 'x-fn-internet': '1', tailnet: '1' } });
  assert.equal(elsewhere.status, 403);
  assert.equal(elsewhere.data.code, 'this_computer_only');
  const unmarked = await call('/providers/openai/test', { headers: {} });
  assert.equal(unmarked.status, 403);
  assert.equal(unmarked.data.code, 'marker_missing');
  assert.equal((await call('/providers/youtube/test')).status, 400);
  assert.equal((await call('/providers/openai/test', { json: { key: 'synthetic' } })).status, 400);
  assert.equal((await call('/providers/openai/test', { method: 'GET' })).status, 405);
  assert.equal(asked.length, before, 'nothing was sent for a refused request');

  service.credentialRemove('openai.apiKey');
  const missing = await call('/providers/openai/test');
  assert.equal(missing.status, 409);
  assert.equal(missing.data.code, 'not_set_up');

  let release;
  answer(() => new Promise(resolve => { release = () => resolve({ data: [] }); }));
  const first = call('/providers/perplexity/test');
  while (!release) await new Promise(resolve => setTimeout(resolve, 5));
  const second = await call('/providers/perplexity/test');
  assert.equal(second.status, 409);
  assert.equal(second.data.code, 'busy');
  release();
  assert.equal((await first).data.outcome, 'works');
});
