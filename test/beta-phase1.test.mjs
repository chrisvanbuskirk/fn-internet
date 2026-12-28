import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { fetchFeed, FeedTooLargeError } from '../dist/connectors/http.js';
import { fetchApiJson } from '../dist/connectors/api-http.js';
import { mastodonFollows } from '../dist/connectors/mastodon.js';
import { createRssConnector } from '../dist/connectors/rss.js';
import { RefreshScheduler } from '../dist/core/schedule.js';
import { restoreBackup } from '../dist/core/backups.js';
import { InternetService } from '../dist/core/service.js';
import { Store } from '../dist/core/store.js';

function stubHttps(t, responseFactory) {
  return t.mock.method(https, 'request', (url, options, callback) => {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = error => { if (error) req.emit('error', error); return req; };
    req.end = () => {
      queueMicrotask(() => {
        const outcome = responseFactory(url, options);
        if (outcome.networkError) {
          req.emit('error', outcome.networkError);
          return;
        }
        const { status = 200, headers = {}, body = '' } = outcome;
        const res = new PassThrough();
        res.statusCode = status;
        res.headers = headers;
        callback(res);
        if (!res.destroyed) res.end(body);
      });
    };
    return req;
  });
}

test('Phase 1: feeds with <!DOCTYPE html> inside CDATA succeed while prolog <!DOCTYPE is still rejected', async () => {
  const cdataFeed = '<rss version="2.0"><channel><title>Dev Blog</title><item><guid>1</guid><title>HTML5 Guide</title><link>https://dev.example.org/html5</link><description><![CDATA[Start with <!DOCTYPE html> in your page.]]></description></item></channel></rss>';
  const rss = createRssConnector(async url => ({ status: 200, url, body: cdataFeed }));
  const batch = await rss.sync({ id: 's1', connectorId: 'rss', name: 'Dev Blog', config: { url: 'https://dev.example.org/feed.xml' }, enabled: true, weight: 1, lastSyncedAt: null, cursor: null, error: null, createdAt: new Date().toISOString() }, { signal: AbortSignal.timeout(5_000) });
  assert.equal(batch.items.length, 1);
  assert.equal(batch.items[0].title, 'HTML5 Guide');

  const prologDtd = '<!DOCTYPE rss [<!ENTITY x "1">]><rss version="2.0"><channel><title>Bad</title></channel></rss>';
  const badRss = createRssConnector(async url => ({ status: 200, url, body: prologDtd }));
  await assert.rejects(badRss.sync({ id: 's2', connectorId: 'rss', name: 'Bad', config: { url: 'https://dev.example.org/bad.xml' }, enabled: true, weight: 1, lastSyncedAt: null, cursor: null, error: null, createdAt: new Date().toISOString() }, { signal: AbortSignal.timeout(5_000) }));
});

test('Phase 1: fetchFeed falls back from failed IPv6 to validated public IPv4 and decodes forced gzip safely', async t => {
  t.mock.method(dns, 'lookup', async () => [
    { address: '2606:4700:4700::1111', family: 6 },
    { address: '8.8.8.8', family: 4 },
  ]);
  const families = [];
  const compressed = gzipSync(Buffer.from('<rss version="2.0"><channel><title>OK</title></channel></rss>'));
  stubHttps(t, (_url, options) => {
    families.push(options.family);
    if (options.family === 6) return { networkError: Object.assign(new Error('ENETUNREACH'), { code: 'ENETUNREACH' }) };
    return { status: 200, headers: { 'content-encoding': 'gzip' }, body: compressed };
  });
  const result = await fetchFeed('https://news.testsite.org/feed.xml', { signal: AbortSignal.timeout(5_000) });
  assert.deepEqual(families, [6, 4]);
  assert.match(result.body, /<title>OK<\/title>/);
});

test('Phase 1: bounded gzip decompression rejects zip bombs exceeding maxBytes', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  const bomb = gzipSync(Buffer.alloc(128 * 1024, 'a'));
  assert.ok(bomb.length < 2_000, 'compressed payload is tiny');
  stubHttps(t, () => ({ status: 200, headers: { 'content-encoding': 'gzip' }, body: bomb }));
  await assert.rejects(fetchFeed('https://news.testsite.org/feed.xml', { signal: AbortSignal.timeout(5_000), maxBytes: 4_096 }), FeedTooLargeError);
});

test('Phase 1: fetchApiJson falls back from failed IPv6 to validated public IPv4 and decodes forced gzip', async t => {
  t.mock.method(dns, 'lookup', async () => [
    { address: '2606:4700:4700::1111', family: 6 },
    { address: '1.1.1.1', family: 4 },
  ]);
  const families = [];
  stubHttps(t, (_url, options) => {
    families.push(options.family);
    if (options.family === 6) return { networkError: Object.assign(new Error('EHOSTUNREACH'), { code: 'EHOSTUNREACH' }) };
    return { status: 200, headers: { 'content-encoding': 'gzip' }, body: gzipSync(Buffer.from(JSON.stringify({ ok: true }))) };
  });
  const data = await fetchApiJson('https://itunes.apple.com/search?term=test', { signal: AbortSignal.timeout(5_000) });
  assert.deepEqual(families, [6, 4]);
  assert.deepEqual(data, { ok: true });
});

test('Phase 1: mastodonFollows accepts an exact 80-account final page without Link rel=next', async () => {
  const rows = Array.from({ length: 80 }, (_, index) => ({
    id: String(index + 1),
    acct: `user${index}`,
    display_name: `User ${index}`,
  }));
  const result = await mastodonFollows('mastodon.social', 'tok', '123', undefined, AbortSignal.timeout(5_000), async (_url, options) => {
    options.onLink?.(null);
    return rows;
  });
  assert.equal(result.people.length, 80);
  assert.equal(result.nextMaxId, null);
});

test('Phase 1: RefreshScheduler defers briefly instead of skipping to the next slot when lock is held', async t => {
  const now = new Date(2026, 10, 2, 7, 0).getTime();
  const scheduler = new RefreshScheduler({
    hours: () => [7, 12, 19],
    now: () => now,
    anyDue: () => true,
    run: async () => null,
  });
  t.after(() => scheduler.stop());
  scheduler.start();
  await new Promise(setImmediate);
  const next = Date.parse(scheduler.status().nextRunAt);
  assert.equal(scheduler.status().lastRunAt, null);
  assert.ok(next < new Date(2026, 10, 2, 7, 5).getTime(), `expected short retry, got ${scheduler.status().nextRunAt}`);
});

test('Phase 1: automatic backups rotate old automatic copies, copy to external folder, delete safely, and restore clears leases', async t => {
  const root = mkdtempSync(join(tmpdir(), 'fn-phase1-backup-'));
  const dataDir = join(root, 'library');
  const mirrorDir = join(root, 'external-backups');
  const restoreDir = join(root, 'restored');
  mkdirSync(mirrorDir, { recursive: true });
  let clock = Date.parse('2026-12-01T08:00:00.000Z');
  const service = new InternetService(dataDir, [], { now: () => clock });
  t.after(() => { service.close(); rmSync(root, { recursive: true, force: true }); });

  assert.equal(service.backupSettings().schedule, 'weekly', 'a new library is backed up from the start');
  const updated = service.backupSettingsSet({ schedule: 'daily', keep: 3, copyTo: mirrorDir });
  assert.equal(updated.schedule, 'daily');
  assert.equal(updated.keep, 3);
  assert.equal(updated.copyTo, mirrorDir);

  // Manual backup must never be pruned by automatic rotation.
  const manual = await service.backupCreate();
  assert.equal(manual.automatic, undefined);

  // Run 4 daily automatic backups across 4 days: keep=3 prunes the oldest automatic copy in both folders.
  for (let day = 0; day < 4; day += 1) {
    clock += 86_400_000 + 1_000;
    const auto = await service.backupAutoTick();
    assert.ok(auto?.automatic, `day ${day} auto backup created`);
  }
  const listed = service.backupList();
  const autoFiles = listed.items.filter(item => item.automatic);
  assert.equal(autoFiles.length, 3, 'pruned to 3 automatic copies');
  assert.ok(listed.items.some(item => item.name === manual.name), 'manual backup preserved');
  assert.equal(readdirSync(mirrorDir).filter(name => name.startsWith('fn-internet-auto-')).length, 3, 'mirror folder rotated to 3 automatic copies');

  // Calling backupAutoTick again inside the same 24h window is a no-op.
  assert.equal(await service.backupAutoTick(), null);

  // Delete one backup cleanly, reject traversal names.
  assert.throws(() => service.backupDelete('../fn-internet.sqlite'), /Invalid backup file name/);
  assert.equal(service.backupDelete(manual.name).deleted, true);

  // Restoring clears in-flight leases.
  const restored = restoreBackup(autoFiles[0].path, restoreDir);
  assert.equal(restored.dataDir, restoreDir);
  const checkDb = new DatabaseSync(join(restoreDir, 'fn-internet.sqlite'));
  try {
    assert.equal(checkDb.prepare('SELECT COUNT(*) AS c FROM account_reconcile_leases').get().c, 0);
  } finally {
    checkDb.close();
  }
});

test('Phase 1: concurrent Store construction on an initialized library succeeds cleanly', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-phase1-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = new Store(dir);
  const second = new Store(dir);
  first.close();
  second.close();
});
