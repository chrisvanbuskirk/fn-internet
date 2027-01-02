import test from 'node:test';
import assert from 'node:assert/strict';
import { keepAfter, leftByNewPick, sectionChoices, todayShows } from '../ui/src/lib/list-filter.ts';

test('a list offers the sections it has, in the sidebar order, and keeps the one chosen', () => {
  assert.deepEqual(sectionChoices(['youtube', 'rss', 'rss', 'mastodon'], 'all'), [['all', 'All sections'], ['rss', 'Websites'], ['youtube', 'YouTube'], ['mastodon', 'Mastodon']]);
  // A choice whose last item went is still offered, so the menu shows what's chosen.
  assert.deepEqual(sectionChoices(['rss'], 'podcast'), [['all', 'All sections'], ['rss', 'Websites'], ['podcast', 'Podcasts']]);
  // Nothing outside the known sections is offered.
  assert.deepEqual(sectionChoices(['fixture'], 'all'), [['all', 'All sections']]);
});

test('Today hides by section and by unread, and keeps one read while it was open', () => {
  const item = (id, connectorId, read) => ({ id, connectorId, read });
  const none = new Set();
  assert.equal(todayShows(item('a', 'rss', true), 'all', 'all', none), true);
  assert.equal(todayShows(item('a', 'rss', false), 'podcast', 'all', none), false);
  assert.equal(todayShows(item('a', 'podcast', false), 'podcast', 'unread', none), true);
  assert.equal(todayShows(item('a', 'podcast', true), 'podcast', 'unread', none), false);
  // Read while open: it stays until the choices change.
  const kept = keepAfter(none, item('a', 'podcast', true), true);
  assert.equal(todayShows(item('a', 'podcast', true), 'podcast', 'unread', kept), true);
  // Kept doesn't override the section.
  assert.equal(todayShows(item('a', 'podcast', true), 'rss', 'unread', kept), false);
  // Marked read from a button, it goes.
  const marked = keepAfter(kept, item('a', 'podcast', true), false);
  assert.equal(marked.has('a'), false);
  assert.equal(todayShows(item('a', 'podcast', true), 'all', 'unread', marked), false);
  // Marked unseen again, nothing needs keeping.
  assert.equal(keepAfter(kept, item('a', 'podcast', false), true).has('a'), false);
  // A change that keeps nothing new returns the same set.
  assert.equal(keepAfter(none, item('b', 'rss', false), false), none);
});

test('what\'s open stays open when a refresh picks the list again without it', () => {
  const item = id => ({ id });
  const open = item('a');
  const without = [item('b')];
  assert.equal(leftByNewPick(open, { before: 0, now: 1 }, without), open);
  assert.equal(leftByNewPick(open, { before: 0, now: 1 }, [...without, open]), null, 'still listed, so the list shows it');
  // Removed, or hidden by a filter: the one that took its place opens, as before.
  assert.equal(leftByNewPick(open, { before: 1, now: 1 }, without), null);
  assert.equal(leftByNewPick(null, { before: 0, now: 1 }, without), null);
  // Lists that are never picked again don't count picks.
  assert.equal(leftByNewPick(open, { before: undefined, now: undefined }, without), null);
});
