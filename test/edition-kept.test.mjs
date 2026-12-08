import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { EditionError, InternetService } from '../dist/core/service.js';
import { CAPABILITIES, closeWebServer, createWebServer } from '../dist/adapters/web.js';

// Reading a day's selection keeps it only for a day someone can be reading now: today and tomorrow here, and Home's
// day. A phone fetching ahead, or a read of a day nobody read, gets an answer and fixes nothing. Everything is synthetic.

const dayHere = (offset = 0) => { const at = new Date(); at.setDate(at.getDate() + offset); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`; };

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fn-kept-'));
  let batch = [];
  const connector = { id: 'fixture', name: 'Fixture', description: 'Synthetic', configSchema: z.object({ url: z.url() }).strict(), sync: async () => ({ items: batch }) };
  const service = new InternetService(dir, [connector]);
  t.after(() => { try { service.close(); } catch { /* Closed. */ } rmSync(dir, { recursive: true, force: true }); });
  service.sourceAdd({ connectorId: 'fixture', name: 'Test publication', config: { url: 'https://example.com/feed' } });
  const populate = async count => {
    batch = Array.from({ length: count }, (_, i) => ({ externalId: `story-${i}`, title: `Story ${i}`, url: `https://example.com/story-${i}`, kind: 'article', publishedAt: new Date(Date.UTC(2026, 10, 1, i)).toISOString() }));
    await service.sync();
  };
  await populate(5);
  return { service, populate };
}

test('today and tomorrow are kept when they are first read', async t => {
  const { service } = await fixture(t);
  for (const date of [dayHere(0), dayHere(1)]) {
    const first = service.dailyEdition({ date });
    assert.equal(first.kept, true, date);
    assert.ok(first.items.length > 0);
    assert.ok(service.todayRead({ date }), `${date} is stored`);
  }
});

test('a day ahead, or one nobody read, is answered and nothing is kept', async t => {
  const { service, populate } = await fixture(t);
  for (const date of [dayHere(2), dayHere(30), dayHere(-1), '2020-01-01']) {
    const answer = service.dailyEdition({ date });
    assert.equal(answer.kept, false, date);
    assert.ok(answer.items.length > 0, 'it still answers');
    assert.equal(answer.date, date);
    assert.equal(service.todayRead({ date }), null, `${date} isn't stored`);
  }
  // So the day is picked when it comes, from what the library has then: reading it again sees what came in since.
  const ahead = dayHere(5);
  const before = service.dailyEdition({ date: ahead });
  for (const item of before.items) service.itemUpdate(item.id, { read: true });
  await populate(9);
  const after = service.dailyEdition({ date: ahead });
  assert.equal(after.kept, false);
  assert.ok(after.items.every(item => !before.items.some(earlier => earlier.id === item.id)), 'picked again from the library as it is now');
});

test('a day kept before is answered as it was kept, whenever it is read', async t => {
  const { service } = await fixture(t);
  const tomorrow = dayHere(1);
  const kept = service.dailyEdition({ date: tomorrow });
  // The same stored row, read as if that day were long past.
  service.store.saveDailySelection('2020-01-01', service.store.dailySelection(tomorrow), true);
  const past = service.dailyEdition({ date: '2020-01-01' });
  assert.equal(past.kept, true);
  assert.deepEqual(past.items.map(item => item.id), kept.items.map(item => item.id));
});

test('only a day that is kept can be picked again', async t => {
  const { service } = await fixture(t);
  assert.equal(service.dailyEdition({ date: dayHere(0), rebuild: true }).kept, true);
  assert.equal(service.dailyEdition({ date: dayHere(1), rebuild: true }).kept, true);
  for (const date of [dayHere(2), dayHere(-1)]) {
    assert.throws(() => service.dailyEdition({ date, rebuild: true }), EditionError);
    assert.equal(service.todayRead({ date }), null);
  }
});

test('Home\'s day is kept, which is yesterday until the morning\'s first design starts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-kept-home-'));
  // Two in the morning, on a day well away from the real one, so only Home's day can make it kept.
  const clock = { now: new Date(2026, 2, 10, 2, 0).getTime() };
  const connector = { id: 'fixture', name: 'Fixture', description: 'Synthetic', configSchema: z.object({ url: z.url() }).strict(),
    sync: async () => ({ items: Array.from({ length: 4 }, (_, i) => ({ externalId: `s-${i}`, title: `Story ${i}`, url: `https://example.com/s-${i}`, kind: 'article', publishedAt: new Date(Date.UTC(2026, 2, 9, i)).toISOString() })) }) };
  const service = new InternetService(dir, [connector], { now: () => clock.now });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  await service.sync(service.sourceAdd({ connectorId: 'fixture', name: 'Test publication', config: { url: 'https://example.com/feed' } }).id);
  assert.equal(service.dailyEdition({ date: '2026-03-09' }).kept, false, 'with no morning design, Home\'s day is today');
  service.homeUse({ starter: 'newspaper' });
  service.homeScheduleSet({ times: [{ at: '07:00', design: 'home' }] });
  assert.equal(service.dailyEdition({ date: '2026-03-09' }).kept, true, 'before 07:00 Home still shows yesterday');
  assert.ok(service.todayRead({ date: '2026-03-09' }));
});

test('an empty library keeps nothing, today included', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-kept-empty-'));
  const service = new InternetService(dir, []);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  const empty = service.dailyEdition();
  assert.equal(empty.kept, false);
  assert.equal(empty.total, 0);
});

test('over HTTP, a read says whether it was kept, and picking another day again names the date', async t => {
  const { service } = await fixture(t);
  const instance = createWebServer(service);
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(instance));
  const call = (path, { method = 'GET', body } = {}) => new Promise((resolve, reject) => {
    const request = http.request({ hostname: '127.0.0.1', port: instance.address().port, path, method,
      headers: body === undefined ? {} : { 'content-type': 'application/json', 'x-fn-internet': '1' } }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    request.on('error', reject);
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
  assert.equal((await call(`/api/v1/edition?date=${dayHere(0)}`)).json.kept, true);
  assert.equal((await call(`/api/v1/edition?date=${dayHere(3)}`)).json.kept, false);
  const refused = await call('/api/v1/edition', { method: 'POST', body: { date: dayHere(3), rebuild: true } });
  assert.equal(refused.status, 400);
  assert.equal(refused.json.code, 'invalid_request');
  assert.equal(refused.json.field, 'date');
  assert.ok(CAPABILITIES.includes('edition-kept'));
});
