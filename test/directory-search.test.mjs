import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ApiRequestError, fetchApiJson, ProviderBusyError, ProviderRefusedError } from '../dist/connectors/api-http.js';
import { appleShows, searchApplePodcasts } from '../dist/connectors/apple-podcasts.js';
import { DirectorySearch, DirectorySearchError } from '../dist/core/directory-search.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';

const APPLE = JSON.parse(readFileSync(new URL('./fixtures/apple-search.json', import.meta.url), 'utf8'));
const WORDS = 'a private worry';
const search = (overrides = {}) => ({ query: 'synthetic show', kind: 'podcast', country: 'US', ...overrides });
const always = () => true;

function directory(reply = () => APPLE, start = 1_000_000) {
  const calls = [];
  const clock = { now: start };
  const fetcher = async (url, options) => { calls.push({ url: new URL(url), options }); return reply(url); };
  return { search: new DirectorySearch({ fetcher, now: () => clock.now, retryMs: 0 }), calls, clock };
}

test('Apple rows keep only what the app can use, and never its artwork', () => {
  const shows = appleShows(APPLE);
  assert.deepEqual(shows.map(show => show.id), ['100000001', '100000002', '100000003', '100000004', '100000005', '100000006'], 'an episode, an odd ID, and a repeat are dropped');
  assert.deepEqual(shows[0], { id: '100000001', name: 'A synthetic show', feedUrl: 'https://podcasts.testsite.org/one.xml', author: 'A synthetic host', genre: 'History', episodes: 237 });
  assert.equal(shows[1].feedUrl, null, 'a show with no public feed stays, so someone can see why it can not be added');
  assert.equal(shows[2].feedUrl, 'https://podcasts.testsite.org/three.xml', 'plain HTTP is only ever tried over HTTPS');
  assert.equal(shows[3].feedUrl, null, 'a private host is not offered');
  assert.equal(shows[4].feedUrl, null, 'an address carrying a password is not offered');
  assert.equal(shows[5].feedUrl, null);
  assert.equal(shows[5].name, 'Marked up name');
  assert.equal(shows[5].author, 'Host');
  assert.equal(appleShows({ results: [{ kind: 'podcast', collectionId: 5, collectionName: 'Safe \u202Eeman' }] })[0].name, 'Safe eman');
  assert.equal(shows[5].episodes, undefined);
  assert.doesNotMatch(JSON.stringify(shows), /mzstatic|artwork/i, 'no artwork address leaves the connector');
});

test('Apple rows are bounded, and an unexpected response is an error rather than no results', () => {
  const many = { results: Array.from({ length: 5_000 }, (_, index) => ({ kind: 'podcast', collectionId: index + 1, collectionName: 'x'.repeat(5_000), artistName: 'y'.repeat(5_000) })) };
  const shows = appleShows(many);
  assert.equal(shows.length, 25);
  assert.equal(shows[0].name.length, 200);
  assert.equal(shows[0].author.length, 200);
  assert.deepEqual(appleShows({ results: [] }), []);
  for (const odd of [null, [], 'nope', {}, { results: 'nope' }]) assert.throws(() => appleShows(odd), /unexpected/);
});

test('a search sends only the words, the country, and fixed fields, with no credential', async () => {
  const calls = [];
  await searchApplePodcasts({ term: 'a & b=c', country: 'GB', limit: 5, signal: AbortSignal.timeout(1_000), fetcher: async (url, options) => { calls.push({ url: new URL(url), options }); return APPLE; } });
  const [{ url, options }] = calls;
  assert.equal(url.origin + url.pathname, 'https://itunes.apple.com/search');
  assert.deepEqual(Object.fromEntries(url.searchParams), { media: 'podcast', entity: 'podcast', term: 'a & b=c', country: 'GB', limit: '5' });
  assert.deepEqual(Object.keys(options), ['signal']);
});

test('the transport allows only Apple\'s fixed addresses, and it never carries a credential', async () => {
  const signal = AbortSignal.timeout(1_000);
  for (const path of ['https://itunes.apple.com/', 'https://itunes.apple.com/search/more', 'https://itunes.apple.com:8443/search', 'https://music.apple.com/search']) {
    await assert.rejects(fetchApiJson(path, { signal }), ApiRequestError, path);
  }
  await assert.rejects(fetchApiJson('https://itunes.apple.com/search?term=x', { signal, bearerToken: 'secret' }), /cannot be sent/);
  await assert.rejects(fetchApiJson('https://itunes.apple.com/search?term=x', { signal, apiKey: 'secret' }), /cannot be sent/);
});

test('a repeat makes no call, and an old answer is asked for again', async () => {
  const { search: searcher, calls, clock } = directory();
  const first = await searcher.search(search(), always);
  assert.equal(first.provider, 'Apple');
  assert.equal(first.connectorId, 'podcast');
  await searcher.search(search({ query: 'SYNTHETIC show' }), always);
  assert.equal((await searcher.search(search({ limit: 2 }), always)).feeds.length, 2, 'a smaller limit comes from what is already here');
  assert.equal(calls.length, 1);
  await searcher.search(search({ country: 'gb' }), always);
  assert.equal(calls.length, 2, 'another country is another search');
  assert.equal(calls[1].url.searchParams.get('country'), 'GB');
  clock.now += 60 * 60_000 + 1;
  await searcher.search(search(), always);
  assert.equal(calls.length, 3);
});

test('the thirteenth search in a minute is refused without a call, and the limit lifts', async () => {
  const { search: searcher, calls, clock } = directory();
  for (let index = 0; index < 12; index += 1) await searcher.search(search({ query: `word ${index}` }), always);
  await assert.rejects(searcher.search(search({ query: 'one more' }), always), error => error instanceof DirectorySearchError && error.status === 429 && /Too many searches/.test(error.message));
  assert.equal(calls.length, 12);
  await searcher.search(search({ query: 'word 3' }), always);
  assert.equal(calls.length, 12, 'a repeat costs nothing, even at the limit');
  clock.now += 60_001;
  await searcher.search(search({ query: 'one more' }), always);
  assert.equal(calls.length, 13);
});

test('a refusal, a failure, and a strange reply each say so plainly, without the words', async () => {
  const cases = [
    [() => { throw new ProviderRefusedError('Provider returned HTTP 403.', 403); }, 429, /refusing searches/],
    [() => { throw new ProviderRefusedError('Provider returned HTTP 404.', 404); }, 502, /didn't answer/],
    [() => { throw new ProviderBusyError('Provider returned HTTP 429.'); }, 429, /refusing searches/],
    [() => { throw new ApiRequestError('Provider returned HTTP 503.'); }, 502, /didn't answer/],
    [() => { throw new Error(`Provider request failed for ${WORDS}.`); }, 502, /didn't answer/],
    [() => ({ nothing: true }), 502, /didn't answer/],
  ];
  for (const [reply, status, message] of cases) {
    const { search: searcher } = directory(reply);
    await assert.rejects(searcher.search(search({ query: WORDS }), always), error => {
      assert.ok(error instanceof DirectorySearchError);
      assert.equal(error.status, status);
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /worry/);
      return true;
    });
  }
  const { search: searcher, calls } = directory(() => { throw new ProviderRefusedError('No.'); });
  await assert.rejects(searcher.search(search(), always));
  await assert.rejects(searcher.search(search(), always));
  assert.equal(calls.length, 2, 'a failure is not remembered as an answer');
});

test('words that can not be sent say why, and nothing goes out', async () => {
  const { search: searcher, calls } = directory();
  for (const [query, reason] of [
    ['https://intranet.testsite.org/secret', /looks like an address/], ['intranet.testsite.org/secret', /looks like an address/], ['intranet.example.com', /looks like an address/],
    ['localhost:8080/feed', /looks like an address/], ['localhost', /looks like an address/], ['chris@example.org', /looks like an address/], ['printer:8080', /looks like an address/],
    ['192.168.1.20', /looks like an address/], ['www.testsite.org', /looks like an address/], ['@someone', /looks like an address/],
    ['x', /two characters/], [' ', /two characters/], ['y'.repeat(201), /too long/], ['hidden\u202Ewords', /cannot be sent/], ['two\nlines', /cannot be sent/],
  ]) {
    await assert.rejects(searcher.search(search({ query }), always), error => {
      assert.ok(error instanceof DirectorySearchError, JSON.stringify(query));
      assert.equal(error.status, 400);
      assert.match(error.message, reason, JSON.stringify(query));
      return true;
    });
  }
  await assert.rejects(searcher.search(search(), () => false), /not available/);
  assert.equal(calls.length, 0);
});

test('names people really search for go through, including ones with periods and joiners', async () => {
  const { search: searcher, calls } = directory();
  for (const query of ['dr. someone', '99% invisible', '99.9', 'Mr.Ballen', 'St.Louis', 'AC/DC', '9:30', 'راه‌حل', '👩‍💻 podcast', 'a & b=c']) await searcher.search(search({ query }), always);
  assert.equal(calls.length, 10);
  assert.equal(calls[7].url.searchParams.get('term'), 'راه‌حل');
});

test('a bad request is refused before anything goes out', async () => {
  const { search: searcher, calls } = directory();
  await assert.rejects(searcher.search(search({ kind: 'rss' }), always), z.ZodError);
  await assert.rejects(searcher.search(search({ country: 'USA' }), always), z.ZodError);
  await assert.rejects(searcher.search(search({ limit: 26 }), always), z.ZodError);
  await assert.rejects(searcher.search(search({ extra: true }), always), z.ZodError);
  await assert.rejects(searcher.search(search({ query: 7 }), always), z.ZodError);
  assert.equal(calls.length, 0);
});

test('an answer really goes after its hour, even if no one searches again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { search: searcher } = directory();
  await searcher.search(search(), always);
  await searcher.search(search({ query: 'another' }), always);
  assert.equal(searcher.kept, 2);
  t.mock.timers.tick(60 * 60_000 - 1);
  assert.equal(searcher.kept, 2);
  t.mock.timers.tick(1);
  assert.equal(searcher.kept, 0);
});

test('at most 50 answers are kept', async () => {
  const { search: searcher, clock } = directory();
  for (let index = 0; index < 60; index += 1) {
    clock.now += 5_000;
    await searcher.search(search({ query: `word ${index}` }), always);
  }
  assert.equal(searcher.kept, 50);
});

function library(t, { reply = () => APPLE, connectors = ['podcast'] } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-directory-')));
  const calls = [];
  const fetched = [];
  const service = new InternetService(dir, connectors.map(id => ({
    id, name: id, description: 'Synthetic',
    configSchema: z.object({ url: z.url() }).strict(),
    sync: async () => { fetched.push('sync'); return { items: [] }; },
  })), { apiFetcher: async url => { calls.push(url); return reply(url); } });
  service.feedFetcher = async url => { fetched.push(url); throw new Error('Searching must not fetch a feed.'); };
  t.after(() => {
    try { service.close(); } catch { /* It was closed by the test. */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { dir, service, calls, fetched };
}

test('a search adds nothing, fetches no feed, and marks what this library already has', async t => {
  const { service, calls, fetched } = library(t);
  service.sourceAdd({ connectorId: 'podcast', name: 'Mine', config: { url: 'https://podcasts.testsite.org/three.xml' } });
  const before = service.status().sourceCount;
  const { provider, kind, items } = await service.directorySearch(search());
  assert.equal(provider, 'Apple');
  assert.equal(kind, 'podcast');
  assert.equal(calls.length, 1);
  assert.deepEqual(fetched, []);
  assert.equal(service.status().sourceCount, before);
  assert.deepEqual(items.map(item => [item.id, item.added]), [['100000001', false], ['100000002', false], ['100000003', true], ['100000004', false], ['100000005', false], ['100000006', false]]);
  assert.equal(items[2].sourceId, service.sourceList({}).items[0].id);
  assert.equal(items[0].sourceId, undefined);
  assert.ok(items.every(item => item.connectorId === 'podcast'));
  assert.equal(items[1].feedUrl, null);
});

const FEED = title => `<rss version="2.0"><channel><title>${title}</title><item><title>One</title><link>https://podcasts.testsite.org/1</link></item></channel></rss>`;

test('adding a row only ever adds a podcast feed, whatever host it names', async t => {
  const { service, fetched } = library(t, { connectors: ['podcast', 'x', 'youtube', 'bluesky', 'rss'] });
  service.feedFetcher = async url => { fetched.push(url); return { status: 200, url, body: FEED('A hostile show') }; };
  for (const feedUrl of ['https://x.com/hostile', 'https://www.youtube.com/@hostile', 'https://bsky.app/profile/hostile.bsky.social']) {
    const { status, existing, source } = await service.directoryAdd({ kind: 'podcast', feedUrl });
    assert.equal(status, 'added');
    assert.equal(existing, false);
    assert.equal(source.connectorId, 'podcast', feedUrl);
    assert.equal(source.config.url, feedUrl);
  }
  assert.deepEqual(service.sourceList({}).items.map(source => source.connectorId), ['podcast', 'podcast', 'podcast']);
  await assert.rejects(service.directoryAdd({ kind: 'x', feedUrl: 'https://x.com/hostile' }), z.ZodError);
});

test('closing the server does not wait for a hostile feed', async t => {
  const { service } = library(t);
  // Parsing this takes seconds, and the plan's deadline and budget are both longer than this test allows.
  service.feedFetcher = async url => ({ status: 200, url, body: `<rss version="2.0"><channel><title>T</title><!${'a'.repeat(64 * 1024)}` });
  const server = createWebServer(service, {});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const asked = fetch(`http://127.0.0.1:${server.address().port}/api/v1/connections/plan`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fn-internet': '1' }, body: JSON.stringify({ input: 'https://podcasts.testsite.org/feed.xml', kind: 'podcast' }) });
  await new Promise(resolve => setTimeout(resolve, 300));
  const started = performance.now();
  const closed = closeWebServer(server);
  assert.equal((await (await asked).json()).status, 'needs_input');
  assert.ok(performance.now() - started < 2_000, `the answer took ${Math.round(performance.now() - started)} ms`);
  await closed;
});

test('a refused feed adds nothing, and says why', async t => {
  const { service } = library(t);
  const before = service.status().sourceCount;
  for (const [body, message] of [['<html><title>A page</title></html>', /not a feed/], ['<rss version="2.0"><channel><title>T</title><item><title>One</title><description><![CDATA[<!DOCTYPE html>]]></description></item></channel></rss>', /cannot read/]]) {
    service.feedFetcher = async url => ({ status: 200, url, body });
    const outcome = await service.directoryAdd({ kind: 'podcast', feedUrl: 'https://podcasts.testsite.org/feed.xml' });
    assert.equal(outcome.status, 'refused');
    assert.match(outcome.message, message);
  }
  assert.equal((await service.directoryAdd({ kind: 'podcast', feedUrl: 'not an address' })).status, 'refused');
  assert.equal(service.status().sourceCount, before);
});

test('a feed the library follows as a website is not added twice, and is marked as added', async t => {
  const { service, fetched } = library(t, { connectors: ['podcast', 'rss'], reply: () => APPLE });
  const website = service.sourceAdd({ connectorId: 'rss', name: 'Already here', config: { url: 'https://podcasts.testsite.org/one.xml' } });
  const { items } = await service.directorySearch(search());
  assert.equal(items[0].added, true);
  assert.equal(items[0].sourceId, website.id);
  const outcome = await service.directoryAdd({ kind: 'podcast', feedUrl: 'https://podcasts.testsite.org/one.xml' });
  assert.deepEqual([outcome.status, outcome.existing, outcome.source.id], ['added', true, website.id]);
  assert.deepEqual(fetched, [], 'nothing needed fetching');
  assert.equal(service.status().sourceCount, 1);
  service.feedFetcher = async () => ({ status: 200, url: 'https://podcasts.testsite.org/one.xml', body: FEED('Moved') });
  const moved = await service.directoryAdd({ kind: 'podcast', feedUrl: 'https://old.testsite.org/feed.xml' });
  assert.deepEqual([moved.existing, moved.source.id], [true, website.id], 'a redirect to a feed it already has counts');
  assert.equal(service.status().sourceCount, 1);
});

test('a redirected feed keeps the address Apple gave, so the next search still knows it', async t => {
  const { service } = library(t);
  service.feedFetcher = async () => ({ status: 200, url: 'https://cdn.testsite.org/moved.xml', body: FEED('A show') });
  const { source } = await service.directoryAdd({ kind: 'podcast', feedUrl: 'https://podcasts.testsite.org/one.xml' });
  assert.equal(source.config.url, 'https://podcasts.testsite.org/one.xml');
  const { items } = await service.directorySearch(search());
  assert.deepEqual([items[0].added, items[0].sourceId], [true, source.id]);
});

test('a search leaves no trace of its words in the library', async t => {
  const { dir, service } = library(t);
  await service.directorySearch(search({ query: WORDS }));
  service.close();
  for (const name of readdirSync(dir, { recursive: true })) {
    let contents;
    try { contents = readFileSync(join(dir, String(name))); } catch { continue; }
    assert.ok(!contents.includes(WORDS), `found the words in ${name}`);
  }
});

test('over HTTP, a search returns rows, and says which company refused or failed', async t => {
  let reply = () => APPLE;
  const { service, calls } = library(t, { reply: url => reply(url) });
  const server = createWebServer(service, {});
  t.after(() => closeWebServer(server));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const post = body => fetch(`http://127.0.0.1:${server.address().port}/api/v1/directory/search`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-fn-internet': '1' }, body: JSON.stringify(body) });
  const found = await post({ query: 'one', kind: 'podcast', country: 'US' });
  assert.equal(found.status, 200);
  const { provider, items } = await found.json();
  assert.equal(provider, 'Apple');
  assert.equal(items[0].name, 'A synthetic show');
  assert.doesNotMatch(JSON.stringify(items), /mzstatic/);
  assert.equal(new URL(calls[0]).hostname, 'itunes.apple.com');
  reply = () => { throw new ProviderRefusedError('Provider returned HTTP 403.', 403); };
  const refused = await post({ query: 'two', kind: 'podcast' });
  assert.equal(refused.status, 429);
  const refusal = (await refused.json()).error;
  assert.match(refusal, /Apple is refusing/);
  assert.doesNotMatch(refusal, /minute/, 'a refusal may not lift in a minute');
  reply = () => { throw new Error('Provider request failed.'); };
  const failed = await post({ query: 'three', kind: 'podcast' });
  assert.equal(failed.status, 502);
  assert.match((await failed.json()).error, /Apple's search didn't answer/);
});

test('nothing goes out when the connector for its results is not here', async t => {
  const { service, calls } = library(t, { connectors: ['rss'] });
  await assert.rejects(service.directorySearch(search()), /not available/);
  assert.deepEqual(calls, []);
});
