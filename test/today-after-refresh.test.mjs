import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { z } from 'zod/v4';
import { InternetService } from '../dist/core/service.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const HOUR = 3_600_000;

/**
 * Eight synthetic websites and a podcast, each returning whatever `feeds` holds for it. `yesterday` gives each three old
 * stories, and `today` adds three new ones, so a selection can be told apart by which it holds.
 */
function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'li-today-refresh-'))));
  const feeds = new Map();
  const connector = id => ({ id, name: id, description: 'Synthetic', configSchema: z.looseObject({}), sync: async source => ({ items: feeds.get(source.name) ?? [] }) });
  const service = new InternetService(dir, ['rss', 'podcast'].map(connector));
  t.after(() => { try { service.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const sources = Array.from({ length: 8 }, (_, index) => service.sourceAdd({ connectorId: 'rss', name: `Site ${index}`, config: { key: index } }));
  const show = service.sourceAdd({ connectorId: 'podcast', name: 'A Show', config: { key: 'show' } });
  const story = (name, label, age, index) => ({ externalId: `${name}-${label}-${index}`, url: `https://example.com/${encodeURIComponent(name)}/${label}/${index}`, title: `${name} ${label} ${index}`, kind: 'article', publishedAt: new Date(Date.now() - age - index * 60_000).toISOString() });
  const fill = (label, age, names = sources.map(source => source.name)) => { for (const name of names) feeds.set(name, [...(feeds.get(name) ?? []), ...[0, 1, 2].map(index => story(name, label, age, index))]); };
  /** What the library held the night before: collected one source at a time, which isn't a refresh of everything. */
  const yesterday = async () => { fill('old', 50 * HOUR); for (const source of sources) await service.sync(source.id); };
  const titles = () => service.dailyEdition().items.map(item => item.title);
  return { service, sources, show, fill, yesterday, titles };
}

test('a selection made before the day\'s first refresh is picked again by that refresh, around what was read or saved', async t => {
  const { service, fill, yesterday, titles } = library(t);
  await yesterday();
  const morning = service.dailyEdition();
  assert.equal(morning.items.length, 20);
  assert.equal(morning.afterRefresh, false, 'nothing had been refreshed today when it was picked');
  assert.ok(titles().every(title => title.includes(' old ')));
  const read = morning.items[2], saved = morning.items[5];
  service.itemUpdate(read.id, { read: true });
  service.itemUpdate(saved.id, { saved: true });

  fill('new', HOUR);
  const { run } = await service.collectNow({}, 'app');
  assert.equal(run.inserted, 24);

  const after = service.dailyEdition();
  assert.equal(after.afterRefresh, true);
  assert.equal(after.items.length, 20);
  assert.equal(after.items[2].id, read.id, 'what was read keeps its place');
  assert.equal(after.items[5].id, saved.id, 'and what was saved');
  assert.equal(after.completed, 1);
  const others = after.items.filter(item => item.id !== read.id && item.id !== saved.id);
  assert.ok(others.every(item => item.title.includes(' new ')), 'the rest is from what the refresh brought');
  assert.equal(new Set(after.items.map(item => item.id)).size, 20, 'nothing twice');
  assert.notEqual(after.generatedAt, morning.generatedAt);
});

test('after that it stays fixed, whatever later refreshes bring', async t => {
  const { service, fill, yesterday, titles } = library(t);
  await yesterday();
  service.dailyEdition();
  fill('new', HOUR);
  await service.collectNow({}, 'app');
  const settled = service.dailyEdition();

  fill('newer', 60_000);
  assert.equal((await service.collectNow({}, 'app')).run.inserted, 24);
  assert.deepEqual(service.dailyEdition().items.map(item => item.id), settled.items.map(item => item.id));
  assert.equal(service.dailyEdition().generatedAt, settled.generatedAt);
  assert.ok(!titles().some(title => title.includes(' newer ')));

  // Asking for a new selection is still the person's to do, and it counts as picked after a refresh.
  const asked = service.dailyEdition({ rebuild: true });
  assert.equal(asked.afterRefresh, true);
  assert.ok(asked.items.some(item => item.title.includes(' newer ')));
});

test('a selection picked once the day\'s refresh has run is never picked again', async t => {
  const { service, fill, yesterday } = library(t);
  await yesterday();
  fill('new', HOUR);
  await service.collectNow({}, 'app');
  const first = service.dailyEdition();
  assert.equal(first.afterRefresh, true);

  fill('newer', 60_000);
  await service.collectNow({}, 'app');
  assert.deepEqual(service.dailyEdition().items.map(item => item.id), first.items.map(item => item.id));
});

test('a refresh that brings nothing, one section, or one source leaves the selection alone, and the next full one still picks again', async t => {
  const { service, sources, fill, yesterday, titles } = library(t);
  await yesterday();
  const morning = service.dailyEdition();
  const same = () => assert.deepEqual(service.dailyEdition().items.map(item => item.id), morning.items.map(item => item.id));

  await service.collectNow({}, 'app');
  same();
  assert.equal(service.dailyEdition().afterRefresh, false, 'nothing came in, so the day hasn\'t had its refresh');

  fill('new', HOUR, [sources[0].name]);
  await service.sync(sources[0].id);
  same();

  fill('new', HOUR, ['A Show']);
  await service.collectNow({ section: 'podcast' }, 'app');
  same();

  fill('new', HOUR, sources.slice(1).map(source => source.name));
  await service.collectNow({}, 'app');
  assert.equal(service.dailyEdition().afterRefresh, true);
  assert.ok(titles().some(title => title.includes(' new ')));
});

test('a day with no selection yet is left to its first reader, who gets one made after the refresh', async t => {
  const { service, fill, yesterday } = library(t);
  await yesterday();
  fill('new', HOUR);
  await service.collectNow({}, 'app');
  const first = service.dailyEdition();
  assert.equal(first.afterRefresh, true);
  assert.ok(first.items.some(item => item.title.includes(' new ')));
});

test('a refresh that already ran counts when the selection is next read, as after an update or a refresh by the CLI', async t => {
  const { service, fill, yesterday } = library(t);
  await yesterday();
  const morning = service.dailyEdition();
  const read = morning.items[4];
  service.itemUpdate(read.id, { read: true });
  fill('new', HOUR);
  await service.collectNow({}, 'app');

  // What an earlier version left behind: the morning's selection, untouched by a refresh that brought things in after it.
  const { date, completed: _completed, total: _total, afterRefresh: _flag, items, ...rest } = morning;
  service.store.saveDailySelection(date, { ...rest, generatedAt: new Date(Date.now() - HOUR).toISOString(), items: items.map(({ id, score, reasons }) => ({ id, score, reasons })) }, true);
  assert.equal(service.store.dailySelection(date).afterRefresh, undefined);

  const now = service.dailyEdition();
  assert.equal(now.afterRefresh, true);
  assert.equal(now.items[4].id, read.id, 'what was read keeps its place');
  assert.ok(now.items.filter(item => item.id !== read.id).every(item => item.title.includes(' new ')));
  // Reading again changes nothing more.
  assert.deepEqual(service.dailyEdition().items.map(item => item.id), now.items.map(item => item.id));
  assert.equal(service.dailyEdition().generatedAt, now.generatedAt);
});

test('reading never picks again for a refresh that came before the selection, or brought nothing', async t => {
  const { service, yesterday } = library(t);
  await yesterday();
  await service.collectNow({}, 'app');
  const morning = service.dailyEdition();
  const { date, completed: _completed, total: _total, afterRefresh: _flag, items, ...rest } = morning;
  service.store.saveDailySelection(date, { ...rest, items: items.map(({ id, score, reasons }) => ({ id, score, reasons })) }, true);
  const stored = service.store.dailySelection(date);
  assert.deepEqual(service.dailyEdition().items.map(item => item.id), morning.items.map(item => item.id));
  assert.equal(service.dailyEdition().generatedAt, stored.generatedAt);
});
