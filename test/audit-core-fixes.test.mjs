// First, so nothing here can reach a real OS credential store, however this file is run.
import './no-os-store.mjs';
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod/v4';
import { runCli } from '../dist/adapters/cli.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { createBlueskyConnector } from '../dist/connectors/bluesky.js';
import { ProviderBusyError, ProviderRefusedError } from '../dist/connectors/api-http.js';
import { Agent } from '../dist/core/agent.js';
import { GrokRuntime } from '../dist/core/agent-grok.js';
import { blueskyListAddress, blueskyPerson, blueskyPostAddress } from '../dist/core/channel-bluesky.js';
import { XChannel, X_PRICES } from '../dist/core/channel-x.js';
import { ClientLogin, LoginTokenError, QR_GRANT_TYPE } from '../dist/core/client-login.js';
import { DeviceAccess } from '../dist/core/devices.js';
import { InternetService } from '../dist/core/service.js';
import { AgentToolGate } from '../dist/core/tools.js';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

const webEntry = fileURLToPath(new URL('../dist/adapters/web.js', import.meta.url));
const noOsStore = new URL('./no-os-store.mjs', import.meta.url).href;

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function tempDir(_t, prefix = 'fn-audit-core-') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function requestJson(port, path, method = 'GET', body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json', 'x-fn-internet': '1' } : {}),
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(body !== undefined ? JSON.stringify(body) : undefined);
  });
}

// High #1: CLI awaits async returns before finally { service.close(); } closes SQLite.

test('CLI awaits async operations before closing the library in finally', async t => {
  const dir = tempDir(t, 'fn-cli-await-');

  const switched = await runCli(['--data-dir', dir, 'credentials', 'storage', '--private-files', '--confirm']);
  assert.ok(Array.isArray(switched.items));

  const storage = await runCli(['--data-dir', dir, 'credentials', 'storage']);
  assert.equal(storage.mode, 'private-file');

  const bsky = await runCli(['--data-dir', dir, 'bluesky', 'refresh']);
  assert.equal(bsky.ok, true);
  assert.equal(bsky.sources, 0);

  const masto = await runCli(['--data-dir', dir, 'mastodon', 'refresh']);
  assert.equal(masto.ok, true);
  assert.equal(masto.sources, 0);

  await assert.rejects(
    runCli(['--data-dir', dir, 'bluesky', 'connect', '--actor', 'has space']),
    /Use a Bluesky handle/,
  );

  await assert.rejects(
    runCli(['--data-dir', dir, 'credentials', 'test', '--id', 'brave.apiKey']),
    /Save a Brave Search API key|not configured|No .* key/i,
  );

  const planned = await runCli(['--data-dir', dir, 'connections', 'plan', '--input', 'http://127.0.0.1/private.xml']);
  assert.equal(planned.status, 'needs_input');
});

// High #2: web.ts awaits service.credentialUsePrivateFiles() inside try/catch for --dev-plain-credentials.

test('web server catches async PlainFilesNotOffered from --dev-plain-credentials instead of crashing', { timeout: 15_000 }, async t => {
  const dir = tempDir(t, 'fn-web-dev-plain-');
  const creds = join(dir, 'credentials');
  mkdirSync(creds, { recursive: true, mode: 0o700 });
  // No storage.json (mode === 'new'), but an encrypted credential file exists -> choosePrivateFiles rejects asynchronously with PlainFilesNotOffered.
  writeFileSync(join(creds, 'x.bearerToken.enc'), JSON.stringify({ v: 1 }), { mode: 0o600 });
  const port = await new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const chosen = probe.address().port;
      probe.close(error => error ? reject(error) : resolve(chosen));
    });
    probe.on('error', reject);
  });

  const child = spawn(process.execPath, [
    '--import', noOsStore,
    webEntry,
    '--data-dir', dir,
    '--port', String(port),
    '--desktop',
    '--dev-plain-credentials',
  ], { stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });

  let stdout = '';
  let stderr = '';
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Server did not become ready. stdout=${stdout} stderr=${stderr}`)), 10_000);
    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
      for (const line of stdout.split('\n')) {
        if (!line.trim()) continue;
        try {
          const event = JSON.parse(line);
          if (event.event === 'listening') { clearTimeout(timer); resolve(event); return; }
        } catch { /* wait for full line */ }
      }
    });
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`Server exited early (code=${code}, signal=${signal}). stderr=${stderr}`));
    });
  });

  assert.equal(ready.event, 'listening');
  assert.doesNotMatch(stderr, /UnhandledPromiseRejection|PlainFilesNotOffered/);

  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  child.kill('SIGTERM');
  const end = await exited;
  assert.ok(end.code === 0 || end.signal === 'SIGTERM');
});

// High #3: blueskyRefresh passes all sources to one collect() call so ONE_SERVICE circuit breaker & rate-limit backoff work.

test('blueskyRefresh trips ONE_SERVICE circuit breaker after 3 consecutive failures and stops on rate limit', async t => {
  const dir = tempDir(t, 'fn-bsky-breaker-');
  const did = ch => `did:plc:${ch.repeat(24)}`;
  const actors = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  let mode = 'ok';
  const feedCalls = [];

  const api = async urlValue => {
    const url = new URL(urlValue);
    if (url.pathname.endsWith('getAuthorFeed')) {
      const actor = url.searchParams.get('actor');
      feedCalls.push(actor);
      if (mode === 'fail') throw new Error('Bluesky temporary outage');
      if (mode === 'busy') throw new ProviderBusyError('Rate limited');
      return {
        feed: [{
          post: {
            uri: `at://${actor}/app.bsky.feed.post/p1`,
            author: { did: actor, handle: `${actor}.example.com` },
            record: { text: `Post from ${actor}`, createdAt: '2026-11-01T12:00:00.000Z' },
          },
        }],
      };
    }
    throw new Error(`Unexpected request: ${url.href}`);
  };

  const service = new InternetService(dir, [createBlueskyConnector(api)], { apiFetcher: api, now: () => Date.parse('2026-11-01T18:00:00Z') });
  t.after(() => service.close());

  for (const ch of actors) {
    service.sourceAdd({ connectorId: 'bluesky', name: `Person ${ch}`, config: { actor: did(ch) } });
  }

  // First refresh succeeds so every source has lastError === null (required for ONE_SERVICE DOWN_AFTER counting).
  const first = await service.blueskyRefresh('app');
  assert.equal(first.ok, true);
  assert.equal(first.sources, 8);
  assert.equal(feedCalls.length, 8);

  // Second refresh: Bluesky fails -> ONE_SERVICE trips after DOWN_AFTER = 3 (AT_ONCE.bluesky = 4 in-flight finish, remaining 4 wait).
  feedCalls.length = 0;
  mode = 'fail';
  const down = await service.blueskyRefresh('app');
  assert.equal(down.ok, false);
  assert.equal(down.failedSources, 4, 'only the in-flight batch fails once DOWN_AFTER = 3 trips service_wait');
  assert.equal(feedCalls.length, 4, 'does not hit the remaining 4 sources once service_wait triggers');

  // Recover all sources back to healthy, then trigger ProviderBusyError.
  feedCalls.length = 0;
  mode = 'ok';
  assert.equal((await service.blueskyRefresh('app')).ok, true);

  feedCalls.length = 0;
  mode = 'busy';
  const slowed = await service.blueskyRefresh('app');
  assert.equal(slowed.ok, false);
  assert.equal(slowed.failedSources, 4, 'rate_limit_wait stops remaining queued Bluesky sources');
  assert.equal(feedCalls.length, 4);
});

// High #4: GrokClient starts the exit timeout in close(), not at construction, so rmSync(root) never races a running child.

test('GrokRuntime waits for child exit after close() even when the turn exceeds exitTimeoutMs', { timeout: 15_000 }, async t => {
  const dir = tempDir(t, 'fn-grok-exit-');
  const work = join(dir, 'empty');
  const grokDirectory = join(dir, 'agent-cli-grok');
  const personHome = join(dir, 'person');
  const marker = join(dir, 'exit-check.json');
  const stub = join(dir, 'slow-grok.mjs');
  mkdirSync(work);
  mkdirSync(join(personHome, '.grok'), { recursive: true });
  const authPath = join(personHome, '.grok', 'auth.json');

  writeFileSync(stub, `
import { existsSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const marker = ${JSON.stringify(marker)};
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
let sessionId = null;
let serverId = null;
let profile = null;
const pending = new Map();
let nextId = 500;
const ask = (method, params) => new Promise(resolve => {
  const id = nextId++;
  pending.set(id, resolve);
  send({ id, method, params });
});

async function openServer() {
  await ask('_x.ai/mcp/sdk_call', { serverId, message: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } } });
  await ask('_x.ai/mcp/sdk_call', { serverId, message: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} } });
  send({ method: '_x.ai/mcp/server_status', params: { sessionId, name: 'fn-internet', source: 'local', status: 'ready', reason: null, tools: null } });
}

const rl = createInterface({ input: process.stdin });
rl.on('line', line => {
  const msg = JSON.parse(line);
  if (msg.id !== undefined && !msg.method) {
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
    return;
  }
  const { id, method, params } = msg;
  if (id === undefined) return;
  if (method === 'initialize') {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, mcpCapabilities: { http: true, sse: true }, _meta: { 'x.ai/hooks': { blockingEvents: ['pre_tool_use'], decisions: ['deny', 'block'], stopSignals: ['continue'] } } },
        authMethods: [{ id: 'cached_token', name: 'cached_token' }],
        _meta: { 'x.ai/mcp/sdk': true, agentVersion: '1.0.93', modelState: { currentModelId: 'grok-4.7', availableModels: [] } },
      },
    });
  } else if (method === 'session/new') {
    sessionId = 's1';
    profile = params?._meta?.agentProfile;
    serverId = params?._meta?.['x.ai/mcp/servers']?.[0]?.serverId ?? null;
    send({ id, result: { sessionId, _meta: { currentWorkingDirectory: process.cwd() } } });
    void openServer();
  } else if (method === '_x.ai/session/info') {
    send({ id, result: { result: { sessionId, cwd: process.cwd(), agentName: profile?.name, model: 'grok-4.7', context: { toolDefinitionsCount: 2 } } } });
  } else if (method === '_x.ai/commands/list') {
    send({ id, result: { commands: [], tools: ['search_tool', 'use_tool', 'fn-internet__item_read'] } });
  } else if (method === '_x.ai/mcp/list') {
    send({ id, result: { result: { servers: [{ name: 'fn-internet', source: 'local', type: 'stdio', command: '', session: { enabled: true, status: 'ready', tools: [{ name: 'item_read', enabled: true }] } }], sessionMcpResolved: true } } });
  } else if (method === '_x.ai/hooks/list') {
    send({ id, result: { result: { hooks: [], projectTrusted: true } } });
  } else if (method === 'session/prompt') {
    // Take longer than exitTimeoutMs (250ms) during the turn.
    setTimeout(() => {
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done slowly.' } } } });
      send({ id, result: { stopReason: 'end_turn' } });
    }, 380);
  }
});

// After close() ends stdin, flush for 90ms (before 200ms SIGTERM) and check if GROK_HOME is still intact.
rl.on('close', () => {
  setTimeout(() => {
    writeFileSync(marker, JSON.stringify({ grokHomeExistedOnExit: existsSync(process.env.GROK_HOME) }));
    process.exit(0);
  }, 90);
});
`);

  const detector = {
    status: async () => ({ items: [{ id: 'grok', installed: true, path: '/opt/grok', version: '1.0.93', signedIn: true, method: 'subscription', plan: null, problem: null }] }),
    launch: () => ({ path: '/opt/grok', environment: { PATH: '/usr/bin', HOME: personHome }, grok: { directory: grokDirectory, authPath } }),
  };
  const runtime = new GrokRuntime({
    detector,
    workDirectory: work,
    appVersion: '1.0.0',
    spawn: (_path, args, options) => spawn(process.execPath, [stub, ...args], options),
    toolsReadyMs: 2_000,
    exitTimeoutMs: 250,
  });

  const events = [];
  for await (const event of runtime.turn({
    system: 'System prompt.',
    prompt: 'Hello',
    tools: [{ name: 'item_read', description: 'Read', inputSchema: z.strictObject({ id: z.string() }), jsonSchema: { type: 'object', properties: { id: { type: 'string' } } }, confirm: 'none' }],
    callTool: async () => ({ status: 'ok' }),
  }, new AbortController().signal)) {
    events.push(event);
  }

  assert.deepEqual(events, [{ type: 'text', text: 'Done slowly.' }]);
  assert.ok(existsSync(marker), 'child completed its shutdown before turn() returned');
  assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')), { grokHomeExistedOnExit: true });
  assert.deepEqual(readdirSync(grokDirectory), [], 'run folder is removed once the child has exited');
});

// Medium: PodcastLibrary.close() does not clear chapterTasks before settled() awaits them.

test('PodcastLibrary.settled() waits for aborted chapterTasks after close()', async t => {
  const dir = tempDir(t, 'fn-podcast-close-');
  const connector = {
    id: 'podcast',
    name: 'Podcast',
    description: 'Synthetic',
    configSchema: z.looseObject({}),
    sync: async () => ({
      items: [{
        externalId: 'ep1',
        url: 'https://example.com/ep1',
        title: 'Episode 1',
        summary: 'Summary',
        kind: 'article',
        publishedAt: '2026-11-01T10:00:00.000Z',
        podcast: { audioUrl: 'https://example.com/ep1.mp3', mime: 'audio/mpeg', transcripts: [] },
      }],
    }),
  };
  const service = new InternetService(dir, [connector], { now: () => Date.parse('2026-11-01T18:00:00Z') });
  t.after(() => service.close());
  service.sourceAdd({ connectorId: 'podcast', name: 'Show', config: {} });
  await service.sync();
  const [item] = service.itemList({ limit: 10 }).items;
  service.agentStore().podcasts.setTranscript(item.id, {
    origin: 'local',
    createdAt: '2026-11-01T10:00:00.000Z',
    segments: [{ start: 0, end: 60, text: 'Hello listeners.' }],
  });

  let cleanupDone = false;
  service.podcasts.chapterGenerator = (_input, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => {
      setTimeout(() => { cleanupDone = true; resolve([]); }, 60);
    }, { once: true });
  });

  service.podcasts.startChapterGeneration(item.id);
  service.podcasts.close();
  await service.podcasts.settled();
  assert.equal(cleanupDone, true, 'settled() awaited the aborted chapter task to completion');
});

// Medium: XChannel releases reserved spend on self-target aborts, NO_SUCH_ACCOUNT, and providerRefused(error).

test('XChannel act, list, and message release reserved spend on self-target, NO_SUCH_ACCOUNT, and HTTP 4xx', async () => {
  const released = [];
  let apiHandler = async () => ({ data: { id: '200', username: 'other', name: 'Other' } });
  let writeHandler = async () => ({ data: {} });
  const channel = new XChannel({
    store: {
      reserveXSpend: (_accountId, _micros) => ({ days: ['2026-11-01'] }),
      releaseXSpend: (accountId, days, micros) => { released.push({ accountId, days, micros }); },
      xDailyBudgetMicros: () => 1_000_000,
      xSpentMicros: () => 0,
    },
    accounts: {
      accountIdentity: () => ({ id: '10000', username: 'me' }),
      accessToken: async () => 'token',
      assertIdentity: () => {},
      statuses: () => ({ items: [{ provider: 'x', connected: true, account: { id: '10000', username: 'me' }, scopes: ['tweet.read', 'users.read', 'tweet.write', 'follows.write', 'mute.write', 'block.write', 'list.write', 'dm.write'] }] }),
    },
    credentials: { status: () => ({ configured: false }) },
    api: (...args) => apiHandler(...args),
    write: (...args) => writeHandler(...args),
    now: () => Date.parse('2026-11-01T12:00:00Z'),
  }, () => true);

  // 1. Self-target by numeric ID in act() releases full reservation (no lookup charged).
  await assert.rejects(channel.act({ action: 'mute', target: '10000' }), /That is your own account/);
  assert.equal(released.pop().micros, X_PRICES.interaction);

  // 2. Self-target by handle in message() releases message price (keeping readUser lookup cost).
  apiHandler = async () => ({ data: { id: '10000', username: 'me', name: 'Me' } });
  await assert.rejects(channel.message('@me', 'hi'), /That is your own account/);
  assert.equal(released.pop().micros, X_PRICES.message);

  // 3. NO_SUCH_ACCOUNT in list() releases full reservation (listManage + readUser).
  apiHandler = async () => { throw new ProviderRefusedError('Not found', 404); };
  await assert.rejects(channel.list({ action: 'add', list: '123', person: '@ghost' }), /Could not find that X account/);
  assert.equal(released.pop().micros, X_PRICES.listManage + X_PRICES.readUser);

  // 4. HTTP 4xx refusal in act() (post action) releases full reservation.
  writeHandler = async () => { throw new ProviderRefusedError('Forbidden', 403); };
  await assert.rejects(channel.act({ action: 'repost', target: '999999999' }), /did not accept this/);
  assert.equal(released.pop().micros, X_PRICES.interaction);

  // 5. HTTP 4xx refusal in message() after handle lookup releases message cost (keeping readUser).
  apiHandler = async () => ({ data: { id: '200', username: 'bob', name: 'Bob' } });
  await assert.rejects(channel.message('@bob', 'hello'), /did not accept this/);
  assert.equal(released.pop().micros, X_PRICES.message);

  // 6. HTTP 4xx refusal in list() create releases full listCreate reservation.
  await assert.rejects(channel.list({ action: 'create', name: 'My list' }), /did not accept this/);
  assert.equal(released.pop().micros, X_PRICES.listCreate);
});

// Medium: Bluesky address/person parsers guard decodeURIComponent against URIError.

test('Bluesky parsers return null on malformed percent-encoding instead of throwing URIError', () => {
  assert.equal(blueskyListAddress('at://%ZZ/app.bsky.graph.list/abc123'), null);
  assert.equal(blueskyListAddress('https://bsky.app/profile/%E0%A4%A/lists/abc123'), null);
  assert.equal(blueskyPostAddress('at://%ZZ/app.bsky.feed.post/abc123'), null);
  assert.equal(blueskyPostAddress('https://bsky.app/profile/%E0%A4%A/post/abc123'), null);
  assert.equal(blueskyPerson('https://bsky.app/profile/%ZZ'), null);
});

// Medium: QR OAuth scope intersection enforces agent.approve => agent invariant.

test('QR OAuth token exchange rejects scope intersection containing agent.approve without agent', async t => {
  const dir = tempDir(t, 'fn-qr-scope-');
  const service = new InternetService(dir, []);
  t.after(() => service.close());
  await service.credentialUsePrivateFiles();
  const login = new ClientLogin(() => service.devices(), () => Date.parse('2026-11-01T12:00:00Z'));

  const started = await login.startQrLogin({ name: 'Phone', scopes: ['library.read', 'agent', 'agent.approve'] });
  const form = new URLSearchParams({
    grant_type: QR_GRANT_TYPE,
    client_id: 'fn-internet-ios',
    ticket: started.ticket,
    scope: 'library.read agent.approve',
  });
  await assert.rejects(
    login.token(form),
    error => error instanceof LoginTokenError && error.error === 'invalid_scope',
  );
});

// Medium: researchLibrary decrements matched.chats when chat messages citing unshared connectors are hidden.

test('researchLibrary decrements matched.chats for chat messages hidden by unshared connectors', async t => {
  const dir = tempDir(t, 'fn-research-hidden-');
  const rss = {
    id: 'rss',
    name: 'RSS',
    description: 'Synthetic',
    configSchema: z.looseObject({}),
    sync: async () => ({
      items: [{
        externalId: 'secret-1',
        url: 'https://example.com/secret-1',
        title: 'Geothermal wells',
        summary: 'Deep geothermal heating details.',
        kind: 'article',
        publishedAt: '2026-10-01T09:00:00.000Z',
      }],
    }),
  };
  const service = new InternetService(dir, [rss], { now: () => Date.parse('2026-10-02T09:00:00.000Z') });
  t.after(() => service.close());
  service.sourceAdd({ connectorId: 'rss', name: 'Geo Feed', config: {} });
  await service.sync();
  const [item] = service.itemList({ limit: 10 }).items;

  const runtime = new ScriptedRuntime([[{ say: `Geothermal wells work well, see item:${item.id}.` }]]);
  const agent = new Agent(service, { runtimes: [runtime], readable: ['rss'] });
  for await (const _ of (await agent.begin({ question: 'Summarize the heating article' }))(new AbortController().signal)) { /* drain */ }

  // With rss unshared, the chat citing the rss item is filtered out and matched.chats reflects the filtered count.
  const gate = new AgentToolGate(service, { readable: ['podcast'] });
  const result = await gate.call('library_research', { query: 'geothermal wells', kinds: ['chats'] });
  assert.equal(result.status, 'ok');
  assert.equal(result.data.passages.length, 0);
  assert.equal(result.data.matched.chats, 0);
});

// Medium: web.ts decodes route :id consistently and returns 400 on malformed percent-encoding.

test('HTTP routes decode percent-encoded source/item IDs consistently and reject malformed encoding with 400', async t => {
  const dir = tempDir(t, 'fn-web-decode-');
  const rss = {
    id: 'rss',
    name: 'RSS',
    description: 'Synthetic',
    configSchema: z.looseObject({}),
    sync: async () => ({
      items: [{
        externalId: 'item-1',
        url: 'https://example.com/1',
        title: 'First item',
        summary: 'Body',
        kind: 'article',
        publishedAt: '2026-11-01T09:00:00.000Z',
      }],
    }),
  };
  const service = new InternetService(dir, [rss], { now: () => Date.parse('2026-11-01T18:00:00Z') });
  const server = createWebServer(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await closeWebServer(server); service.close(); });

  const port = server.address().port;
  const source = service.sourceAdd({ connectorId: 'rss', name: 'Blog', config: {} });
  await service.sync();
  const [item] = service.itemList({ limit: 10 }).items;

  // Percent-encode a character inside the ID (matching Swift's percent-encoded path segments).
  const encSource = source.id.replace('-', '%2D');
  const encItem = item.id.replace('-', '%2D');
  assert.notEqual(encSource, source.id);
  assert.notEqual(encItem, item.id);

  assert.equal((await requestJson(port, `/api/v1/sources/${encSource}/schedule`)).status, 200);
  assert.equal((await requestJson(port, `/api/v1/sources/${encSource}/retention`)).status, 200);
  assert.equal((await requestJson(port, `/api/v1/sources/${encSource}/removal`)).status, 200);

  const patched = await requestJson(port, `/api/v1/items/${encItem}`, 'PATCH', { read: true });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.read, true);

  // Malformed percent-encoding returns 400 invalid_request across all decoded routes.
  for (const [method, path, body] of [
    ['GET', '/api/v1/sources/%ZZ/schedule', undefined],
    ['GET', '/api/v1/sources/%ZZ/retention', undefined],
    ['GET', '/api/v1/sources/%ZZ/removal', undefined],
    ['POST', '/api/v1/sources/%ZZ/remove', {}],
    ['PATCH', '/api/v1/items/%ZZ', { read: true }],
    ['POST', '/api/v1/items/%ZZ/remove', {}],
  ]) {
    const res = await requestJson(port, path, method, body);
    assert.equal(res.status, 400, `${method} ${path} should return 400`);
    assert.equal(res.data.code, 'invalid_request');
  }

  // Removing decoded item and source IDs succeeds.
  assert.equal((await requestJson(port, `/api/v1/items/${encItem}/remove`, 'POST', {})).status, 200);
  assert.equal((await requestJson(port, `/api/v1/sources/${encSource}/remove`, 'POST', { removes: 0 })).status, 200);
});
