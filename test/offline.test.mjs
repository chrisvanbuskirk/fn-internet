import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { RefreshScheduler } from '../dist/core/schedule.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';
import { neverConnected, networkWords } from '../dist/connectors/network.js';
import { anyReachable, withAddressFallback } from '../dist/connectors/http.js';
import { fetchApiJson, ProviderUnavailableError, ProviderUnreachedError } from '../dist/connectors/api-http.js';
import { sendFailed } from '../dist/core/channel-types.js';
import { createXConnector } from '../dist/connectors/x.js';
import { xFeedSettings } from '../dist/core/x-feed.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const failure = (code, syscall) => Object.assign(new Error(`${syscall} ${code} private.example`), { code, syscall });
const noAddress = () => failure('ENOTFOUND', 'getaddrinfo');

/** Websites that answer until `online` is false. Names in `closed` never do. */
function library(t) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-offline-')));
  const clock = { now: new Date(2026, 10, 2, 13).getTime() };
  const network = { online: true, closed: new Set(), asked: [], reached: [], onSync: null };
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.object({ url: z.url() }).strict(),
    sync: async source => {
      network.asked.push(source.name);
      network.onSync?.(source.name);
      if (!network.online || network.closed.has(source.name)) throw noAddress();
      return { items: [{ externalId: `${source.name}-${network.asked.length}`, url: 'https://example.com/a', title: 'A', kind: 'article' }] };
    } };
  const service = new InternetService(dir, [connector], { now: () => clock.now });
  service.reach = async hosts => { network.reached.push([...hosts]); return network.online; };
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  const add = name => service.sourceAdd({ connectorId: 'rss', name, config: { url: `https://${name}.example.com/feed` } });
  return { service, clock, network, add };
}

test('only a failed lookup or connection counts as nothing sent', () => {
  for (const error of [noAddress(), failure('ECONNREFUSED', 'connect'), failure('ENETUNREACH', 'connect'), new Error('wrapped', { cause: noAddress() }), new ProviderUnreachedError('x')]) assert.equal(neverConnected(error), true, error.message);
  for (const error of [failure('ECONNRESET', 'read'), failure('ETIMEDOUT', 'read'), new Error('ENOTFOUND'), new ProviderUnavailableError('x'), AbortSignal.timeout(0), null, 'ENOTFOUND']) assert.equal(neverConnected(error), false, String(error));
});

test('a failed connection reads as a sentence, without a code or an address', () => {
  for (const error of [noAddress(), failure('ECONNRESET', 'read'), failure('CERT_HAS_EXPIRED'), failure('ERR_SSL_WRONG_VERSION_NUMBER'), new Error('x', { cause: failure('ETIMEDOUT', 'connect') }), new DOMException('aborted', 'TimeoutError')]) {
    const words = networkWords(error);
    assert.match(words, /^[A-Z].*\.$/);
    assert.doesNotMatch(words, /[A-Z]{4,}|private|example/);
  }
  assert.equal(networkWords(new Error('Feed returned HTTP 404.')), null);
});

test('a second address that cannot be reached does not hide that the first may have received the request', async () => {
  const candidates = [{ address: '8.8.8.8', family: 4 }, { address: '2001:4860:4860::8888', family: 6 }];
  const answer = (...errors) => withAddressFallback(candidates, new AbortController().signal, async () => { throw Object.assign(errors.shift(), { preResponse: true }); });
  await assert.rejects(answer(failure('ECONNRESET', 'read'), failure('ENETUNREACH', 'connect')), error => error.code === 'ECONNRESET' && !neverConnected(error));
  await assert.rejects(answer(failure('ECONNREFUSED', 'connect'), failure('ENETUNREACH', 'connect')), error => error.code === 'ENETUNREACH' && neverConnected(error));
});

test('a provider that was never reached says so, and nothing private comes with it', async t => {
  t.mock.method(dns, 'lookup', async () => { throw noAddress(); });
  await assert.rejects(fetchApiJson('https://api.x.com/2/users/1/tweets', { signal: new AbortController().signal, bearerToken: 'secret' }),
    error => error instanceof ProviderUnreachedError && error.cause === undefined && !error.message.includes('private'));
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  t.mock.method(https, 'request', () => {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.end = () => queueMicrotask(() => req.emit('error', failure('ECONNRESET', 'read')));
    return req;
  });
  await assert.rejects(fetchApiJson('https://api.x.com/2/users/1/tweets', { signal: new AbortController().signal, bearerToken: 'secret' }), error => error instanceof ProviderUnavailableError && !(error instanceof ProviderUnreachedError));
  assert.equal(sendFailed('X', new ProviderUnreachedError('x')).message, 'X couldn\'t be reached, so nothing was sent.');
  assert.match(sendFailed('X', new ProviderUnavailableError('x')).message, /may or may not/);
});

test('one host that answers is enough to be online, and nothing is sent to it', async t => {
  t.mock.method(dns, 'lookup', async host => { if (host === 'gone.example.com') throw noAddress(); return [{ address: '8.8.8.8', family: 4 }]; });
  let up = true;
  const sockets = [];
  t.mock.method(net, 'connect', options => {
    const socket = Object.assign(new EventEmitter(), { destroyed: false, destroy() { this.destroyed = true; }, write() { throw new Error('Nothing may be sent.'); } });
    sockets.push({ socket, options });
    queueMicrotask(() => up ? socket.emit('connect') : socket.emit('error', failure('ENETUNREACH', 'connect')));
    return socket;
  });
  assert.equal(await anyReachable(['gone.example.com', 'here.example.com']), true);
  assert.equal(sockets[0].options.port, 443);
  assert.ok(sockets.every(entry => entry.socket.destroyed));
  up = false;
  assert.equal(await anyReachable(['gone.example.com', 'here.example.com']), false);
});

test('an offline computer marks nothing as tried or failed, and everything is still due', async t => {
  const { service, clock, network, add } = library(t);
  for (const name of ['one', 'two', 'three']) add(name);
  await service.collectNow({}, 'app');
  const before = service.sourceList({}).items;
  assert.equal(service.scheduleAnyDue(), false);

  clock.now += 86_400_000;
  network.online = false;
  network.asked.length = 0;
  const outcome = await service.refresh();
  assert.equal(outcome.offline, true);
  assert.equal(outcome.ok, false);
  assert.deepEqual(network.asked, [], 'no source is asked');
  assert.deepEqual(service.sourceList({}).items, before);
  assert.equal(service.refreshRuns({ startedBy: 'schedule' }).items.length, 0, 'and it leaves nothing in the log');
  assert.equal(service.scheduleAnyDue(), true);

  await assert.rejects(service.collectNow({}, 'app'), /looks offline/);
  await assert.rejects(service.collectNow({ section: 'rss' }, 'app'), /looks offline/);
  assert.deepEqual(service.sourceList({}).items, before);

  network.online = true;
  const back = await service.refresh();
  assert.equal(back.offline, undefined);
  assert.equal(back.items.filter(item => item.status === 'ok').length, 3);
});

test('a site that has closed never makes a working connection look offline', async t => {
  const { service, clock, network, add } = library(t);
  add('here');
  add('gone');
  network.closed.add('gone');
  await service.collectNow({}, 'app');
  assert.equal(service.sourceList({}).items.find(source => source.name === 'gone').lastError, 'The address couldn\'t be found. The site may have moved or closed.');

  clock.now += 86_400_000;
  network.reached.length = 0;
  const outcome = await service.refresh();
  assert.equal(outcome.offline, undefined);
  assert.ok(network.reached.every(hosts => !hosts.includes('gone.example.com')), 'only what answered last time is asked');
  assert.equal(outcome.items.find(item => item.sourceName === 'gone').status, 'error');

  // With nothing that ever answered, there's nothing to compare with, so the refresh goes ahead and says what failed.
  const only = library(t);
  only.add('gone');
  only.network.online = false;
  const { items } = await only.service.collectNow({}, 'app');
  assert.equal(items[0].status, 'error');
  assert.deepEqual(only.network.reached, []);
});

test('a connection lost partway puts back the source it was on, and the rest wait', async t => {
  const { service, clock, network, add } = library(t);
  for (let index = 0; index < 12; index++) add(`site${index}`);
  await service.collectNow({}, 'app');
  const before = new Map(service.sourceList({ limit: 100 }).items.map(source => [source.id, source]));

  clock.now += 86_400_000;
  network.asked.length = 0;
  network.onSync = () => { if (network.asked.length === 5) network.online = false; };
  const outcome = await service.refresh();
  assert.equal(outcome.offline, true);
  assert.equal(outcome.items.filter(item => item.status === 'error').length, 0);
  const read = new Set(outcome.items.filter(item => item.status === 'ok').map(item => item.sourceId));
  assert.ok(network.asked.length < 12, 'the rest are not asked');
  for (const source of service.sourceList({ limit: 100 }).items) {
    if (read.has(source.id)) continue;
    assert.equal(source.lastAttemptAt, before.get(source.id).lastAttemptAt);
    assert.equal(source.lastError, null);
  }
  const reasons = service.collectionLog({ limit: 100 }).items.filter(event => event.reason === 'offline');
  assert.equal(reasons.length, 12 - read.size);

  network.onSync = null;
  network.online = true;
  network.asked.length = 0;
  await service.refresh();
  assert.equal(network.asked.length, 12 - read.size, 'only what waited is read when it is back');
});

test('X that was never reached gives the allowance back, and one that may have been keeps it', async t => {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-offline-x-')));
  let broken = null;
  const api = async value => {
    const { pathname } = new URL(value);
    if (pathname === '/2/users/me') return { data: { id: '123', username: 'fixture', name: 'Fixture' } };
    if (pathname.endsWith('/following')) return { data: [{ id: '1', username: 'avery', name: 'Avery' }] };
    throw broken;
  };
  const now = Date.parse('2026-11-01T18:00:00Z');
  const service = new InternetService(dir, [createXConnector(api)], { apiFetcher: api, now: () => now, tokenFetcher: async () => ({ token_type: 'bearer', access_token: 'a-secret', refresh_token: 'b-secret', expires_in: 360000, scope: 'tweet.read users.read follows.read offline.access' }) });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  service.accountConfigure('x', { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' });
  const auth = service.accountAuthorize('x', 'http://127.0.0.1:4317/api/v1/accounts/x/callback');
  await service.accountCallback('x', { state: auth.state, code: 'fixture' }, 'http://127.0.0.1:4317/api/v1/accounts/x/callback');
  await service.accountImport('x');
  service.xFeedConfigure({ ...xFeedSettings.parse({}), enabled: true, activateFollows: true });

  broken = new ProviderUnreachedError('Provider could not be reached.');
  const unreached = await service.xFeedRefresh({ force: true });
  assert.equal(unreached.status, 'error');
  assert.match(unreached.error, /nothing was charged/);
  assert.equal(unreached.budget.usedOrReservedCents, 0);

  broken = new ProviderUnavailableError('Provider response was interrupted.');
  const uncertain = await service.xFeedRefresh({ force: true });
  assert.match(uncertain.error, /allowance is retained/);
  assert.ok(uncertain.budget.usedOrReservedCents > 0);
});

test('the schedule tries again in a minute, then every five, until it is back', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date(2026, 10, 2, 13) });
  const start = Date.now();
  const calls = [];
  let offline = true;
  const scheduler = new RefreshScheduler({ hours: () => [7, 12, 19], anyDue: () => true, run: async () => { calls.push((Date.now() - start) / 60_000); return offline ? { ok: false, offline: true } : { ok: true }; } });
  t.after(() => scheduler.stop());
  const minutes = async count => { for (let index = 0; index < count; index++) { t.mock.timers.tick(60_000); for (let turn = 0; turn < 5; turn++) await Promise.resolve(); } };
  scheduler.start();
  await minutes(0);
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  assert.deepEqual(calls, [0]);
  const status = scheduler.status();
  assert.equal(status.offlineSince, new Date(start).toISOString());
  assert.equal(status.lastRunAt, null, 'it isn\'t a run that failed');
  assert.equal(status.nextRunAt, new Date(start + 60_000).toISOString());
  await minutes(14);
  assert.deepEqual(calls, [0, 1, 2, 3, 8, 13]);
  assert.equal(scheduler.status().offlineSince, new Date(start).toISOString());
  offline = false;
  await minutes(5);
  assert.equal(calls.at(-1), 18);
  assert.equal(scheduler.status().offlineSince, null);
  assert.equal(scheduler.status().lastOk, true);
  assert.equal(scheduler.status().nextRunAt, new Date(2026, 10, 2, 19).toISOString());
});

test('a refresh another program holds is tried a minute later, whatever the next hour is', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date(2026, 10, 2, 13) });
  let calls = 0;
  const scheduler = new RefreshScheduler({ hours: () => [7, 12, 19], anyDue: () => true, run: async () => ++calls === 1 ? null : { ok: true } });
  t.after(() => scheduler.stop());
  scheduler.start();
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  t.mock.timers.tick(60_000);
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  assert.equal(calls, 2);
});

test('automations wait for a refresh that is about to run, and not for what a refresh left due', async t => {
  const { service } = library(t);
  const clock = { now: new Date(2026, 10, 2, 11, 58).getTime() };
  service.scheduleAnyDue = () => true;
  const runs = [];
  service.refresh = async () => { runs.push('refresh'); return { ok: true }; };
  const agent = { service: { setHostStatus() {}, runDueAutomation: async () => { runs.push('automations'); return null; }, close() {}, stop() {}, setPodcastAdDetector() {} }, token: 'x'.repeat(43) };
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: clock.now });
  const server = createWebServer(service, { refreshHours: [7, 12, 19], agent, log: () => {} });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const settle = async () => { for (let turn = 0; turn < 25; turn++) await new Promise(setImmediate); };
  await settle();
  for (let minute = 0; minute < 10; minute++) { t.mock.timers.tick(60_000); await settle(); }
  assert.equal(runs[0], 'refresh', 'a refresh missed while the computer was off or asleep comes first');
  assert.equal(runs.filter(run => run === 'refresh').length, 2, 'then the one at noon');
  assert.ok(runs.filter(run => run === 'automations').length >= 8, `something is due the whole time, and automations still run: ${runs}`);
});

test('the API says the computer is offline with a code of its own, and shows it in the schedule', async t => {
  const { service, clock, network, add } = library(t);
  add('one');
  await service.collectNow({}, 'app');
  clock.now += 86_400_000;
  network.online = false;
  const lines = [];
  const server = createWebServer(service, { refreshHours: [7, 12, 19], log: line => lines.push(line) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const call = (path, method = 'GET', body) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path, method, headers: body ? { 'content-type': 'application/json', 'x-fn-internet': '1' } : {} }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
  let schedule;
  for (let tries = 0; tries < 50 && !schedule?.offlineSince; tries++) { ({ schedule } = (await call('/api/v1/server')).data); await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.ok(schedule.offlineSince);
  assert.equal(schedule.lastRunAt, null);
  assert.equal(lines.filter(line => /offline/.test(line)).length, 1);
  const refused = await call('/api/v1/sync', 'POST', {});
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, 'offline');
  assert.match(refused.data.error, /looks offline/);
});

test('blackholed IPv6 falls back to IPv4 in anyReachable instead of falsely declaring offline', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '2001:4860:4860::8888', family: 6 }, { address: '8.8.8.8', family: 4 }]);
  const families = [];
  t.mock.method(net, 'connect', options => {
    families.push(options.family);
    const socket = Object.assign(new EventEmitter(), { destroyed: false, destroy() { this.destroyed = true; } });
    // IPv6 blackholes (never emits connect or error), while IPv4 connects immediately.
    if (options.family === 4) queueMicrotask(() => socket.emit('connect'));
    return socket;
  });
  assert.equal(await anyReachable(['dual.example.com']), true);
  assert.deepEqual(families, [6, 4]);
});

test('DNS timeout and non-public DNS resolve to ProviderUnreachedError so X allowance is not forfeited', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '192.168.1.1', family: 4 }]);
  await assert.rejects(
    fetchApiJson('https://api.x.com/2/users/1/tweets', { signal: new AbortController().signal, bearerToken: 'secret' }),
    error => error instanceof ProviderUnreachedError && neverConnected(error),
  );
  t.mock.method(dns, 'lookup', () => new Promise(() => {}));
  await assert.rejects(
    fetchApiJson('https://api.x.com/2/users/1/tweets', { signal: AbortSignal.timeout(40), bearerToken: 'secret' }),
    error => error instanceof ProviderUnreachedError && neverConnected(error),
  );
});

test('four unreachable hosts rotate on retry so healthy hosts are not starved forever, and custom HTTPS ports are preserved', async t => {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-rotate-')));
  const clock = { now: new Date(2026, 10, 2, 13).getTime() };
  const down = new Set();
  const connector = {
    id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.object({ url: z.url() }).strict(),
    sync: async source => {
      if (down.has(source.name)) throw noAddress();
      return { items: [{ externalId: `${source.name}-${clock.now}`, url: 'https://example.com/a', title: 'A', kind: 'article' }] };
    },
  };
  const service = new InternetService(dir, [connector], { now: () => clock.now });
  const probed = [];
  service.reach = async hosts => {
    probed.push([...hosts]);
    return hosts.some(h => !down.has(h.split('.')[0]));
  };
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 6; i += 1) {
    const s = service.sourceAdd({ connectorId: 'rss', name: `host${i}`, config: { url: `https://host${i}.org${i === 5 ? ':8443' : ''}/feed` } });
    clock.now += 1000;
    await service.sync(s.id);
  }
  for (let i = 0; i < 4; i += 1) down.add(`host${i}`);
  clock.now += 86_400_000;

  // First attempt probes first 4 (oldest first: host0..host3, all down -> offline), rotating offset; second attempt probes hosts 4 & 5 (with :8443!) and succeeds!
  const first = await service.refresh();
  assert.equal(first.offline, true, `expected first refresh offline, probed=${JSON.stringify(probed)}`);
  const second = await service.refresh();
  assert.equal(second.offline, undefined);
  assert.ok(probed[1].includes('host5.org:8443'), `expected custom port in rotated probe: ${JSON.stringify(probed)}`);
});

test('refresh with nothing due returns idle without entering an offline retry loop', async t => {
  const { service, network, add } = library(t);
  add('one');
  await service.collectNow({}, 'app');
  network.online = false;
  const outcome = await service.refresh();
  assert.equal(outcome.ok, true);
  assert.equal(outcome.offline, undefined);
});
