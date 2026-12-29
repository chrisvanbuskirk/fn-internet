import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifySyncResponse,
  collectPicks,
  collectTargets,
  loadOnboardingPicks,
  removeOnboardingPick,
  saveOnboardingPicks,
  targetSourceIds,
} from '../ui/src/lib/setup-collect.ts';

const source = (id, connectorId, extra = {}) => ({ id, name: `Name ${id}`, connectorId, enabled: true, lastSyncedAt: null, ...extra });
const picked = [
  source('site', 'rss'),
  source('show', 'podcast'),
  source('old', 'rss', { lastSyncedAt: '2026-12-01T00:00:00Z' }),
  source('off', 'rss', { enabled: false }),
  source('x', 'x'),
  source('ada', 'bluesky'),
  source('grace', 'bluesky'),
];
const busy = Object.assign(new Error('A refresh is already running.'), { code: 'busy' });

/** A server that collects one source at a time, as `/sync` does. */
function server(rows, { sync, syncing = () => false, onResolved } = {}) {
  const asked = [];
  const waits = [];
  const resolved = [];
  return {
    asked,
    waits,
    resolved,
    sources: async () => rows,
    syncing: async () => syncing(),
    async sync(body) {
      asked.push(body);
      const custom = sync?.(body, asked.length);
      if (custom) return custom;
      return { items: [{ sourceId: body.sourceId, sourceName: body.sourceId, status: 'ok', fetched: 1, inserted: 1 }] };
    },
    busy: error => error.code === 'busy',
    onResolved: id => {
      resolved.push(id);
      onResolved?.(id);
    },
    wait: async ms => { waits.push(ms); },
  };
}

test('setup groups multiple Bluesky/Mastodon picks visually with exact sourceIds and never X', () => {
  const targets = collectTargets(picked, row => row.lastSyncedAt === null);
  assert.deepEqual(targets.map(target => [target.id, target.kind, target.name]), [
    ['source:site', 'source', 'Name site'],
    ['source:show', 'source', 'Name show'],
    ['group:bluesky', 'group', '2 people on Bluesky'],
  ]);
  assert.deepEqual(targetSourceIds(targets[2]), ['ada', 'grace']);
  assert.equal(targets.some(t => t.id.includes('x')), false);
});

test('skipping setup with empty session picks collects nothing, and explicit picks ignore pre-existing or concurrent sources', async () => {
  const s = server(picked);
  assert.deepEqual(await collectPicks(s, { sourceIds: [] }), []);
  assert.deepEqual(s.asked, []);

  const scoped = server(picked);
  const items = await collectPicks(scoped, { sourceIds: ['site'] });
  assert.deepEqual(scoped.asked, [{ sourceId: 'site' }]);
  assert.equal(items.length, 1);
  assert.deepEqual(scoped.resolved, ['site']);

  const all = server(picked);
  assert.equal((await collectPicks(all)).length, 4);
  assert.deepEqual(all.asked, [{ sourceId: 'site' }, { sourceId: 'show' }, { sourceId: 'ada' }, { sourceId: 'grace' }]);
  const nothing = server([picked[2]]);
  assert.deepEqual(await collectPicks(nothing), []);
  assert.deepEqual(nothing.asked, []);
});

test('one that fails reports an error result and does not stop the rest', async () => {
  const s = server(picked, { sync(body) { if (body.sourceId === 'site') throw new Error('Feed returned HTTP 404.'); } });
  const results = await collectPicks(s);
  assert.equal(results.length, 4);
  assert.equal(results.filter(item => item.status === 'ok').length, 3);
  assert.deepEqual(results.find(item => item.status === 'error'), {
    sourceId: 'site', sourceName: 'Name site', status: 'error', fetched: 0, inserted: 0, error: 'Feed returned HTTP 404.',
  });
  assert.equal(s.asked.length, 4);
  assert.deepEqual(s.resolved, ['show', 'ada', 'grace']);
});

test('a refresh that is already running is waited for, and what it collected is not collected again', async () => {
  let looks = 0;
  let rows = picked.slice(0, 2);
  const s = server(rows, {
    syncing: () => {
      looks += 1;
      if (looks === 3) rows = [{ ...rows[0], lastSyncedAt: '2026-12-28T00:00:00Z' }, rows[1]];
      return looks < 3;
    },
    // Another refresh takes the lock between the look and the request.
    sync(_body, times) { if (times === 1) throw busy; },
  });
  s.sources = async () => rows;
  const items = await collectPicks(s);
  assert.deepEqual(s.asked, [{ sourceId: 'show' }, { sourceId: 'show' }]);
  assert.equal(items.length, 1);
  assert.equal(s.waits.length, 3);
});

test('exhausting the busy wait budget stops remaining targets instead of hammering sync', async () => {
  const s = server(picked.slice(0, 2), { sync() { throw busy; } });
  const results = await collectPicks(s);
  assert.equal(results.length, 1);
  assert.equal(results[0].status, 'error');
  assert.ok(s.asked.every(body => body.sourceId === 'site'), 'must not proceed to later targets after timeout');
});

test('a refresh that never ends returns an error result instead of pretending success', async () => {
  const s = server(picked, { syncing: () => true });
  const results = await collectPicks(s);
  assert.equal(results.length, 1);
  assert.equal(results[0].status, 'error');
  assert.deepEqual(s.asked, []);
  assert.ok(s.waits.length >= 400);
});

test('freezing two Bluesky wizard picks never expands to a third Bluesky person added concurrently (M-05)', async () => {
  const initial = [source('bsky-1', 'bluesky'), source('bsky-2', 'bluesky')];
  const frozen = collectTargets(initial, row => ['bsky-1', 'bsky-2'].includes(row.id));
  assert.deepEqual(frozen, [{
    id: 'group:bluesky',
    kind: 'group',
    section: 'bluesky',
    sourceIds: ['bsky-1', 'bsky-2'],
    name: '2 people on Bluesky',
  }]);

  // A 3rd Bluesky person and an unrelated RSS feed arrive concurrently before collection runs.
  const later = [...initial, source('bsky-3', 'bluesky'), source('concurrent-rss', 'rss')];
  const s = server(later);
  await collectPicks(s, { sourceIds: targetSourceIds(frozen[0]) });
  assert.deepEqual(s.asked, [{ sourceId: 'bsky-1' }, { sourceId: 'bsky-2' }]);
  assert.equal(s.asked.some(req => 'section' in req), false, 'never issue a section-wide sync for wizard picks');
});

test('per-library persisted picks survive restarts and drop only after genuine completion (M-06)', () => {
  const bag = new Map();
  const storage = {
    getItem: key => bag.get(key) ?? null,
    setItem: (key, value) => bag.set(key, value),
    removeItem: key => bag.delete(key),
  };
  saveOnboardingPicks(storage, '/lib/a', ['s1', 's2', 's1']);
  saveOnboardingPicks(storage, '/lib/b', ['s9']);
  assert.deepEqual(loadOnboardingPicks(storage, '/lib/a'), ['s1', 's2']);
  assert.deepEqual(loadOnboardingPicks(storage, '/lib/b'), ['s9']);

  removeOnboardingPick(storage, '/lib/a', 's1');
  assert.deepEqual(loadOnboardingPicks(storage, '/lib/a'), ['s2']);
  assert.deepEqual(loadOnboardingPicks(storage, '/lib/b'), ['s9']);

  removeOnboardingPick(storage, '/lib/a', 's2');
  assert.deepEqual(loadOnboardingPicks(storage, '/lib/a'), []);
  assert.equal(bag.has('fn.onboarding.picks:/lib/a'), false);
});

test('classifySyncResponse and collectPicks distinguish mixed skipped and offline responses from done (M-06a)', async () => {
  assert.deepEqual(classifySyncResponse({ items: [{ sourceId: 'a', sourceName: 'A', status: 'ok', fetched: 1, inserted: 2 }] }), { status: 'done', inserted: 2 });
  assert.deepEqual(
    classifySyncResponse({
      items: [
        { sourceId: 'a', sourceName: 'A', status: 'ok', fetched: 1, inserted: 2 },
        { sourceId: 'b', sourceName: 'B', status: 'skipped', fetched: 0, inserted: 0 },
      ],
    }),
    { status: 'skipped', inserted: 2 },
  );
  assert.deepEqual(classifySyncResponse({ offline: true, items: [] }), { status: 'offline', inserted: 0 });
  assert.deepEqual(classifySyncResponse({ offline: true, items: [{ sourceId: 'a', sourceName: 'A', status: 'ok', fetched: 1, inserted: 1 }] }), { status: 'offline', inserted: 1 });
  assert.deepEqual(classifySyncResponse({ items: [] }), { status: 'error', inserted: 0 });

  // Offline response retains unresolved picks and stops further requests.
  const rows = [source('a', 'rss'), source('b', 'rss')];
  const offlineServer = server(rows, { sync: () => ({ offline: true, items: [] }) });
  const offlineRes = await collectPicks(offlineServer, { sourceIds: ['a', 'b'] });
  assert.equal(offlineServer.asked.length, 1);
  assert.equal(offlineRes[0].status, 'error');
  assert.match(offlineRes[0].error, /offline/i);
  assert.deepEqual(offlineServer.resolved, []);

  // Mixed ok+skipped response must NOT resolve the source ID so it remains retryable.
  const skippedServer = server(rows, {
    sync(body) {
      if (body.sourceId === 'a') {
        return {
          items: [
            { sourceId: 'a', sourceName: 'Name a', status: 'ok', fetched: 1, inserted: 1 },
            { sourceId: 'a-sub', sourceName: 'Sub', status: 'skipped', fetched: 0, inserted: 0 },
          ],
        };
      }
      return undefined;
    },
  });
  await collectPicks(skippedServer, { sourceIds: ['a', 'b'] });
  assert.deepEqual(skippedServer.resolved, ['b'], 'only genuinely completed sources may be resolved');

  // A disabled, never-collected source must remain unresolved with zero sync requests (not discarded).
  const pausedRows = [source('paused-pick', 'rss', { enabled: false, lastSyncedAt: null }), source('active-pick', 'rss')];
  const pausedServer = server(pausedRows);
  await collectPicks(pausedServer, { sourceIds: ['paused-pick', 'active-pick'] });
  assert.deepEqual(pausedServer.asked, [{ sourceId: 'active-pick' }]);
  assert.deepEqual(pausedServer.resolved, ['active-pick'], 'disabled never-collected source must NOT be resolved');

  // Pagination drift: a live pick missing from paginated sources() must be verified via server.source(id) before resolving (M-06a).
  const driftedPick = source('drifted-101', 'rss');
  const driftedServer = {
    ...server([source('other', 'rss')]),
    source: async id => (id === 'drifted-101' ? driftedPick : null),
  };
  const driftedRes = await collectPicks(driftedServer, { sourceIds: ['drifted-101', 'confirmed-404'] });
  assert.deepEqual(driftedServer.asked, [{ sourceId: 'drifted-101' }], 'live pick missed by pagination must still be collected');
  assert.equal(driftedRes.length, 1);
  assert.equal(driftedRes[0].status, 'ok');
  assert.deepEqual(driftedServer.resolved, ['confirmed-404', 'drifted-101'], 'only confirmed 404 or genuinely collected picks may be resolved');

  // Transient error while verifying a missing pick must retain it unresolved (never discard).
  const transientServer = {
    ...server([]),
    source: async () => { throw new Error('temporary network error'); },
  };
  await collectPicks(transientServer, { sourceIds: ['transient-pick'] });
  assert.deepEqual(transientServer.asked, []);
  assert.deepEqual(transientServer.resolved, [], 'transient lookup error must retain pick unresolved');
});
