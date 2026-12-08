import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { InternetService } from '../dist/core/service.js';
import { createXConnector } from '../dist/connectors/x.js';
import { createYoutubeConnector } from '../dist/connectors/youtube.js';
import { xFeedSettings } from '../dist/core/x-feed.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const channel = number => `UC${String(number).padStart(22, '0')}`;
const x = (id, username = `person${id}`) => ({ id: String(id), username, name: `Person ${id}` });
const youtube = id => ({ snippet: { title: `Channel ${id}`, resourceId: { channelId: channel(id) } } });
const client = { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' };
const scopes = { x: 'tweet.read users.read follows.read offline.access', youtube: 'https://www.googleapis.com/auth/youtube.readonly' };
const redirect = provider => `http://127.0.0.1:4317/api/v1/accounts/${provider}/callback`;
function fixture(t) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-account-reconcile-')));
  const state = { now: Date.parse('2026-11-01T12:00:00Z'), owners: { x: '123', youtube: channel(999) }, lists: { x: [], youtube: [] }, reads: [], handler: null };
  const api = async (value, options) => {
    const url = new URL(value);
    if (url.pathname.endsWith('/me')) return { data: { id: state.owners.x, username: 'owner', name: 'Owner' } };
    if (url.pathname.endsWith('/channels') && url.searchParams.has('mine')) return { items: [{ id: state.owners.youtube, snippet: { title: 'Owner channel' } }] };
    const provider = url.pathname.endsWith('/following') ? 'x' : 'youtube';
    state.reads.push({ provider, cursor: url.searchParams.get(provider === 'x' ? 'pagination_token' : 'pageToken') });
    if (state.handler) return state.handler(provider, url, options);
    return response(provider, state.lists[provider]);
  };
  const sync = async source => ({ ...(state.syncCursor ? { cursor: state.syncCursor } : {}), items: [{ externalId: 'fixture-item', url: `https://example.com/${source.id}`, title: 'Saved fixture', kind: source.connectorId === 'x' ? 'post' : 'video' }] });
  const connectors = [{ ...createXConnector(api), sync }, { ...createYoutubeConnector(undefined, api), sync }];
  const options = { now: () => state.now, apiFetcher: api, tokenFetcher: async provider => ({ token_type: 'bearer', access_token: `private-${provider}-access`, refresh_token: `private-${provider}-refresh`, expires_in: 3600, scope: scopes[provider] }) };
  const services = [];
  const open = () => { const service = new InternetService(dir, connectors, options); services.push(service); return service; };
  const service = open();
  t.after(() => { for (const instance of services) instance.close(); rmSync(dir, { recursive: true, force: true }); });
  const connect = async (provider, target = service) => {
    target.accountConfigure(provider, client);
    const start = target.accountAuthorize(provider, redirect(provider));
    await target.accountCallback(provider, { state: start.state, code: 'fixture-code' }, redirect(provider));
  };
  const status = (provider, target = service) => target.accountStatus().items.find(item => item.provider === provider).reconciliation;
  return { service, state, connect, status, open, advance: milliseconds => { state.now += milliseconds; } };
}
function response(provider, entries, next) {
  return provider === 'x' ? { data: entries, meta: { result_count: entries.length, ...(next ? { next_token: next } : {}) } } :
    { items: entries, ...(next ? { nextPageToken: next } : {}) };
}
const sources = service => service.sourceList({ limit: 100 }).items;
/** A scheduled check of X's follows only runs while X is being collected. */
const collectX = service => service.xFeedConfigure({ ...xFeedSettings.parse({}), enabled: true });
const byUsername = (service, username) => sources(service).find(source => source.config.username === username);

// These tests use synthetic accounts and never call a provider or read real credentials.
test('reconciliation owns new imports, preserves saved state and custom preferences, and follows stable X IDs through renames', async t => {
  const { service, state, connect, status } = fixture(t);
  await connect('x'); state.lists.x = [x(456), x(789)];
  assert.deepEqual(await service.accountImport('x'), { added: 2, existing: 0, total: 2, nextCursor: null, paused: 2 });
  const original = byUsername(service, 'person456');
  service.sourceUpdate(original.id, { enabled: true, name: 'My name', weight: 7 });
  await service.sync(original.id);
  const item = service.itemList().items[0]; service.itemUpdate(item.id, { read: true, saved: true });
  assert.equal(status('x').managedSources, 2);
  assert.equal((await service.accountReconcile('x')).removed, 0);
  state.lists.x = [x(789)];
  assert.equal((await service.accountReconcile('x', { force: true })).removed, 1);
  assert.equal(byUsername(service, 'person456').enabled, false);
  state.lists.x = [x(456, 'renamed'), x(789)];
  const result = await service.accountReconcile('x', { force: true });
  assert.equal(result.restored, 1); assert.equal(result.added, 0);
  const renamed = byUsername(service, 'renamed');
  assert.equal(renamed.id, original.id); assert.equal(renamed.enabled, true);
  assert.equal(renamed.name, 'My name'); assert.equal(renamed.weight, 7);
  assert.equal(renamed.cursor.userId, '456'); assert.equal(renamed.cursor.username, 'renamed');
  assert.ok(service.itemList().items[0].read && service.itemList().items[0].saved);
  assert.equal(byUsername(service, 'person789').enabled, false, 'initial paid source pause is preserved');
});

test('explicit pauses before or during absence override automatic restoration and removal leaves manual sources alone', async t => {
  const { service, state, connect } = fixture(t);
  await connect('youtube'); state.lists.youtube = [youtube(1), youtube(2)];
  await service.accountReconcile('youtube');
  const [one, two] = sources(service);
  const manual = service.sourceAdd({ connectorId: 'youtube', name: 'Manual', config: { channelId: channel(3) } });
  service.sourceUpdate(one.id, { enabled: false });
  state.lists.youtube = [];
  assert.equal((await service.accountReconcile('youtube', { force: true })).removed, 2);
  assert.equal(sources(service).find(s => s.id === manual.id).enabled, true);
  service.sourceUpdate(two.id, { enabled: false }); // Even a repeated pause is an explicit preference.
  state.lists.youtube = [youtube(1), youtube(2), youtube(3)];
  const result = await service.accountReconcile('youtube', { force: true });
  assert.equal(result.restored, 2); assert.equal(result.added, 0);
  assert.equal(sources(service).filter(s => [one.id, two.id].includes(s.id)).every(s => !s.enabled), true);
  assert.equal(service.accountStatus().items[1].reconciliation.managedSources, 2, 'matching manual source stays unowned');
});

test('successful cadence and failure backoff persist across instances; force is an explicit retry', async t => {
  const { service, state, connect, status, open, advance } = fixture(t);
  await connect('x'); await connect('youtube'); collectX(service);
  state.lists.x = [x(456)]; state.lists.youtube = [youtube(1)];
  const results = await service.accountReconcileDue();
  assert.deepEqual(results.map(r => r.status), ['ok', 'ok']);
  assert.equal(Date.parse(status('x').nextCheckAt) - state.now, 168 * 3_600_000);
  assert.equal(Date.parse(status('youtube').nextCheckAt) - state.now, 24 * 3_600_000);
  const second = open(); const before = state.reads.length;
  assert.deepEqual((await second.accountReconcileDue()).map(r => r.reason), ['not_due', 'not_due']);
  assert.equal(state.reads.length, before);
  const checked = status('youtube').lastCheckedAt;
  advance(24 * 3_600_000);
  state.handler = () => { throw new Error('private-fixture-access and upstream data'); };
  const failed = await second.accountReconcile('youtube');
  assert.equal(failed.status, 'error'); assert.ok(!failed.error.includes('private-fixture'));
  assert.equal(status('youtube').lastCheckedAt, checked);
  assert.equal(Date.parse(status('youtube').nextCheckAt) - state.now, 3_600_000);
  const reads = state.reads.length;
  assert.equal((await service.accountReconcile('youtube')).reason, 'not_due');
  assert.equal(state.reads.length, reads);
  state.handler = null;
  assert.equal((await service.accountReconcile('youtube', { force: true })).status, 'ok');
  assert.equal(status('youtube').lastError, null);
});

test('failed, malformed, inconsistent, repeated and truncated page chains leave all sources and the last complete baseline intact', async t => {
  const { service, state, connect, status } = fixture(t);
  await connect('youtube'); state.lists.youtube = [youtube(1)]; await service.accountReconcile('youtube');
  const before = sources(service); const checked = status('youtube').lastCheckedAt;
  const handlers = [
    (_p, url) => { if (url.searchParams.has('pageToken')) throw new Error('provider failure'); return response('youtube', [youtube(2)], 'next'); },
    () => response('youtube', [{ snippet: { resourceId: {} } }]),
    () => response('youtube', [youtube(2)], 'repeat'),
    () => response('youtube', [], 'next'),
    () => ({ ...response('youtube', [youtube(2)]), pageInfo: { totalResults: 2 } }),
    (_p, url) => ({ ...response('youtube', [youtube(url.searchParams.has('pageToken') ? 3 : 2)], url.searchParams.has('pageToken') ? undefined : 'next'), pageInfo: { totalResults: url.searchParams.has('pageToken') ? 3 : 2 } }),
    (_p, url) => response('youtube', [youtube(2)], url.searchParams.has('pageToken') ? undefined : 'next'),
    () => response('youtube', Array.from({ length: 51 }, (_, i) => youtube(i + 10))),
  ];
  for (const handler of handlers) {
    state.handler = handler;
    assert.equal((await service.accountReconcile('youtube', { force: true })).status, 'error');
    assert.deepEqual(sources(service), before);
    assert.equal(status('youtube').lastCheckedAt, checked);
  }
});

test('strict X pages require stable IDs, valid counts and unique identities before any source commit', async t => {
  const { service, state, connect } = fixture(t);
  await connect('x');
  for (const bad of [
    { data: [{ username: 'missingid' }] },
    { data: [x(456)], meta: { result_count: 0 } },
    { data: [x(456), x(456)] },
    { data: [x(456), x(789, 'person456')] },
  ]) {
    state.handler = () => bad;
    assert.equal((await service.accountReconcile('x', { force: true })).status, 'error');
    assert.equal(service.status().sourceCount, 0);
  }
});

test('whole-list page and time bounds abort without applying accumulated proposals', async t => {
  const { service, state, connect, advance } = fixture(t);
  await connect('youtube');
  let page = 0;
  state.handler = () => response('youtube', [youtube(++page)], `page${page}`);
  assert.equal((await service.accountReconcile('youtube')).status, 'error');
  assert.equal(page, 100); assert.equal(service.status().sourceCount, 0);
  state.handler = () => { advance(120_001); return response('youtube', [youtube(1)]); };
  assert.equal((await service.accountReconcile('youtube', { force: true })).status, 'error');
  assert.equal(service.status().sourceCount, 0);
});

test('persistent reconciliation lease prevents concurrent forced paid reads and preserves edits made during a fetch', async t => {
  const { service, state, connect, open } = fixture(t);
  await connect('youtube'); state.lists.youtube = [youtube(1)]; await service.accountReconcile('youtube');
  const source = sources(service)[0]; state.lists.youtube = [];
  await service.accountReconcile('youtube', { force: true });
  const second = open(); let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  state.handler = async () => { started(); return new Promise(resolve => { release = resolve; }); };
  const first = service.accountReconcile('youtube', { force: true }); await ready;
  const reads = state.reads.length;
  assert.equal((await second.accountReconcile('youtube', { force: true })).reason, 'in_progress');
  assert.equal(state.reads.length, reads);
  second.sourceUpdate(source.id, { enabled: false, name: 'Edited during fetch', weight: 9 });
  release(response('youtube', [youtube(1)]));
  assert.equal((await first).restored, 1);
  assert.equal(sources(service)[0].enabled, false);
  assert.equal(sources(service)[0].name, 'Edited during fetch'); assert.equal(sources(service)[0].weight, 9);
});

test('an account switch during pagination aborts; subsequent checks do not remove the previous account sources', async t => {
  const { service, state, connect } = fixture(t);
  await connect('youtube'); state.lists.youtube = [youtube(1)]; await service.accountReconcile('youtube');
  const original = sources(service)[0];
  state.handler = async () => { state.owners.youtube = channel(888); await connect('youtube'); return response('youtube', [youtube(2)]); };
  assert.equal((await service.accountReconcile('youtube', { force: true })).status, 'error');
  assert.equal(service.status().sourceCount, 1); assert.equal(sources(service)[0].enabled, true);
  state.handler = null; state.lists.youtube = [youtube(2)];
  assert.equal((await service.accountReconcile('youtube')).status, 'ok');
  state.lists.youtube = [];
  assert.equal((await service.accountReconcile('youtube', { force: true })).removed, 1);
  assert.equal(sources(service).find(s => s.id === original.id).enabled, true);
});

test('explicit legacy adoption handles missing YouTube channels without claiming unrelated playlists or unknown X identities', async t => {
  const { service, state, connect, status } = fixture(t);
  await connect('youtube'); await connect('x');
  const missing = service.sourceAdd({ connectorId: 'youtube', name: 'Old channel', config: { channelId: channel(1) } });
  const playlist = service.sourceAdd({ connectorId: 'youtube', name: 'Playlist', config: { playlistId: 'PL012345678901' } });
  const unknown = service.sourceAdd({ connectorId: 'x', name: 'Legacy missing X', config: { username: 'missing' } });
  const matching = service.sourceAdd({ connectorId: 'x', name: 'Legacy current X', config: { username: 'person456' }, weight: 5 });
  state.lists.x = [x(456)];
  assert.equal((await service.accountReconcile('youtube')).removed, 0, 'no implicit legacy adoption');
  assert.equal((await service.accountReconcile('youtube', { force: true, adoptExisting: true })).removed, 1);
  assert.equal(sources(service).find(s => s.id === missing.id).enabled, false);
  assert.equal(sources(service).find(s => s.id === playlist.id).enabled, true);
  assert.equal(status('youtube').managedSources, 1);
  await service.accountReconcile('x', { adoptExisting: true });
  assert.equal(status('x').managedSources, 1);
  state.lists.x = [];
  assert.equal((await service.accountReconcile('x', { force: true })).removed, 1);
  assert.equal(sources(service).find(s => s.id === unknown.id).enabled, true);
  assert.equal(sources(service).find(s => s.id === matching.id).weight, 5);
});

test('reconciliation reports disconnected providers without network requests and isolates provider errors', async t => {
  const { service, state, connect } = fixture(t);
  assert.deepEqual((await service.accountReconcileDue()).map(result => result.reason), ['not_connected', 'not_connected']);
  assert.equal(state.reads.length, 0);
  await connect('x'); await connect('youtube'); collectX(service);
  state.handler = provider => { if (provider === 'x') throw new Error('synthetic upstream rejection'); return response('youtube', [youtube(1)]); };
  assert.deepEqual((await service.accountReconcileDue()).map(result => result.status), ['error', 'ok']);
  assert.equal(service.status().sourceCount, 1);
  assert.ok(!JSON.stringify(service.accountStatus()).includes('private-'));
});


test('legacy adoption does not attach a cached stable X identity to a recycled username', async t => {
  const { service, state, connect, status } = fixture(t);
  await connect('x');
  const legacy = service.sourceAdd({ connectorId: 'x', name: 'Original person', config: { username: 'reused' } });
  state.syncCursor = { username: 'reused', userId: '456', sinceId: '999' };
  await service.sync(legacy.id);
  state.lists.x = [x(789, 'reused')];
  assert.equal((await service.accountReconcile('x', { adoptExisting: true })).status, 'error');
  assert.equal(status('x').managedSources, 0, 'the conflicting adoption rolled back');
  assert.equal(sources(service)[0].cursor.userId, '456');
  assert.equal(sources(service)[0].enabled, true);
});

test('an expired lease can recover and an old worker cannot replace a newer complete baseline', async t => {
  const { service, state, connect, open, advance, status } = fixture(t);
  await connect('youtube');
  let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  state.handler = async () => { started(); return new Promise(resolve => { release = resolve; }); };
  const old = service.accountReconcile('youtube'); await ready;
  advance(180_001);
  state.handler = () => response('youtube', [youtube(2)]);
  assert.equal((await open().accountReconcile('youtube', { force: true })).status, 'ok');
  const checked = status('youtube').lastCheckedAt;
  release(response('youtube', [youtube(1)]));
  assert.equal((await old).status, 'error');
  assert.equal(status('youtube').lastCheckedAt, checked); assert.equal(status('youtube').lastError, null);
  assert.deepEqual(sources(service).map(source => source.config.channelId), [channel(2)]);
});
