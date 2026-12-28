import test from 'node:test';
import assert from 'node:assert/strict';
import { collectPicks, collectTargets } from '../ui/src/lib/setup-collect.ts';

const source = (id, connectorId, extra = {}) => ({ id, name: `Name ${id}`, connectorId, enabled: true, lastSyncedAt: null, ...extra });
const picked = [
  source('site', 'rss'),
  source('show', 'podcast'),
  source('old', 'rss', { lastSyncedAt: '2026-12-01T00:00:00Z' }),
  source('off', 'rss', { enabled: false }),
  source('x', 'x-timeline'),
  source('ada', 'bluesky'),
  source('grace', 'bluesky'),
];
const busy = Object.assign(new Error('A refresh is already running.'), { code: 'busy' });

/** A server that collects one thing at a time, as `/sync` does. */
function server(rows, { sync, syncing = () => false } = {}) {
  const asked = [];
  const waits = [];
  return {
    asked,
    waits,
    sources: async () => rows,
    syncing: async () => syncing(),
    async sync(body) {
      asked.push(body);
      sync?.(body, asked.length);
      return { items: [{ sourceId: body.sourceId ?? body.section, status: 'ok', inserted: 1 }] };
    },
    busy: error => error.code === 'busy',
    wait: async ms => { waits.push(ms); },
  };
}

test('setup collects each website and show by itself, people by section, and never X', () => {
  const targets = collectTargets(picked, row => row.lastSyncedAt === null);
  assert.deepEqual(targets.map(target => [target.id, target.name]), [
    ['source:site', 'Name site'], ['source:show', 'Name show'], ['section:bluesky', '2 people on Bluesky'],
  ]);
  assert.deepEqual(collectTargets([], () => true, { bluesky: 0, mastodon: 1 }).map(target => target.name), ['1 person on Mastodon']);
});

test('skipping setup collects what was picked and never collected', async () => {
  const s = server(picked);
  const items = await collectPicks(s);
  assert.deepEqual(s.asked, [{ sourceId: 'site' }, { sourceId: 'show' }, { section: 'bluesky' }]);
  assert.equal(items.length, 3);
  const nothing = server([picked[2]]);
  assert.deepEqual(await collectPicks(nothing), []);
  assert.deepEqual(nothing.asked, []);
});

test('one that fails does not stop the rest', async () => {
  const s = server(picked, { sync(body) { if (body.sourceId === 'site') throw new Error('Feed returned HTTP 404.'); } });
  assert.equal((await collectPicks(s)).length, 2);
  assert.equal(s.asked.length, 3);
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

test('a refresh that never ends is given up on', async () => {
  const s = server(picked, { syncing: () => true });
  assert.deepEqual(await collectPicks(s), []);
  assert.deepEqual(s.asked, []);
  assert.ok(s.waits.length >= 400);
});
