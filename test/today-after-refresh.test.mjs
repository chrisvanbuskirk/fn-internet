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

test('a refresh of everything picks the day\'s selection again: what was read leaves, and what came in takes its place', async t => {
  const { service, fill, yesterday, titles } = library(t);
  await yesterday();
  const morning = service.dailyEdition();
  assert.equal(morning.items.length, 20);
  assert.equal(morning.afterRefresh, false, 'nothing had been refreshed today when it was picked');
  assert.ok(titles().every(title => title.includes(' old ')));
  const read = morning.items[2], saved = morning.items[5];
  service.itemUpdate(read.id, { read: true });
  service.itemUpdate(saved.id, { saved: true, read: true });
  assert.deepEqual(service.dailyEdition().items.map(item => item.id), morning.items.map(item => item.id), 'reading and saving move nothing by themselves');

  fill('new', HOUR);
  const { run } = await service.collectNow({}, 'app');
  assert.equal(run.inserted, 24);

  const after = service.dailyEdition();
  assert.equal(after.afterRefresh, true);
  assert.equal(after.items.length, 20);
  assert.equal(after.completed, 0);
  assert.ok(!after.items.some(item => item.id === read.id || item.id === saved.id), 'what was read has made room');
  assert.ok(after.items.every(item => item.title.includes(' new ')));
  assert.equal(new Set(after.items.map(item => item.id)).size, 20, 'nothing twice');
  assert.notEqual(after.generatedAt, morning.generatedAt);
  assert.equal(service.itemRead(saved.id).saved, true, 'and is still in Saved');
});

test('so does every later one that day, and between them it stays fixed', async t => {
  const { service, fill, yesterday, titles } = library(t);
  await yesterday();
  fill('new', HOUR);
  await service.collectNow({}, 'app');
  const noon = service.dailyEdition();
  assert.ok(noon.items.some(item => item.title.includes(' new ')));
  assert.deepEqual(service.dailyEdition(), noon);

  fill('newer', 60_000);
  assert.equal((await service.collectNow({}, 'app')).run.inserted, 24);
  const evening = service.dailyEdition();
  assert.ok(titles().every(title => title.includes(' newer ')), titles().join(', '));
  assert.notEqual(evening.generatedAt, noon.generatedAt);
  for (const item of evening.items.slice(0, 3)) service.itemUpdate(item.id, { read: true });
  assert.deepEqual(service.dailyEdition().items.map(item => item.id), evening.items.map(item => item.id));
  assert.equal(service.dailyEdition().completed, 3);

  await service.collectNow({}, 'app');
  assert.deepEqual(service.dailyEdition().items.map(item => item.id), evening.items.map(item => item.id), 'one that brought nothing leaves it');
});

test('the scheduled refresh picks it again too', async t => {
  const { service, fill, yesterday, titles } = library(t);
  await yesterday();
  service.dailyEdition();
  fill('new', HOUR);
  // A day on, by the service's own clock, so every source is due. The selection's date is still today's.
  const now = service.now;
  service.now = () => Date.now() + 24 * HOUR;
  const { items } = await service.refresh();
  service.now = now;
  assert.equal(items.filter(item => item.inserted > 0).length, 8);
  assert.ok(titles().every(title => title.includes(' new ')));
});

test('Home is filled again with it, and nothing but a refresh of everything moves the page', async t => {
  const { service, fill, yesterday, sources } = library(t);
  await yesterday();
  const shown = () => service.homeRead().items.map(item => item.id);
  const morning = shown();
  assert.ok(morning.length >= 15);
  service.itemUpdate(morning[0], { read: true });
  fill('new', HOUR);
  await service.sync(sources[0].id);
  assert.deepEqual(shown(), morning);
  await service.collectNow({}, 'app');
  const today = new Set(service.dailyEdition().items.map(item => item.id));
  const after = shown();
  assert.ok(!after.includes(morning[0]));
  assert.ok(after.filter(id => today.has(id)).length >= 15);
  assert.ok(after.every(id => !morning.includes(id)));
});

test('with nothing unread left to pick, what was there stays', async t => {
  const { service, sources, fill, yesterday } = library(t);
  await yesterday();
  const morning = service.dailyEdition();
  service.itemsMarkRead({ ids: morning.items.map(item => item.id) });
  const rest = service.itemList({ unread: true, limit: 100 }).items.map(item => item.id);
  if (rest.length) service.itemsMarkRead({ ids: rest });
  // What comes in is from a source the person pauses before the day is read again.
  fill('new', HOUR, [sources[0].name]);
  const collect = service.collectNow({}, 'app');
  service.sourceUpdate(sources[0].id, { enabled: false });
  await collect;
  assert.equal(service.dailyEdition().total > 0, true);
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
  assert.ok(now.items.every(item => item.id !== read.id && item.title.includes(' new ')));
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
