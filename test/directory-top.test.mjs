import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { z } from 'zod';
import { ApiRequestError, fetchApiJson, ProviderBusyError, ProviderRefusedError } from '../dist/connectors/api-http.js';
import { appleChartIds, topApplePodcasts } from '../dist/connectors/apple-podcasts.js';
import { PODCAST_GENRES } from '../dist/core/catalog.js';
import { DirectorySearch, DirectorySearchError } from '../dist/core/directory-search.js';
import { InternetService } from '../dist/core/service.js';
import { TOOLS } from '../dist/core/tools.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';

const chartRow = id => ({ 'im:name': { label: `Show ${id}` }, id: { label: `https://podcasts.apple.com/us/podcast/x/id${id}`, attributes: { 'im:id': String(id) } } });
const CHART = { feed: { entry: [300, 100, 200].map(chartRow) } };
const show = id => ({ kind: 'podcast', collectionId: id, collectionName: `Show ${id}`, artistName: 'A synthetic host', primaryGenreName: 'History', trackCount: 5, feedUrl: `https://podcasts.testsite.org/${id}.xml`, artworkUrl100: 'https://is1-ssl.mzstatic.com/x/100x100bb.jpg' });
const WHOLE = { resultCount: 3, results: [show(100), show(200), show(300)] };
const path = url => new URL(url).pathname;
const reply = url => path(url) === '/lookup' ? WHOLE : CHART;
const always = () => true;
const DAY_MS = 24 * 60 * 60_000;

function directory(answer = reply) {
  const calls = [];
  const clock = { now: 1_000_000 };
  const fetcher = async url => { calls.push(new URL(url)); return answer(url); };
  return { search: new DirectorySearch({ fetcher, now: () => clock.now, retryMs: 0 }), calls, clock };
}

const top = (search, input = {}) => search.top({ kind: 'podcast', country: 'US', ...input }, always);
const words = (search, query = 'words') => search.search({ query, kind: 'podcast', country: 'US' }, always);

test('a chart keeps its order, gets its feeds from a lookup, and carries no artwork', async () => {
  const urls = [];
  const { feeds, complete } = await topApplePodcasts({ country: 'GB', genreId: '1487', signal: AbortSignal.timeout(1_000), fetcher: async url => { urls.push(url); return reply(url); } });
  assert.deepEqual(urls, ['https://itunes.apple.com/gb/rss/toppodcasts/limit=25/genre=1487/json', 'https://itunes.apple.com/lookup?id=300,100,200&entity=podcast&country=GB']);
  assert.deepEqual(feeds.map(row => row.id), ['300', '100', '200']);
  assert.equal(complete, true);
  assert.equal(feeds[0].feedUrl, 'https://podcasts.testsite.org/300.xml');
  assert.doesNotMatch(JSON.stringify(feeds), /mzstatic|artwork/i);
});

test('the addresses a chart builds pass the real transport', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  const asked = [];
  t.mock.method(https, 'request', (url, options, callback) => {
    asked.push(url.href);
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = error => { if (error) req.emit('error', error); return req; };
    req.end = () => queueMicrotask(() => {
      const res = new PassThrough();
      res.statusCode = 200;
      res.headers = { 'content-type': 'text/javascript; charset=utf-8', 'content-disposition': 'attachment; filename=1.txt' };
      callback(res);
      res.end(JSON.stringify(reply(url.href)));
    });
    return req;
  });
  for (const [country, genreId] of [['US', undefined], ['GB', '1487']]) {
    const { feeds } = await topApplePodcasts({ country, ...(genreId ? { genreId } : {}), signal: AbortSignal.timeout(5_000) });
    assert.equal(feeds.length, 3, 'a mismatch here would look like Apple\'s feed had gone away');
  }
  assert.deepEqual(asked, [
    'https://itunes.apple.com/us/rss/toppodcasts/limit=25/json', 'https://itunes.apple.com/lookup?id=300,100,200&entity=podcast&country=US',
    'https://itunes.apple.com/gb/rss/toppodcasts/limit=25/genre=1487/json', 'https://itunes.apple.com/lookup?id=300,100,200&entity=podcast&country=GB',
  ]);
});

test('the transport allows only chart addresses of the expected shape', async () => {
  const signal = AbortSignal.timeout(1_000);
  for (const address of ['/us/rss/toppodcasts/limit=25/genre=1487/xml', '/us/rss/topsongs/limit=25/json', '/usa/rss/toppodcasts/limit=25/json', '/us/rss/toppodcasts/limit=25/genre=../json', '/us/rss/toppodcasts/json']) {
    await assert.rejects(fetchApiJson(`https://itunes.apple.com${address}`, { signal }), /not allowed/, address);
  }
  await assert.rejects(fetchApiJson('https://itunes.apple.com/lookup?id=1', { signal, bearerToken: 'secret' }), ApiRequestError);
});

test('chart rows are untrusted, a chart of one is not a list, and a chart with nothing usable is a failure', () => {
  assert.deepEqual(appleChartIds({ feed: { entry: chartRow(7) } }), ['7']);
  assert.deepEqual(appleChartIds({ feed: { entry: [{ id: { attributes: { 'im:id': '../evil' } } }, { id: { attributes: { 'im:id': 7 } } }, {}, null, chartRow(8), chartRow(8)] } }), ['8']);
  assert.equal(appleChartIds({ feed: { entry: Array.from({ length: 5_000 }, (_, index) => chartRow(index + 1)) } }).length, 25);
  for (const odd of [null, [], 'nope', {}, { feed: {} }, { feed: { entry: [] } }, { feed: { entry: [{ id: 'no attributes' }] } }, { feed: 'nope' }]) assert.throws(() => appleChartIds(odd), /unexpected/, JSON.stringify(odd));
});

test('a changed shape is a plain failure, is not kept, and search still works', async () => {
  for (const answer of [
    () => ({ nothing: true }), () => ({ feed: {} }), () => ({ feed: { entry: [] } }),
    url => path(url) === '/lookup' ? 'nonsense' : CHART,
    url => path(url) === '/lookup' ? { results: [] } : CHART,
    url => path(url) === '/lookup' ? { results: [show(100)] } : CHART,
  ]) {
    const { search, calls } = directory(url => path(url) === '/search' ? { results: [show(100)] } : answer(url));
    await assert.rejects(top(search), error => error instanceof DirectorySearchError && error.status === 502 && /aren't available/.test(error.message));
    const asked = calls.length;
    await assert.rejects(top(search), /aren't available/);
    assert.ok(calls.length > asked, 'it asks again, because a failure is not an answer');
    assert.equal((await words(search)).feeds.length, 1);
  }
});

test('a chart missing a few of its shows is shown, and not kept', async () => {
  const { search, calls } = directory(url => path(url) === '/lookup' ? { results: [show(100), show(300)] } : CHART);
  assert.deepEqual((await top(search)).feeds.map(row => row.id), ['300', '100']);
  assert.equal(search.kept, 0);
  await top(search);
  assert.equal(calls.length, 4);
});

test('a complete chart is kept for a day, by country and category, and then really goes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { search, calls, clock } = directory();
  await top(search);
  assert.equal(calls.length, 2);
  clock.now += DAY_MS - 1;
  await top(search);
  assert.equal(calls.length, 2, 'still kept at the end of the day');
  t.mock.timers.tick(DAY_MS - 1);
  assert.equal(search.kept, 1);
  t.mock.timers.tick(1);
  assert.equal(search.kept, 0, 'gone once the day is up, whether or not anyone asks');
  clock.now += 1;
  await top(search);
  assert.equal(calls.length, 4);
  clock.now += 60_001;
  await top(search, { genre: 'History' });
  await top(search, { genre: 'History', country: 'GB' });
  assert.equal(calls.length, 8);
  assert.equal(calls[4].pathname, '/us/rss/toppodcasts/limit=25/genre=1487/json');
  assert.equal(calls[6].pathname, '/gb/rss/toppodcasts/limit=25/genre=1487/json');
});

test('browsing can not use up searching, and searching can not use up browsing', async () => {
  const genres = Object.keys(PODCAST_GENRES);
  const browsing = directory(url => path(url) === '/search' ? { results: [show(100)] } : reply(url));
  for (const genre of genres.slice(0, 4)) await top(browsing.search, { genre });
  assert.equal(browsing.calls.length, 8);
  await assert.rejects(top(browsing.search, { genre: genres[4] }), error => error instanceof DirectorySearchError && error.status === 429 && /top shows/.test(error.message));
  assert.equal(browsing.calls.length, 8, 'a chart that would go over its limit sends nothing');
  for (let index = 0; index < 12; index += 1) await words(browsing.search, `word ${index}`);
  assert.equal(browsing.calls.length, 20, 'every search still went out');
  const searching = directory(url => path(url) === '/search' ? { results: [show(100)] } : reply(url));
  for (let index = 0; index < 12; index += 1) await words(searching.search, `word ${index}`);
  await assert.rejects(words(searching.search, 'one more'), /Too many searches/);
  assert.equal((await top(searching.search)).feeds.length, 3);
});

test('only requests really made count toward the limit', async () => {
  const { search, calls } = directory(() => { throw new ProviderRefusedError('Provider returned HTTP 404.', 404); });
  // Each stops at its first request, so seven fit where only three whole charts would.
  for (const genre of Object.keys(PODCAST_GENRES).slice(0, 7)) await assert.rejects(top(search, { genre }), /aren't available/);
  assert.equal(calls.length, 7);
});

test('a refusal from Apple does not promise that search works, and other failures do', async () => {
  for (const failure of [new ProviderBusyError('Provider returned HTTP 429.', 429), new ProviderRefusedError('Provider returned HTTP 403.', 403)]) {
    const { search } = directory(() => { throw failure; });
    await assert.rejects(top(search), error => {
      assert.equal(error.status, 429);
      assert.match(error.message, /Apple is refusing requests right now/);
      assert.doesNotMatch(error.message, /Search still works|minute/);
      return true;
    });
  }
  for (const failure of [new ProviderRefusedError('Provider returned HTTP 404.', 404), new ApiRequestError('Provider returned HTTP 503.'), new Error('Provider request failed.')]) {
    const { search } = directory(() => { throw failure; });
    await assert.rejects(top(search), error => error.status === 502 && /Search still works/.test(error.message));
  }
});

test('a category that does not exist says which do, and a bad request sends nothing', async () => {
  const { search, calls } = directory();
  for (const genre of ['Not a genre', 'constructor', '__proto__', '1487']) {
    await assert.rejects(top(search, { genre }), error => error instanceof DirectorySearchError && error.status === 400 && /Choose one of: Arts, Business/.test(error.message), genre);
  }
  await assert.rejects(top(search, { kind: 'rss' }), z.ZodError);
  await assert.rejects(top(search, { country: 'USA' }), z.ZodError);
  await assert.rejects(top(search, { extra: true }), z.ZodError);
  await assert.rejects(search.top({ kind: 'podcast' }, () => false), /not available/);
  assert.equal(calls.length, 0);
});

test('charts are not offered over MCP or to the agent', () => {
  const chart = TOOLS.find(tool => tool.name === 'directory_top');
  assert.equal(chart.mcp, false);
  assert.equal(chart.agent.offered, false);
});

function library(t, connectors = ['podcast'], answer = reply) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-top-')));
  const calls = [];
  const fetched = [];
  const service = new InternetService(dir, connectors.map(id => ({
    id, name: id, description: 'Synthetic', configSchema: z.object({ url: z.url() }).strict(),
    sync: async () => { fetched.push('sync'); return { items: [] }; },
  })), { apiFetcher: async url => { calls.push(url); return answer(url); } });
  service.feedFetcher = async url => { fetched.push(url); throw new Error('A chart must not fetch a feed.'); };
  t.after(() => {
    try { service.close(); } catch { /* It was closed by the test. */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { service, calls, fetched };
}

test('listing the directory shows categories and asks no one', async t => {
  const { service, calls } = library(t);
  assert.deepEqual(service.catalog().online, [{ kind: 'podcast', provider: 'Apple', noun: 'podcasts', section: 'podcasts', categories: Object.keys(PODCAST_GENRES), charts: true }]);
  assert.equal(Object.keys(PODCAST_GENRES).length, 19);
  assert.deepEqual(calls, []);
  const { service: other } = library(t, ['rss']);
  assert.deepEqual(other.catalog().online, [], 'not without a podcast connector');
});

test('a chart adds nothing, fetches no feed, and marks what this library has', async t => {
  const { service, calls, fetched } = library(t);
  const mine = service.sourceAdd({ connectorId: 'podcast', name: 'Mine', config: { url: 'https://podcasts.testsite.org/100.xml' } });
  const before = service.status().sourceCount;
  const { provider, kind, noun, genre, items } = await service.directoryTop({ kind: 'podcast', genre: 'History', country: 'US' });
  assert.deepEqual([provider, kind, noun, genre], ['Apple', 'podcast', 'podcasts', 'History']);
  assert.deepEqual(items.map(item => [item.id, item.added, item.sourceId]), [['300', false, undefined], ['100', true, mine.id], ['200', false, undefined]]);
  assert.equal(calls.length, 2);
  assert.deepEqual(fetched, []);
  assert.equal(service.status().sourceCount, before);
});

test('over HTTP, a chart needs the mutation header, and failure is plain', async t => {
  let answer = reply;
  const { service } = library(t, ['podcast'], url => answer(url));
  const server = createWebServer(service, {});
  t.after(() => closeWebServer(server));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const route = `http://127.0.0.1:${server.address().port}/api/v1/directory/top`;
  const post = (body, headers = { 'x-fn-internet': '1' }) => fetch(route, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await fetch(route)).status, 405);
  assert.equal((await post({ kind: 'podcast' }, {})).status, 403);
  assert.equal((await post({ kind: 'podcast', genre: 'Not a genre' })).status, 400);
  const found = await post({ kind: 'podcast', genre: 'History', country: 'US' });
  assert.equal(found.status, 200);
  assert.equal((await found.json()).items[0].name, 'Show 300');
  answer = () => { throw new ProviderRefusedError('Provider returned HTTP 404.', 404); };
  const failed = await post({ kind: 'podcast', genre: 'Science', country: 'US' });
  assert.equal(failed.status, 502);
  assert.match((await failed.json()).error, /Search still works/);
});
