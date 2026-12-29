import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';

const DAY = 86_400_000;

/** A library with one kind of source that hands over whatever `feeds` holds. A test moves `clock.now`. */
function library(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-auto-backup-')));
  const clock = { now: Date.now() };
  const feeds = {};
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async source => ({ items: feeds[source.name] ?? [] }) };
  const open = () => new InternetService(dir, [connector], { now: () => clock.now });
  const opened = [];
  const service = open();
  opened.push(service);
  t.after(() => { for (const each of opened) try { each.close(); } catch { /* A test closed it. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const reopen = () => { const next = open(); opened.push(next); return next; };
  /** The first collection keeps only the newest few, so the rest arrive with the second. */
  const stocked = async (name, count, days = 1) => {
    const source = service.sourceAdd({ connectorId: 'rss', name, config: { key: name } });
    const item = index => ({ externalId: `${name}-${index}`, url: `https://example.com/${name}/${index}`, title: `${name} ${index}`, kind: 'article', publishedAt: new Date(clock.now - days * DAY).toISOString() });
    feeds[name] = [item(0)];
    await service.sync(source.id);
    feeds[name] = Array.from({ length: count }, (_, index) => item(index));
    await service.sync(source.id);
    assert.equal(service.sourceRemovalPreview(source.id).removes, count);
    return source.id;
  };
  return { dir, service, clock, reopen, stocked, feeds };
}

const backups = dir => existsSync(join(dir, 'backups')) ? readdirSync(join(dir, 'backups')).sort() : [];
const automatic = dir => backups(dir).filter(name => name.startsWith('fn-internet-auto-'));

test('a new library is backed up every week, from a day after it is made', async t => {
  const { dir, service, clock } = library(t);
  assert.deepEqual(service.backupSettings(), { schedule: 'weekly', keep: 7, copyTo: null, lastAutoAt: null, lastAutoError: null });
  assert.equal(await service.backupAutoTick(), null, 'there is nothing in it yet');
  clock.now += DAY + 60_000;
  assert.equal((await service.backupAutoTick()).automatic, true);
  clock.now += 6 * DAY;
  assert.equal(await service.backupAutoTick(), null);
  clock.now += DAY;
  assert.ok(await service.backupAutoTick());
  assert.equal(automatic(dir).length, 2);
});

test('choosing a schedule yourself starts it now, and Off means off', async t => {
  const { dir, service, clock } = library(t);
  service.backupSettingsSet({ schedule: 'daily' });
  assert.ok(await service.backupAutoTick());
  service.backupSettingsSet({ schedule: 'off' });
  clock.now += 90 * DAY;
  assert.equal(await service.backupAutoTick(), null);
  assert.equal(automatic(dir).length, 1);
});

test('a library that already exists is never switched on', t => {
  const { dir, service, reopen } = library(t);
  service.close();
  const db = new DatabaseSync(join(dir, 'fn-internet.sqlite'));
  db.exec("DELETE FROM library_settings WHERE key = 'backup.settings'");
  db.close();
  assert.equal(reopen().backupSettings().schedule, 'off');
});

test('a clock that was wrong once does not hold the next backup back', async t => {
  const { service, clock } = library(t);
  const right = clock.now;
  service.backupSettingsSet({ schedule: 'weekly' });
  clock.now = right + 3650 * DAY;
  assert.ok(await service.backupAutoTick());
  clock.now = right;
  assert.ok(await service.backupAutoTick(), 'the last one is dated ten years from now');
  assert.equal(await service.backupAutoTick(), null, 'and the right date is back');
});

test('removing a lot at once makes a copy first, unless there is one from the last day', async t => {
  const { dir, service, clock, stocked } = library(t);
  const [first, second, third, small] = [await stocked('First', 2), await stocked('Second', 120), await stocked('Third', 120), await stocked('Small', 99)];
  await service.sourceRemove(first, 2);
  const kept = backups(dir);
  assert.equal(kept.length, 1);
  assert.equal(automatic(dir).length, 0, 'the first removal keeps its copy for good');

  assert.equal(service.sourceRemovalPreview(second).backupFirst, false, 'that copy still covers it');
  clock.now += DAY + 60_000;
  assert.equal(service.sourceRemovalPreview(small).backupFirst, false);
  assert.equal(service.sourceRemovalPreview(second).backupFirst, true);
  await service.sourceRemove(second, 120);
  assert.equal(automatic(dir).length, 1);
  const copy = new DatabaseSync(join(dir, 'backups', automatic(dir)[0]), { readOnly: true });
  assert.equal(copy.prepare("SELECT COUNT(*) AS count FROM items WHERE title LIKE 'Second %'").get().count, 120, 'it holds what was about to go');
  copy.close();
  await service.sourceRemove(third, 120);
  assert.equal(backups(dir).length, 2, 'one a day is enough');
});

test('a tighter limit counts as a large removal too, and what ages out under it does not', async t => {
  const { dir, service, clock, stocked } = library(t);
  const small = await stocked('Small', 1);
  await service.sourceRemove(small, 1);
  const source = await stocked('Busy', 240, 20);
  const change = { scope: 'source', sourceId: source };
  clock.now += 2 * DAY;
  assert.equal(service.retentionPreview({ ...change, keep: 90 }).backupFirst, false, 'nothing would go');
  await service.retentionSet({ ...change, keep: 23 });
  clock.now += 2 * DAY;
  assert.equal(service.retentionSweepPreview().removes, 240);
  assert.equal((await service.retentionSweep()).removed, 240);
  assert.equal(backups(dir).length, 1, 'the daily clean up is routine');

  const next = await stocked('Next', 150, 20);
  clock.now += 2 * DAY;
  assert.equal(service.retentionPreview({ scope: 'source', sourceId: next, keep: 7 }).backupFirst, true);
  await service.retentionSet({ scope: 'source', sourceId: next, keep: 7 }, 150);
  assert.equal(automatic(dir).length, 1);
});

test('a large removal waits for its copy, so a backup that fails changes nothing', async t => {
  const { dir, service, clock, stocked } = library(t);
  await service.sourceRemove(await stocked('Small', 1), 1);
  const source = await stocked('Busy', 120);
  clock.now += 2 * DAY;
  rmSync(join(dir, 'backups'), { recursive: true });
  writeFileSync(join(dir, 'backups'), 'in the way');
  assert.equal(service.sourceRemovalPreview(source).backupFirst, true);
  await assert.rejects(service.sourceRemove(source, 120));
  assert.equal(service.sourceRemovalPreview(source).removes, 120);
});

test('backups run with refresh off where the app asks for them, and never on a server that does not', async t => {
  const { dir, service, clock } = library(t);
  clock.now += 2 * DAY;
  const listening = async options => {
    const server = createWebServer(service, options);
    t.after(() => closeWebServer(server).catch(() => {}));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return server;
  };
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const quiet = await listening({});
  t.mock.timers.tick(20 * 60_000);
  await new Promise(setImmediate);
  assert.equal(service.backupSettings().lastAutoAt, null);
  await closeWebServer(quiet);

  const app = await listening({ automaticBackups: true });
  t.mock.timers.tick(61_000);
  // Closing waits for whatever the server has under way.
  await closeWebServer(app);
  assert.equal(automatic(dir).length, 1);
  assert.notEqual(service.backupSettings().lastAutoAt, null);
});

test('a 0-byte placeholder does not suppress pre-removal safety backup, and future-dated copies never prune the newly created one', async t => {
  const { dir, service, clock, stocked } = library(t);
  await service.sourceRemove(await stocked('First', 1), 1);
  clock.now += 2 * DAY;

  // Leave a recent 0-byte placeholder file that matches the backup filename format.
  const stamp = new Date(clock.now - 60_000).toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\.(\d{3})Z$/, '-$1');
  writeFileSync(join(dir, 'backups', `fn-internet-${stamp}.sqlite`), '');

  const src = await stocked('Large', 120);
  assert.equal(service.sourceRemovalPreview(src).backupFirst, true, '0-byte file must not count as a usable backup');

  // Seed 3 future-dated automatic backups with keep = 3; pruning must protect the newly created safety backup.
  service.backupSettingsSet({ schedule: 'weekly', keep: 3 });
  const futureNames = new Set();
  for (let i = 1; i <= 3; i += 1) {
    const future = new Date(clock.now + (365 + i) * DAY).toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\.(\d{3})Z$/, '-$1');
    const name = `fn-internet-auto-${future}.sqlite`;
    futureNames.add(name);
    writeFileSync(join(dir, 'backups', name), 'placeholder');
  }
  await service.sourceRemove(src, 120);
  const currentAuto = automatic(dir).filter(name => !futureNames.has(name));
  assert.equal(currentAuto.length, 1, 'newly created safety backup survived pruning despite future-dated filenames');
});

test('a future creation clock does not postpone the first weekly backup indefinitely', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-future-first-')));
  let now = Date.now() + 3650 * DAY;
  const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [] }) };
  const service = new InternetService(dir, [connector], { now: () => now });
  // Closed first: Windows can't remove a library that's still open.
  t.after(() => { try { service.close(); } catch { /* Already closed. */ } rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  now = Date.now() + 30 * DAY;
  const created = await service.backupAutoTick();
  assert.ok(created, 'implausibly distant firstAt is ignored once the clock is corrected');
});
