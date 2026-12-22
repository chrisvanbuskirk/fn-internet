import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ApiRequestError, ProviderBusyError } from '../dist/connectors/api-http.js';
import { createMastodonConnector, mastodonNextPage } from '../dist/connectors/mastodon.js';
import { InternetService } from '../dist/core/service.js';
import { AgentToolGate, MODEL_READABLE_CONNECTORS } from '../dist/core/tools.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { runCli } from '../dist/adapters/cli.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const TOKEN = 'synthetic-mastodon-token-1234';
const SERVER = 'mastodon.example';
const person = (id, acct = `person${id}`, display_name = `Person ${id}`) => ({ id, username: acct.split('@')[0], acct, display_name });
const post = (accountId, id, overrides = {}) => ({
  id, uri: `https://${SERVER}/users/${accountId}/statuses/${id}`, url: `https://${SERVER}/@person${accountId}/${id}`, content: `<p>Post ${id} &amp; more</p>`,
  created_at: '2026-11-01T12:00:00.000Z', visibility: 'public', account: { id: accountId, acct: `person${accountId}` }, ...overrides,
});

/** Every provider call here is a stand-in, and records where it went and what it carried. */
function library(t, options = {}) {
  const made = realpathSync(mkdtempSync(join(tmpdir(), 'li-mastodon-')));
  const dir = options.keyStore ? made : plainLibrary(made);
  const world = { me: '100', followingCount: undefined, pages: [[person('1'), person('2')]], posts: {}, busyAfter: Infinity, fail: null, nextLink: undefined, ...options.world };
  const requests = [];
  const api = async (address, request) => {
    const url = new URL(address);
    requests.push({ host: url.hostname, path: url.pathname, search: url.search, bearer: request.bearerToken, instance: request.instance });
    if (world.fail?.(url)) throw new ApiRequestError('Provider returned HTTP 500.');
    if (url.pathname === '/api/v1/accounts/verify_credentials') return { ...person(world.me, 'me', 'Me'), ...(world.followingCount === undefined ? {} : { following_count: world.followingCount }) };
    if (url.pathname === '/api/v2/instance') return { configuration: { statuses: { max_characters: 500 } } };
    const following = /^\/api\/v1\/accounts\/([0-9]+)\/following$/.exec(url.pathname);
    if (following) {
      const index = Number(url.searchParams.get('max_id') ?? 0);
      const next = index + 1 < world.pages.length ? (world.nextLink ?? (n => `<https://${SERVER}/api/v1/accounts/${following[1]}/following?max_id=${n}>; rel="next"`))(index + 1) : null;
      request.onLink?.(next);
      return world.pages[index];
    }
    const statuses = /^\/api\/v1\/accounts\/([0-9]+)\/statuses$/.exec(url.pathname);
    if (statuses) {
      if (requests.filter(entry => entry.path.endsWith('/statuses')).length > world.busyAfter) throw new ProviderBusyError('Provider returned HTTP 429.');
      return world.posts[statuses[1]] ?? [post(statuses[1], `${statuses[1]}0`)];
    }
    throw new Error(`Unexpected request to ${url.pathname}`);
  };
  const fetched = [];
  const rss = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async source => { fetched.push(source.name); return { items: [] }; } };
  const service = new InternetService(dir, [createMastodonConnector(api), rss], { apiFetcher: api, ...(options.now ? { now: options.now } : {}), ...(options.keyStore ? { keyStore: options.keyStore } : {}) });
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const connect = async () => {
    await service.prepareCredentials();
    service.credentialSet('mastodon.accessToken', TOKEN);
    await service.sendingConnectMastodon({ instance: SERVER });
    requests.length = 0;
  };
  const people = () => service.sourceList({ limit: 100 }).items.filter(source => source.connectorId === 'mastodon');
  return { dir, service, world, requests, fetched, connect, people };
}

const connector = (fetcher = async () => []) => createMastodonConnector(fetcher);
const source = { id: 's', connectorId: 'mastodon', name: 'Person', config: { instance: SERVER, accountId: '1' } };
const context = { signal: new AbortController().signal, accessToken: TOKEN, instance: SERVER, credential: () => undefined };

test('a post is read through the person\'s own server, and only what is public comes back', async () => {
  const asked = [];
  const rows = [
    post('1', '1'),
    post('1', '2', { visibility: 'unlisted', content: '<p>Quiet</p><p>post</p>' }),
    post('1', '3', { visibility: 'private', content: '<p>Followers only</p>' }),
    post('1', '4', { visibility: 'direct', content: '<p>Direct</p>' }),
    post('1', '5', { reblog: post('2', '50') }),
    post('1', '6', { in_reply_to_account_id: '77' }),
    post('2', '6', { content: '<p>Someone else</p>' }),
    post('1', '7', { content: '' }),
    post('1', '8', { spoiler_text: 'Food', content: '<p>Soup</p>', sensitive: true, media_attachments: [{ preview_url: 'https://cdn.example.com/soup.png', description: 'A bowl' }] }),
    post('1', '9', { content: '', media_attachments: [{ preview_url: 'https://cdn.example.com/lake.png', description: 'A lake' }], url: 'javascript:alert(1)' }),
    post('1', '1'),
    { id: 'broken' },
  ];
  const { items } = await connector(async (address, request) => { asked.push({ address, request }); return rows; }).sync(source, { ...context, following: new Set(['2']) });
  assert.equal(asked.length, 1);
  const url = new URL(asked[0].address);
  assert.equal(url.hostname, SERVER);
  assert.equal(url.pathname, '/api/v1/accounts/1/statuses');
  assert.equal(url.searchParams.get('limit'), '40');
  assert.ok(!asked[0].address.includes(TOKEN), 'the token never goes in an address');
  assert.equal(asked[0].request.bearerToken, TOKEN);
  assert.equal(asked[0].request.instance, SERVER);
  assert.deepEqual(items.map(item => item.title), ['Post 1 & more', 'Quiet post', 'Content warning: Food', 'A lake']);
  assert.ok(items.every(item => item.kind === 'post' && item.author === `@person1@${SERVER}`));
  assert.equal(items[2].imageUrl, undefined, 'a picture marked sensitive stays out');
  assert.equal(items[2].post.warning, 'Food');
  assert.equal(items[3].imageUrl, 'https://cdn.example.com/lake.png');
  assert.equal(items[3].url, `https://${SERVER}/users/1/statuses/9`, 'an address that is not a web page falls back');
  assert.equal(items[0].externalId, `https://${SERVER}/users/1/statuses/1`, 'the same post has the same ID after a move');
});

test('a source can\'t send the token to a server of its choosing', async () => {
  let asked = 0;
  const fetcher = async () => { asked++; return []; };
  await assert.rejects(connector(fetcher).sync({ ...source, config: { instance: 'elsewhere.example', accountId: '1' } }, context), /Connect this Mastodon account/);
  await assert.rejects(connector(fetcher).sync(source, { ...context, instance: undefined }), /Connect this Mastodon account/);
  await assert.rejects(connector(fetcher).sync(source, { ...context, accessToken: undefined }), /Connect this Mastodon account/);
  await assert.rejects(connector(fetcher).sync({ ...source, config: { instance: 'http://evil.example', accountId: '1' } }, context));
  await assert.rejects(connector(fetcher).sync({ ...source, config: { instance: SERVER, accountId: '1/../../x' } }, context));
  assert.equal(asked, 0);
});

test('only a page\'s number is taken from a next link', () => {
  assert.equal(mastodonNextPage(null), null);
  assert.equal(mastodonNextPage(`<https://${SERVER}/x?min_id=9>; rel="prev"`), null);
  assert.equal(mastodonNextPage(`<https://${SERVER}/x?min_id=9>; rel="prev", <https://other.example/x?max_id=7>; rel="next"`), '7');
  assert.equal(mastodonNextPage(`<https://${SERVER}/x?max_id=7>; title="More"; rel=next`), '7', 'other parameters can come first');
  assert.throws(() => mastodonNextPage(`<https://${SERVER}/x?max_id=1%2F..>; rel="next"`), /invalid next page/);
  assert.throws(() => mastodonNextPage(`<https://${SERVER}/x>; rel="next"`), /invalid next page/);
  assert.throws(() => mastodonNextPage('<not an address>; rel="next"'));
  assert.throws(() => mastodonNextPage(`${'x'.repeat(8193)}`), /invalid next page/);
});

test('checking follows reads every page and makes each person a source', async t => {
  const { service, world, requests, connect, people } = library(t, { world: { pages: [[person('1'), person('2')], [person('3', 'sana@other.example', 'Sana')]], nextLink: n => `<https://other.example/stolen?max_id=${n}>; rel="next"` } });
  await connect();
  const result = await service.mastodonReconcile({ force: true });
  assert.deepEqual([result.status, result.added, result.total], ['ok', 3, 3]);
  assert.deepEqual(people().map(row => [row.name, row.enabled, row.config.instance, row.config.accountId]).sort((a, b) => a[3].localeCompare(b[3])), [['Person 1', true, SERVER, '1'], ['Person 2', true, SERVER, '2'], ['Sana', true, SERVER, '3']]);
  assert.ok(requests.every(entry => entry.host === SERVER && entry.instance === SERVER && entry.bearer === TOKEN), 'a next link can\'t move the token');
  const status = service.mastodonStatus();
  assert.deepEqual([status.connected, status.followingCount, status.includedSources, status.account.id, status.account.username], [true, 3, 3, `100@${SERVER}`, `me@${SERVER}`]);
  assert.ok(status.reconciliation.lastCheckedAt);
  assert.ok(!JSON.stringify(status).includes(TOKEN));

  // Someone unfollowed is paused with their posts, and following them again brings them back.
  await service.syncSection('mastodon');
  const before = service.itemList({ connectorId: 'mastodon' }).total;
  world.pages = [[person('1'), person('2')]];
  assert.equal((await service.mastodonReconcile({ force: true })).removed, 1);
  assert.equal(people().find(row => row.name === 'Sana').enabled, false);
  assert.equal(service.itemList({ connectorId: 'mastodon' }).total, before);
  world.pages = [[person('1'), person('2'), person('3', 'sana@other.example', 'Sana')]];
  assert.equal((await service.mastodonReconcile({ force: true })).restored, 1);
  assert.equal(people().find(row => row.name === 'Sana').enabled, true);
});

test('a list that can\'t be trusted changes nothing', async t => {
  const { service, world, connect, people } = library(t);
  await connect();
  await service.mastodonReconcile({ force: true });
  const unchanged = () => people().map(row => [row.name, row.enabled]);
  const before = unchanged();
  const fails = async change => {
    const restore = { ...world };
    Object.assign(world, change);
    const result = await service.mastodonReconcile({ force: true });
    Object.assign(world, restore);
    assert.equal(result.status, 'error');
    assert.match(result.error, /Existing sources were preserved/);
    assert.ok(!JSON.stringify(result).includes(TOKEN));
    assert.deepEqual(unchanged(), before);
  };
  // A later page fails.
  await fails({ pages: [[person('1')], [person('2')]], fail: url => url.searchParams.get('max_id') === '1' });
  // A page repeats someone, or never moves on.
  await fails({ pages: [[person('1')], [person('1')]] });
  await fails({ pages: [[person('1')], [person('2')], [person('3')]], nextLink: () => `<https://${SERVER}/x?max_id=1>; rel="next"` });
  // A row is broken, or the next link is.
  await fails({ pages: [[person('1'), { id: 'x', acct: 'y' }]] });
  await fails({ pages: [[person('1')], [person('2')]], nextLink: () => `<https://${SERVER}/x?max_id=abc>; rel="next"` });
  // It says there are follows, and shows none, or far fewer.
  await fails({ pages: [[]], followingCount: 2 });
  await fails({ pages: [[person('1'), person('2')]], followingCount: 200 });
  // A truncated list where the server reports far more follows than the returned page is rejected.
  await fails({ pages: [Array.from({ length: 80 }, (_, index) => person(String(index + 1)))], followingCount: 160 });
  // The token turns out to be someone else's.
  await fails({ me: '999' });
  // A count can drift a little.
  world.pages = [[person('1'), person('2')]];
  world.followingCount = 5;
  assert.equal((await service.mastodonReconcile({ force: true })).status, 'ok');
  // Truly following nobody is still a real answer.
  world.pages = [[]];
  world.followingCount = 0;
  assert.equal((await service.mastodonReconcile({ force: true })).removed, 2);
});

for (const kind of ['plain', 'encrypted']) {
  test(`an unreadable ${kind} token fails its own check, and the rest of a refresh still runs`, async t => {
    const entries = new Map();
    const keyStore = kind === 'encrypted' ? { backend: 'keychain', get: async name => entries.get(name) ?? null, set: async (name, value) => { entries.set(name, value); }, remove: async name => entries.delete(name) } : undefined;
    let clock = Date.now();
    const { dir, service, fetched, connect } = library(t, { now: () => clock, ...(keyStore ? { keyStore } : {}) });
    service.sourceAdd({ connectorId: 'rss', name: 'Synthetic feed', config: {} });
    await connect();
    await service.mastodonReconcile({ force: true });
    const [file, damaged] = kind === 'encrypted' ? ['mastodon.accessToken.enc', '{"not":"a sealed file"}'] : ['mastodon.accessToken.secret', 'short'];
    writeFileSync(join(dir, 'credentials', file), damaged, { mode: 0o600 });

    // Long enough that the feed is due, whatever time of day this runs.
    clock += 3 * 24 * 60 * 60_000;
    const refreshed = await service.refresh();
    const check = refreshed.accounts.find(account => account.provider === 'mastodon');
    assert.equal(check.status, 'error');
    assert.match(check.error, /damaged/);
    assert.ok(!check.error.includes(TOKEN));
    assert.equal(refreshed.ok, false, 'the failed check is reported');
    assert.ok(fetched.includes('Synthetic feed'), 'the feed was still collected');
    assert.ok(refreshed.retention, 'the daily clean up still ran');
    const person = refreshed.items.find(item => item.sourceName.startsWith('Person'));
    if (person) {
      assert.equal(person.status, 'error');
      assert.ok(!person.error.includes(TOKEN));
    }
    assert.deepEqual(await service.mastodonReconcile({ force: true }).then(result => result.status), 'error', 'asking for the check directly reports it too');
  });
}

test('a check that throws, for whatever reason, leaves the others and collection to run', async t => {
  const { service, fetched, connect } = library(t);
  service.sourceAdd({ connectorId: 'rss', name: 'Synthetic feed', config: {} });
  await connect();
  await service.mastodonReconcile({ force: true });
  for (const name of ['blueskyStatus', 'mastodonStatus']) {
    const real = service[name];
    service[name] = () => { throw new Error('Synthetic failure with a private detail.'); };
    fetched.length = 0;
    const refreshed = await service.refresh();
    const check = refreshed.accounts.find(account => account.provider === name.replace('Status', ''));
    assert.equal(check.status, 'error', name);
    assert.doesNotMatch(check.error, /private detail/, name);
    assert.equal(refreshed.ok, false, name);
    service[name] = real;
  }
  const failing = service.blueskyStatus;
  service.blueskyStatus = () => ({ ...failing.call(service), connected: true });
  service.blueskyReconcile = async () => { throw new Error('Synthetic failure with a private detail.'); };
  const refreshed = await service.refresh();
  assert.equal(refreshed.accounts.find(account => account.provider === 'bluesky').status, 'error');
  assert.ok(refreshed.accounts.find(account => account.provider === 'mastodon'), 'the next check still ran');
});

test('nothing is collected until a person checks follows once', async t => {
  const { service, requests, connect, people } = library(t);
  await connect();
  const first = await service.refresh();
  assert.ok(!first.accounts.some(account => account.provider === 'mastodon'), 'connecting is also how the agent gets to use the account');
  assert.deepEqual(requests, []);
  assert.equal(people().length, 0);
  await service.mastodonReconcile({ force: true });
  assert.equal(people().length, 2);
  requests.length = 0;
  const refreshed = await service.mastodonRefresh();
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.account.reason, 'not_due');
  assert.equal(refreshed.inserted, 2);
});

test('a first check that failed can be tried again straight away', async t => {
  const { service, world, connect, people } = library(t);
  await connect();
  world.fail = url => url.pathname.endsWith('/following');
  assert.equal((await service.mastodonRefresh()).account.status, 'error');
  world.fail = null;
  const again = await service.mastodonRefresh();
  assert.deepEqual([again.account.status, again.account.added, again.ok], ['ok', 2, true]);
  assert.equal(people().length, 2);
});

test('a slowed-down server leaves the rest for next time, and they go first', async t => {
  let clock = Date.parse('2030-11-02T07:30:00');
  const { service, world, requests, connect, people, fetched } = library(t, { now: () => clock, world: { pages: [[person('1'), person('2'), person('3')]], busyAfter: 1 } });
  await connect();
  await service.mastodonReconcile({ force: true });
  service.sourceAdd({ connectorId: 'rss', name: 'Site', config: { key: 'site' } });
  clock = Date.parse('2030-11-02T08:00:00');
  requests.length = 0;
  const results = await service.sync();
  const mastodon = results.filter(result => result.sourceName.startsWith('Person'));
  assert.deepEqual(mastodon.map(result => result.status), ['ok', 'error', 'skipped']);
  assert.equal(results.find(result => result.sourceName === 'Site').status, 'ok');
  assert.equal(requests.length, 2, 'it stopped asking');
  assert.deepEqual(fetched, ['Site'], 'other services carry on');
  assert.match(mastodon[1].error, /asked to slow down/);

  // At the next slot everyone is due, and whoever has waited longest goes first.
  clock = Date.parse('2030-11-02T13:00:00');
  world.busyAfter = Infinity;
  requests.length = 0;
  const later = (await service.refresh()).items.filter(item => item.sourceName.startsWith('Person'));
  assert.equal(later[0].sourceName, mastodon[2].sourceName);

  // Collecting everything by hand takes turns too, or the same person would never get one.
  clock = Date.parse('2030-11-02T14:00:00');
  world.busyAfter = 0;
  requests.length = 0;
  const first = (await service.sync()).filter(result => result.sourceName.startsWith('Person'));
  clock = Date.parse('2030-11-02T15:00:00');
  requests.length = 0;
  const second = (await service.sync()).filter(result => result.sourceName.startsWith('Person'));
  assert.notEqual(first[0].sourceName, second[0].sourceName);
  assert.ok(later.every(item => item.status === 'ok'));
  assert.equal(people().length, 3);
});

test('Mastodon has a schedule and a limit like every other section', async t => {
  let clock = Date.parse('2026-11-02T08:00:00');
  const { service, world, connect, people, requests } = library(t, { now: () => clock, world: { pages: [[person('1')]], posts: { 1: [post('1', '10', { created_at: '2026-11-02T07:00:00.000Z' }), post('1', '11', { created_at: '2026-01-01T07:00:00.000Z' })] } } });
  await connect();
  await service.mastodonReconcile({ force: true });
  const [only] = people();

  const section = () => service.scheduleStatus().sections.find(row => row.id === 'mastodon');
  assert.deepEqual(section().effectiveHours, [7, 12, 19], 'the default until it has its own');
  service.scheduleSetSection('mastodon', [9]);
  assert.deepEqual(section().hours, [9]);
  assert.equal(service.sourceScheduleRead(only.id).from, 'section');
  service.sourceScheduleSet(only.id, [10]);
  assert.deepEqual(service.sourceScheduleRead(only.id).effectiveHours, [10]);
  service.sourceScheduleSet(only.id, null);
  service.scheduleSetSection('mastodon', []);
  clock = Date.parse('2026-11-02T20:00:00');
  requests.length = 0;
  await service.refresh();
  assert.ok(!requests.some(entry => entry.path.endsWith('/statuses')), 'off means it waits to be asked');

  const keeps = () => service.retentionStatus().sections.find(row => row.id === 'mastodon');
  assert.equal(keeps().effectiveKeep, 'all');
  await service.retentionSet({ scope: 'section', section: 'mastodon', keep: 30 });
  assert.equal(keeps().keep, 30);
  const collected = await service.syncSection('mastodon');
  assert.deepEqual([collected[0].fetched, collected[0].inserted], [2, 1], 'an old post stays out');
  assert.deepEqual(service.itemList({ connectorId: 'mastodon' }).items.map(item => item.externalId), [`https://${SERVER}/users/1/statuses/10`]);
  await service.retentionSet({ scope: 'source', sourceId: only.id, keep: 'all' }, 0);
  assert.equal(service.sourceRetentionRead(only.id).from, 'source');
  assert.equal(world.me, '100');
});

test('a new token isn\'t sent anywhere until it has been checked', async t => {
  const { service, requests, connect, people } = library(t);
  await connect();
  await service.mastodonReconcile({ force: true });
  await service.syncSection('mastodon');
  requests.length = 0;

  service.credentialSet('mastodon.accessToken', 'synthetic-other-token-5678');
  assert.equal(service.mastodonStatus().connected, false);
  assert.equal((await service.mastodonReconcile({ force: true })).reason, 'not_connected');
  assert.deepEqual(await service.syncSection('mastodon'), [], 'its people wait');
  assert.deepEqual(await service.mastodonRefresh().then(result => result.sources), 0);
  assert.equal((await service.sync()).length, 0);
  assert.equal(service.scheduleAnyDue(), false);
  assert.deepEqual(requests, [], 'nothing went to the old server');
  assert.equal((await service.sync(people()[0].id))[0].status, 'error', 'asking for one person says why');
  assert.deepEqual(requests, []);

  await service.sendingConnectMastodon({ instance: SERVER });
  assert.equal(service.mastodonStatus().connected, true);
  assert.equal(people().filter(row => row.enabled).length, 2, 'the same account keeps its people');
  requests.length = 0;
  await service.syncSection('mastodon');
  assert.ok(requests.every(entry => entry.bearer === 'synthetic-other-token-5678'));
});

test('a token can\'t be pointed at another server by accident', async t => {
  const { service, requests, connect } = library(t);
  await connect();
  await assert.rejects(service.sendingConnectMastodon({ instance: 'elsewhere.example' }), /belongs to mastodon\.example/);
  assert.deepEqual(requests, [], 'nothing went there');
  assert.equal(service.mastodonStatus().connected, true);
  // Someone moving servers saves that server's token, which is theirs to send there.
  service.credentialSet('mastodon.accessToken', 'synthetic-other-token-5678');
  await service.sendingConnectMastodon({ instance: 'elsewhere.example' });
  assert.ok(requests.every(entry => entry.host === 'elsewhere.example' && entry.bearer === 'synthetic-other-token-5678'));
});

test('moving between accounts on one server keeps who each one follows', async t => {
  const { service, world, connect, people } = library(t);
  await connect();
  world.pages = [[person('1'), person('2')]];
  await service.mastodonReconcile({ force: true });
  world.me = '200';
  world.pages = [[person('2'), person('3')]];
  await service.sendingConnectMastodon({ instance: SERVER });
  const moved = await service.mastodonReconcile({ force: true });
  assert.deepEqual([moved.status, moved.added, moved.restored], ['ok', 1, 1]);
  assert.deepEqual(people().filter(row => row.enabled).map(row => row.name).sort(), ['Person 2', 'Person 3'], 'someone both follow is not left paused');
  assert.equal(service.mastodonStatus().followingCount, 2);

  // Going back doesn't wait a day for the first check to be due.
  world.me = '100';
  world.pages = [[person('1'), person('2')]];
  await service.sendingConnectMastodon({ instance: SERVER });
  assert.equal(people().filter(row => row.enabled).length, 0);
  const back = await service.accountReconcileDue();
  assert.equal(back.find(result => result.provider === 'mastodon').status, 'ok');
  assert.deepEqual(people().filter(row => row.enabled).map(row => row.name).sort(), ['Person 1', 'Person 2']);
});

test('connecting a different account pauses the old one\'s people and keeps their posts', async t => {
  const { service, world, connect, people } = library(t);
  await connect();
  await service.mastodonReconcile({ force: true });
  await service.syncSection('mastodon');
  const posts = service.itemList({ connectorId: 'mastodon' }).total;
  world.me = '200';
  world.pages = [[person('7')]];
  await service.sendingConnectMastodon({ instance: SERVER });
  assert.equal(people().filter(row => row.enabled).length, 0);
  assert.equal(service.itemList({ connectorId: 'mastodon' }).total, posts);
  assert.equal(service.mastodonStatus().followingCount, 0);
  const result = await service.mastodonReconcile({ force: true });
  assert.deepEqual([result.status, result.added], ['ok', 1]);
  assert.deepEqual(people().filter(row => row.enabled).map(row => row.name), ['Person 7']);
  assert.equal(service.mastodonStatus().followingCount, 1);
});

test('people can\'t be added by hand, and removing someone keeps them removed', async t => {
  const { service, connect, people } = library(t);
  await connect();
  assert.throws(() => service.sourceAdd({ connectorId: 'mastodon', name: 'Anyone', config: { instance: 'elsewhere.example', accountId: '1' } }), /who your account follows/);
  await service.mastodonReconcile({ force: true });
  const [first] = people();
  assert.equal(service.sourceRemovalPreview(first.id).managedBy, 'mastodon');
  await service.sourceRemove(first.id, 0);
  await service.mastodonReconcile({ force: true });
  assert.equal(people().length, 1);
});

test('over HTTP and the CLI, without the token', async t => {
  const { dir, service, connect } = library(t);
  await connect();
  const server = createWebServer(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const call = async (path, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-fn-internet': '1' }, body: JSON.stringify(body) });
    const text = await response.text();
    assert.ok(!text.includes(TOKEN), path);
    return { status: response.status, json: JSON.parse(text) };
  };
  assert.equal((await call('/mastodon/connection')).json.connected, true);
  assert.deepEqual([(await call('/mastodon/reconcile', {})).json.added], [2]);
  assert.equal((await call('/mastodon/reconcile', { force: true })).status, 400, 'nothing extra');
  assert.deepEqual((await call('/sync', { section: 'mastodon' })).json.items.map(item => item.status), ['ok', 'ok']);
  assert.equal((await call('/mastodon/refresh', {})).json.ok, true);
  assert.equal((await call('/items?connectorId=mastodon')).json.total, 2);
  const put = async (path, body) => (await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-fn-internet': '1' }, body: JSON.stringify(body) })).status;
  assert.equal(await put('/schedules/sections/mastodon', { hours: [8] }), 200);
  assert.equal(await put('/retention/sections/mastodon', { keep: 400 }), 200);
  await closeWebServer(server);
  service.close();
  const status = await runCli(['--data-dir', dir, 'mastodon', 'status']);
  assert.deepEqual([status.connected, status.followingCount], [true, 2]);
  assert.ok(!JSON.stringify(status).includes(TOKEN));
});

test('for the agent it is one more place it can read, with a card to collect', async t => {
  const { service, connect } = library(t);
  assert.ok(MODEL_READABLE_CONNECTORS.includes('mastodon'));
  const gate = new AgentToolGate(service);
  assert.match(JSON.stringify(await gate.call('mastodon_reconcile', {})), /No Mastodon account/);
  await connect();
  const status = await gate.call('mastodon_status', {});
  assert.ok(!JSON.stringify(status).includes(TOKEN));
  for (const [name, args, title] of [
    ['mastodon_reconcile', {}, /Check Mastodon follows/],
    ['mastodon_refresh', {}, /Start collecting from Mastodon/],
    ['sync', { section: 'mastodon' }, /Refresh Mastodon now/],
    ['schedule_set', { scope: 'section', section: 'mastodon', hours: [9] }, /when Mastodon refreshes/],
    ['retention_set', { scope: 'section', section: 'mastodon', keep: 90 }, /how long Mastodon is kept/],
  ]) {
    const pending = await gate.call(name, args);
    assert.equal(pending.status, 'pending', name);
    assert.match(gate.describe(name, pending.input).title, title);
  }
  // Starting says it's starting something that keeps running, and once started it doesn't.
  assert.match(gate.describe('mastodon_refresh', {}).changes.join(' '), /keeps collecting.*until you stop/);
  assert.match(gate.describe('mastodon_reconcile', {}).changes.join(' '), /this starts it/);
  await service.mastodonReconcile({ force: true });
  assert.match(gate.describe('mastodon_refresh', {}).title, /Collect Mastodon posts/);
  assert.ok(!/this starts it/.test(gate.describe('mastodon_reconcile', {}).changes.join(' ')));
});
