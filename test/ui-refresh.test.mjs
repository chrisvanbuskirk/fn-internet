import test from 'node:test';
import assert from 'node:assert/strict';
import { libraryMoved, refreshFor, runCounts, stepNote, syncMessage } from '../ui/src/lib/refresh.ts';

const at = minutes => new Date(Date.UTC(2026, 10, 6, 21, minutes)).toISOString();

test('the window catches up when a refresh ends, wherever it was started', () => {
  // A refresh this window or anything else started, followed while it ran, has ended.
  assert.equal(libraryMoved({ syncing: true, lastSyncedAt: at(18) }, { syncing: false, lastSyncedAt: at(22) }), true);
  // One that ran while the window wasn't looking, such as the schedule, the agent, or the CLI.
  assert.equal(libraryMoved({ syncing: false, lastSyncedAt: at(0) }, { syncing: false, lastSyncedAt: at(22) }), true);
  // One that collected nothing new still ended, so its errors show.
  assert.equal(libraryMoved({ syncing: true, lastSyncedAt: at(0) }, { syncing: false, lastSyncedAt: at(0) }), true);
  // New items or sources added without changing the max sync timestamp still reload open views.
  assert.equal(libraryMoved({ syncing: false, lastSyncedAt: at(18), total: 10, sourceCount: 3 }, { syncing: false, lastSyncedAt: at(18), total: 12, sourceCount: 3 }), true);
  assert.equal(libraryMoved({ syncing: false, lastSyncedAt: at(18), total: 10, sourceCount: 3 }, { syncing: false, lastSyncedAt: at(18), total: 10, sourceCount: 4 }), true);
});

test('the window does not reload while a refresh runs, or when nothing changed', () => {
  // Sources finish one at a time, so reloading on each would reload the views over and over.
  assert.equal(libraryMoved({ syncing: true, lastSyncedAt: at(18) }, { syncing: true, lastSyncedAt: at(19) }), false);
  assert.equal(libraryMoved({ syncing: false, lastSyncedAt: at(18) }, { syncing: true, lastSyncedAt: at(19) }), false);
  assert.equal(libraryMoved({ syncing: false, lastSyncedAt: at(18) }, { syncing: false, lastSyncedAt: at(18) }), false);
  // The first look has nothing to compare with, and the views are loading anyway.
  assert.equal(libraryMoved(null, { syncing: false, lastSyncedAt: at(18) }), false);
});

test('each finished source says what came of it in the refresh panel', () => {
  assert.equal(stepNote({ status: 'ok', inserted: 3 }), '+3');
  assert.equal(stepNote({ status: 'ok', inserted: 1200 }), `+${(1200).toLocaleString()}`);
  assert.equal(stepNote({ status: 'ok', inserted: 0 }), '');
  assert.equal(stepNote({ status: 'error', inserted: 0 }), 'Failed');
  assert.equal(stepNote({ status: 'waited', inserted: 0 }), 'Waiting');
  // X left out of a refresh though it's on says why, and when.
  const until = '2026-11-10T17:19:00.000Z';
  assert.equal(stepNote({ status: 'waited', inserted: 0, waiting: { reason: 'cooldown', until } }), `Read again after ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`);
  assert.equal(stepNote({ status: 'waited', inserted: 0, waiting: { reason: 'cooldown' } }), 'Read a moment ago');
  assert.equal(stepNote({ status: 'waited', inserted: 0, waiting: { reason: 'budget_exhausted' } }), 'Today’s allowance is used');
  assert.equal(stepNote({ status: 'waited', inserted: 0, waiting: { reason: 'busy' } }), 'Already collecting');
});

test('a lost request is matched to the refresh that ended after it asked', () => {
  const asked = Date.parse(at(18));
  const ours = { id: 'ours', finishedAt: at(22) };
  assert.equal(refreshFor([ours, { id: 'older', finishedAt: at(10) }], asked), ours);
  // An older refresh isn't the one it asked for, and there may be none in the log at all.
  assert.equal(refreshFor([{ id: 'older', finishedAt: at(10) }], asked), null);
  assert.equal(refreshFor([], asked), null);
});

test('partial and mixed refreshes report how many actually finished and waited', () => {
  assert.equal(runCounts({ ok: 3, failed: 0, waited: { rss: 180, youtube: 146 } }), '3 refreshed, 326 waiting');
  assert.equal(runCounts({ ok: 0, failed: 1, waited: { rss: 2 } }), '0 refreshed, 1 failed, 2 waiting');
  assert.equal(runCounts({ ok: 2, failed: 0, waited: {} }), '2 refreshed');
});

test('a refresh message says which section or source it is about, and names one that didn\'t run', () => {
  const item = (sourceName, status, inserted = 0) => ({ sourceId: sourceName, sourceName, status, fetched: 0, inserted });
  const run = (ok, waited, inserted) => ({ id: 'run', startedAt: at(0), finishedAt: at(1), startedBy: 'app', scope: 'rss', ok, failed: 0, inserted, waited, failures: [], unlisted: 0 });
  // A section that left some waiting keeps its name in front.
  assert.deepEqual(syncMessage({ outcome: 'partial', ok: true, items: [], failures: [], run: run(3, { rss: 2 }, 4) }, 'Websites'), { announce: 'Websites: 3 refreshed, 2 waiting · 4 new items' });
  // One source that didn't run is named, with where to see why, rather than counted.
  assert.deepEqual(syncMessage({ outcome: 'partial', ok: true, items: [item('Harbor Journal', 'skipped')], failures: [], run: null }, 'Harbor Journal'), { announce: "Harbor Journal wasn't refreshed this time. Its collection history says why." });
  assert.deepEqual(syncMessage({ outcome: 'idle', ok: true, items: [], failures: [], run: null }, 'Mastodon'), { announce: 'Mastodon: Nothing was refreshed.' });
  assert.deepEqual(syncMessage({ outcome: 'complete', ok: true, items: [item('Harbor Journal', 'ok', 2)], failures: [], run: null }, 'Harbor Journal'), { announce: 'Harbor Journal: 2 new items.' });
  assert.deepEqual(syncMessage({ outcome: 'complete', ok: true, items: [item('Harbor Journal', 'ok')], failures: [], run: null }), { announce: 'No new items.' });
  assert.deepEqual(syncMessage({ outcome: 'failed', ok: false, items: [{ ...item('Harbor Journal', 'error'), error: 'Feed returned HTTP 404.' }], failures: [], run: null }, 'Harbor Journal'), { error: { message: 'Harbor Journal: Feed returned HTTP 404.' } });
});
