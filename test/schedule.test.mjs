import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { isDue, nextRun, nextSlot, parseRefreshHours, previousSlot, RefreshScheduler } from '../dist/core/schedule.js';
import { InternetService } from '../dist/core/service.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';

const local = (day, hour, minute = 0) => new Date(2026, 10, day, hour, minute).getTime();

function scheduler(t, { now, missed = false, hours = [7, 12, 19], run = async () => ({ ok: true }) }) {
  const clock = { now, hours };
  const calls = [];
  const instance = new RefreshScheduler({ hours: () => clock.hours, now: () => clock.now, anyDue: () => missed,
    run: async () => { calls.push(clock.now); return run(); } });
  t.after(() => instance.stop());
  return { instance, calls, clock };
}

test('refresh hours are validated and slots follow the local clock', () => {
  assert.deepEqual(parseRefreshHours('19,7,12'), [7, 12, 19]);
  for (const value of ['', '24', '7,7', 'noon', '7, 12']) assert.throws(() => parseRefreshHours(value), undefined, value);
  assert.equal(nextSlot([7, 12, 19], local(2, 6, 59)), local(2, 7));
  assert.equal(nextSlot([7, 12, 19], local(2, 7)), local(2, 12), 'a slot at this exact moment has already started');
  assert.equal(nextSlot([7, 12, 19], local(2, 20)), local(3, 7));
  assert.equal(previousSlot([7, 12, 19], local(2, 13)), local(2, 12));
  assert.equal(previousSlot([7, 12, 19], local(2, 6)), local(1, 19));
});

test('opening the app collects only when a scheduled slot was missed', async t => {
  const fresh = scheduler(t, { now: local(2, 13) });
  fresh.instance.start();
  await new Promise(setImmediate);
  assert.equal(fresh.calls.length, 0, 'a new library waits for the first slot');
  assert.equal(fresh.instance.status().nextRunAt, new Date(local(2, 19)).toISOString());

  const current = scheduler(t, { now: local(2, 13), missed: false });
  current.instance.start();
  await new Promise(setImmediate);
  assert.equal(current.calls.length, 0, 'reopening the app cannot repeatedly spend provider credits');

  const stale = scheduler(t, { now: local(2, 13), missed: true });
  stale.instance.start();
  await new Promise(setImmediate);
  assert.equal(stale.calls.length, 1, 'a missed slot runs once');
  assert.equal(stale.instance.status().lastOk, true);
  assert.equal(stale.instance.status().nextRunAt, new Date(local(2, 19)).toISOString());
});

test('a failed run is reported, keeps the schedule, and a held lock is not recorded as a run', async t => {
  const failed = scheduler(t, { now: local(2, 13), missed: true, run: async () => { throw new Error('provider down'); } });
  failed.instance.start();
  await new Promise(setImmediate);
  assert.equal(failed.instance.status().lastOk, false);
  assert.equal(failed.instance.status().running, false);
  assert.ok(failed.instance.status().nextRunAt);

  const held = scheduler(t, { now: local(2, 13), missed: true, run: async () => null });
  held.instance.start();
  await new Promise(setImmediate);
  assert.equal(held.instance.status().lastRunAt, null);
});

test('the server holds its refresh lock during scheduled work and closes only after it commits', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'li-schedule-'));
  let release, started;
  const entered = new Promise(resolve => { started = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const connector = { id: 'fixture', name: 'Fixture', description: 'Synthetic', configSchema: z.object({ url: z.url() }).strict(),
    sync: async () => { started(); await held; return { items: [{ externalId: 'a', url: 'https://example.com/a', title: 'A', kind: 'article' }] }; } };
  // Two days on, so a slot has passed since this source was added.
  const service = new InternetService(join(dir, 'data'), [connector], { now: () => Date.now() + 2 * 86_400_000 });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  const source = service.sourceAdd({ connectorId: 'fixture', name: 'Fixture', config: { url: 'https://example.com/feed' } });
  const server = createWebServer(service, { refreshHours: [7, 12, 19] });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await entered;
  const port = server.address().port;
  const conflict = await fetch(`http://127.0.0.1:${port}/api/v1/sync`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fn-internet': '1' }, body: JSON.stringify({ sourceId: source.id }) });
  assert.equal(conflict.status, 409);
  let closed = false;
  const closing = closeWebServer(server).then(() => { closed = true; });
  await new Promise(setImmediate);
  assert.equal(closed, false);
  release();
  await closing;
  assert.equal(service.itemList().total, 1);
});

test('a changed schedule takes effect without a restart, and nothing scheduled means nothing runs', async t => {
  const changed = scheduler(t, { now: local(2, 13) });
  changed.instance.start();
  await new Promise(setImmediate);
  assert.equal(changed.instance.status().nextRunAt, new Date(local(2, 19)).toISOString());
  changed.clock.hours = [14, 19];
  changed.instance.stop();
  changed.instance.start();
  await new Promise(setImmediate);
  assert.equal(changed.instance.status().nextRunAt, new Date(local(2, 14)).toISOString());
  assert.deepEqual(changed.instance.status().hours, [14, 19]);

  const idle = scheduler(t, { now: local(2, 13), hours: [] });
  idle.instance.start();
  await new Promise(setImmediate);
  assert.equal(idle.instance.status().nextRunAt, null);
  assert.equal(idle.calls.length, 0);
});

test('whether something is due depends on the slots since it was last tried', () => {
  assert.equal(isDue([7, 19], local(2, 6), local(2, 8)), true, 'a slot passed');
  assert.equal(isDue([7, 19], local(2, 7, 1), local(2, 8)), false, 'already tried since that slot');
  assert.equal(isDue([7, 19], local(1, 19, 1), local(2, 6)), false, 'the next slot has not come');
  assert.equal(isDue([], local(1, 6), local(2, 8)), false, 'only when asked');
  assert.equal(nextRun([], local(2, 8)), null);
  assert.equal(nextRun([7, 19], local(2, 8)), local(2, 19));
});
