// Mentions of the person's own Mastodon account: read only on a click on this computer, public and unlisted only, kept
// apart from the library's items, and never reached by another device, the agent, or MCP. Every provider is a stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProviderBusyError } from '../dist/connectors/api-http.js';
import { createMastodonConnector, mastodonMentions } from '../dist/connectors/mastodon.js';
import { InternetService } from '../dist/core/service.js';
import { TOOLS } from '../dist/core/tools.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { runCli } from '../dist/adapters/cli.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { otherDevice } from './fixtures/other-device.mjs';

const TOKEN = 'synthetic-mastodon-token-1234';
const SERVER = 'mastodon.example';
const ME = '100';
const status = (accountId, id, overrides = {}) => ({
  id, uri: `https://${SERVER}/users/${accountId}/statuses/${id}`, url: `https://${SERVER}/@person${accountId}/${id}`, content: `<p>@me Post ${id}</p>`,
  created_at: '2026-11-07T12:00:00.000Z', visibility: 'public', account: { id: accountId, acct: `person${accountId}`, display_name: `Person ${accountId}`, avatar_static: `https://cdn.example.com/${accountId}.png` }, ...overrides,
});
const mention = (id, overrides = {}, type = 'mention') => ({ id, type, created_at: `2026-11-07T12:${String(Number(id) % 60).padStart(2, '0')}:00.000Z`, status: status(String(200 + Number(id)), `9${id}`, overrides) });

test('mentions keep only public and unlisted posts, move past the rest, and tell a reply from a mention', async () => {
  const asked = [];
  const rows = [
    mention('5', { in_reply_to_account_id: ME }),
    mention('4', { visibility: 'unlisted' }),
    mention('3', { visibility: 'direct', content: '<p>DIRECT-MESSAGE</p>' }),
    mention('2', { visibility: 'private', content: '<p>FOLLOWERS-ONLY</p>' }),
    { id: '6', type: 'favourite', status: status('9', '96') },
    { id: 'broken' },
  ];
  const page = await mastodonMentions(SERVER, TOKEN, ME, '1', new AbortController().signal, async (address, request) => { asked.push({ address, request }); return rows; });
  assert.equal(asked.length, 1);
  const url = new URL(asked[0].address);
  assert.equal(url.host, SERVER);
  assert.equal(url.pathname, '/api/v1/notifications');
  assert.deepEqual(url.searchParams.getAll('types[]'), ['mention']);
  assert.equal(url.searchParams.get('min_id'), '1');
  assert.equal(asked[0].request.bearerToken, TOKEN);
  assert.ok(!asked[0].address.includes(TOKEN));
  assert.deepEqual(page.mentions.map(entry => [entry.id, entry.kind]), [['5', 'reply'], ['4', 'mention']]);
  assert.equal(page.newestId, '6', 'what was left out is still passed, so it is never asked for again');
  assert.ok(!JSON.stringify(page).includes('DIRECT-MESSAGE') && !JSON.stringify(page).includes('FOLLOWERS-ONLY'));
  assert.equal(page.full, false);
});

function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-internet-inbox-'))));
  const requests = [];
  const world = { pages: [], fail: null, onRead: null };
  const api = async (address, request) => {
    const url = new URL(address);
    requests.push({ host: url.host, path: url.pathname, since: url.searchParams.get('min_id'), bearer: request.bearerToken, address });
    if (url.pathname === '/api/v1/accounts/verify_credentials') return { id: ME, username: 'me', acct: 'me', display_name: 'Me' };
    if (url.pathname === '/api/v2/instance') return { configuration: { statuses: { max_characters: 500 } } };
    if (url.pathname === '/api/v1/notifications') {
      world.onRead?.();
      if (world.fail) throw world.fail;
      return world.pages.shift() ?? [];
    }
    throw new Error(`Unexpected request to ${url.pathname}`);
  };
  const pictures = [];
  const service = new InternetService(dir, [createMastodonConnector(api)], { apiFetcher: api }, async url => { pictures.push(url); return { contentType: 'image/png', body: Buffer.from([0x89, 0x50]) }; });
  t.after(() => { try { service.close(); } catch { /* closed by the test */ } rmSync(dir, { recursive: true, force: true }); });
  const connect = async () => {
    await service.prepareCredentials();
    service.credentialSet('mastodon.accessToken', TOKEN);
    await service.sendingConnectMastodon({ instance: SERVER });
    requests.length = 0;
  };
  return { dir, service, world, requests, pictures, connect, reads: () => requests.filter(entry => entry.path === '/api/v1/notifications') };
}

const full = (from) => Array.from({ length: 40 }, (_, index) => mention(String(from + 39 - index)));

test('a refresh reads new mentions only, keeps them apart from items, and never repeats one', async t => {
  const f = library(t);
  assert.deepEqual(await f.service.inboxRefresh(), { status: 'skipped', reason: 'not_connected', added: 0, moreWaiting: false });
  assert.equal(f.reads().length, 0);
  await f.connect();
  f.world.pages = [[mention('12'), mention('11', { in_reply_to_account_id: ME }), mention('10', { visibility: 'direct' })]];
  const first = await f.service.inboxRefresh();
  assert.deepEqual(first, { status: 'ok', added: 2, moreWaiting: false });
  assert.equal(f.reads()[0].since, null, 'the first read takes the newest page');

  f.world.pages = [[mention('13'), mention('12')]];
  assert.equal((await f.service.inboxRefresh()).added, 1, 'one already here is not added again');
  assert.equal(f.reads()[1].since, '12');

  const page = f.service.inbox();
  assert.deepEqual(page.items.map(event => event.id), ['13', '12', '11']);
  assert.equal(page.items[2].kind, 'reply');
  assert.equal(page.unread, 3);
  assert.deepEqual(page.account, { username: `me@${SERVER}`, server: SERVER });
  assert.equal(f.service.itemList().total, 0, 'mentions are not items');
  assert.equal(f.service.status().items ?? 0, 0);
  assert.equal(f.service.dailyEdition().items.length, 0, 'and never reach Today');
  const tools = TOOLS.map(tool => tool.name).join(' ');
  assert.doesNotMatch(tools, /inbox|mention/, 'no agent or MCP tool reaches them');
});

test('a long gap is read three pages at a time and says more is waiting; a failure keeps what was kept', async t => {
  const f = library(t);
  await f.connect();
  f.world.pages = [[mention('1')]];
  await f.service.inboxRefresh();
  f.world.pages = [full(2), full(42), full(82), full(122)];
  const result = await f.service.inboxRefresh();
  assert.deepEqual(result, { status: 'ok', added: 120, moreWaiting: true });
  assert.deepEqual(f.reads().slice(1).map(entry => entry.since), ['1', '41', '81']);
  assert.equal(f.service.inbox().moreWaiting, true);
  const next = await f.service.inboxRefresh();
  assert.equal(next.added, 40);
  assert.equal(f.reads()[4].since, '121', 'it goes on from where it stopped');

  f.world.fail = new ProviderBusyError('Provider returned HTTP 429. private-detail');
  const busy = await f.service.inboxRefresh();
  assert.equal(busy.status, 'error');
  assert.equal(busy.error, 'Mastodon asked to slow down. Try again in a few minutes.');
  assert.equal(f.service.inbox().total, 161, 'every mention already here stays');
  assert.ok(!JSON.stringify(f.service.inbox()).includes('private-detail'));
});

test('a refresh that outlives its account keeps nothing for it', async t => {
  const f = library(t);
  await f.connect();
  f.world.pages = [[mention('7')]];
  f.world.onRead = () => f.service.channels.forgetMastodon();
  const result = await f.service.inboxRefresh();
  assert.equal(result.status, 'skipped');
  assert.equal(result.reason, 'account_changed');
  assert.equal(f.service.inbox().account, null);
});

test('read and done are local, page without skipping, and a stale change is refused', async t => {
  const f = library(t);
  await f.connect();
  f.world.pages = [[mention('6'), mention('5'), mention('4'), mention('3')]];
  await f.service.inboxRefresh();
  const reads = f.reads().length;
  const first = f.service.inbox({ show: 'unread', limit: 2 });
  for (const event of first.items) f.service.inboxUpdate(event.id, { read: true });
  const second = f.service.inbox({ show: 'unread', limit: 2, after: first.nextAfter });
  assert.deepEqual(second.items.map(event => event.id), ['4', '3'], 'an offset would have skipped these');
  const done = f.service.inboxUpdate('6', { done: true });
  assert.equal(done.done, true);
  assert.equal(done.revision, 3);
  assert.deepEqual(f.service.inbox({ show: 'done' }).items.map(event => event.id), ['6']);
  assert.deepEqual(f.service.inbox().items.map(event => event.id), ['5', '4', '3']);
  assert.throws(() => f.service.inboxUpdate('6', { done: false, revision: 1 }), error => error.current?.revision === 3);
  assert.equal(f.service.inboxUpdate('6', { done: false, revision: 3 }).done, false);
  assert.throws(() => f.service.inboxUpdate('999', { read: true }), /Mention not found/);
  assert.throws(() => f.service.inboxUpdate('5', {}), /read or done/);
  assert.throws(() => f.service.inbox({ after: 'nope!' }), /after value/);
  assert.equal(f.reads().length, reads, 'nothing changes on Mastodon');
});

test('HTTP reaches mentions only on this computer with the token; pictures need this computer', async t => {
  const f = library(t);
  await f.connect();
  f.world.pages = [[mention('8')]];
  const assets = join(f.dir, 'assets');
  mkdirSync(assets);
  writeFileSync(join(assets, 'index.html'), '<!doctype html><title>Fixture</title>');
  const token = 'synthetic-run-token';
  const server = createWebServer(f.service, { assetsDirectory: assets, agent: { service: { setHostStatus() {}, stop() {} }, token } });
  // A device the owner signed in, with every scope, so what refuses it below is the route's own rule.
  const otherComputer = await otherDevice(f.service);
  t.after(async () => { if (server.listening) await closeWebServer(server); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const call = (path, options = {}) => new Promise((resolve, reject) => {
    const body = options.json === undefined ? undefined : JSON.stringify(options.json);
    const headers = { ...(body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-fn-internet': '1' } : {}), ...(options.token === false ? {} : { 'x-fn-internet-agent': token }), ...options.headers };
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method: options.method ?? 'GET', headers, agent: false }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let data; try { data = JSON.parse(text); } catch { /* a picture */ } resolve({ status: res.statusCode, data }); });
    });
    req.on('error', reject);
    req.end(body);
  });
  assert.equal((await call('/api/v1/inbox/refresh', { method: 'POST', json: {}, token: false })).status, 403, 'not without the token');
  assert.equal((await call('/api/v1/inbox/refresh', { method: 'POST', json: {}, headers: { 'x-forwarded-for': '100.64.0.2', ...otherComputer } })).status, 403, 'not from another device');
  assert.equal(f.reads().length, 0);
  assert.equal((await call('/api/v1/inbox/refresh', { method: 'POST', json: {} })).data.added, 1);
  const page = await call('/api/v1/inbox');
  assert.equal(page.status, 200);
  assert.equal(page.data.items[0].id, '8');
  assert.equal((await call('/api/v1/inbox', { token: false })).status, 403);
  assert.equal((await call('/api/v1/inbox/8', { method: 'PATCH', json: { read: true } })).data.read, true);
  const stale = await call('/api/v1/inbox/8', { method: 'PATCH', json: { done: true, revision: 1 } });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.current.read, true);
  assert.equal((await call('/api/v1/inbox/77', { method: 'PATCH', json: { read: true } })).status, 404);
  assert.equal((await call('/api/v1/inbox/8/images/avatar', { token: false })).status, 200, 'a picture needs only this computer');
  assert.deepEqual(f.pictures, ['https://cdn.example.com/208.png']);
  assert.equal((await call('/api/v1/inbox/8/images/avatar', { headers: { 'x-forwarded-for': '100.64.0.2', ...otherComputer } })).status, 403);
  assert.equal((await call('/api/v1/status')).data.inbox, undefined, 'status says nothing about mentions');

  await closeWebServer(server);
  f.service.close();
  const listed = await runCli(['--data-dir', f.dir, 'inbox', 'list']);
  assert.equal(listed.items[0].id, '8');
  assert.equal((await runCli(['--data-dir', f.dir, 'inbox', 'update', '8', '--done', 'true'])).done, true);
});
