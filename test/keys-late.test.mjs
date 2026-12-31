// First, so that nothing here can reach a real store, however this file is run.
import './no-os-store.mjs';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { Agent } from '../dist/core/agent.js';
import { LocalModelRuntime } from '../dist/core/agent-local.js';
import { ClaudeCodeRuntime } from '../dist/core/agent-claude.js';
import { CredentialsUnavailable } from '../dist/core/credentials.js';
import { InternetService } from '../dist/core/service.js';
import { Threads } from '../dist/core/threads.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

// The app starts while the system store's prompt is still open, as after an update that has to be approved, and a person
// answers it a little later. Whatever was told "locked" in between has to find out.

const KEY = 'sk-lm-synthetic-key-12345';
const local = (hour, minute = 0) => new Date(2026, 10, 2, hour, minute).getTime();

function store() {
  const entries = new Map();
  let open = null;
  const keys = {
    backend: 'keychain',
    /** From now on nothing is handed over until the function this gives back is called. */
    hold() { let answer; open = new Promise(resolve => { answer = resolve; }); return () => { open = null; answer(); }; },
    async get(name) { await open; return entries.get(name) ?? null; },
    async set(name, value) { entries.set(name, value); },
    async remove(name) { return entries.delete(name); },
  };
  return keys;
}

async function modelServer(t) {
  const server = http.createServer((req, res) => {
    const known = req.headers.authorization === `Bearer ${KEY}`;
    if (!known) { res.writeHead(401).end(); return; }
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'small:1b' }] })); return; }
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: {"choices":[{"delta":{"content":"Nothing new."}}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}/v1`;
}

const localRuntime = service => new LocalModelRuntime({ source: { config: () => service.localModelSettings(), apiKey: () => service.localModelApiKeyStatus(), generation: () => service.localModelGeneration() } });

/** A library with keys saved, opened again by a program the store hasn't answered yet. */
async function waiting(t, { connectors = [], at = local(6), prepare = async () => {}, runtimes = service => [localRuntime(service)] } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fn-keys-late-')));
  // One hook, closing the library before its folder goes: Windows won't remove an open database, and a hook that throws
  // skips the ones after it, which would leave the library open and the file running.
  let release = () => {};
  let opened = null;
  t.after(() => { release(); opened?.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const clock = { now: at };
  const keyStore = store();
  const open = () => {
    const service = new InternetService(root, connectors, { keyStore, now: () => clock.now });
    return { service, agent: new Agent(service, { runtimes: runtimes(service), now: () => clock.now }) };
  };
  const before = open();
  try {
    await before.agent.updateLocalModelConfig({ baseUrl: await modelServer(t), apiKey: KEY });
    await prepare(before);
  } finally { before.service.close(); }
  const approve = keyStore.hold();
  release = approve;
  const { service, agent } = open();
  opened = service;
  await service.credentialsReady(20);
  assert.equal(service.credentialStatus().keys.state, 'waiting');
  return { service, agent, clock, keyStore, async approve() { approve(); await service.credentialsReady(5_000); assert.equal(service.credentialStatus().keys.state, 'encrypted'); } };
}

test('a local model that was asked about while its key was locked is ready as soon as the key is', async t => {
  const { agent, approve } = await waiting(t);
  assert.equal((await agent.status()).runtimes[0].ready, false);
  assert.deepEqual(await agent.models({ runtime: 'local-model' }), { runtime: 'local-model', available: false, items: [] });
  assert.match((await agent.localModelConfig()).status.problem, /locked/);

  await approve();
  assert.equal((await agent.localModelConfig()).status.problem, null, 'Settings doesn\'t repeat what it was told before');
  const [status] = (await agent.status()).runtimes;
  assert.deepEqual([status.ready, status.problem], [true, null]);
  assert.deepEqual((await agent.models({ runtime: 'local-model' })).items.map(item => item.id), ['small:1b']);
  assert.deepEqual((await agent.localModelConfig()).status.models, ['small:1b']);
});

test('an automation due while its agent\'s key is locked keeps its turn, and one that needs no key still runs', async t => {
  const codex = new ScriptedRuntime([[{ say: 'Done.' }]], { id: 'codex', name: 'Codex' });
  const { agent, clock, approve } = await waiting(t, {
    runtimes: service => [codex, localRuntime(service)],
    prepare: async ({ agent }) => {
      agent.createAutomation({ name: 'Local', instruction: 'What is new?', hours: [7], runtime: 'local-model' });
      agent.createAutomation({ name: 'Plan', instruction: 'What is new?', hours: [8], runtime: 'codex' });
    },
  });
  const named = name => agent.listAutomations().items.find(item => item.name === name);
  const { signal } = new AbortController();
  clock.now = local(9);

  assert.ok(await agent.runDueAutomation(signal));
  assert.ok(named('Plan').lastSuccessAt, 'the later one, which needs no key');
  assert.equal(await agent.runDueAutomation(signal), null);
  assert.equal(named('Local').lastRunAt, null, 'not used up');
  assert.match(named('Local').lastError, /locked\. It runs once saved keys open/);
  await assert.rejects(agent.startAutomation(named('Local').id, signal), /locked/);
  assert.equal(named('Local').lastRunAt, null, 'nor by asking for it');

  await approve();
  assert.ok(await agent.runDueAutomation(signal));
  assert.ok(named('Local').lastSuccessAt);
  assert.equal(named('Local').lastError, null);
  assert.equal(await agent.runDueAutomation(signal), null, 'once');
});

test('Claude with a locked API key isn\'t signed out, and scheduled work waits rather than going to another agent', async t => {
  const codex = new ScriptedRuntime([[{ say: 'Done.' }]], { id: 'codex', name: 'Codex' });
  const claude = signedIn => service => new ClaudeCodeRuntime({
    workDirectory: tmpdir(), apiKey: () => service.claudeApiKey(), apiKeyLocked: () => service.claudeApiKeyLocked(),
    detector: { status: async () => ({ items: [{ id: 'claude', installed: true, path: '/synthetic/claude', version: null, problem: null, signedIn, method: signedIn ? 'subscription' : null, plan: null }] }), launch: () => null },
  });
  const f = await waiting(t, {
    runtimes: service => [claude(false)(service), codex],
    prepare: async ({ service, agent }) => {
      await service.prepareCredentials();
      service.credentialSet('anthropic.apiKey', 'sk-ant-synthetic-key-123456789');
      agent.createAutomation({ name: 'Any', instruction: 'What is new?', hours: [7] });
    },
  });
  const [status] = (await f.agent.status()).runtimes;
  assert.equal(status.ready, false);
  assert.match(status.problem, /Anthropic API key is locked/);
  f.clock.now = local(9);
  assert.equal(await f.agent.runDueAutomation(new AbortController().signal), null);
  assert.equal(codex.inputs.length, 0, 'the first choice is only waiting');

  await f.approve();
  assert.equal((await f.agent.status()).runtimes[0].method, 'apiKey');
});

test('what a scheduled refresh left because keys were locked is collected once they open, not hours later', async t => {
  const collected = [];
  const connector = (id, required) => ({
    id, name: id, description: 'Synthetic', configSchema: z.looseObject({}),
    ...(required ? { credentials: [{ id: 'youtube.apiKey', label: 'Key', description: 'Synthetic', setupUrl: 'https://example.com/setup', required }] } : {}),
    sync: async () => { collected.push(id); return { items: [] }; },
  });
  const { service, clock, approve } = await waiting(t, {
    connectors: [connector('rss', false), connector('keyed', true)],
    prepare: async ({ service }) => {
      service.credentialSet('youtube.apiKey', 'synthetic-YouTube-key123456789');
      service.sourceAdd({ connectorId: 'rss', name: 'Synthetic feed', config: {} });
      service.sourceAdd({ connectorId: 'keyed', name: 'Synthetic keyed', config: {} });
    },
  });
  // Two days on, so a slot has passed since these sources were added.
  clock.now = Date.now() + 2 * 86_400_000;
  const server = createWebServer(service, { refreshHours: [7, 12, 19] });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const until = async (done, what) => { for (let tries = 0; !done(); tries++) { assert.ok(tries < 200, what); await new Promise(resolve => setTimeout(resolve, 25)); } };
  await until(() => service.refreshRuns().items.length === 1, 'the missed refresh runs at once');
  assert.deepEqual(collected, ['rss']);

  await approve();
  await until(() => collected.length === 2, 'the rest follows without waiting for noon');
  await until(() => service.refreshRuns().items.length === 2, 'and is a refresh of its own');
  assert.deepEqual(collected, ['rss', 'keyed'], 'and the feed isn\'t asked twice');
});

test('a transcript or a conversation that needs a locked key says it\'s locked, not that nothing is set up', async t => {
  const podcast = { id: 'podcast', name: 'Podcasts', description: 'Synthetic', configSchema: z.strictObject({ url: z.string() }), sync: async () => ({ items: [{ externalId: 'ep-1', url: 'https://feeds.example.org/ep-1', title: 'Synthetic episode', kind: 'article', publishedAt: '2026-11-01T10:00:00.000Z', podcast: { audioUrl: 'https://cdn.example.org/ep-1.mp3', mime: 'audio/mpeg', bytes: 4096, duration: 1800, transcripts: [] } }] }) };
  let episode;
  const { service } = await waiting(t, {
    connectors: [podcast],
    prepare: async ({ service }) => {
      service.credentialSet('elevenlabs.apiKey', 'synthetic-elevenlabs-key-999999');
      const source = service.sourceAdd({ connectorId: 'podcast', name: 'Signal Cast', config: { url: 'https://feeds.example.org/signal.xml' } });
      await service.sync(source.id);
      [episode] = service.store.itemList({ sourceId: source.id, limit: 1, offset: 0 }).items;
      // Asked for, and then the app was closed for its update.
      service.store.settingSet(`podcast.provider.${episode.id}`, 'elevenlabs');
      service.store.podcasts.enqueue(episode.id, 'transcript', false);
    },
  });
  service.podcasts.scans = false;
  await service.podcasts.start();
  await service.podcasts.settled();
  assert.match(service.podcasts.episode(episode.id).detail.jobs.find(job => job.kind === 'transcript').error, /^ElevenLabs can't be used while its saved key is locked/);

  const post = { id: 'post', kind: 'post', connectorId: 'mastodon', externalId: '1' };
  const threads = access => new Threads({ item: () => post, connector: () => ({ id: 'mastodon', name: 'Mastodon', thread: async () => assert.fail('nothing to read with') }), target: () => ({ ref: '1' }), access, held: () => new Map(), removed: () => new Set(), now: Date.now });
  assert.match((await threads(async () => { throw new CredentialsUnavailable('Locked.'); }).load('post')).error, /^Saved keys are locked/);
  assert.match((await threads(async () => null).load('post')).error, /isn't connected/);
});
