import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';

// A read keeps a day's selection only for today and tomorrow here, so these tests read tomorrow, which no refresh
// picks again, as a stored day.
const dayHere = (offset = 0) => { const at = new Date(); at.setDate(at.getDate() + offset); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`; };
const KEPT_DAY = dayHere(1);
const OTHER_KEPT_DAY = dayHere(0);

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-daily-'));
  let batch = [];
  const connector = { id: 'fixture', name: 'Fixture', description: 'Synthetic',
    configSchema: z.object({ url: z.url() }).strict(), sync: async () => ({ items: batch }) };
  let service = new InternetService(dir, [connector]);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  const source = service.sourceAdd({ connectorId: 'fixture', name: 'Test publication', config: { url: 'https://example.com/feed' } });
  return { get service() { return service; }, source, dir,
    async populate(count) {
      batch = Array.from({ length: count }, (_, i) => ({ externalId: `story-${i}`, title: `Story ${i}`,
        url: `https://example.com/story-${i}`, kind: 'article', publishedAt: new Date(Date.UTC(2026, 10, 1, i)).toISOString() }));
      await service.sync();
    },
    reopen(migrate = false) {
      service.close();
      if (migrate) {
        const db = new DatabaseSync(join(dir, 'fn-internet.sqlite'));
        db.exec('DROP TABLE daily_editions; PRAGMA user_version = 1;');
        db.close();
      }
      service = new InternetService(dir, [connector]);
    },
  };
}

test('a daily edition survives read/save changes, refreshed feeds and process restarts', async t => {
  const f = fixture(t);
  await f.populate(5);
  const first = f.service.dailyEdition({ date: KEPT_DAY });
  assert.equal(first.total, 3);
  const ids = first.items.map(x => x.id);
  f.service.itemUpdate(ids[0], { read: true, saved: true });
  await f.populate(8);
  f.reopen();
  const next = f.service.dailyEdition({ date: KEPT_DAY });
  assert.deepEqual(next.items.map(x => x.id), ids);
  assert.equal(next.generatedAt, first.generatedAt);
  assert.equal(next.completed, 1);
  assert.equal(next.items[0].saved, true);
  assert.equal(f.service.status().saved, 1);
  assert.equal(f.service.status().total, 8);
  const tomorrow = f.service.dailyEdition({ date: OTHER_KEPT_DAY });
  assert.ok(!tomorrow.items.some(x => x.id === ids[0]));
  assert.notDeepEqual(tomorrow.items.map(x => x.id), ids);
});

test('empty first visit fills after sync, while a completed edition remains finite', async t => {
  const f = fixture(t);
  assert.equal(f.service.dailyEdition({ date: KEPT_DAY }).total, 0);
  assert.equal(f.service.dailyEdition({ date: KEPT_DAY, rebuild: true }).total, 0);
  await f.populate(5);
  const first = f.service.dailyEdition({ date: KEPT_DAY });
  for (const item of first.items) f.service.itemUpdate(item.id, { read: true });
  const done = f.service.dailyEdition({ date: KEPT_DAY });
  assert.equal(done.completed, 3);
  assert.equal(done.total, 3);
  assert.deepEqual(done.items.map(x => x.id), first.items.map(x => x.id));
  const rebuilt = f.service.dailyEdition({ date: KEPT_DAY, rebuild: true });
  assert.equal(rebuilt.total, 2);
  assert.ok(rebuilt.items.every(x => !x.read));
});

test('pausing a source hides its selection without replacing it; resuming restores it', async t => {
  const f = fixture(t);
  await f.populate(5);
  const first = f.service.dailyEdition({ date: KEPT_DAY });
  f.service.sourceUpdate(f.source.id, { enabled: false });
  assert.equal(f.service.dailyEdition({ date: KEPT_DAY }).total, 0);
  assert.equal(f.service.status().enabledSources, 0);
  f.service.sourceUpdate(f.source.id, { enabled: true });
  assert.deepEqual(f.service.dailyEdition({ date: KEPT_DAY }).items.map(x => x.id), first.items.map(x => x.id));
});
