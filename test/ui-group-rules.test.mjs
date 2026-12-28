import test from 'node:test';
import assert from 'node:assert/strict';
import { groupRules } from '../ui/src/lib/group-rules.ts';

const schedule = (id, own = null, sourcesWithOwn = 0) => ({ id, hours: own, effectiveHours: own ?? [7, 12, 19], from: own ? 'section' : 'default', nextAt: null, sourcesWithOwn });
const kept = (id, own = null, sourcesWithOwn = 0) => ({ id, keep: own, effectiveKeep: own ?? 'all', from: own ? 'section' : 'default', sourcesWithOwn, stored: { items: 0, saved: 0, bytes: 0, oldestAt: null } });
const read = (schedules, keeps, counts, collecting = Object.keys(counts)) => groupRules({ default: { hours: [7, 12, 19], nextAt: null }, sections: schedules }, { default: { keep: 'all' }, sections: keeps }, counts, collecting);

test('each group says the rules in force, and whether they are its own', () => {
  const rows = read([schedule('rss'), schedule('podcast', [6]), schedule('youtube', []), schedule('x', [8], 0)], [kept('rss', 30, 1), kept('podcast'), kept('youtube', 7), kept('x', 90)], { rss: 3, podcast: 1, youtube: 2, x: 5 }, ['rss', 'podcast', 'youtube']);
  assert.deepEqual(rows.map(row => [row.name, row.rule, row.from]), [
    ['Websites', 'Refreshes at 7am, 12pm, 7pm · Keeps 30 days', 'Own keep rule'],
    ['Podcasts', 'Refreshes at 6am · Keeps everything', 'Own hours'],
    ['YouTube', 'Refreshes only when you ask · Keeps 7 days', 'Own hours and keep rule'],
    // The schedule does nothing for a group that isn't collecting, so its hours would mislead.
    ['X', 'Not collecting now · Keeps 90 days', 'Own hours and keep rule'],
  ]);
});

test('sources that go their own way are counted', () => {
  const [both, one, none] = read([schedule('rss', null, 2), schedule('podcast', null, 1), schedule('youtube')], [kept('rss', null, 1), kept('podcast'), kept('youtube')], { rss: 3, podcast: 1, youtube: 1 });
  assert.equal(both.exceptions, 'Except 2 sources with other hours, 1 source with another keep rule');
  assert.equal(one.exceptions, 'Except 1 source with other hours');
  assert.equal(none.exceptions, null);
});

test('a group with no sources only shows when a rule was set for it', () => {
  assert.deepEqual(read([schedule('rss'), schedule('podcast')], [kept('rss'), kept('podcast', 30)], {}).map(row => row.name), ['Podcasts']);
});

test('an older server without the counts still lists the rules', () => {
  const { sourcesWithOwn: _hours, ...hours } = schedule('rss');
  const { sourcesWithOwn: _keep, ...keep } = kept('rss');
  assert.equal(read([hours], [keep], { rss: 1 })[0].exceptions, null);
});
