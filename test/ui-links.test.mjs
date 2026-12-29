import test from 'node:test';
import assert from 'node:assert/strict';
import { articleToFetch, couldBeAddress, safeLink } from '../ui/src/lib/links.ts';
import { routeFromHash } from '../ui/src/lib/routes.ts';
import { ago, hourLabel, localDate, monogram, plural, refreshedText, tone } from '../ui/src/lib/format.ts';

test('only plain web addresses from feeds become links', () => {
  assert.equal(safeLink('https://example.com/story?id=1'), 'https://example.com/story?id=1');
  assert.equal(safeLink('http://example.com'), 'http://example.com/');
  for (const value of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi', 'https://user:secret@example.com', 'not a url', '', null, undefined]) {
    assert.equal(safeLink(value), null, String(value));
  }
});

test('only an article that may be an excerpt offers to read the whole of it', () => {
  assert.equal(articleToFetch({ kind: 'article', connectorId: 'rss' }), true);
  assert.equal(articleToFetch({ kind: 'article', connectorId: 'rss', textWhole: true }), false);
  assert.equal(articleToFetch({ kind: 'article', connectorId: 'rss', textTruncated: true }), false);
  assert.equal(articleToFetch({ kind: 'article', connectorId: 'site' }), false, 'read only in the app\'s own browser');
  assert.equal(articleToFetch({ kind: 'article', connectorId: 'podcast' }), false, 'an episode is an article only to its feed');
  assert.equal(articleToFetch({ kind: 'video', connectorId: 'youtube' }), false);
});

test('reading helpers stay stable for odd input', () => {
  const now = Date.parse('2026-11-02T12:00:00Z');
  assert.equal(ago('2026-11-02T11:30:00Z', now), '30m');
  assert.equal(ago('2026-11-02T06:00:00Z', now), '6h');
  assert.equal(ago('2026-10-31T12:00:00Z', now), '2d');
  assert.equal(ago(null, now), '');
  assert.equal(refreshedText(null, now), 'Not refreshed yet');
  assert.equal(refreshedText('nonsense', now), 'Not refreshed yet');
  assert.equal(plural(1, 'story', 'stories'), '1 story');
  assert.equal(plural(2, 'story', 'stories'), '2 stories');
  assert.equal(monogram('The Slow Web'), 'TS');
  assert.equal(monogram(undefined), 'L');
  assert.equal(tone('The Slow Web'), tone('The Slow Web'));
  assert.equal(hourLabel(0), '12am');
  assert.equal(hourLabel(12), '12pm');
  assert.equal(hourLabel(19), '7pm');
  assert.equal(localDate(new Date(2026, 0, 5)), '2026-01-05');
});

test('addresses open the right page, and anything odd opens one that exists', () => {
  assert.deepEqual(routeFromHash('#today'), { view: 'today', sourceId: null });
  assert.deepEqual(routeFromHash('#home'), { view: 'home', sourceId: null });
  assert.deepEqual(routeFromHash(''), { view: 'today', sourceId: null });
  assert.deepEqual(routeFromHash('#nonsense'), { view: 'today', sourceId: null });
  assert.deepEqual(routeFromHash('#source/a%20b'), { view: 'source', sourceId: 'a b' });
  assert.deepEqual(routeFromHash('#everything?q=lance%20henriksen'), { view: 'everything', sourceId: null, searchQuery: 'lance henriksen' });
  assert.deepEqual(routeFromHash('#everything?q='), { view: 'everything', sourceId: null });
  assert.deepEqual(routeFromHash('#agent/chat-1'), { view: 'agent', sourceId: null, chatId: 'chat-1' });
  assert.deepEqual(routeFromHash('#connections'), { view: 'connections', sourceId: null });
  for (const id of ['x', 'youtube', 'bluesky', 'mastodon', 'podcasts', 'websites']) assert.deepEqual(routeFromHash(`#connection/${id}`), { view: 'connection', sourceId: null, connectionId: id });
  assert.deepEqual(routeFromHash('#connection/threads'), { view: 'connections', sourceId: null });
  assert.deepEqual(routeFromHash('#connection/'), { view: 'connections', sourceId: null });
  assert.deepEqual(routeFromHash('#connection/source/abc'), { view: 'connection', sourceId: 'abc', connectionId: 'source', from: null });
  assert.deepEqual(routeFromHash('#connection/source/abc?from=youtube'), { view: 'connection', sourceId: 'abc', connectionId: 'source', from: 'youtube' });
  assert.equal(routeFromHash('#connection/source/abc?from=../../settings').from, null, 'a back link only goes to a connection');
  assert.equal(routeFromHash('#connection/source/%E0%A4%A').sourceId, '%E0%A4%A', 'a malformed link stays literal');
});

test('a name with spaces is never offered to Look up, and an address or handle is', () => {
  for (const words of ['Accidental Podcast', 'the verge', '  two words ']) assert.equal(couldBeAddress(words), false, words);
  for (const words of ['atp.fm', '@someone.bsky.social', 'https://example.com/feed', 'daringfireball', 'example.com/a b', ' theverge ']) assert.equal(couldBeAddress(words), true, words);
});
