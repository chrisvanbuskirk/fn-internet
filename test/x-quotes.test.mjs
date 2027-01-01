import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InternetService } from '../dist/core/service.js';
import { createXConnector } from '../dist/connectors/x.js';
import { fetchXQuotedPosts, fetchXUsers } from '../dist/connectors/x-home.js';
import { ProviderRefusedError, ProviderUnreachedError } from '../dist/connectors/api-http.js';
import { postDetails } from '../dist/core/posts.js';
import { xFeedSettings } from '../dist/core/x-feed.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

// Everything X would be asked lands here, so nothing reaches X or spends anything. Ids 1 to 3 are people the account follows.
const FOLLOWS = [{ id: '1', username: 'avery', name: 'Avery', profile_image_url: 'https://pbs.twimg.com/profile_images/1/avery_normal.jpg' }, { id: '2', username: 'jordan', name: 'Jordan' }, { id: '3', username: 'robin', name: 'Robin' }];
const QUOTED = {
  '9001': { id: '9001', author_id: '2', text: 'The quoted words, by someone followed', created_at: '2026-11-01T09:00:00.000Z', attachments: { media_keys: ['3_1', '3_2'] } },
  '9002': { id: '9002', author_id: '77', text: 'A stranger said this https://t.co/abc', created_at: '2026-11-01T08:00:00.000Z',
    entities: { urls: [{ start: 20, end: 36, url: 'https://t.co/abc', expanded_url: 'https://example.com/story', display_url: 'example.com/story' }] } },
};
const MEDIA = [{ media_key: '3_1', type: 'photo', url: 'https://pbs.twimg.com/media/one.jpg', alt_text: 'A first picture' }, { media_key: '3_2', type: 'photo', url: 'https://pbs.twimg.com/media/two.jpg' }];
const GONE = { '9003': 'https://api.twitter.com/2/problems/resource-not-found', '9004': 'https://api.twitter.com/2/problems/not-authorized-for-resource' };

/** A timeline post that quotes `quoted`, the way X writes it: a short link to the quoted post at the end of its words. */
const quoting = (id, author, quoted, handle = 'someone') => ({
  id, author_id: author, text: `Look at this https://t.co/q${quoted}`, created_at: new Date(Date.parse('2026-11-01T18:00:00Z') - Number(id)).toISOString(),
  referenced_tweets: [{ type: 'quoted', id: quoted }],
  entities: { urls: [{ start: 13, end: 31, url: `https://t.co/q${quoted}`, expanded_url: `https://twitter.com/${handle}/status/${quoted}`, display_url: `twitter.com/${handle}/status/${quoted}` }] },
});

async function fixture(t, { budgetCents = 100 } = {}) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-x-quotes-')));
  let now = Date.parse('2026-11-01T18:00:00Z');
  const state = { timeline: [], calls: [], lookup: null, users: null };
  const api = async value => {
    const url = new URL(value);
    state.calls.push(`${url.pathname}${url.searchParams.has('ids') ? `?ids=${url.searchParams.get('ids')}` : ''}`);
    if (url.pathname === '/2/users/me') return { data: { id: '123', username: 'fixture', name: 'Fixture' } };
    if (url.pathname.endsWith('/following')) return { data: FOLLOWS };
    if (url.pathname.endsWith('/reverse_chronological')) {
      const rows = state.timeline.splice(0);
      return rows.length ? { data: rows, meta: { result_count: rows.length } } : { meta: { result_count: 0 } };
    }
    if (url.pathname === '/2/tweets') {
      if (state.lookup) return state.lookup(url);
      const ids = url.searchParams.get('ids').split(',');
      assert.equal(url.searchParams.get('expansions'), 'attachments.media_keys', 'who wrote a quote is never expanded, because X charges for each');
      const data = ids.flatMap(id => QUOTED[id] ? [QUOTED[id]] : []);
      const errors = ids.flatMap(id => GONE[id] ? [{ value: id, resource_id: id, resource_type: 'tweet', parameter: 'ids', title: 'Gone', type: GONE[id] }] : []);
      const keys = new Set(data.flatMap(entry => entry.attachments?.media_keys ?? []));
      return { ...(data.length ? { data } : {}), ...(keys.size ? { includes: { media: MEDIA.filter(entry => keys.has(entry.media_key)) } } : {}), ...(errors.length ? { errors } : {}) };
    }
    if (url.pathname === '/2/users') {
      if (state.users) return state.users(url);
      return { data: url.searchParams.get('ids').split(',').map(id => ({ id, username: `stranger${id}`, name: `Stranger ${id}`, profile_image_url: `https://pbs.twimg.com/profile_images/${id}/s_normal.jpg` })) };
    }
    throw new Error(`Unexpected request to X: ${url.pathname}`);
  };
  const service = new InternetService(dir, [createXConnector(api)], { apiFetcher: api, now: () => now,
    tokenFetcher: async () => ({ token_type: 'bearer', access_token: 'fixture-secret-access', refresh_token: 'fixture-secret-refresh', expires_in: 360000, scope: 'tweet.read users.read follows.read offline.access' }) });
  service.accountConfigure('x', { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' });
  const auth = service.accountAuthorize('x', 'http://127.0.0.1:4317/api/v1/accounts/x/callback');
  await service.accountCallback('x', { state: auth.state, code: 'fixture' }, 'http://127.0.0.1:4317/api/v1/accounts/x/callback');
  await service.accountImport('x');
  service.xFeedConfigure({ ...xFeedSettings.parse({}), enabled: true, dailyBudgetCents: budgetCents, activateFollows: true });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  state.calls.length = 0;
  const post = externalId => service.peoplePosts({ network: 'x', limit: 100 }).items.find(item => item.url.endsWith(`/status/${externalId}`))?.post;
  const spent = () => service.xFeed().budget.usedOrReservedCents;
  return { service, state, post, spent, advance: ms => { now += ms; }, collect: () => service.xFeedRefresh({ force: true }) };
}

test('after a collection, the posts X posts quote are read, with who wrote them and their pictures, and counted', async t => {
  const f = await fixture(t);
  f.state.timeline = [quoting('5001', '1', '9001', 'jordan'), quoting('5002', '3', '9002', 'stranger77'), { id: '5003', author_id: '2', text: 'Nothing quoted here', created_at: '2026-11-01T17:00:00.000Z' }];
  const result = await f.collect();
  assert.equal(result.status, 'ok');
  assert.deepEqual(f.state.calls, ['/2/users/123/timelines/reverse_chronological', '/2/tweets?ids=9001,9002', '/2/users?ids=77'], 'only the author nobody follows is looked up');

  const followed = f.post('5001');
  assert.equal(followed.quote.text, 'The quoted words, by someone followed');
  assert.deepEqual(followed.quote.author, { name: 'Jordan', handle: 'jordan' }, 'who wrote it comes from People');
  assert.equal(followed.quote.url, 'https://x.com/jordan/status/9001');
  assert.equal(followed.quote.at, '2026-11-01T09:00:00.000Z');
  assert.deepEqual(followed.quote.media.map(entry => entry.preview), ['https://pbs.twimg.com/media/one.jpg', 'https://pbs.twimg.com/media/two.jpg']);
  assert.equal(followed.quote.media[0].alt, 'A first picture');
  assert.equal(followed.text, 'Look at this', 'the link to the quote still stays out of the words');
  assert.ok(postDetails.safeParse(followed).success);

  const stranger = f.post('5002');
  assert.deepEqual(stranger.quote.author, { name: 'Stranger 77', handle: 'stranger77', avatar: 'https://pbs.twimg.com/profile_images/77/s_normal.jpg' });
  assert.deepEqual(stranger.quote.links, [{ start: 21, end: 38, href: 'https://example.com/story', kind: 'link' }]);
  assert.equal(stranger.quote.text, 'A stranger said this example.com/story');
  // 3 posts collected, 2 quoted posts, 2 pictures, and one person: 7 * $0.005 + $0.01.
  assert.equal(f.spent(), 4.5);

  const found = f.service.itemList({ query: 'stranger said', limit: 10 });
  assert.equal(found.items.length, 1, 'a quote is searched, as on Bluesky and Mastodon');

  f.state.calls.length = 0;
  f.advance(3_600_000);
  await f.collect();
  assert.deepEqual(f.state.calls, ['/2/users/123/timelines/reverse_chronological'], 'a quote that was read is never asked for again');
});

test('a quote X says was deleted or is private is marked once, and never asked for again', async t => {
  const f = await fixture(t);
  f.state.timeline = [quoting('5001', '1', '9003'), quoting('5002', '2', '9004'), quoting('5004', '3', '9003')];
  await f.collect();
  assert.equal(f.post('5001').quoteUnavailable, 'deleted');
  assert.equal(f.post('5004').quoteUnavailable, 'deleted', 'two posts quoting one post share one read');
  assert.equal(f.post('5002').quoteUnavailable, 'private');
  assert.equal(f.post('5001').quote, undefined);
  assert.equal(f.post('5001').quotesUrl, 'https://twitter.com/someone/status/9003');
  assert.ok(f.state.calls.includes('/2/tweets?ids=9003,9004'));
  assert.equal(f.spent(), 1.5, 'X returns no post for these, so it charges only for the three collected');
  f.state.calls.length = 0;
  f.advance(3_600_000);
  await f.collect();
  assert.ok(!f.state.calls.some(call => call.startsWith('/2/tweets')));
});

test('older posts fill in only from what is left beyond one more collection, and the newest go first', async t => {
  const f = await fixture(t, { budgetCents: 130 });
  // The first lookup can't reach X, so these wait, and the allowance comes back.
  f.state.lookup = () => { throw new ProviderUnreachedError('no connection'); };
  f.state.timeline = [quoting('5001', '1', '9001', 'jordan'), quoting('5002', '3', '9002', 'stranger77')];
  assert.equal((await f.collect()).status, 'ok', 'a failed quote read never fails the collection');
  assert.equal(f.post('5001').quote, undefined);
  assert.equal(f.spent(), 1);

  // $1.30 a day and $0.015 spent once this collection is in. The fresh quote's most, $0.035, leaves $1.25, which one
  // collection needs (50 posts with four pictures each), so there's nothing beyond it for the older one.
  f.state.lookup = null;
  f.state.calls.length = 0;
  f.advance(3_600_000);
  f.state.timeline = [quoting('5005', '2', '9001', 'jordan')];
  await f.collect();
  assert.deepEqual(f.state.calls.filter(call => call.startsWith('/2/tweets')), ['/2/tweets?ids=9001'], 'a quote in what was just collected goes first, and only it fits');
  assert.equal(f.post('5005').quote.author.handle, 'jordan');
  assert.equal(f.post('5001').quote.text, 'The quoted words, by someone followed', 'an older post quoting the same post fills in with it');
  assert.equal(f.post('5002').quote, undefined, 'the older one waits');

  f.service.xFeedConfigure({ ...f.service.xFeed().settings, dailyBudgetCents: 200 });
  f.state.calls.length = 0;
  f.advance(3_600_000);
  await f.collect();
  assert.deepEqual(f.state.calls.filter(call => call.startsWith('/2/')), ['/2/users/123/timelines/reverse_chronological', '/2/tweets?ids=9002', '/2/users?ids=77']);
  assert.equal(f.post('5002').quote.author.name, 'Stranger 77');
});

test('a quote read X refused gives the allowance back, and one that may have been charged keeps it', async t => {
  const refused = await fixture(t);
  refused.state.lookup = () => { throw new ProviderRefusedError('Provider returned HTTP 400.', 400); };
  refused.state.timeline = [quoting('5001', '1', '9001')];
  assert.equal((await refused.collect()).status, 'ok');
  assert.equal(refused.spent(), 0.5);

  const lost = await fixture(t);
  lost.state.lookup = () => { throw new Error('socket hang up'); };
  lost.state.timeline = [quoting('5001', '1', '9001')];
  assert.equal((await lost.collect()).status, 'ok');
  // The post and the quote with four pictures X may have charged for, and no person, because none was looked up.
  assert.equal(lost.spent(), 0.5 + 2.5);
  assert.equal(lost.post('5001').quote, undefined);
});

test('a person X will not look up is named by a handle in a link to the quote, and with none the quote is withheld', async t => {
  const f = await fixture(t);
  f.state.users = url => ({ errors: url.searchParams.get('ids').split(',').map(id => ({ value: id, resource_id: id, resource_type: 'user', type: 'https://api.twitter.com/2/problems/resource-not-found' })) });
  // A long post can name its quote only by number. Another post quoting the same one names its author.
  f.state.timeline = [quoting('5002', '3', '9002', 'stranger77'), { ...quoting('5006', '1', '9002'), entities: {} }];
  await f.collect();
  assert.deepEqual(f.post('5002').quote.author, { name: 'stranger77', handle: 'stranger77' });
  assert.equal(f.post('5006').quotesUrl, 'https://x.com/i/status/9002');
  assert.deepEqual(f.post('5006').quote.author, { name: 'stranger77', handle: 'stranger77' });
  assert.equal(f.spent(), 1.5, 'the two posts and the quote, and no person, since X returned none');

  const alone = await fixture(t);
  alone.state.users = f.state.users;
  alone.state.timeline = [{ ...quoting('5007', '1', '9002'), entities: {} }];
  await alone.collect();
  assert.equal(alone.post('5007').quoteUnavailable, 'withheld');
  alone.state.calls.length = 0;
  alone.advance(3_600_000);
  await alone.collect();
  assert.ok(!alone.state.calls.some(call => call.startsWith('/2/tweets')), 'and it is not asked for again');
});

test('the lookups check what X returns and say why a post is missing', async () => {
  const api = async () => ({
    data: [{ id: '11', author_id: '5', text: 'Quoting another https://t.co/n', referenced_tweets: [{ type: 'quoted', id: '12' }], possibly_sensitive: true,
      entities: { urls: [{ start: 16, end: 30, url: 'https://t.co/n', expanded_url: 'https://x.com/other/status/12', display_url: 'x.com/other/status/12' }] } }],
    includes: { media: [{ media_key: 'a', type: 'photo', url: 'https://pbs.twimg.com/media/a.jpg' }, { media_key: 'a', type: 'photo', url: 'https://pbs.twimg.com/media/a.jpg' }] },
    errors: [{ value: '13', resource_type: 'tweet', type: 'https://api.twitter.com/2/problems/resource-not-found' }, { value: '99', resource_type: 'tweet', type: 'https://api.twitter.com/2/problems/resource-not-found' }, { title: 'Something else' }],
  });
  const lookup = await fetchXQuotedPosts(['11', '13'], 'token', api);
  assert.equal(lookup.posts.get('11').quote.text, 'Quoting another x.com/other/status/12', 'a quote of a quote keeps its link');
  assert.equal(lookup.posts.get('11').quote.sensitive, true);
  assert.deepEqual([...lookup.missing], [['13', 'deleted']], 'only what was asked for counts as missing');
  assert.equal(lookup.billedPosts, 1);
  assert.equal(lookup.billedMedia, 1, 'one picture is charged once');
  await assert.rejects(fetchXQuotedPosts(['11'], 'token', async () => ({ data: [{ id: '14', author_id: '5', text: 'Not asked for' }] })), /invalid post identity/);
  await assert.rejects(fetchXQuotedPosts([], 'token', api), /Invalid X lookup/);
  await assert.rejects(fetchXQuotedPosts(['1', '1'], 'token', api), /Invalid X lookup/);
  const people = await fetchXUsers(['5', '6', '7'], 'token', async () => ({ data: [{ id: '5', username: 'ok_name', name: '' }, { id: '6', username: 'not a handle' }],
    errors: [{ value: '7', resource_type: 'user', type: 'https://api.twitter.com/2/problems/resource-not-found' }] }));
  assert.deepEqual([...people.people], [['5', { name: 'ok_name', handle: 'ok_name' }]]);
  assert.deepEqual([...people.missing], ['7']);
  assert.equal(people.billedUsers, 2);
});
