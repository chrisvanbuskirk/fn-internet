import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { keepEverything } from '../dist/core/store.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { otherDevice } from './fixtures/other-device.mjs';

// A phone keeps up with the library by asking what changed since the last time. Everything here is synthetic.

const item = (id, overrides = {}) => ({ externalId: id, url: `https://example.com/${id}`,
  title: `Article ${id}`, kind: 'article', publishedAt: '2026-11-01T12:00:00.000Z', ...overrides });

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-changes-'));
  const clock = { now: Date.parse('2026-11-13T12:00:00.000Z') };
  const feed = { items: [item('one'), item('two'), item('three')] };
  const connector = { id: 'fixture', name: 'Fixture', description: 'Test data only', configSchema: z.object({ url: z.url() }).strict(), sync: async () => feed };
  const shows = { ...connector, id: 'podcast', name: 'Podcast' };
  const service = new InternetService(dir, [connector, shows], { now: () => clock.now });
  t.after(() => { try { service.close(); } catch { /* Closed already. */ } rmSync(dir, { recursive: true, force: true }); });
  const add = (name = 'Example', connectorId = 'fixture') => service.sourceAdd({ connectorId, name, config: { url: `https://example.com/${encodeURIComponent(name)}/feed` } });
  return { service, dir, clock, feed, connector: [connector, shows], add };
}

/** Every change after `cursor`, a page at a time, as a client would read them. */
function caughtUp(service, cursor, limit = 200) {
  const all = { items: [], sources: [], episodes: [], gone: [], pages: 0 };
  for (;;) {
    const page = service.changes({ since: cursor, limit });
    assert.equal(page.reset, false);
    for (const key of ['items', 'sources', 'episodes', 'gone']) all[key].push(...page[key]);
    all.pages += 1;
    cursor = page.cursor;
    if (!page.more) return { ...all, cursor };
  }
}

test('with no cursor it only says where things are, and after one it says what changed', async t => {
  const { service, add } = fixture(t);
  const start = service.changes();
  assert.match(start.cursor, /^c1\.[0-9a-f-]{36}\.\d+$/);
  assert.deepEqual([start.reset, start.more, start.items, start.sources, start.episodes, start.gone], [false, false, [], [], [], []]);

  const source = add();
  await service.sync(source.id);
  const changed = caughtUp(service, start.cursor);
  assert.deepEqual(changed.sources.map(entry => entry.id), [source.id]);
  assert.equal(changed.sources[0].where, 'example.com', 'a source as any client sees it, without its address');
  assert.equal('config' in changed.sources[0], false);
  assert.deepEqual(changed.items.map(entry => entry.title).sort(), ['Article one', 'Article three', 'Article two']);
  // Caught up, nothing more until something changes.
  assert.deepEqual(caughtUp(service, changed.cursor).items, []);
});

test('a refresh that brings nothing new changes nothing, and a real change shows once', async t => {
  const { service, add, feed } = fixture(t);
  const source = add();
  await service.sync(source.id);
  const { cursor } = service.changes();
  await service.sync(source.id);
  assert.deepEqual(caughtUp(service, cursor).items, [], 'the same feed again is not a change');

  feed.items = [item('one', { title: 'Corrected' }), item('two'), item('three')];
  await service.sync(source.id);
  const after = caughtUp(service, cursor);
  assert.deepEqual(after.items.map(entry => entry.title), ['Corrected']);

  const read = service.itemList().items.find(entry => entry.title === 'Article two');
  service.itemUpdate(read.id, { read: true });
  service.itemUpdate(read.id, { read: true });
  const marked = caughtUp(service, after.cursor);
  assert.deepEqual(marked.items.map(entry => [entry.id, entry.read]), [[read.id, true]], 'marking it read again is not another change');
});

test('what was removed comes as gone, and a removed source goes with its unsaved items', async t => {
  const { service, add } = fixture(t);
  const source = add();
  await service.sync(source.id);
  const { cursor } = service.changes();
  const [first, second] = service.itemList().items;
  service.itemUpdate(second.id, { saved: true });
  await service.itemRemove(first.id);
  const removed = caughtUp(service, cursor);
  assert.deepEqual(removed.gone, [{ kind: 'item', id: first.id }]);

  await service.sourceRemove(source.id, 1);
  const gone = caughtUp(service, removed.cursor);
  assert.deepEqual(gone.gone.map(entry => entry.kind).sort(), ['item', 'source']);
  assert.ok(gone.gone.some(entry => entry.kind === 'source' && entry.id === source.id));
  assert.equal(gone.gone.some(entry => entry.id === second.id), false, 'the saved item stays');
  assert.deepEqual(gone.sources, []);
});

test('pages hold together: nothing skipped or repeated, and the cursor only moves forward', async t => {
  const { service, add, feed } = fixture(t);
  feed.items = Array.from({ length: 23 }, (_, index) => item(`n${index}`));
  const { cursor } = service.changes();
  const source = add();
  await service.sync(source.id);
  const read = caughtUp(service, cursor, 5);
  assert.equal(read.pages, 5);
  assert.equal(read.items.length, 23);
  assert.equal(new Set(read.items.map(entry => entry.id)).size, 23);
  assert.equal(read.sources.length, 1);
  assert.ok(Number(read.cursor.split('.')[2]) > Number(cursor.split('.')[2]));
});

test('a cursor from another library, from ahead, or from too long ago says to start again', async t => {
  const { service, add, clock } = fixture(t);
  const { cursor } = service.changes();
  const [, library, seq] = cursor.split('.');
  assert.throws(() => service.changes({ since: 'not a cursor' }), /isn't one this server gave/);
  assert.throws(() => service.changes({ since: `${cursor}x` }), /isn't one this server gave/);
  assert.equal(service.changes({ since: `c1.${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}.${seq}` }).reset, true, 'another library');
  assert.equal(service.changes({ since: `c1.${library}.${Number(seq) + 5}` }).reset, true, 'a restored copy went back');

  const source = add();
  await service.sync(source.id);
  const kept = service.changes().cursor;
  await service.itemRemove(service.itemList().items[0].id);
  // Removals are let go after 90 days, with the refresh log, and a client that missed them starts again.
  clock.now += 91 * 86_400_000;
  const db = new DatabaseSync(join(service.dataPath, 'fn-internet.sqlite'));
  db.prepare("UPDATE changes_gone SET at = '2026-01-01T00:00:00.000Z'").run();
  db.close();
  service.store.changesTrim(new Date(clock.now - 90 * 86_400_000).toISOString());
  const stale = service.changes({ since: kept });
  assert.equal(stale.reset, true);
  assert.equal(stale.cursor, service.changes().cursor, 'and carries on from now');
  assert.equal(service.changes({ since: stale.cursor }).reset, false);
});

test('a library restored from a copy is another library to a client', async t => {
  const { service, dir, connector } = fixture(t);
  const before = service.changes().cursor.split('.')[1];
  service.close();
  keepEverything(join(dir, 'fn-internet.sqlite'));
  const reopened = new InternetService(dir, connector);
  try {
    const after = reopened.changes().cursor.split('.')[1];
    assert.notEqual(after, before);
    const again = new InternetService(dir, connector);
    try {
      assert.equal(again.changes().cursor.split('.')[1], after, 'and keeps its new ID after that');
    } finally {
      again.close();
    }
  } finally {
    reopened.close();
  }
});

test('the later change wins, whichever arrives last, and a clock ahead of now counts as now', async t => {
  const { service, add, clock } = fixture(t);
  const source = add();
  await service.sync(source.id);
  const { id } = service.itemList().items[0];
  const at = offset => new Date(clock.now + offset).toISOString();

  // The desktop marks it read now. The phone, offline, unread it a minute ago, and that arrives later.
  assert.equal(service.itemUpdate(id, { read: true }).read, true);
  assert.equal(service.itemUpdate(id, { read: false, at: at(-60_000) }).read, true, 'an older change loses');
  clock.now += 1_000;
  assert.equal(service.itemUpdate(id, { read: false, at: at(-500) }).read, false, 'a newer one wins');
  // Each field keeps its own time: saving it now doesn't make an older read change win or lose.
  assert.equal(service.itemUpdate(id, { saved: true, read: true, at: at(-10_000) }).read, false);
  assert.equal(service.itemRead(id).saved, true);
  // A phone whose clock is a day ahead can't win against everything after it.
  service.itemUpdate(id, { read: true, at: at(86_400_000) });
  clock.now += 1_000;
  assert.equal(service.itemUpdate(id, { read: false }).read, false);
  assert.throws(() => service.itemUpdate(id, { at: at(0) }), /read or saved/);
  assert.throws(() => service.itemUpdate(id, { read: true, at: 'yesterday' }));
});

test('a podcast position is in the changes, and the later one wins', async t => {
  const { service, add, clock, feed } = fixture(t);
  feed.items = [item('episode', { podcast: { audioUrl: 'https://audio.testsite.org/episode.mp3', mime: 'audio/mpeg', duration: 3600, transcripts: [] } })];
  const source = add('A Show', 'podcast');
  await service.sync(source.id);
  const { id } = service.itemList().items[0];
  const { cursor } = service.changes();
  const at = offset => new Date(clock.now + offset).toISOString();
  service.podcasts.progress(id, { position: 600, duration: 3600, completed: false });
  service.podcasts.progress(id, { position: 120, duration: 3600, completed: false, at: at(-60_000) });
  assert.equal(service.podcasts.read(id).position, 600, 'an older position arriving late loses');
  const changed = caughtUp(service, cursor);
  assert.deepEqual(changed.episodes, [{ itemId: id, position: 600, duration: 3600, completed: false, pinned: false, downloaded: false, queuePosition: null }]);
  clock.now += 5_000;
  service.podcasts.progress(id, { position: 900, duration: 3600, completed: false, at: at(-1_000) });
  assert.equal(service.podcasts.read(id).position, 900);
});

test('an item whose whole text arrives or changes shows once, and the change never carries the text', async t => {
  const { service, add, feed } = fixture(t);
  const source = add();
  await service.sync(source.id);
  let { cursor } = service.changes();
  const id = service.itemList({ limit: 10 }).items.find(entry => entry.title === 'Article two').id;

  // The feed starts carrying the article. Nothing else about the item is different.
  feed.items[1] = item('two', { text: 'First paragraph.\nA second, about barnacles.' });
  await service.sync(source.id);
  let changed = caughtUp(service, cursor);
  assert.deepEqual(changed.items.map(entry => [entry.id, entry.hasText]), [[id, true]], 'a phone hears of the one item, and that it has text to ask for');
  assert.doesNotMatch(JSON.stringify(changed), /barnacles|First paragraph/, 'the text itself is asked for by item');
  cursor = changed.cursor;

  await service.sync(source.id);
  assert.deepEqual(caughtUp(service, cursor).items, [], 'the same text again is no change');

  feed.items[1] = item('two', { text: 'First paragraph.\nA second, about limpets.' });
  await service.sync(source.id);
  changed = caughtUp(service, cursor);
  assert.deepEqual(changed.items.map(entry => entry.id), [id], 'new text is one change');
  assert.equal(service.itemText(id).text.endsWith('limpets.'), true);

  // When the item goes, the phone hears that it went, and the text is gone with it.
  await service.itemRemove(id);
  const gone = caughtUp(service, changed.cursor);
  assert.deepEqual([gone.items, gone.gone.map(entry => [entry.kind, entry.id])], [[], [['item', id]]]);
  assert.throws(() => service.itemText(id), /Item not found/);
});

test('backfilling commentsUrl on an existing item stores it and publishes a change', async t => {
  const { service, add, feed } = fixture(t);
  const source = add();
  await service.sync(source.id);
  const target = service.itemList({ sourceId: source.id, limit: 10 }).items.find(entry => entry.externalId === 'two');
  assert.equal(target.commentsUrl, undefined);
  const { cursor } = service.changes();

  feed.items[1] = item('two', { commentsUrl: 'https://news.ycombinator.com/item?id=999' });
  await service.sync(source.id);
  const changed = caughtUp(service, cursor);
  assert.deepEqual(changed.items.map(entry => entry.id), [target.id]);
  assert.equal(changed.items[0].commentsUrl, 'https://news.ycombinator.com/item?id=999');
  const after = service.itemList({ sourceId: source.id, limit: 10 }).items.find(entry => entry.id === target.id);
  assert.equal(after.commentsUrl, 'https://news.ycombinator.com/item?id=999');
});

test('over HTTP, a device allowed to read keeps up, and a bad cursor is a 400', async t => {
  const { service, add } = fixture(t);
  const server = createWebServer(service, { tailscaleOrigin: 'https://reader.tailtest.ts.net:8444' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { if (server.listening) await closeWebServer(server); });
  const reader = await otherDevice(service, ['library.read']);
  const get = path => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: server.address().port, path, headers: { host: 'reader.tailtest.ts.net:8444', 'x-forwarded-for': '100.64.0.2', ...reader } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    request.on('error', reject);
    request.end();
  });
  const start = await get('/api/v1/changes');
  assert.equal(start.status, 200);
  const source = add();
  await service.sync(source.id);
  const changed = await get(`/api/v1/changes?since=${encodeURIComponent(start.json.cursor)}&limit=2`);
  assert.equal(changed.status, 200);
  assert.equal(changed.json.more, true);
  assert.equal(changed.json.items.length + changed.json.sources.length, 2);
  const bad = await get('/api/v1/changes?since=nope');
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /isn't one this server gave/);
  assert.equal((await get('/api/v1/changes?limit=501')).status, 400);
});
