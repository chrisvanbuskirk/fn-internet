import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { createWebServer, closeWebServer, desktopAppOrigin } from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { otherDevice } from './fixtures/other-device.mjs';

// A read keeps a day's selection only for today and tomorrow here, so these tests read tomorrow, which no refresh
// picks again, as a stored day.
const dayHere = (offset = 0) => { const at = new Date(); at.setDate(at.getDate() + offset); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`; };
const KEPT_DAY = dayHere(1);
const OTHER_KEPT_DAY = dayHere(0);

const item = id => ({ externalId: id, url: `https://example.com/${id}`, title: `Article ${id}`, kind: 'article', publishedAt: '2026-11-01T12:00:00.000Z' });

async function fixture(t, sync = async () => ({ items: [item('one'), item('two')], cursor: { privateCursor: 'must-stay-private' } }), useDefaultAssets = false, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-web-'));
  plainLibrary(join(dir, 'data'));
  const assetsDirectory = join(dir, 'assets');
  mkdirSync(assetsDirectory);
  writeFileSync(join(assetsDirectory, 'index.html'), '<!doctype html><title>Local fixture</title>');
  writeFileSync(join(assetsDirectory, 'notice.css'), 'body { color: #123; }');
  writeFileSync(join(dir, 'private.txt'), 'PRIVATE DATA NEVER SERVED');
  const connector = { id: 'fixture', name: 'Fixture', description: 'Synthetic test connector',
    configSchema: z.object({ url: z.url(), token: z.string().optional() }).strict(), sync };
  const service = new InternetService(join(dir, 'data'), [connector]);
  const server = createWebServer(service, { ...(useDefaultAssets ? {} : { assetsDirectory }), ...options });
  t.after(async () => {
    if (server.listening) await closeWebServer(server);
    service.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  const call = (path, options = {}) => new Promise((resolve, reject) => {
    const body = options.json !== undefined ? JSON.stringify(options.json) : options.body;
    const headers = {
      ...(options.json !== undefined && options.mutationHeaders !== false ? { 'content-type': 'application/json', 'x-fn-internet': '1' } : {}),
      ...(body !== undefined && !options.chunked ? { 'content-length': Buffer.byteLength(body) } : {}),
      ...options.headers,
    };
    const req = http.request({ hostname: '127.0.0.1', port, path, method: options.method ?? 'GET', headers, agent: false }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data;
        try { data = JSON.parse(text); } catch { data = undefined; }
        resolve({ status: res.statusCode, headers: res.headers, text, data });
      });
    });
    req.setTimeout(3000, () => req.destroy(new Error('HTTP fixture timed out')));
    req.on('error', reject);
    if (options.chunked && body) { req.write(body.slice(0, 8192)); req.end(body.slice(8192)); }
    else req.end(body);
  });
  const add = async (name = 'Example') => {
    const response = await call('/api/sources', { method: 'POST', json: { connectorId: 'fixture', name, config: { url: `https://example.com/${name}/feed`, token: 'private-token' } } });
    assert.equal(response.status, 201);
    return response.data;
  };
  return { call, add, service, server, port };
}

test('web routes add sources, refresh, read/save items and report private-safe status', async t => {
  const { call, add } = await fixture(t);
  const initial = await call('/api/status');
  assert.equal(initial.status, 200);
  assert.equal(initial.data.total, 0);
  assert.equal(initial.data.syncing, false);
  const connectors = await call('/api/connectors');
  assert.equal(connectors.status, 200);
  assert.equal(connectors.data.items[0].id, 'fixture');
  assert.equal(connectors.data.items[0].configSchema.type, 'object');
  const source = await add();
  assert.equal(Object.hasOwn(source, 'config'), false);
  assert.equal(Object.hasOwn(source, 'cursor'), false);
  assert.equal((await call(`/api/sources/${source.id}`, { method: 'PATCH', json: { weight: 7, name: 'My source' } })).data.weight, 7);
  const refreshed = await call('/api/sync', { method: 'POST', json: {} });
  assert.equal(refreshed.status, 200);
  assert.equal(refreshed.data.ok, true);
  assert.equal(refreshed.data.items[0].inserted, 2);
  const sources = await call('/api/sources?limit=1&offset=0');
  assert.equal(sources.data.total, 1);
  assert.equal(sources.data.items[0].name, 'My source');
  assert.ok(!sources.text.includes('private-token') && !sources.text.includes('must-stay-private'));
  const rows = await call('/api/items?limit=1&unread=true');
  assert.equal(rows.data.total, 2);
  assert.equal(rows.data.nextOffset, 1);
  assert.equal((await call('/api/items?connectorId=fixture')).data.total, 2);
  assert.equal((await call('/api/items?connectorId=youtube')).data.total, 0);
  const first = rows.data.items[0];
  const changed = await call(`/api/items/${first.id}`, { method: 'PATCH', json: { saved: true, read: true } });
  assert.equal(changed.data.saved, true);
  assert.equal(changed.data.read, true);
  assert.equal((await call('/api/items?saved=true&unread=false')).data.total, 1);
  // Continuing from where the first page ended skips nothing, though the item on it was read and left the unread list.
  assert.ok(rows.data.nextAfter);
  const rest = await call(`/api/items?limit=1&unread=true&after=${encodeURIComponent(rows.data.nextAfter)}`);
  assert.equal(rest.status, 200);
  assert.equal(rest.data.items.length, 1);
  assert.notEqual(rest.data.items[0].id, first.id);
  assert.equal(rest.data.nextAfter, null);
  assert.equal(rest.data.nextOffset, null);
  assert.equal((await call('/api/items?after=nonsense')).status, 400);
  // Saved and Everything narrow to one section.
  assert.equal((await call('/api/items?saved=true&connectorId=fixture')).data.total, 1);
  assert.equal((await call('/api/items?saved=true&connectorId=podcast')).data.total, 0);
  assert.equal((await call('/api/items?connectorId=fixture&unread=true&query=Article')).data.total, 1);
  assert.equal((await call(`/api/items?sourceId=${source.id}&query=Article`)).data.total, 2);
  const status = (await call('/api/status')).data;
  assert.equal(status.total, 2); assert.equal(status.unread, 1); assert.equal(status.saved, 1);
  assert.equal(status.sourceCount, 1); assert.equal(status.enabledSources, 1);
  assert.ok(status.lastSyncedAt);
  await call(`/api/sources/${source.id}`, { method: 'PATCH', json: { enabled: false } });
  assert.equal((await call('/api/status')).data.enabledSources, 0);
});

test('daily edition HTTP routes preserve a snapshot and allow an explicit rebuild', async t => {
  const { call, add } = await fixture(t);
  await add(); await call('/api/sync', { method: 'POST', json: {} });
  const initial = await call(`/api/edition?date=${KEPT_DAY}`);
  assert.equal(initial.status, 200);
  assert.equal(initial.data.date, KEPT_DAY);
  assert.equal(initial.data.items.length, 2);
  const first = initial.data.items[0];
  await call(`/api/items/${first.id}`, { method: 'PATCH', json: { read: true } });
  const same = (await call(`/api/edition?date=${KEPT_DAY}`)).data;
  assert.equal(same.items.length, 2);
  assert.equal(same.completed, 1);
  assert.equal(same.generatedAt, initial.data.generatedAt);
  const rebuilt = await call('/api/edition', { method: 'POST', json: { date: KEPT_DAY, rebuild: true } });
  assert.equal(rebuilt.status, 200);
  assert.ok(rebuilt.data.items.every(row => row.id !== first.id));
  assert.equal((await call('/api/edition?date=2026-02-30')).status, 400);
  assert.equal((await call('/api/edition', { method: 'POST', json: { date: KEPT_DAY, rebuild: false } })).status, 400);
});

test('refresh reports failures honestly and blocks overlapping refresh requests', async t => {
  let release;
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const { call, add } = await fixture(t, async () => { started(); await held; throw new Error('Publisher is offline'); });
  await add();
  const first = call('/api/sync', { method: 'POST', json: {} });
  try {
    await entered;
    assert.equal((await call('/api/status')).data.syncing, true);
    assert.equal((await call('/api/sync', { method: 'POST', json: {} })).status, 409);
  } finally { release(); }
  const result = await first;
  assert.equal(result.status, 200);
  assert.equal(result.data.ok, false);
  assert.equal(result.data.failures.length, 1);
  assert.equal(result.data.items[0].error, 'Publisher is offline');
  assert.equal((await call('/api/status')).data.syncing, false);
});

test('all responses use local-only browser protections and static files have a fixed allowlist', async t => {
  const { call } = await fixture(t);
  for (const [path, type] of [['/', 'text/html'], ['/notice.css', 'text/css']]) {
    const response = await call(path);
    assert.equal(response.status, 200);
    assert.ok(response.headers['content-type'].startsWith(type));
    const csp = response.headers['content-security-policy'];
    assert.ok(csp.includes("script-src 'self'") && csp.includes("style-src 'self'") && csp.includes("frame-ancestors 'none'"));
    assert.ok(!csp.includes('unsafe-inline') && !csp.includes('unsafe-eval'));
    assert.equal(response.headers['referrer-policy'], 'no-referrer');
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.equal(response.headers['access-control-allow-origin'], undefined);
    assert.equal(response.headers['cache-control'], 'no-store');
  }
  const head = await call('/notice.css', { method: 'HEAD' });
  assert.equal(head.status, 200); assert.equal(head.text, '');
  for (const path of ['/private.txt', '/../private.txt', '/%2e%2e/private.txt', '/..%2fprivate.txt', '/%252e%252e/private.txt', '/src/core/store.ts', '/anything', '/api/../index.html', '/index.html', '/app.js', '/styles.css']) {
    const response = await call(path);
    assert.equal(response.status, 404, path);
    assert.ok(!response.text.includes('PRIVATE DATA'));
  }
});

test('compiled adapter serves only its notices and contract, with no website behind them', async t => {
  const { call } = await fixture(t, undefined, true);
  for (const path of ['/app.js', '/styles.css', '/index.html']) assert.equal((await call(path)).status, 404, path);
  assert.ok(!(await call('/')).text.includes('<script'), 'the identity page runs no code');
  for (const [path, type] of [['/', 'text/html'], ['/privacy', 'text/html'], ['/terms', 'text/html'], ['/notice.css', 'text/css'], ['/api/v1/openapi.json', 'application/json']]) {
    const response = await call(path);
    assert.equal(response.status, 200, path);
    assert.ok(response.headers['content-type'].startsWith(type), path);
    assert.ok(response.text.length > 0, path);
  }
});

test('host, origin and fetch-site validation reject DNS rebinding and cross-site requests', async t => {
  const { call, port, server } = await fixture(t);
  for (const host of ['evil.example', `evil.example:${port}`, `127.0.0.1:${port + 1}`, `127.0.0.1.evil.example:${port}`, `localhost.:${port}`]) {
    assert.equal((await call('/api/status', { headers: { host } })).status, 403, host);
  }
  for (const origin of ['null', 'https://evil.example', `http://127.0.0.1:${port + 1}`, `http://localhost:${port}`]) {
    assert.equal((await call('/api/status', { headers: { origin } })).status, 403, origin);
  }
  assert.equal((await call('/api/status', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call('/api/status', { headers: { origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' } })).status, 200);
  assert.equal((await call('/api/status', { headers: { host: `localhost:${port}`, origin: `http://localhost:${port}` } })).status, 200);
  const address = server.address();
  const addressMock = t.mock.method(server, 'address', () => ({ ...address, address: '0.0.0.0' }));
  assert.equal((await call('/api/status')).status, 403, 'an accidentally broad bind must not serve data');
  addressMock.mock.restore();
});

test('mutations require explicit JSON requests and validate body structure and size', async t => {
  const { call, add, service } = await fixture(t);
  const source = await add();
  const path = `/api/sources/${source.id}`;
  assert.equal((await call(path, { method: 'PATCH', json: { enabled: false }, mutationHeaders: false, headers: { 'content-type': 'application/json' } })).status, 403);
  assert.equal((await call(path, { method: 'PATCH', body: 'enabled=false', headers: { 'content-type': 'text/plain', 'x-fn-internet': '1' } })).status, 415);
  for (const body of ['{bad JSON', '[]', 'null', '"string"']) {
    assert.equal((await call(path, { method: 'PATCH', body, headers: { 'content-type': 'application/json', 'x-fn-internet': '1' } })).status, 400);
  }
  for (const chunked of [false, true]) {
    assert.equal((await call(path, { method: 'PATCH', body: JSON.stringify({ name: 'x'.repeat(17_000) }), chunked, headers: { 'content-type': 'application/json', 'x-fn-internet': '1' } })).status, 413);
  }
  assert.equal((await call(path, { method: 'PATCH', json: { enabled: 'false' } })).status, 400);
  assert.equal((await call(path, { method: 'PATCH', json: { config: { url: 'https://evil.example/' } } })).status, 400);
  assert.equal(service.sourceList().items[0].enabled, true, 'rejected requests did not mutate state');
});

test('query validation, missing records and method errors use accurate statuses without internals', async t => {
  const { call } = await fixture(t);
  for (const path of ['/api/items?limit=1.1', '/api/items?limit=-1', '/api/items?limit=101', '/api/items?offset=1e2', '/api/items?unread=1', '/api/items?saved=False', '/api/items?limit=1&limit=2', '/api/items?unknown=true', '/api/status?anything=1', '/api/sources?offset=1000001']) {
    assert.equal((await call(path)).status, 400, path);
  }
  assert.equal((await call('/api/items/missing', { method: 'PATCH', json: { read: true } })).status, 404);
  assert.equal((await call('/api/sources/missing', { method: 'PATCH', json: { enabled: false } })).status, 404);
  assert.equal((await call('/api/sync', { method: 'POST', json: { sourceId: 'missing' } })).status, 404);
  assert.equal((await call('/api/not-real')).status, 404);
  const wrongMethod = await call('/api/sources', { method: 'DELETE' });
  assert.equal(wrongMethod.status, 405); assert.equal(wrongMethod.headers.allow, 'GET, POST');
  assert.equal((await call('/api/items', { method: 'OPTIONS' })).status, 405);
  assert.equal((await call('/api/sources', { method: 'POST', json: { connectorId: 'missing', name: 'No', config: {} } })).status, 400);
  assert.ok(!wrongMethod.text.includes('stack') && !wrongMethod.text.includes('node:'));
});

test('graceful close waits for asynchronous refresh work after a browser disconnects', async t => {
  let release;
  let started;
  const entered = new Promise(resolve => { started = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const { add, server, port, service } = await fixture(t, async () => { started(); await held; return { items: [item('late')] }; });
  await add();
  const req = http.request({ hostname: '127.0.0.1', port, path: '/api/sync', method: 'POST', agent: false,
    headers: { 'content-type': 'application/json', 'x-fn-internet': '1' } });
  req.on('error', () => {});
  req.end('{}');
  await entered;
  req.destroy();
  let closed = false;
  const closing = closeWebServer(server).then(() => { closed = true; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(closed, false);
  } finally { release(); }
  await closing;
  assert.equal(service.itemList().total, 1, 'refresh commits before shutdown returns');
});

test('versioned content API shares state with local routes and publishes its contract', async t => {
  const { call } = await fixture(t, undefined, true);
  const spec = await call('/api/v1/openapi.json');
  assert.equal(spec.status, 200);
  assert.equal(spec.data.openapi, '3.1.0');
  assert.ok(spec.data.paths['/directory/search'].post);
  assert.ok(spec.data.paths['/directory/add'].post);
  assert.ok(spec.data.paths['/directory/top'].post);
  assert.ok(spec.data.paths['/items']);
  const source = await call('/api/v1/sources', { method: 'POST', json: { connectorId: 'fixture', name: 'Native client', config: { url: 'https://example.com/feed' } } });
  assert.equal(source.status, 201);
  assert.equal((await call('/api/v1/sync', { method: 'POST', json: { sourceId: source.data.id } })).data.ok, true);
  const items = await call(`/api/v1/items?sourceId=${source.data.id}&connectorId=fixture&limit=1`);
  assert.equal(items.data.total, 2);
  assert.equal(items.data.nextOffset, 1);
  const update = await call(`/api/v1/items/${items.data.items[0].id}`, { method: 'PATCH', json: { read: true, saved: true } });
  assert.equal(update.data.saved, true);
  assert.equal((await call('/api/items?saved=true')).data.total, 1);
  assert.equal((await call('/api/v1/status')).data.saved, 1);
  assert.equal((await call('/api/v2/items')).status, 404);
});

test('Tailscale Serve accepts only the configured HTTPS origin without trusting forwarded headers', async t => {
  const origin = 'https://reader.tailtest.ts.net:8444';
  const host = 'reader.tailtest.ts.net:8444';
  const { call, service, server } = await fixture(t, undefined, true, { tailscaleOrigin: origin });
  // A device the owner signed in. Which address a request came to is checked before who sent it.
  const device = await otherDevice(service);
  assert.equal((await call('/api/v1/status', { headers: { host, ...device } })).status, 200, 'native clients do not need an Origin header');
  assert.equal((await call('/api/v1/status', { headers: { host, origin, 'sec-fetch-site': 'same-origin', ...device } })).status, 200);
  assert.equal((await call('/api/v1/status', { headers: { host } })).status, 401, 'reaching the address is not enough');
  assert.equal((await call('/api/v1/server', { headers: { host } })).status, 200, 'the server says what it is to anyone who can reach it');
  const navigation = { host, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  assert.equal((await call('/', { headers: navigation })).status, 200, 'a link from outside the site can open the server identity page');
  assert.equal((await call('/api/v1/openapi.json', { headers: navigation })).status, 200, 'the non-personal API contract can be opened from a link');
  for (const path of ['/privacy', '/terms']) {
    assert.equal((await call(path, { headers: navigation })).status, 200, 'provider consent links can open static notices');
    assert.equal((await call(path, { headers: { ...navigation, 'sec-fetch-mode': 'cors' } })).status, 403);
  }
  assert.equal((await call('/api/v1/status', { headers: navigation })).status, 403, 'the navigation exception cannot read private JSON');
  assert.equal((await call('/', { headers: { ...navigation, 'sec-fetch-dest': 'iframe' } })).status, 403);
  assert.equal((await call('/', { headers: { ...navigation, 'sec-fetch-mode': 'cors' } })).status, 403);
  const added = await call('/api/v1/sources', { method: 'POST', headers: { host, origin, ...device }, json: { connectorId: 'fixture', name: 'Remote', config: { url: 'https://example.com/remote' } } });
  assert.equal(added.status, 201);
  for (const headers of [
    { host, origin: 'https://other.tailtest.ts.net:8444' },
    { host, origin: 'http://reader.tailtest.ts.net:8444' },
    { host, origin, 'sec-fetch-site': 'cross-site' },
    { host: 'reader.tailtest.ts.net:8445' },
    { host: 'evil.example', 'x-forwarded-host': host, 'x-forwarded-proto': 'https' },
  ]) assert.equal((await call('/api/v1/status', { headers: { ...headers, ...device } })).status, 403);
  assert.equal((await call('/api/v1/sources', { method: 'POST', headers: { host, origin, ...device }, json: {}, mutationHeaders: false })).status, 403);
  const address = server.address();
  const mock = t.mock.method(server, 'address', () => ({ ...address, address: '0.0.0.0' }));
  assert.equal((await call('/api/v1/status', { headers: { host, ...device } })).status, 403);
  mock.mock.restore();
  for (const value of ['https://evil.example', 'http://reader.tailtest.ts.net', 'https://reader.tailtest.ts.net/path', 'https://reader.tailtest.ts.net?x=1', 'https://user@reader.tailtest.ts.net', 'https://reader.tailtest.ts.net#x', 'invalid']) {
    assert.throws(() => createWebServer(service, { tailscaleOrigin: value }));
  }
});

test('private credential HTTP setup exposes status only and supports agent connection planning', async t => {
  const { call } = await fixture(t);
  const initial = await call('/api/v1/credentials');
  assert.ok(initial.data.items.every(item => item.configured === false));
  const secret = 'synthetic-api-secret';
  const result = await call('/api/v1/credentials/youtube.apiKey', { method: 'PUT', json: { secret } });
  assert.equal(result.status, 200);
  assert.equal(result.data.configured, true);
  assert.equal(result.text.includes(secret), false);
  assert.equal((await call('/api/v1/credentials/youtube.apiKey')).status, 405, 'there is no secret-read endpoint');
  assert.equal((await call('/api/v1/credentials/unknown', { method: 'PUT', json: { secret } })).status, 400);
  assert.equal((await call('/api/v1/credentials/x.bearerToken', { method: 'PUT', json: { secret: 'tiny' } })).status, 400);
  assert.equal((await call('/api/v1/credentials/x.bearerToken', { method: 'PUT', json: { secret }, headers: { origin: 'https://evil.example' } })).status, 403);
  const plan = await call('/api/v1/connections/plan', { method: 'POST', json: { input: 'https://x.com/example' } });
  assert.equal(plan.status, 200);
  assert.equal(plan.data.source.connectorId, 'x');
  assert.equal(plan.data.requirements[0].configured, false);
  assert.equal((await call('/api/v1/sources')).data.total, 0, 'planning does not create a source');
});

test('the app window may call across origins while other origins and local pages stay rejected', async t => {
  const app = 'tauri://localhost';
  const { call, port } = await fixture(t, undefined, false, { appOrigins: [app] });
  const appHeaders = { origin: app, 'sec-fetch-site': 'cross-site' };
  const read = await call('/api/v1/status', { headers: appHeaders });
  assert.equal(read.status, 200);
  assert.equal(read.headers['access-control-allow-origin'], app);
  assert.equal(read.headers.vary, 'Origin');
  const preflight = await call('/api/v1/sources', { method: 'OPTIONS', headers: { ...appHeaders, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-fn-internet' } });
  assert.equal(preflight.status, 204);
  assert.ok(preflight.headers['access-control-allow-headers'].includes('X-Fn-Internet'));
  assert.equal((await call('/api/v1/sources', { method: 'POST', headers: { origin: app }, json: { connectorId: 'fixture', name: 'From the app', config: { url: 'https://example.com/app' } } })).status, 201);
  assert.equal((await call('/api/v1/sources', { method: 'POST', headers: { origin: app }, json: {}, mutationHeaders: false })).status, 403, 'the mutation marker is still required');
  for (const origin of ['https://evil.example', 'tauri://evil', 'http://tauri.localhost', `http://127.0.0.1:${port + 1}`]) {
    const rejected = await call('/api/v1/status', { headers: { origin, 'sec-fetch-site': 'cross-site' } });
    assert.equal(rejected.status, 403, origin);
    assert.equal(rejected.headers['access-control-allow-origin'], undefined, origin);
    assert.equal((await call('/api/v1/sources', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } })).status, 403, origin);
  }
  assert.equal((await call('/api/v1/status', { headers: { host: 'evil.example', origin: app } })).status, 403, 'the Host check still blocks DNS rebinding');
});

test('app origins accept only the webview origins and loopback development servers', async t => {
  const { service } = await fixture(t);
  for (const value of ['https://evil.example', 'tauri://evil', 'http://localhost', 'https://localhost:1420', '*', 'null']) {
    assert.throws(() => createWebServer(service, { appOrigins: [value] }), undefined, value);
  }
  assert.equal(desktopAppOrigin('darwin'), 'tauri://localhost');
  assert.equal(desktopAppOrigin('linux'), 'tauri://localhost');
  assert.equal(desktopAppOrigin('win32'), 'http://tauri.localhost');
});

test('server information reports the version, tailnet origin and schedule without library data', async t => {
  const origin = 'https://reader.tailtest.ts.net:8444';
  const { call } = await fixture(t, undefined, false, { tailscaleOrigin: origin, version: '1.2.3', refreshHours: [7, 19] });
  const { data } = await call('/api/v1/server');
  assert.equal(data.version, '1.2.3');
  assert.equal(data.tailscaleOrigin, origin);
  assert.deepEqual(data.schedule.hours, [7, 19]);
  assert.ok(Date.parse(data.schedule.nextRunAt) > Date.now());
  assert.deepEqual(Object.keys(data).sort(), ['apiVersion', 'capabilities', 'contractVersion', 'name', 'schedule', 'startedAt', 'tailscaleOrigin', 'tailscaleUserLocked', 'version']);
});

test('online search needs the mutation header, sends nothing for a bad request, and adds nothing', async t => {
  const { call } = await fixture(t);
  const route = '/api/v1/directory/search';
  assert.equal((await call(route)).status, 405, 'a GET could come from an image tag on any page');
  assert.equal((await call(route, { method: 'POST', json: { query: 'words', kind: 'podcast' }, mutationHeaders: false })).status, 403);
  assert.equal((await call(`${route}?query=words`, { method: 'POST', json: { query: 'words', kind: 'podcast' } })).status, 400);
  assert.equal((await call(route, { method: 'POST', json: { query: 'words', kind: 'rss' } })).status, 400);
  const address = await call(route, { method: 'POST', json: { query: 'https://intranet.testsite.org/', kind: 'podcast' } });
  assert.equal(address.status, 400);
  assert.match(address.data.error, /looks like an address/, 'the person is told why');
  const add = '/api/v1/directory/add';
  assert.equal((await call(add)).status, 405);
  assert.equal((await call(add, { method: 'POST', json: { kind: 'podcast', feedUrl: 'https://podcasts.testsite.org/feed.xml' }, mutationHeaders: false })).status, 403);
  assert.equal((await call(add, { method: 'POST', json: { kind: 'x', feedUrl: 'https://podcasts.testsite.org/feed.xml' } })).status, 400);
  assert.match((await call(add, { method: 'POST', json: { kind: 'podcast', feedUrl: 'https://podcasts.testsite.org/feed.xml' } })).data.error, /not available/);
  const before = await call('/api/v1/status');
  const refused = await call(route, { method: 'POST', json: { query: 'words', kind: 'podcast' } });
  assert.equal(refused.status, 400, 'this library has no podcast connector, so nothing goes out');
  assert.match(refused.data.error, /not available/);
  assert.equal((await call('/api/v1/status')).data.sourceCount, before.data.sourceCount);
});

test('the directory is read-only over HTTP and its artwork route serves no arbitrary address', async t => {
  const { call } = await fixture(t);
  const before = await call('/api/v1/status');
  assert.deepEqual((await call('/api/v1/catalog')).data, { sections: [], online: [] }, 'entries for unregistered connectors are left out');
  assert.equal((await call('/api/v1/catalog', { method: 'POST', json: {} })).status, 405);
  assert.equal((await call('/api/v1/catalog/not-an-entry/icon')).status, 404);
  assert.equal((await call('/api/v1/catalog/not-an-entry/icon?url=https://evil.example/a.png')).status, 400);
  assert.equal((await call('/api/v1/status')).data.sourceCount, before.data.sourceCount);
});
