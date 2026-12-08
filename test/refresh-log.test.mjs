import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AT_ONCE, DOWN_AFTER, InternetService, syncOutcome } from '../dist/core/service.js';
import { LIBRARY_FILE, REFRESH_LOG_FAILURES, REFRESH_LOG_RUNS } from '../dist/core/store.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const DAY = 86_400_000;

/** Stand-in connectors that fail for whichever names are listed in `down`, and note every source they're asked about. */
function library(t, start = Date.UTC(2026, 10, 2, 13)) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'li-refresh-log-'))));
  const clock = { now: start };
  const asked = [];
  const down = new Set();
  const connector = id => ({
    id, name: id, description: 'Synthetic', configSchema: z.looseObject({}),
    sync: async source => {
      asked.push(source.name);
      if (down.has(source.name) || down.has(id)) throw new Error('Feed returned HTTP 404.');
      return { items: [{ externalId: `${source.name}-${asked.length}`, url: 'https://example.com/a', title: 'A', kind: 'article' }] };
    },
  });
  const open = () => new InternetService(dir, ['rss', 'podcast', 'youtube', 'bluesky'].map(connector), { now: () => clock.now });
  const service = open();
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const add = (connectorId, name) => service.sourceAdd({ connectorId, name, config: { key: name } });
  return { dir, service, clock, asked, down, add, open };
}

test('a refresh of everything or a section goes in the log with what failed, and one source does not', async t => {
  const { service, down, add, clock } = library(t);
  add('rss', 'Fine Site');
  const broken = add('rss', 'Broken Site');
  add('podcast', 'A Show');
  down.add('Broken Site');

  const { items, run } = await service.collectNow({}, 'app');
  assert.equal(items.length, 3);
  assert.equal(run.startedBy, 'app');
  assert.equal(run.scope, 'all');
  assert.equal(run.ok, 2);
  assert.equal(run.failed, 1);
  assert.equal(run.inserted, 2);
  assert.deepEqual(run.waited, {});
  assert.deepEqual(run.failures, [{ kind: 'source', sourceId: broken.id, name: 'Broken Site', section: 'rss', error: 'Feed returned HTTP 404.' }]);
  assert.equal(run.unlisted, 0);

  clock.now += 60_000;
  const section = await service.collectNow({ section: 'podcast' }, 'device');
  assert.equal(section.run.scope, 'podcast');
  assert.equal(section.run.startedBy, 'device');
  assert.equal(section.run.failed, 0);

  // Its own page says how one source went, so it isn't logged.
  assert.equal((await service.collectNow({ sourceId: broken.id }, 'app')).run, null);
  await service.sync(broken.id);

  const log = service.refreshRuns();
  assert.equal(log.total, 2);
  assert.deepEqual(log.items.map(entry => entry.scope), ['podcast', 'all']);
  assert.equal('failures' in log.items[0], false);
  assert.deepEqual(service.refreshRun(run.id), run);
  assert.equal(service.refreshRun('missing'), null);
});

test('a refresh that collects nothing leaves nothing in the log, and the schedule\'s own counts as the schedule', async t => {
  const { service, add, clock } = library(t);
  assert.equal((await service.collectNow({}, 'app')).run, null);
  assert.equal((await service.refresh()).run, undefined);
  const site = add('rss', 'A Site');
  // A source's creation time comes from the real clock, so give it one the test controls, before the last default hour.
  service.agentStore().db.prepare('UPDATE sources SET created_at = ? WHERE id = ?').run(new Date(clock.now - DAY).toISOString(), site.id);
  const first = await service.refresh();
  assert.equal(service.refreshRun(first.run).startedBy, 'schedule');
  assert.equal(service.refreshRun(first.run).scope, 'due');
  // Nothing is due again until the next of the default hours.
  clock.now += 60_000;
  assert.equal((await service.refresh()).run, undefined);
  assert.equal(service.refreshRuns().total, 1);

  // The Runs panel asks for only what the schedule started.
  clock.now += 60_000;
  add('rss', 'Another Site');
  const byHand = await service.collectNow({}, 'app');
  assert.equal(service.refreshRuns().total, 2);
  assert.deepEqual(service.refreshRuns({ startedBy: 'schedule' }).items.map(run => run.id), [first.run]);
  assert.deepEqual(service.refreshRuns({ startedBy: 'app' }).items.map(run => run.id), [byHand.run.id]);
  assert.equal(service.refreshRuns({ startedBy: 'device' }).total, 0);
  assert.throws(() => service.refreshRuns({ startedBy: 'someone' }));
});

test('once three YouTube channels that worked last time fail in a row, no more are asked, and the rest wait for the next refresh', async t => {
  const { service, asked, down, add, clock } = library(t);
  const names = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  for (const name of names) add('youtube', name);
  await service.syncSection('youtube');
  asked.length = 0;

  down.add('youtube');
  clock.now += 60_000;
  const { items, run } = await service.collectNow({ section: 'youtube' }, 'app');
  // A few are asked at once, so those already asked when the third failed finish as they would have. None starts after.
  assert.ok(asked.length >= DOWN_AFTER && asked.length < DOWN_AFTER + AT_ONCE.feeds, `${asked.length} channels were asked`);
  const waited = names.length - asked.length;
  assert.deepEqual(items.map(item => item.status), [...Array(asked.length).fill('error'), ...Array(waited).fill('skipped')]);
  assert.equal(run.failed, asked.length);
  assert.deepEqual(run.waited, { youtube: waited });
  const events = service.collectionLog({ runId: run.id }).items;
  assert.equal(events.filter(event => event.reason === 'service_wait').length, waited);
  assert.equal(events.filter(event => event.reason === 'not_found').length, asked.length);

  // The ones that waited weren't tried, so they go first next time.
  down.delete('youtube');
  asked.length = 0;
  clock.now += 60_000;
  const next = await service.collectNow({ section: 'youtube' }, 'app');
  assert.deepEqual(asked.slice(0, waited), items.filter(item => item.status === 'skipped').map(item => item.sourceName));
  assert.equal(next.run.ok, names.length);
});

test('channels that were already failing say nothing about whether YouTube is down', async t => {
  const { service, asked, down, add } = library(t);
  for (const name of ['Gone 1', 'Gone 2', 'Gone 3', 'A', 'B']) add('youtube', name);
  for (const name of ['Gone 1', 'Gone 2', 'Gone 3']) down.add(name);
  await service.syncSection('youtube');
  // Five fail, in whatever order, but only two of them worked last time.
  down.add('youtube');
  asked.length = 0;
  const { items } = await service.collectNow({ section: 'youtube' }, 'app');
  assert.equal(asked.length, 5);
  assert.equal(items.filter(item => item.status === 'skipped').length, 0);
});

test('a channel that works between failures starts the count again', async t => {
  const { service, asked, down, add, clock } = library(t);
  const sources = ['A', 'B', 'C', 'D', 'E'].map(name => add('youtube', name));
  await service.syncSection('youtube');
  // Whoever waited longest goes first, so this is the order they're asked in.
  sources.forEach((source, index) => service.agentStore().db.prepare('UPDATE sources SET last_attempt_at = ? WHERE id = ?').run(new Date(clock.now - (10 - index) * 60_000).toISOString(), source.id));
  for (const name of ['A', 'B', 'D', 'E']) down.add(name);
  asked.length = 0;
  const { items } = await service.collectNow({ section: 'youtube' }, 'app');
  assert.deepEqual(asked, ['A', 'B', 'C', 'D', 'E']);
  assert.equal(items.filter(item => item.status === 'skipped').length, 0);
});

test('websites each have their own server, so failures in a row never stop the rest', async t => {
  const { service, asked, down, add } = library(t);
  for (let index = 0; index < 6; index++) add('rss', `Site ${index}`);
  await service.syncSection('rss');
  down.add('rss');
  asked.length = 0;
  const { run } = await service.collectNow({ section: 'rss' }, 'app');
  assert.equal(asked.length, 6);
  assert.equal(run.failed, 6);
  assert.deepEqual(run.waited, {});
});

test('the log keeps 30 days, a bounded number of refreshes, and a bounded number of failures for one', async t => {
  const { service, add, down, clock } = library(t);
  add('rss', 'A Site');
  const old = (await service.collectNow({}, 'app')).run;
  clock.now += 31 * DAY;
  await service.collectNow({}, 'app');
  assert.equal(service.refreshRun(old.id), null);
  assert.equal(service.refreshRuns().total, 1);

  for (let index = 0; index < REFRESH_LOG_FAILURES + 5; index++) add('rss', `Broken ${index}`);
  down.add('rss');
  const many = (await service.collectNow({ section: 'rss' }, 'app')).run;
  assert.equal(many.failed, REFRESH_LOG_FAILURES + 6);
  assert.equal(many.failures.length, REFRESH_LOG_FAILURES);
  assert.equal(many.unlisted, 6);

  const store = service.agentStore();
  for (let index = 0; index < REFRESH_LOG_RUNS + 3; index++) {
    store.refreshRecord({ id: `synthetic-${index}`, startedAt: new Date(clock.now + index).toISOString(), finishedAt: new Date(clock.now + index).toISOString(), startedBy: 'schedule', scope: 'due', ok: 1, failed: 0, inserted: 0, waited: {} }, []);
  }
  assert.equal(service.refreshRuns().total, REFRESH_LOG_RUNS);
  assert.equal(service.refreshRun('synthetic-0'), null);
  assert.equal(service.refreshRuns({ limit: 1 }).items[0].id, `synthetic-${REFRESH_LOG_RUNS + 2}`);
  // A refresh's failures go with it.
  assert.equal(Number(store.db.prepare('SELECT COUNT(*) AS count FROM refresh_failures WHERE run_id = ?').get(many.id).count), 0);
});

test('the HTTP API returns the refresh with its result, lists the log, and reads one refresh', async t => {
  const { service, add, down } = library(t);
  add('rss', 'Fine Site');
  add('rss', 'Broken Site');
  down.add('Broken Site');
  const server = createWebServer(service, {});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headers = { 'x-fn-internet': '1', 'content-type': 'application/json' };

  const synced = await (await fetch(`${base}/sync`, { method: 'POST', headers, body: '{}' })).json();
  assert.equal(synced.outcome, 'partial');
  assert.equal(synced.run.failed, 1);
  assert.equal(synced.run.startedBy, 'app');
  assert.equal(synced.run.failures[0].name, 'Broken Site');

  const log = await (await fetch(`${base}/refreshes?limit=5`, { headers })).json();
  assert.deepEqual(log.items.map(entry => entry.id), [synced.run.id]);
  assert.equal(log.limit, 5);

  const one = await fetch(`${base}/refreshes/${encodeURIComponent(synced.run.id)}`, { headers });
  assert.deepEqual(await one.json(), synced.run);
  const missing = await fetch(`${base}/refreshes/missing`, { headers });
  assert.equal(missing.status, 404);
  assert.match((await missing.json()).error, /isn't in the log/);
  assert.equal((await fetch(`${base}/refreshes?limit=0`, { headers })).status, 400);
  assert.equal((await fetch(`${base}/refreshes?other=1`, { headers })).status, 400);
});

/** A library whose stand-in feeds wait, by source name, until the test lets them finish. */
/** Lets other work run, a turn at a time, until `ready` is true. */
async function until(ready) {
  for (let turn = 0; turn < 1000 && !ready(); turn++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(ready(), 'it never happened');
}

function gated(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'li-refresh-progress-'))));
  const gates = new Map();
  const reached = new Map();
  const wait = name => { let open; const gate = new Promise(resolve => { open = resolve; }); gates.set(name, gate); return open; };
  const arrived = name => new Promise(resolve => reached.set(name, resolve));
  const connector = id => ({
    id, name: id, description: 'Synthetic', configSchema: z.looseObject({}),
    sync: async source => {
      reached.get(source.name)?.();
      await gates.get(source.name);
      if (source.name.startsWith('Broken')) throw new Error('Feed returned HTTP 503.');
      return { items: [{ externalId: `${source.name}-1`, url: 'https://example.com/a', title: 'A', kind: 'article' }, { externalId: `${source.name}-2`, url: 'https://example.com/b', title: 'B', kind: 'article' }] };
    },
  });
  const service = new InternetService(dir, ['rss', 'podcast'].map(connector));
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const add = (connectorId, name) => service.sourceAdd({ connectorId, name, config: { key: name } });
  return { service, add, wait, arrived };
}

test('a running refresh can be followed source by source, and is gone once it ends', async t => {
  const { service, add, wait, arrived } = gated(t);
  for (const name of ['First', 'Broken', 'Slow']) add('rss', name);
  add('podcast', 'A Show');
  assert.equal(service.refreshProgress(), null);
  const release = wait('Slow');
  const reachedSlow = arrived('Slow');
  const running = service.collectNow({}, 'app');
  await reachedSlow;
  // A few are read at once, so the others finish while it waits.
  await until(() => service.refreshProgress().done === 3);

  const progress = service.refreshProgress();
  assert.equal(progress.scope, 'all');
  assert.equal(progress.startedBy, 'app');
  assert.equal(progress.total, 4);
  assert.deepEqual(progress.current, { name: 'Slow', section: 'rss' });
  assert.equal(progress.sections.podcast.total, 1);
  assert.equal(progress.sections.rss.total, 3);
  assert.equal(progress.done, progress.recent.length);
  assert.equal(progress.inserted, progress.recent.reduce((sum, step) => sum + step.inserted, 0));
  const broken = progress.recent.find(step => step.name === 'Broken');
  if (broken) assert.deepEqual([broken.status, broken.error, broken.inserted], ['error', 'Feed returned HTTP 503.', 0]);
  // A copy, so a reader can't change what the server holds.
  progress.done = 99;
  assert.notEqual(service.refreshProgress().done, 99);

  assert.equal(progress.finishedAt, null);
  assert.equal(service.lastRefreshProgress(), null);

  release();
  const { run } = await running;
  assert.equal(service.refreshProgress(), null);
  assert.equal(run.ok, 3);
  assert.equal(run.failed, 1);
  // The whole list is still there once it's over, for whoever opens the panel afterwards, with the log's same start.
  const last = service.lastRefreshProgress();
  assert.ok(last.finishedAt);
  assert.equal(last.startedAt, run.startedAt);
  assert.deepEqual([last.done, last.total, last.failed, last.inserted, last.current], [4, 4, 1, run.inserted, null]);
  assert.equal(last.recent.length, 4);
  assert.deepEqual(last.recent.map(step => step.status).sort(), ['error', 'ok', 'ok', 'ok']);
});

test('one source isn\'t followed, and a refresh while another is followed leaves it alone', async t => {
  const { service, add, wait, arrived } = gated(t);
  const one = add('rss', 'Only');
  add('podcast', 'Slow Show');
  await service.collectNow({ sourceId: one.id }, 'app');
  assert.equal(service.refreshProgress(), null);

  const release = wait('Slow Show');
  const reached = arrived('Slow Show');
  const first = service.collectNow({ section: 'podcast' }, 'app');
  await reached;
  // The agent refreshing websites meanwhile doesn't replace or change what's followed.
  await service.collectNow({ section: 'rss' }, 'agent');
  const followed = service.refreshProgress();
  assert.equal(followed.scope, 'podcast');
  assert.equal(followed.total, 1);
  assert.equal(followed.done, 0);
  release();
  await first;
  assert.equal(service.refreshProgress(), null);
});

test('the HTTP API follows a running refresh', async t => {
  const { service, add, wait, arrived } = gated(t);
  add('rss', 'Slow');
  const server = createWebServer(service, {});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headers = { 'x-fn-internet': '1', 'content-type': 'application/json' };
  assert.deepEqual(await (await fetch(`${base}/refreshes/current`, { headers })).json(), { running: null, last: null });

  const release = wait('Slow');
  const reached = arrived('Slow');
  const syncing = fetch(`${base}/sync`, { method: 'POST', headers, body: '{}' });
  await reached;
  const { running } = await (await fetch(`${base}/refreshes/current`, { headers })).json();
  assert.deepEqual([running.total, running.done, running.current.name], [1, 0, 'Slow']);
  assert.equal((await fetch(`${base}/refreshes/current?x=1`, { headers })).status, 400);
  release();
  await (await syncing).json();
  const after = await (await fetch(`${base}/refreshes/current`, { headers })).json();
  assert.equal(after.running, null);
  assert.deepEqual([after.last.done, after.last.recent[0].name, after.last.recent[0].inserted], [1, 'Slow', 2]);
});

test('a refresh that is stopped finishes the sources it is on, and the rest wait for next time', async t => {
  const { service, add, wait, arrived } = gated(t);
  assert.deepEqual(service.refreshStop(), { stopping: false }, 'nothing to stop');
  const names = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'];
  for (const name of names) add('rss', name);
  // Every one is held until it's let go, so as many as are read at once are on their way when it's stopped.
  const releases = names.map(name => wait(name));
  const started = [];
  for (const name of names) void arrived(name).then(() => started.push(name));
  const running = service.collectNow({}, 'app');
  await until(() => started.length === AT_ONCE.feeds);

  assert.deepEqual(service.refreshStop(), { stopping: true });
  assert.equal(service.refreshProgress().stopping, true);
  assert.deepEqual(service.refreshProgress().current, { name: started.at(-1), section: 'rss' }, 'the ones being fetched aren\'t cut off');
  releases.forEach(release => release());
  const { items, run } = await running;

  const fetched = items.filter(item => started.includes(item.sourceName));
  assert.ok(fetched.every(item => item.status === 'ok' && item.inserted === 2), 'and what they brought is kept');
  const after = items.filter(item => !started.includes(item.sourceName));
  assert.equal(after.length, names.length - AT_ONCE.feeds);
  assert.ok(after.every(item => item.status === 'skipped' && item.inserted === 0), 'nobody after them was fetched');
  assert.equal(started.length, AT_ONCE.feeds, 'and none started once it was stopped');
  assert.equal(run.failed, 0, 'waiting is not failing');
  assert.equal(service.collectionLog({ runId: run.id }).items.filter(event => event.reason === 'stopped').length, after.length);
  assert.equal(service.refreshProgress(), null);
  assert.equal(service.lastRefreshProgress().stopping, true);
  assert.deepEqual(service.refreshStop(), { stopping: false }, 'a refresh that ended has nothing to stop');

  // The next refresh starts clean, and collects who waited.
  const next = await service.collectNow({}, 'app');
  assert.ok(after.every(waited => next.items.find(item => item.sourceId === waited.sourceId).status === 'ok'));
  assert.notEqual(service.lastRefreshProgress().stopping, true);
});

test('the HTTP API stops a running refresh', async t => {
  const { service, add, wait, arrived } = gated(t);
  const names = ['Slow', 'Two', 'Three', 'Four', 'Later', 'Last'];
  for (const name of names) add('rss', name);
  const server = createWebServer(service, {});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;
  const headers = { 'x-fn-internet': '1', 'content-type': 'application/json' };
  const stop = () => fetch(`${base}/refreshes/stop`, { method: 'POST', headers, body: '{}' });
  assert.deepEqual(await (await stop()).json(), { stopping: false });
  assert.equal((await fetch(`${base}/refreshes/stop`, { headers })).status, 405, 'only a POST stops one');

  const releases = names.map(name => wait(name));
  const started = [];
  for (const name of names) void arrived(name).then(() => started.push(name));
  const syncing = fetch(`${base}/sync`, { method: 'POST', headers, body: '{}' });
  await until(() => started.length === AT_ONCE.feeds);
  assert.deepEqual(await (await stop()).json(), { stopping: true });
  const { running } = await (await fetch(`${base}/refreshes/current`, { headers })).json();
  assert.equal(running.stopping, true);
  releases.forEach(release => release());
  const done = await (await syncing).json();
  // Whoever was on the way finishes, and nobody after.
  assert.equal(done.items.filter(item => item.status === 'ok').length, AT_ONCE.feeds);
  assert.equal(done.items.filter(item => item.status === 'skipped').length, names.length - AT_ONCE.feeds);
  assert.equal(done.failures.length, 0);
});

test('a refresh reads a few at once in each lane, the lanes side by side, and answers in the order it was given', async t => {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'li-refresh-lanes-'))));
  const lanes = { rss: 'feeds', podcast: 'feeds', youtube: 'feeds', bluesky: 'bluesky', mastodon: 'mastodon' };
  const now = { feeds: 0, bluesky: 0, mastodon: 0, all: 0 };
  const most = { feeds: 0, bluesky: 0, mastodon: 0, all: 0 };
  const connector = id => ({
    id, name: id, description: 'Synthetic', configSchema: z.looseObject({}),
    sync: async source => {
      for (const key of [lanes[id], 'all']) { now[key] += 1; most[key] = Math.max(most[key], now[key]); }
      await new Promise(resolve => setTimeout(resolve, 5));
      for (const key of [lanes[id], 'all']) now[key] -= 1;
      return { items: [{ externalId: source.name, url: 'https://example.com/a', title: source.name, kind: 'article' }] };
    },
  });
  const service = new InternetService(dir, Object.keys(lanes).map(connector));
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  // Mastodon's people only come from who a connected account follows, so these go straight into the store, and the
  // account counts as connected. The stand-in connector never uses it.
  for (const id of Object.keys(lanes)) for (let index = 0; index < 6; index++) service.store.sourceAdd({ connectorId: id, name: `${id} ${index}`, config: { key: `${id}-${index}` }, weight: 1 });
  service.mastodonConnected = () => true;

  const { items, run } = await service.collectNow({}, 'app');
  assert.equal(run.ok, 30);
  // A site a person signs in to has a lane of its own, of one, which `test/site-collect.test.mjs` holds to.
  const { site, ...feedLanes } = AT_ONCE;
  assert.equal(site, 1);
  assert.deepEqual({ feeds: most.feeds, bluesky: most.bluesky, mastodon: most.mastodon }, feedLanes, 'each lane as many at once as it allows, and no more');
  assert.ok(most.all > AT_ONCE.feeds, 'and the lanes at the same time');
  // However they finished, the answer lists them in the order they were given, which is the order they were added.
  assert.deepEqual(items.map(item => item.sourceName), service.sourceList({ limit: 100 }).items.map(source => source.name));
});

test('completion distinguishes skipped sources, mixed failures, and an idle shared feed', () => {
  const item = status => ({ sourceId: 'source', status });
  assert.equal(syncOutcome([item('skipped')]), 'partial');
  assert.equal(syncOutcome([item('ok'), item('error')]), 'partial');
  assert.equal(syncOutcome([item('error')]), 'failed');
  assert.equal(syncOutcome([], true), 'failed');
  assert.equal(syncOutcome([item('ok')]), 'complete');
  assert.equal(syncOutcome([{ sourceId: 'x-home', status: 'skipped' }]), 'idle');
});
