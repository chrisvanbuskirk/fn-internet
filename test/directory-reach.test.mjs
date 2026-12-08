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
import { ApiRequestError, fetchApiJson, ProviderBusyError, ProviderRefusedError, ProviderUnavailableError } from '../dist/connectors/api-http.js';
import { DirectorySearch, DirectorySearchError } from '../dist/core/directory-search.js';
import { InternetService } from '../dist/core/service.js';

const show = id => ({ kind: 'podcast', collectionId: id, collectionName: `Show ${id}`, feedUrl: `https://podcasts.testsite.org/${id}.xml` });
const chartRow = id => ({ id: { attributes: { 'im:id': String(id) } } });
const badRequest = () => new ProviderRefusedError('Provider returned HTTP 400.', 400);
const brief = () => new ProviderUnavailableError('Provider returned HTTP 503.');
const always = () => true;
const countryOf = url => (url.searchParams.get('country') ?? url.pathname.split('/')[1])?.toUpperCase();
const DAY_MS = 24 * 60 * 60_000;

/** Answers like Apple: 400 for the countries in `missing`, and otherwise rows. */
function directory({ missing = ['KP'], fail = () => {} } = {}) {
  const calls = [];
  const clock = { now: 1_000_000 };
  const fetcher = async value => {
    const url = new URL(value);
    calls.push(url);
    fail(url, calls.length);
    if (missing.includes(countryOf(url))) throw badRequest();
    if (url.pathname === '/search') return { results: [show(1)] };
    if (url.pathname === '/lookup') return { results: [show(1), show(2)] };
    return { feed: { entry: [1, 2].map(chartRow) } };
  };
  return { search: new DirectorySearch({ fetcher, now: () => clock.now, retryMs: 0 }), calls, clock };
}

const isFixedCheck = url => url.pathname === '/search' && url.searchParams.get('term') === 'podcast' && url.searchParams.get('limit') === '1';
const words = (search, input = {}) => search.search({ query: 'words', kind: 'podcast', ...input }, always);
const top = (search, input = {}) => search.top({ kind: 'podcast', ...input }, always);

test('a suggested country Apple does not cover falls back to the US once a fixed request confirms it, and says so', async () => {
  const { search, calls } = directory();
  const found = await words(search, { suggestedCountry: 'KP' });
  assert.deepEqual(calls.map(countryOf), ['KP', 'KP', 'US']);
  assert.ok(isFixedCheck(calls[1]), 'the check holds none of the person\'s words');
  assert.equal(found.fallbackCountry, 'US');
  assert.equal(found.feeds.length, 1);
  const again = await words(search, { query: 'other words', suggestedCountry: 'KP' });
  assert.equal(again.fallbackCountry, 'US', 'a later answer says so too');
  assert.deepEqual(calls.map(countryOf), ['KP', 'KP', 'US', 'US'], 'it does not spend requests finding out again');
});

test('one odd 400 for a covered country moves nothing, and says nothing about a catalog', async () => {
  const odd = (url, count) => { if (count === 1) throw badRequest(); };
  const { search, calls } = directory({ fail: odd });
  await assert.rejects(words(search, { suggestedCountry: 'GB' }), error => {
    assert.ok(error instanceof DirectorySearchError);
    assert.equal(error.status, 502);
    assert.match(error.message, /didn't answer/);
    assert.doesNotMatch(error.message, /catalog|refusing/);
    return true;
  });
  assert.deepEqual(calls.map(countryOf), ['GB', 'GB'], 'it checked, and did not use the US');
  const next = await words(search, { query: 'other words', suggestedCountry: 'GB' });
  assert.equal('fallbackCountry' in next, false);
  assert.equal(countryOf(calls.at(-1)), 'GB', 'the next search stays where it was');
  assert.equal('fallbackCountry' in await top(search, { suggestedCountry: 'GB' }), false);
});

test('one category answering 400 does not move search or the other charts', async () => {
  const { search, calls } = directory({ fail: url => { if (url.pathname.includes('genre=1487')) throw badRequest(); } });
  await assert.rejects(top(search, { genre: 'History', suggestedCountry: 'GB' }), /aren't available/);
  assert.equal(calls.filter(call => countryOf(call) === 'US').length, 0);
  assert.equal('fallbackCountry' in await top(search, { genre: 'Science', suggestedCountry: 'GB' }), false);
  assert.equal('fallbackCountry' in await words(search, { suggestedCountry: 'GB' }), false);
});

test('without a clear answer from the check, nothing moves and nothing is remembered', async () => {
  // The search gets a 400, and the check after it doesn't get an answer either time it's asked.
  const unanswered = directory({ fail: url => {
    if (isFixedCheck(url)) throw brief();
    if (countryOf(url) === 'XA') throw badRequest();
  } });
  await assert.rejects(words(unanswered.search, { suggestedCountry: 'XA' }), /didn't answer/);
  assert.equal(unanswered.calls.filter(isFixedCheck).length, 2, 'once, and once more');
  await assert.rejects(words(unanswered.search, { query: 'other', suggestedCountry: 'XA' }), /didn't answer/);
  assert.equal(countryOf(unanswered.calls.at(-1)), 'XA', 'it was not treated as uncovered');
  assert.equal(unanswered.calls.filter(call => countryOf(call) === 'US').length, 0);
  // At the limit, it can't check, so it can't say.
  const full = directory();
  for (let index = 0; index < 11; index += 1) await words(full.search, { query: `word ${index}`, country: 'GB' });
  await assert.rejects(words(full.search, { suggestedCountry: 'KP' }), /didn't answer/);
  assert.equal(full.calls.length, 12);
});

test('what was shown about a country lasts a day, and is then asked again', async () => {
  const { search, calls, clock } = directory();
  await words(search, { suggestedCountry: 'KP' });
  clock.now += DAY_MS - 1;
  await words(search, { query: 'still known', suggestedCountry: 'KP' });
  assert.equal(countryOf(calls.at(-1)), 'US');
  assert.equal(calls.length, 4);
  clock.now += 61_000;
  await words(search, { query: 'asked again', suggestedCountry: 'KP' });
  assert.deepEqual(calls.slice(4).map(countryOf), ['KP', 'KP', 'US']);
});

test('a covered country says nothing about a fallback', async () => {
  const { search, calls } = directory();
  const found = await words(search, { suggestedCountry: 'GB' });
  assert.deepEqual(calls.map(countryOf), ['GB']);
  assert.equal('fallbackCountry' in found, false);
});

test('a country someone chose is never swapped for another', async () => {
  const { search, calls } = directory();
  await assert.rejects(words(search, { country: 'KP' }), error => error instanceof DirectorySearchError && error.status === 400 && /Apple has no catalog for that country/.test(error.message));
  await assert.rejects(top(search, { country: 'KP' }), /Apple has no catalog for that country/);
  assert.deepEqual(calls.map(countryOf), ['KP', 'KP', 'KP'], 'the second one already knows, and needs no check');
  const chosen = await words(search, { country: 'GB', suggestedCountry: 'KP' });
  assert.equal('fallbackCountry' in chosen, false, 'a chosen country wins over a suggested one');
  assert.equal(countryOf(calls.at(-1)), 'GB');
  // An odd 400 for a covered country someone chose isn't reported as no catalog either.
  const odd = directory({ fail: (_url, count) => { if (count === 1) throw badRequest(); } });
  await assert.rejects(words(odd.search, { country: 'GB' }), /didn't answer/);
});

test('a 400 from the fallback itself is reported as a failure, and asks no further', async () => {
  const { search, calls } = directory({ missing: ['KP', 'US'] });
  await assert.rejects(words(search, { suggestedCountry: 'KP' }), error => error instanceof DirectorySearchError && /didn't answer/.test(error.message));
  assert.deepEqual(calls.map(countryOf), ['KP', 'KP', 'US']);
});

test('a chart falls back the same way, and its lookup asks for the same country', async () => {
  const { search, calls } = directory();
  const chart = await top(search, { genre: 'History', suggestedCountry: 'KP' });
  assert.equal(chart.fallbackCountry, 'US');
  assert.deepEqual(chart.feeds.map(row => row.id), ['1', '2']);
  assert.deepEqual(calls.map(call => call.pathname), ['/kp/rss/toppodcasts/limit=25/genre=1487/json', '/search', '/us/rss/toppodcasts/limit=25/genre=1487/json', '/lookup']);
  assert.ok(isFixedCheck(calls[1]));
  assert.equal(countryOf(calls[3]), 'US');
  assert.equal((await top(search, { genre: 'History', suggestedCountry: 'KP' })).fallbackCountry, 'US', 'kept, and it still says where it came from');
  assert.equal(calls.length, 4);
});

test('a fallback that does not fit the limit says so, and sends nothing more', async () => {
  const { search, calls } = directory();
  for (let index = 0; index < 9; index += 1) await words(search, { query: `word ${index}`, country: 'GB' });
  assert.equal((await words(search, { suggestedCountry: 'KP' })).fallbackCountry, 'US');
  assert.equal(calls.length, 12, 'three left, and it needed all of them');
  const full = directory();
  for (let index = 0; index < 10; index += 1) await words(full.search, { query: `word ${index}`, country: 'GB' });
  await assert.rejects(words(full.search, { suggestedCountry: 'KP' }), /Too many searches/);
  assert.equal(full.calls.length, 12, 'two left, so it found out, and could not ask again');
});

test('a bad suggested country is a bad request', async () => {
  const { search, calls } = directory();
  await assert.rejects(words(search, { suggestedCountry: 'Korea' }), z.ZodError);
  await assert.rejects(top(search, { suggestedCountry: '1' }), z.ZodError);
  assert.equal(calls.length, 0);
});

test('a brief failure is asked once more, and a second one is reported', async () => {
  const once = directory({ fail: (_url, count) => { if (count === 1) throw brief(); } });
  assert.equal((await words(once.search, { country: 'GB' })).feeds.length, 1);
  assert.equal(once.calls.length, 2);
  const twice = directory({ fail: () => { throw brief(); } });
  await assert.rejects(words(twice.search, { country: 'GB' }), /didn't answer/);
  assert.equal(twice.calls.length, 2, 'once more, and no further');
});

test('a chart survives a brief failure at either step, and is then kept', async () => {
  for (const failing of [1, 2]) {
    const { search, calls } = directory({ fail: (_url, count) => { if (count === failing) throw brief(); } });
    assert.equal((await top(search, { country: 'GB' })).feeds.length, 2);
    assert.equal(calls.length, 3);
    assert.equal(search.kept, 1);
  }
});

test('only a brief failure is retried, because nothing else would be different a second time', async () => {
  for (const failure of [
    new ProviderRefusedError('Provider returned HTTP 403.', 403), new ProviderRefusedError('Provider returned HTTP 404.', 404), new ProviderBusyError('Provider returned HTTP 429.', 429),
    new ApiRequestError('Provider response exceeds the 2 MB limit.'), new ApiRequestError('Provider endpoint is not allowed.'), new ApiRequestError('Provider host resolves to a non-public address.'), new ApiRequestError('Provider returned invalid JSON.'),
    new Error('Provider request timed out.'),
  ]) {
    const { search, calls } = directory({ fail: () => { throw failure; } });
    await assert.rejects(words(search, { country: 'GB' }), DirectorySearchError);
    assert.equal(calls.length, 1, failure.message);
  }
});

test('a request that ran out of time is not retried, or left waiting', async t => {
  const calls = [];
  const search = new DirectorySearch({ retryMs: 60_000, fetcher: async url => { calls.push(url); throw brief(); } });
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort());
  const started = performance.now();
  await assert.rejects(search.search({ query: 'words', kind: 'podcast', country: 'GB' }, always), /didn't answer/);
  assert.equal(calls.length, 1);
  assert.ok(performance.now() - started < 5_000);
});

test('a retry counts toward the limit, and is not made past it', async () => {
  const { search, calls } = directory({ fail: (_url, count) => { if (count === 12) throw brief(); } });
  for (let index = 0; index < 11; index += 1) await words(search, { query: `word ${index}`, country: 'GB' });
  await assert.rejects(words(search, { query: 'twelfth', country: 'GB' }), /didn't answer/);
  assert.equal(calls.length, 12, 'the limit is full, so it does not ask again');
});

test('the real transport tells a 400 and a brief failure apart', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  const statuses = [];
  t.mock.method(https, 'request', (url, options, callback) => {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = error => { if (error) req.emit('error', error); return req; };
    req.end = () => queueMicrotask(() => {
      const planned = statuses.shift();
      if (planned === 'drop') { req.emit('error', new Error('socket hang up at https://itunes.apple.com/search?term=private')); return; }
      const res = new PassThrough();
      // Apple's 400 arrives compressed, whatever was asked for, and has to count as a 400 and not an encoding problem.
      res.statusCode = planned ?? (url.searchParams.get('country') === 'KP' || url.pathname.startsWith('/kp/') ? 400 : 200);
      res.headers = res.statusCode === 400 ? { 'content-encoding': 'gzip' } : {};
      callback(res);
      res.end(res.statusCode === 200 ? JSON.stringify({ results: [show(1)] }) : '');
    });
    return req;
  });
  const signal = AbortSignal.timeout(5_000);
  await assert.rejects(fetchApiJson('https://itunes.apple.com/search?term=x&country=KP', { signal }), error => error instanceof ProviderRefusedError && error.status === 400);
  statuses.push(503);
  await assert.rejects(fetchApiJson('https://itunes.apple.com/search?term=x', { signal }), ProviderUnavailableError);
  statuses.push('drop');
  await assert.rejects(fetchApiJson('https://itunes.apple.com/search?term=x', { signal }), error => error instanceof ProviderUnavailableError && !error.message.includes('private'));
  const search = new DirectorySearch({ retryMs: 0 });
  const found = await search.search({ query: 'words', kind: 'podcast', suggestedCountry: 'KP' }, always);
  assert.equal(found.fallbackCountry, 'US');
  statuses.push(503);
  assert.equal((await search.search({ query: 'retried', kind: 'podcast', suggestedCountry: 'GB' }, always)).feeds.length, 1);
});

test('the service passes on where results came from', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'li-reach-')));
  const service = new InternetService(dir, [{ id: 'podcast', name: 'podcast', description: 'Synthetic', configSchema: z.object({ url: z.url() }).strict(), sync: async () => ({ items: [] }) }], {
    apiFetcher: async value => {
      const url = new URL(value);
      if (countryOf(url) === 'KP') throw badRequest();
      return url.pathname === '/search' || url.pathname === '/lookup' ? { results: [show(1)] } : { feed: { entry: [chartRow(1)] } };
    },
  });
  t.after(() => {
    service.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  assert.equal((await service.directorySearch({ query: 'words', kind: 'podcast', suggestedCountry: 'KP' })).fallbackCountry, 'US');
  assert.equal((await service.directoryTop({ kind: 'podcast', suggestedCountry: 'KP' })).fallbackCountry, 'US');
  assert.equal('fallbackCountry' in await service.directorySearch({ query: 'words', kind: 'podcast', suggestedCountry: 'GB' }), false);
});
