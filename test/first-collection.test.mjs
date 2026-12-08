// A new source keeps only its newest items the first time it's collected, and what it passes over never comes in later.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { FIRST_COLLECTION } from '../dist/core/store.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const day = 24 * 60 * 60_000;
const entry = (n, dated = true) => ({ externalId: `e${n}`, url: `https://example.com/${n}`, title: `Entry ${n}`, kind: 'article', ...(dated ? { publishedAt: new Date(Date.UTC(2026, 10, 1) - n * day).toISOString() } : {}) });

function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-first-collection-'))));
  const feeds = { rss: [], podcast: [] };
  const connector = id => ({ id, name: id, description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: feeds[id] }) });
  const service = new InternetService(dir, [connector('rss'), connector('podcast')]);
  t.after(async () => { service.podcasts.close(); await service.podcasts.settled(); service.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return { service, feeds };
}
const stored = (service, sourceId) => service.itemList({ sourceId, limit: 100 }).items.map(item => item.externalId);

test('the defaults are the owner\'s: 25 for a website, 5 for a podcast', () => {
  assert.equal(FIRST_COLLECTION.rss, 25);
  assert.equal(FIRST_COLLECTION.podcast, 5);
  assert.equal(FIRST_COLLECTION.x, undefined, 'X is already bounded, and paid for');
});

test('a new podcast brings its five newest episodes, not its back catalogue, and the rest never come in', async t => {
  const { service, feeds } = library(t);
  feeds.podcast = Array.from({ length: 900 }, (_, n) => entry(n));
  const show = service.sourceAdd({ connectorId: 'podcast', name: 'A long show', config: {} });
  const [first] = await service.sync(show.id);
  assert.equal(first.inserted, 5);
  assert.deepEqual(stored(service, show.id).sort(), ['e0', 'e1', 'e2', 'e3', 'e4']);
  // A new episode arrives, and the feed still lists the whole back catalogue.
  feeds.podcast = [entry(-1), ...feeds.podcast];
  const [second] = await service.sync(show.id);
  assert.equal(second.inserted, 1);
  assert.equal(stored(service, show.id).length, 6);
});

test('a website keeps its newest 25, and an undated feed keeps its first 25 in order', async t => {
  const { service, feeds } = library(t);
  feeds.rss = Array.from({ length: 40 }, (_, n) => entry(39 - n)).reverse();
  const site = service.sourceAdd({ connectorId: 'rss', name: 'A site', config: { n: 1 } });
  await service.sync(site.id);
  assert.deepEqual(stored(service, site.id).sort(), Array.from({ length: 25 }, (_, n) => `e${n}`).sort());
  feeds.rss = Array.from({ length: 30 }, (_, n) => entry(100 + n, false));
  const undated = service.sourceAdd({ connectorId: 'rss', name: 'Undated', config: { n: 2 } });
  await service.sync(undated.id);
  assert.deepEqual(stored(service, undated.id).sort(), Array.from({ length: 25 }, (_, n) => `e${100 + n}`).sort());
});

test('a small feed keeps everything, and adding a removed source again starts over', async t => {
  const { service, feeds } = library(t);
  feeds.rss = Array.from({ length: 10 }, (_, n) => entry(n));
  const small = service.sourceAdd({ connectorId: 'rss', name: 'Small', config: { n: 3 } });
  await service.sync(small.id);
  assert.equal(stored(service, small.id).length, 10);
  feeds.podcast = Array.from({ length: 50 }, (_, n) => entry(n));
  const show = service.sourceAdd({ connectorId: 'podcast', name: 'Show', config: { n: 4 } });
  await service.sync(show.id);
  await service.sourceRemove(show.id, 5);
  feeds.podcast = Array.from({ length: 50 }, (_, n) => entry(n - 3));
  const again = service.sourceAdd({ connectorId: 'podcast', name: 'Show', config: { n: 4 } });
  assert.equal(again.id, show.id);
  await service.sync(again.id);
  assert.deepEqual(stored(service, again.id).sort(), ['e-1', 'e-2', 'e-3', 'e0', 'e1'].sort(), 'its newest five now, and nothing it passed over before');
});
