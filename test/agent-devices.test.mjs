import test from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { createXConnector } from '../dist/connectors/x.js';
import { xFeedSettings } from '../dist/core/x-feed.js';
import { InternetService } from '../dist/core/service.js';
import { TOOLS } from '../dist/core/tools.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { runCli } from '../dist/adapters/cli.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';
import { plainLibrary } from './fixtures/plain-library.mjs';

const TOKEN = 'a'.repeat(43);
const TAIL_HOST = 'reader.tailtest.ts.net:8444';
const TAILNET = { host: TAIL_HOST, 'x-forwarded-for': '100.64.0.2' };
const LEVEL_APPLY = { decision: 'apply' };

function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'li-devices-'))));
  const clock = { now: Date.now() };
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [{ externalId: 'a', url: 'https://example.com/a', title: 'Old story', kind: 'article', publishedAt: new Date(Date.now() - 40 * 86_400_000).toISOString() }] }) };
  const service = new InternetService(dir, [connector], { now: () => clock.now });
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return { dir, service, clock };
}

async function server(t, service, scripts = [], token = TOKEN) {
  const runtime = new ScriptedRuntime(scripts);
  const agent = new Agent(service, { runtimes: [runtime] });
  const instance = createWebServer(service, { tailscaleOrigin: `https://${TAIL_HOST}`, agent: { service: agent, token } });
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(() => instance.listening ? closeWebServer(instance) : undefined);
  const { port } = instance.address();
  /** With no `as`, this is the app on this computer. `as` is a device's token, from another device on the tailnet. */
  const call = (path, { method = 'GET', body, as, headers = {} } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path: `/api/v1${path}`, method, headers: {
      ...(as === undefined ? { 'x-fn-internet-agent': token } : { ...TAILNET, ...(as ? { 'x-fn-internet-agent': as } : {}) }),
      ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-fn-internet': '1' }),
      ...headers,
    } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => { const text = Buffer.concat(chunks).toString(); let json; try { json = JSON.parse(text); } catch { /* A stream. */ } resolve({ status: response.statusCode, text, json }); });
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
  return { call, runtime, agent, instance, port };
}

async function pair(call, options = {}, name = 'Phone') {
  const { json: { code } } = await call('/agent/devices/pairing', { method: 'POST', body: options });
  const { status, json } = await call('/agent/devices/pair', { method: 'POST', body: { code, name }, as: null });
  assert.equal(status, 201);
  return json;
}

const send = async (call, as, script) => {
  const { json: { id } } = await call('/agent/chats', { method: 'POST', body: {}, as });
  const turn = await call(`/agent/chats/${id}/messages`, { method: 'POST', body: { question: script }, as });
  assert.equal(turn.status, 200, turn.text);
  const events = turn.text.trim().split('\n').map(line => JSON.parse(line));
  return { id, events, proposals: events.filter(event => event.type === 'proposal').map(event => event.proposal) };
};

const decide = (call, proposal, as, extra = {}) => call(`/agent/proposals/${proposal.id}`, { method: 'POST', body: { digest: proposal.digest, ...LEVEL_APPLY, ...extra }, as });

test('without a pairing, another device still gets nothing', async t => {
  const { service } = library(t);
  const { call, runtime } = await server(t, service, [[{ say: 'Nope.' }]]);
  // Being on the tailnet isn't enough for anything, including whether there's an agent here.
  for (const as of [null, 'wrong-token', TOKEN, `fnd_${'a'.repeat(43)}`]) {
    assert.equal((await call('/agent/status', { as })).status, 401, String(as));
    for (const [path, options] of [['/agent/chats', {}], ['/agent/chats', { method: 'POST', body: {} }], ['/agent/chats/x/messages', { method: 'POST', body: { question: 'Hi' } }], ['/agent/chats/x/stop', { method: 'POST', body: {} }], ['/agent/proposals', {}], ['/agent/devices', {}], ['/agent/devices/pairing', { method: 'POST', body: {} }]]) {
      assert.equal((await call(path, { ...options, as })).status, 401, `${path} as ${as}`);
    }
  }
  assert.equal(runtime.inputs.length, 0);
});

test('a code works once, runs out, and only this computer can make one', async t => {
  const { dir, service, clock } = library(t);
  const { call } = await server(t, service);
  assert.equal((await call('/agent/devices/pairing', { method: 'POST', body: {}, as: null })).status, 401);

  const { json: first } = await call('/agent/devices/pairing', { method: 'POST', body: {} });
  assert.match(first.code, /^[0-9A-Z]{5}-[0-9A-Z]{5}$/);
  assert.equal(first.canApprove, false, 'it can\'t approve anything unless someone says so');
  assert.equal((await call('/agent/devices')).json.pairing.expiresAt, first.expiresAt);
  assert.ok(!(await call('/agent/devices')).text.includes(first.code));

  assert.equal((await call('/agent/devices/pair', { method: 'POST', as: null, body: { code: 'ZZZZZ-ZZZZZ' } })).status, 403);
  assert.equal((await call('/agent/devices/pair', { as: null })).status, 405);
  const paired = await call('/agent/devices/pair', { method: 'POST', as: null, body: { code: first.code.toLowerCase().replace('-', ' '), name: 'Phone‮' } });
  assert.equal(paired.status, 201, 'a typed code can differ in case and spacing');
  assert.match(paired.json.token, /^fnd_[A-Za-z0-9_-]{43}$/);
  assert.equal(paired.json.device.name, 'Phone', 'invisible characters are stripped');
  assert.equal((await call('/agent/devices/pair', { method: 'POST', as: null, body: { code: first.code } })).status, 403, 'it works once');
  assert.equal((await call('/agent/devices')).json.pairing, null);

  // Only a hash is kept, privately, and outside the library, so a backup can't bring a device back.
  const file = join(dir, 'credentials', 'agent-devices.secret');
  assert.ok(!readFileSync(file, 'utf8').includes(paired.json.token));
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!(await call('/agent/devices')).text.includes('tokenHash'));

  const { json: late } = await call('/agent/devices/pairing', { method: 'POST', body: {} });
  clock.now += 11 * 60_000;
  assert.equal((await call('/agent/devices/pair', { method: 'POST', as: null, body: { code: late.code } })).status, 403, 'it runs out');
  assert.equal((await call('/agent/devices')).json.pairing, null);

  const { json: guessed } = await call('/agent/devices/pairing', { method: 'POST', body: {} });
  for (let attempt = 0; attempt < 5; attempt++) assert.equal((await call('/agent/devices/pair', { method: 'POST', as: null, body: { code: 'ZZZZZ-ZZZZZ' } })).status, 403);
  assert.equal((await call('/agent/devices/pair', { method: 'POST', as: null, body: { code: guessed.code } })).status, 403, 'too many wrong guesses use it up');

  const { json: replaced } = await call('/agent/devices/pairing', { method: 'POST', body: {} });
  await call('/agent/devices/pairing', { method: 'POST', body: {} });
  assert.equal((await call('/agent/devices/pair', { method: 'POST', as: null, body: { code: replaced.code } })).status, 403, 'a new code replaces the last');
});

test('a device can use chats, and nothing that widens what anyone can reach', async t => {
  const { service } = library(t);
  const { call } = await server(t, service, [[{ say: 'Hello from the agent.' }]]);
  const { token, device } = await pair(call);

  const status = (await call('/agent/status', { as: token })).json;
  assert.equal(status.available, true);
  assert.deepEqual([status.device.id, status.device.canApprove], [device.id, false]);
  assert.equal(status.device.tokenHash, undefined);

  const { id, events } = await send(call, token, 'Hello there');
  assert.ok(events.some(event => event.type === 'text' || event.type === 'delta' || JSON.stringify(event).includes('Hello from the agent.')));
  assert.equal((await call('/agent/chats', { as: token })).json.items.some(chat => chat.id === id), true);
  const chat = (await call(`/agent/chats/${id}`, { as: token })).json;
  assert.match(JSON.stringify(chat), /Hello from the agent\./);
  assert.equal((await call('/agent/chats/search?query=Hello', { as: token })).status, 200);
  assert.equal((await call('/agent/proposals', { as: token })).status, 200);
  assert.equal((await call(`/agent/chats/${id}`, { method: 'PATCH', body: { title: 'Renamed' }, as: token })).json.title, 'Renamed');

  for (const [path, options] of [
    ['/agent/sharing', {}], ['/agent/sharing', { method: 'PATCH', body: { readable: ['rss'] } }],
    ['/agent/sending', {}], ['/agent/sending', { method: 'PATCH', body: { bluesky: true } }], ['/agent/sending/mastodon', { method: 'POST', body: { instance: 'mastodon.example' } }],
    ['/agent/devices', {}], ['/agent/devices/pairing', { method: 'POST', body: { canApprove: true } }], [`/agent/devices/${device.id}`, { method: 'PATCH', body: { canApprove: true } }],
    ['/agent/chats/export', {}], ['/agent/chats/export', { method: 'POST', body: {} }], ['/agent/chats/import', { method: 'POST', body: {} }],
    ['/library/backups', {}], ['/library/backups', { method: 'POST', body: {} }],
  ]) assert.equal((await call(path, { ...options, as: token })).status, 403, `${options.method ?? 'GET'} ${path}`);
  assert.equal((await call('/agent/devices')).json.items[0].canApprove, false, 'it can\'t promote itself');
});

test('a device that can\'t approve counts as a program, and its changes wait for a person', async t => {
  const { service } = library(t);
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Site', config: { key: 'site' } });
  await service.sync();
  const item = service.itemList({ limit: 1 }).items[0];
  const { call, runtime } = await server(t, service, [
    [{ call: { name: 'retention_set', args: { scope: 'source', sourceId: source.id, keep: 7 } } }, { call: { name: 'items_update', args: { id: item.id, saved: true } } }],
  ]);
  const { token } = await pair(call);
  const { proposals } = await send(call, token, 'Keep that site 7 days');
  assert.equal(runtime.results[0].status, 'refused', 'it counts as having read strangers\' words, so it can\'t remove anything');
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].afterReading, true);

  const refused = await decide(call, proposals[0], token);
  assert.equal(refused.json.status, 'unavailable');
  assert.equal(service.itemRead(item.id).saved, false);
  assert.equal((await decide(call, proposals[0], undefined)).json.status, 'applied', 'a person can still apply it, here');
  assert.equal(service.itemRead(item.id).saved, true);
});

test('a device trusted to approve speaks for the person, except for the app itself', async t => {
  const { service } = library(t);
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Site', config: { key: 'site' } });
  await service.sync();
  const { call, runtime } = await server(t, service, [
    [{ call: { name: 'retention_set', args: { scope: 'source', sourceId: source.id, keep: 7 } } }],
    [{ call: { name: 'app_settings', args: { theme: 'dark' } } }],
  ]);
  const { token } = await pair(call, { canApprove: true });
  const removal = await send(call, token, 'Keep that site 7 days');
  assert.equal(runtime.results[0].status, 'pending');
  assert.equal(removal.proposals[0].level, 'removes');
  assert.equal(removal.proposals[0].afterReading, false);
  const applied = await decide(call, removal.proposals[0], token);
  assert.equal(applied.json.status, 'applied');
  assert.equal(service.sourceRead(source.id).retention, 7);

  const settings = await send(call, token, 'Make it dark');
  const claimed = await decide(call, settings.proposals[0], token, { fromWindow: true });
  assert.equal(claimed.json.status, 'unavailable', 'it can\'t claim to be the window');
  assert.equal((await decide(call, settings.proposals[0], undefined, { fromWindow: true })).json.status, 'applied', 'the card stays open for the window');
});

test('a device that can\'t approve can only read, ask, and decline, whoever made the card', async t => {
  const { service } = library(t);
  service.sourceAdd({ connectorId: 'rss', name: 'Site', config: { key: 'site' } });
  await service.sync();
  const item = service.itemList({ limit: 1 }).items[0];
  const save = { call: { name: 'items_update', args: { id: item.id, saved: true } } };
  const { call } = await server(t, service, [[save], [{ say: 'Noted.' }], [{ call: { name: 'note_save', args: { title: 'A', body: 'B' } } }]]);
  const { token } = await pair(call);
  const { json: { id } } = await call('/agent/chats', { method: 'POST', body: {} });
  const fromTheWindow = (await call(`/agent/chats/${id}/messages`, { method: 'POST', body: { question: 'Save this' } })).text.trim().split('\n').map(line => JSON.parse(line)).find(event => event.type === 'proposal').proposal;
  assert.equal(fromTheWindow.afterReading, false);

  const refused = await decide(call, fromTheWindow, token);
  assert.equal(refused.json.status, 'unavailable', 'even one a person\'s clean chat made');
  assert.match(refused.json.message, /read and ask/);
  assert.equal(service.itemRead(item.id).saved, false);

  // Deleting a chat would erase the record of what was applied in it.
  assert.equal((await call(`/agent/chats/${id}`, { method: 'DELETE', headers: { 'x-fn-internet': '1' }, as: token })).status, 403);
  assert.equal((await call(`/agent/chats/${id}`)).status, 200);

  assert.equal((await decide(call, fromTheWindow, token, { decision: 'decline' })).json.status, 'declined');

  const { token: trusted } = await pair(call, { canApprove: true }, 'Laptop');
  assert.equal((await call(`/agent/chats/${id}`, { method: 'DELETE', headers: { 'x-fn-internet': '1' }, as: trusted })).status, 200);
});

test('even a device that can approve can\'t raise X\'s allowance above $1', async t => {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'li-devices-x-'))));
  const api = async value => {
    const url = new URL(value);
    if (url.pathname === '/2/users/me') return { data: { id: '123', username: 'fixture', name: 'Fixture' } };
    if (url.pathname.endsWith('/following')) return { data: [{ id: '1', username: 'avery', name: 'Avery' }] };
    throw new Error(`Unexpected request to ${value}`);
  };
  const service = new InternetService(dir, [createXConnector(api)], { apiFetcher: api, tokenFetcher: async () => ({ token_type: 'bearer', access_token: 'synthetic', refresh_token: 'synthetic-refresh', expires_in: 3_600_000, scope: 'tweet.read users.read follows.read offline.access' }) });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const callback = 'http://127.0.0.1:4317/api/v1/accounts/x/callback';
  service.accountConfigure('x', { clientId: 'synthetic-client', clientSecret: 'synthetic-client-secret' });
  const { state } = service.accountAuthorize('x', callback);
  await service.accountCallback('x', { state, code: 'synthetic' }, callback);
  await service.accountImport('x');
  service.xFeedConfigure({ ...xFeedSettings.parse({}), enabled: true, activateFollows: true });
  const raise = dailyBudgetCents => [{ call: { name: 'x_feed_settings', args: { dailyBudgetCents } } }];
  const { call } = await server(t, service, [raise(10_000), raise(50)]);
  const { token } = await pair(call, { canApprove: true });
  const allowance = () => service.xAllowance().settings.dailyBudgetCents;

  const high = (await send(call, token, 'Raise the X allowance')).proposals[0];
  const refused = await decide(call, high, token);
  assert.equal(refused.json.status, 'unavailable');
  assert.match(refused.json.message, /computer running fn internet/);
  assert.equal(allowance(), 100);
  assert.equal((await decide(call, high, undefined)).json.status, 'applied', 'the card stays open for this computer');
  assert.equal(allowance(), 10_000);

  const low = (await send(call, token, 'Lower the X allowance')).proposals[0];
  assert.equal((await decide(call, low, token)).json.status, 'applied');
  assert.equal(allowance(), 50);
});

test('changing or removing a device takes effect on its next request, and a pairing outlasts a restart', async t => {
  const { service } = library(t);
  const first = await server(t, service, [[{ say: 'One.' }]]);
  const { token, device } = await pair(first.call);
  await first.instance.close();
  const { call } = await server(t, service, [], 'b'.repeat(43));
  assert.equal((await call('/agent/status', { as: token })).json.available, true, 'its token survives a new server token');
  assert.equal((await call(`/agent/devices/${device.id}`, { method: 'PATCH', body: { canApprove: true } })).json.canApprove, true);
  assert.equal((await call('/agent/status', { as: token })).json.device.canApprove, true);

  assert.equal((await call(`/agent/devices/${device.id}`, { method: 'PATCH', body: { name: 'Old phone' } })).json.name, 'Old phone');
  assert.equal((await call('/agent/devices/nope', { method: 'PATCH', body: { canApprove: true } })).status, 404);

  const other = await pair(call, {}, 'Tablet');
  assert.equal((await call(`/agent/devices/${device.id}`, { method: 'DELETE', headers: { 'x-fn-internet': '1' }, as: other.token })).status, 403, 'a device can only remove itself');
  assert.equal((await call(`/agent/devices/${other.device.id}`, { method: 'DELETE', headers: { 'x-fn-internet': '1' }, as: other.token })).status, 200);
  assert.equal((await call('/agent/status', { as: other.token })).status, 401);

  assert.equal((await call(`/agent/devices/${device.id}`, { method: 'DELETE', headers: { 'x-fn-internet': '1' } })).status, 200);
  assert.equal((await call('/agent/status', { as: token })).status, 401);
  assert.equal((await call('/agent/chats', { as: token })).status, 401);
  assert.deepEqual((await call('/agent/devices')).json.items, []);
});

const until = async (check, what) => {
  for (let tries = 0; tries < 200; tries++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.fail(`Timed out waiting for ${what}.`);
};

test('a device can lose its connection without losing the answer, and stop a turn by asking', async t => {
  const { service } = library(t);
  const { call, runtime, port } = await server(t, service, [[{ say: 'Part one.' }, { hang: true }]]);
  const { token } = await pair(call);
  const { json: { id } } = await call('/agent/chats', { method: 'POST', body: {}, as: token });

  await new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port, path: `/api/v1/agent/chats/${id}/messages`, method: 'POST', headers: { ...TAILNET, 'x-fn-internet-agent': token, 'content-type': 'application/json', 'x-fn-internet': '1' } }, response => {
      response.once('data', () => { request.destroy(); resolve(); });
    });
    request.on('error', () => undefined);
    request.once('timeout', reject);
    request.end(JSON.stringify({ question: 'Tell me something long' }));
  });
  await until(async () => /Part one\./.test((await call(`/agent/chats/${id}`, { as: token })).text), 'the stored answer');
  assert.equal(runtime.stopped, 0, 'losing the connection did not stop it');
  assert.equal((await call('/agent/status', { as: token })).json.busy, true);

  const other = await pair(call, { canApprove: true }, 'Tablet');
  assert.equal((await call(`/agent/chats/${id}/stop`, { method: 'POST', body: {}, as: other.token })).status, 403, 'a device can only stop what it started');
  assert.equal(runtime.stopped, 0);

  assert.deepEqual((await call(`/agent/chats/${id}/stop`, { method: 'POST', body: {}, as: token })).json, { stopped: true });
  await until(() => runtime.stopped === 1, 'the turn to stop');
  await until(async () => (await call('/agent/status', { as: token })).json.busy === false, 'the agent to be free');
  assert.deepEqual((await call(`/agent/chats/${id}/stop`, { method: 'POST', body: {}, as: token })).json, { stopped: false });
  const stored = (await call(`/agent/chats/${id}`, { as: token })).json.messages.items.at(-1);
  assert.equal(stored.text, 'Part one.', 'what was said is kept');
  assert.equal(stored.error, 'Stopped before finishing.', 'and it can\'t be mistaken for a finished answer');
});

const dropped = (port, path, headers, question) => new Promise(resolve => {
  const request = http.request({ hostname: '127.0.0.1', port, path: `/api/v1${path}`, method: 'POST', headers: { 'content-type': 'application/json', 'x-fn-internet': '1', ...headers } }, response => {
    response.once('data', () => { request.destroy(); resolve(); });
  });
  request.on('error', () => undefined);
  request.end(JSON.stringify({ question }));
});

test('this computer can stop an abandoned turn, and removing a device stops its turn', async t => {
  const { service } = library(t);
  const { call, runtime, port } = await server(t, service, [[{ say: 'One.' }, { hang: true }], [{ say: 'Two.' }, { hang: true }], [{ say: 'Three.' }]]);
  const { token, device } = await pair(call);
  const tailnet = { ...TAILNET, 'x-fn-internet-agent': token };
  const chat = async () => (await call('/agent/chats', { method: 'POST', body: {}, as: token })).json.id;

  await dropped(port, `/agent/chats/${await chat()}/messages`, tailnet, 'First');
  assert.equal((await call('/agent/stop', { method: 'POST', body: {}, as: token })).status, 403, 'not from a device');
  const blocked = await call('/agent/chats', { method: 'POST', body: {} });
  assert.equal((await call(`/agent/chats/${blocked.json.id}/messages`, { method: 'POST', body: { question: 'Are you there?' } })).status, 409);
  assert.deepEqual((await call('/agent/stop', { method: 'POST', body: {} })).json, { stopped: true });
  await until(() => runtime.stopped === 1, 'the first turn to stop');
  await until(async () => (await call('/agent/status')).json.busy === false, 'the agent to be free');
  assert.deepEqual((await call('/agent/stop', { method: 'POST', body: {} })).json, { stopped: false });

  await dropped(port, `/agent/chats/${await chat()}/messages`, tailnet, 'Second');
  assert.equal((await call(`/agent/devices/${device.id}`, { method: 'DELETE', headers: { 'x-fn-internet': '1' } })).status, 200);
  await until(() => runtime.stopped === 2, 'the removed device\'s turn to stop');
});

test('a paired device can stop its own approved web search continuation, and another device cannot', async t => {
  const { service } = library(t);
  service.credentialSet('brave.apiKey', 'brave-test-key-1234567890');
  service.keyedFetcher = async () => ({
    web: { results: [{ title: 'AP Coverage', url: 'https://apnews.com/article/1', description: 'Report.' }] },
  });

  const { call, runtime } = await server(t, service, [
    [{ call: { name: 'web_search', args: { provider: 'brave', query: 'rocket launch updates' } } }, { say: 'Approve search.' }],
    [{ say: 'Summarizing' }, { hang: true }],
    [{ call: { name: 'web_search', args: { provider: 'brave', query: 'second rocket launch' } } }, { say: 'Approve second search.' }],
    [{ say: 'Summarizing two' }, { hang: true }],
  ]);
  const owner = await pair(call, { canApprove: true }, 'Phone');
  const other = await pair(call, { canApprove: true }, 'Tablet');

  // First search: approving device can stop its own continuation, another device receives 403.
  const first = await send(call, owner.token, 'Use Brave to search for coverage of the orbital mission');
  assert.equal(first.proposals.length, 1);
  const applied = await decide(call, first.proposals[0], owner.token);
  assert.equal(applied.status, 200);
  assert.equal(applied.json.status, 'applied');
  assert.ok(applied.json.continuationMessageId);
  await until(async () => (await call('/agent/status', { as: owner.token })).json.busy === true, 'continuation running');

  const stoppedBeforeOther = runtime.stopped;
  assert.equal((await call(`/agent/chats/${first.id}/stop`, { method: 'POST', body: {}, as: other.token })).status, 403, 'another device cannot stop an approved continuation');
  assert.equal(runtime.stopped, stoppedBeforeOther);

  const stopped = await call(`/agent/chats/${first.id}/stop`, { method: 'POST', body: {}, as: owner.token });
  assert.equal(stopped.status, 200);
  assert.deepEqual(stopped.json, { stopped: true });
  await until(() => runtime.stopped === stoppedBeforeOther + 1, 'owner device stops its continuation');
  await until(async () => (await call('/agent/status', { as: owner.token })).json.busy === false, 'agent idle after stop');

  // Second search: revoking the device stops its running approved continuation.
  const second = await send(call, owner.token, 'Use Brave to search for follow-up coverage on the orbital mission');
  assert.equal(second.proposals.length, 1);
  const appliedTwo = await decide(call, second.proposals[0], owner.token);
  assert.equal(appliedTwo.status, 200);
  assert.equal(appliedTwo.json.status, 'applied');
  await until(async () => (await call('/agent/status', { as: owner.token })).json.busy === true, 'second continuation running');

  const stoppedBeforeRevoke = runtime.stopped;
  assert.equal((await call(`/agent/devices/${owner.device.id}`, { method: 'DELETE', headers: { 'x-fn-internet': '1' } })).status, 200);
  await until(() => runtime.stopped === stoppedBeforeRevoke + 1, 'removing the device stops its approved continuation');
  await until(async () => (await call('/agent/status')).json.busy === false, 'agent idle after device removal');
});

test('a stuck lock doesn\'t hold a device up, and a damaged record admits no one and says so', async t => {
  const { dir, service } = library(t);
  const { call } = await server(t, service);
  const { token } = await pair(call);
  const lock = join(dir, 'credentials', 'agent-devices.lock');
  closeSync(openSync(lock, 'w', 0o600));
  const started = Date.now();
  assert.equal((await call('/agent/status', { as: token })).json.available, true);
  assert.ok(Date.now() - started < 2_000, `${Date.now() - started} ms`);
  rmSync(lock);

  const file = join(dir, 'credentials', 'agent-devices.secret');
  const good = readFileSync(file, 'utf8');
  const record = JSON.parse(good);
  for (const damaged of ['{not json', '{"devices":"none"}', JSON.stringify({ ...record, devices: [{ ...record.devices[0], tokenHash: 'short' }] })]) {
    writeFileSync(file, damaged, { mode: 0o600 });
    assert.equal((await call('/agent/status', { as: token })).status, 401, damaged);
    const listed = await call('/agent/devices');
    assert.equal(listed.status, 500, damaged);
    assert.match(listed.json.error, /agent-devices\.secret/, 'it says how to start again');
    assert.equal((await call('/agent/devices/pairing', { method: 'POST', body: {} })).status, 500);
  }
  writeFileSync(file, good, { mode: 0o600 });
  assert.equal((await call('/agent/status', { as: token })).json.available, true);
});

test('a code that hasn\'t been used can be taken back', async t => {
  const { service } = library(t);
  const { call } = await server(t, service);
  const { json: { code } } = await call('/agent/devices/pairing', { method: 'POST', body: {} });
  assert.equal((await call('/agent/devices/pairing', { method: 'DELETE', headers: { 'x-fn-internet': '1' }, as: null })).status, 401);
  assert.equal((await call('/agent/devices/pairing', { method: 'DELETE', headers: { 'x-fn-internet': '1' } })).status, 200);
  assert.equal((await call('/agent/devices')).json.pairing, null);
  assert.equal((await call('/agent/devices/pair', { method: 'POST', as: null, body: { code } })).status, 403);
});

test('the window still stops its turn when it goes away', async t => {
  const { service } = library(t);
  const { call, runtime, port } = await server(t, service, [[{ say: 'Part one.' }, { hang: true }]]);
  const { json: { id } } = await call('/agent/chats', { method: 'POST', body: {} });
  await new Promise(resolve => {
    const request = http.request({ hostname: '127.0.0.1', port, path: `/api/v1/agent/chats/${id}/messages`, method: 'POST', headers: { 'x-fn-internet-agent': TOKEN, 'content-type': 'application/json', 'x-fn-internet': '1' } }, response => {
      response.once('data', () => { request.destroy(); resolve(); });
    });
    request.on('error', () => undefined);
    request.end(JSON.stringify({ question: 'Tell me something long' }));
  });
  await until(() => runtime.stopped === 1, 'the turn to stop');
});

test('no tool can touch a device, and the agent can\'t pair one', () => {
  assert.equal(TOOLS.some(tool => /device|pair/i.test(tool.name)), false);
  assert.equal(TOOLS.some(tool => /web_search_settings|skipConfirmation/i.test(tool.name)), false);
});

test('web search confirmation setting can only be read or changed on this computer', async t => {
  const { service } = library(t);
  const { call } = await server(t, service);
  const approving = await pair(call, { canApprove: true }, 'Phone');

  assert.deepEqual((await call('/agent/web-search')).json, { skipConfirmation: false, skipBrowserConfirmation: false });
  assert.equal((await call('/agent/web-search', { as: approving.token })).status, 403);
  assert.equal((await call('/agent/web-search', { method: 'PATCH', body: { skipConfirmation: true }, as: approving.token })).status, 403);
  assert.equal((await call('/agent/web-search', { method: 'PATCH', body: { skipBrowserConfirmation: true }, as: approving.token })).status, 403);

  const enabled = await call('/agent/web-search', { method: 'PATCH', body: { skipConfirmation: true } });
  assert.equal(enabled.status, 200);
  assert.deepEqual(enabled.json, { skipConfirmation: true, skipBrowserConfirmation: false });
  assert.deepEqual((await call('/agent/web-search')).json, { skipConfirmation: true, skipBrowserConfirmation: false });
  const browserEnabled = await call('/agent/web-search', { method: 'PATCH', body: { skipBrowserConfirmation: true } });
  assert.equal(browserEnabled.status, 200);
  assert.deepEqual(browserEnabled.json, { skipConfirmation: true, skipBrowserConfirmation: true });
  assert.equal((await call('/agent/web-search', { method: 'PATCH', body: { skipConfirmation: 'yes' } })).status, 400);
  assert.equal((await call('/agent/web-search', { method: 'PATCH', body: { skipConfirmation: false, extra: 1 } })).status, 400);

  const disabled = await call('/agent/web-search', { method: 'PATCH', body: { skipConfirmation: false, skipBrowserConfirmation: false } });
  assert.equal(disabled.status, 200);
  assert.deepEqual(disabled.json, { skipConfirmation: false, skipBrowserConfirmation: false });
});

test('the CLI pairs, lists, changes, and removes devices', async t => {
  const { dir, service } = library(t);
  service.close();
  const cli = args => runCli(['--data-dir', dir, ...args]);
  const { code, canApprove } = await cli(['agent', 'pair', '--name', 'Phone']);
  assert.equal(canApprove, false);
  assert.equal((await cli(['agent', 'devices'])).pairing !== null, true);
  const reopened = new InternetService(dir, []);
  let id;
  try { ({ device: { id } } = await reopened.devices().pair({ code })); }
  finally { reopened.close(); }
  assert.equal((await cli(['agent', 'devices'])).items[0].name, 'Phone', 'the name chosen on this computer wins');
  assert.equal((await cli(['agent', 'devices', '--id', id, '--can-approve', 'true'])).canApprove, true);
  await assert.rejects(cli(['agent', 'devices', '--id', id, '--can-approve', 'maybe']), /must be true or false/);
  assert.deepEqual(await cli(['agent', 'devices', '--remove', id]), { deleted: true });
  assert.deepEqual((await cli(['agent', 'devices'])).items, []);
  await assert.rejects(cli(['agent', 'devices', '--remove', id]), /not found/);
  assert.equal((await cli(['agent', 'pair', '--can-approve', 'true'])).canApprove, true);
});
