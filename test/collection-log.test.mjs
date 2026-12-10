import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod';
import { Agent } from '../dist/core/agent.js';
import { InternetService } from '../dist/core/service.js';
import { AgentToolGate } from '../dist/core/tools.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { createRssConnector } from '../dist/connectors/rss.js';
import { DatabaseSync } from 'node:sqlite';
import { LIBRARY_FILE } from '../dist/core/store.js';
import { plainLibrary } from './fixtures/plain-library.mjs';
import { ScriptedRuntime } from './fixtures/scripted-runtime.mjs';

const DAY = 86_400_000;
const content = index => ({ externalId: String(index), title: 'UNTRUSTED_ITEM', kind: 'article', url: `https://example.test/article/${index}` });
function fixture(t) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'fn-collection-')));
  const state = { now: Date.now(), batch: { items: [] }, calls: 0 };
  const connectors = ['rss', 'youtube', 'bluesky'].map(id => ({
    id, name: id, description: 'Test connector', configSchema: z.looseObject({}),
    async sync() { state.calls++; if (state.batch instanceof Error) throw state.batch; return state.batch; },
  }));
  let service;
  t.after(() => { service?.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const open = () => { service?.close(); service = new InternetService(dir, connectors, { now: () => state.now }); return service; };
  const add = (id, name) => service.sourceAdd({ connectorId: id, name, config: { key: name } });
  return { dir, service: open(), state, open, add };
}

test('source outcomes explain repeats, first collection, removed items, retention, unchanged and empty responses', async t => {
  const { service, state, add, open } = fixture(t);
  const source = add('rss', 'Harbor Journal');
  const sync = async () => {
    state.now += 1000;
    await service.sync(source.id, 'cli');
    return service.collectionLog({ sourceId: source.id }).items[0];
  };
  const feed = Array.from({ length: 30 }, (_, n) => content(n));
  state.batch = { items: feed };
  let last = await sync();
  assert.deepEqual([last.reason, last.found, last.inserted, last.passed, last.scope, last.startedBy], ['checked', 30, 25, 5, 'source', 'cli']);
  last = await sync();
  assert.deepEqual([last.found, last.inserted, last.existing, last.passed], [30, 0, 25, 5]);
  await service.itemRemove(service.itemList({ sourceId: source.id, limit: 1 }).items[0].id);
  await service.retentionSet({ scope: 'source', sourceId: source.id, keep: 30 });
  state.batch = { examined: 33, items: [...feed, { ...content(31), publishedAt: new Date(state.now - 60 * DAY).toISOString() }] };
  last = await sync();
  assert.deepEqual([last.found, last.existing, last.passed, last.removed, last.outsideRetention, last.excluded, last.inserted], [33, 24, 5, 1, 1, 2, 0]);
  state.batch = { items: [], notModified: true };
  assert.equal((await sync()).reason, 'unchanged');
  state.batch = { items: [] };
  assert.equal((await sync()).reason, 'empty');
  state.batch = { items: [content(50)], incomplete: true, slowedDown: true };
  last = await sync();
  assert.deepEqual([last.reason, last.inserted], ['partial_rate_limit', 1]);
  assert.equal(service.refreshRuns().total, 0);
  const history = service.collectionLog({ sourceId: source.id });
  assert.deepEqual(open().collectionLog({ sourceId: source.id }), history);
});

test('agent explains a completed collection after reopening the library, with sharing applied before paging', async t => {
  const { service, state, add, open } = fixture(t);
  const source = add('rss', 'Harbor Journal');
  const hidden = add('youtube', 'UNSHARED_CHANNEL');
  state.batch = { items: [content(1), content(2)] };
  await service.sync(source.id);
  state.now += 1000;
  await service.sync(source.id);
  state.now += 1000;
  await service.sync(hidden.id);
  const reopened = open();
  class HistoryRuntime extends ScriptedRuntime {
    async *turn(input) {
      const found = await input.callTool('sources_find', { query: 'Harbor Journal' });
      const result = await input.callTool('collection_log', { sourceId: found.data.items[0].id, limit: 1 });
      this.results.push(result);
      const [last] = result.data.items;
      yield { type: 'text', text: `The check examined ${last.found} entries. All ${last.existing} were already in the library, so it added ${last.inserted}.` };
    }
  }
  const runtime = new HistoryRuntime([]);
  const agent = new Agent(reopened, { runtimes: [runtime] });
  const answer = await agent.ask({ question: 'Why did Harbor Journal have no new items?' });
  assert.equal(answer.error, null);
  assert.equal(answer.answer, 'The check examined 2 entries. All 2 were already in the library, so it added 0.');
  assert.deepEqual(answer.tools.map(tool => tool.name), ['sources_find', 'collection_log']);
  assert.equal(agent.readChat(answer.chatId).messages.items.at(-1).readUntrusted, false);
  const gate = new AgentToolGate(reopened, { readable: ['rss'] });
  assert.deepEqual((await gate.call('collection_log', { sourceId: hidden.id })).data, { items: [], nextAfter: null });
  const first = (await gate.call('collection_log', { limit: 1 })).data;
  assert.equal(first.items[0].sourceId, source.id);
  assert.ok(first.nextAfter);
  const next = (await gate.call('collection_log', { limit: 1, after: first.nextAfter })).data;
  assert.notEqual(first.items[0].id, next.items[0].id);
  assert.equal(next.nextAfter, null);
  assert.doesNotMatch(JSON.stringify([runtime.results, first, next]), /UNTRUSTED|UNSHARED|Harbor|example\.test/);
  assert.equal(state.calls, 3);
  assert.equal(agent.listProposals().total, 0);
});

test('a program asking the agent can\'t read a hidden section, and a code this version doesn\'t know skips only its own row', async t => {
  const { dir, service, state, add } = fixture(t);
  const site = add('rss', 'Harbor Journal');
  const channel = add('youtube', 'Program-hidden channel');
  state.batch = { items: [content(1)] };
  await service.sync(site.id);
  state.now += 1000;
  await service.sync(channel.id);
  // YouTube is shared with the agent here, but hidden from a program, as when the agent answers a program's message.
  const forProgram = new AgentToolGate(service, { readable: ['rss', 'youtube'], hidden: ['youtube'] });
  assert.deepEqual((await forProgram.call('collection_log', {})).data.items.map(event => event.sourceId), [site.id]);
  assert.deepEqual((await new AgentToolGate(service, { readable: ['rss', 'youtube'] }).call('collection_log', {})).data.items.map(event => event.sourceId), [channel.id, site.id]);

  // A newer build of the app, gone back from, wrote a reason this one doesn't know.
  const db = new DatabaseSync(join(dir, LIBRARY_FILE));
  db.prepare("UPDATE collection_events SET reason = 'needs_sign_in' WHERE source_id = ?").run(channel.id);
  db.close();
  assert.deepEqual(service.collectionLog().items.map(event => event.sourceId), [site.id]);
  const first = service.collectionLog({ limit: 1 });
  assert.deepEqual(first.items, [], 'the newest row is the unknown one');
  assert.ok(first.nextAfter, 'and the page still carries on past it');
  assert.deepEqual(service.collectionLog({ limit: 1, after: first.nextAfter }).items.map(event => event.sourceId), [site.id]);
});

test('a source the agent adds, or a person adds from a search, says who started its first collection', async t => {
  const { service, state } = fixture(t);
  state.batch = { items: [content(1)] };
  const fetched = { url: 'https://feeds.example.com/found.xml', status: 200, body: '<rss version="2.0"><channel><title>Found Feed</title><item><title>One</title><link>https://feeds.example.com/one</link><guid>one</guid></item></channel></rss>' };
  service.feedFetcher = async () => fetched;
  const added = await service.searchFeedAdd('https://feeds.example.com/found.xml', 'device');
  assert.equal(added.status, 'added');
  assert.equal(service.collectionLog({ sourceId: added.source.id }).items[0].startedBy, 'device');
});

test('failed or skipped checks keep a fixed reason and older records expire across idle periods', async t => {
  const { service, state, add } = fixture(t);
  const source = add('rss', 'UNTRUSTED_NAME');
  state.batch = new Error('UNTRUSTED_PROVIDER_ERROR https://example.test/private');
  const { run } = await service.collectNow({ section: 'rss' }, 'app');
  assert.equal(service.collectionLog({ runId: run.id }).items[0].reason, 'failed');
  service.sourceUpdate(source.id, { enabled: false });
  state.now++;
  await service.sync(source.id);
  assert.equal(service.collectionLog().items[0].reason, 'paused');
  assert.doesNotMatch(JSON.stringify(service.collectionLog()), /UNTRUSTED|example\.test/);
  const store = service.agentStore();
  state.now += 31 * DAY;
  assert.deepEqual(service.collectionLog(), { items: [], nextAfter: null });
  await service.sync(source.id);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM collection_events').get().n, 1);
});

test('an interrupted process leaves its committed source and the last stage of the remaining sources', t => {
  const { dir, open } = fixture(t);
  const child = spawnSync(process.execPath, ['--import', './test/no-os-store.mjs', '--input-type=module', '-e', `
    import { z } from 'zod';
    import { InternetService } from './dist/core/service.js';
    let calls = 0;
    const connector = { id: 'fixture', name: 'Fixture', description: 'Sequential lane', configSchema: z.looseObject({}),
      async sync() {
        if (++calls === 2) process.exit(42);
        return { items: [{ externalId: 'one', title: 'Fixture', kind: 'article', url: 'https://example.test/one' }] };
      } };
    const service = new InternetService(process.argv[1], [connector]);
    for (let n=0; n<3; n++) service.sourceAdd({ connectorId: 'fixture', name: 'Fixture '+n, config: { n } });
    await service.collectNow({}, 'cli');
  `, dir], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(child.status, 42, child.stderr);
  const reopened = open();
  const events = reopened.collectionLog().items;
  assert.equal(new Set(events.map(event => event.runId)).size, 1);
  assert.deepEqual(events.map(e => e.reason).sort(), ['checked', 'planned', 'started']);
  assert.equal(events.find(e => e.reason === 'checked').inserted, 1);
  assert.ok(events.filter(e => e.reason !== 'checked').every(e => e.finishedAt === null));
  assert.equal(reopened.itemList().total, 1);
  assert.equal(reopened.refreshRuns().total, 0);
});

test('a failed outcome write rolls the source items and cursor back with it', async t => {
  const { service, add, state } = fixture(t);
  const source = add('rss', 'Fixture');
  state.batch = { cursor: { position: 8 }, items: [{ ...content(8), text: 'Whole text in the same transaction.' }] };
  service.agentStore().db.exec("CREATE TEMP TRIGGER fail_outcome BEFORE UPDATE OF reason ON collection_events WHEN NEW.reason = 'checked' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END");
  assert.equal((await service.sync(source.id))[0].status, 'error');
  assert.equal(service.itemList().total, 0);
  assert.equal(service.agentStore().db.prepare('SELECT COUNT(*) AS count FROM item_texts').get().count, 0);
  assert.equal(service.sourceRead(source.id).lastSyncedAt, null);
  assert.equal(service.collectionLog().items[0].reason, 'failed');
});

test('human route reads the same events, resolves display names, and rejects invalid positions', async t => {
  const { service, add } = fixture(t);
  const source = add('rss', 'Local display name');
  const { run } = await service.collectNow({ section: 'rss' }, 'device');
  const server = createWebServer(service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const url = `http://127.0.0.1:${server.address().port}/api/v1/collection-log`;
  const page = await (await fetch(`${url}?sourceId=${source.id}&runId=${run.id}`)).json();
  const { sourceName, ...event } = page.items[0];
  assert.equal(sourceName, 'Local display name');
  assert.deepEqual(event, service.collectionLog({ sourceId: source.id }).items[0]);
  assert.equal(page.nextAfter, null);
  for (const query of ['after=bad', 'limit=101', 'runId=bad', 'sourceId=x&sourceId=y']) assert.equal((await fetch(url + '?' + query)).status, 400);
});

test('an RSS check distinguishes a feed of filtered entries from one with no entries', async t => {
  const { dir } = fixture(t);
  const feed = '<rss version="2.0"><channel><title>Fixture</title><item><title>No address</title></item></channel></rss>';
  const service = new InternetService(dir, [createRssConnector(async () => ({ body: feed, status: 200, url: 'https://example.com/feed' }))]);
  try {
    const source = service.sourceAdd({ name: 'Filter', connectorId: 'rss', config: { url: 'https://example.com/feed' } });
    await service.sync(source.id);
    const [last] = service.collectionLog().items;
    assert.deepEqual([last.reason, last.found, last.excluded, last.inserted], ['checked', 1, 1, 0]);
  } finally {
    service.close();
  }
});
