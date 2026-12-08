import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import dns from 'node:dns/promises';
import https from 'node:https';
import { fetchFeed, FeedTooLargeError, PAGE_HEAD_BYTES } from '../dist/connectors/http.js';
import { planConnection } from '../dist/core/connections.js';

// The planner's read of a page, through the real transport, with HTTPS and DNS stubbed. Nothing leaves this computer.
const context = () => ({ signal: AbortSignal.timeout(10_000) });
const html = { 'content-type': 'text/html; charset=utf-8' };

function stubHttps(t, respond) {
  const asked = [];
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  const request = t.mock.method(https, 'request', (url, options, callback) => {
    asked.push({ url: url.href, accept: options.headers.Accept });
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = error => { if (error) req.emit('error', error); return req; };
    req.end = () => queueMicrotask(() => {
      const { status = 200, headers = {}, chunks = [] } = respond(url);
      const res = new PassThrough();
      res.statusCode = status;
      res.headers = headers;
      // A real response reports itself as aborted when it's destroyed early.
      const destroy = res.destroy.bind(res);
      res.destroy = error => { res.emit('aborted'); return destroy(error); };
      callback(res);
      for (const chunk of chunks) if (!res.destroyed) res.write(chunk);
      if (!res.destroyed) res.end();
    });
    return req;
  });
  return { asked, request };
}

test('a page is asked for as HTML too, and a feed as a feed', async t => {
  const { asked } = stubHttps(t, () => ({ headers: { 'content-type': 'application/rss+xml' }, chunks: ['<rss/>'] }));
  await fetchFeed('https://news.testsite.org/feed', context());
  await fetchFeed('https://news.testsite.org/', { ...context(), page: true });
  assert.doesNotMatch(asked[0].accept, /text\/html/, 'a refresh asks only for feeds');
  assert.match(asked[1].accept, /text\/html/);
  assert.match(asked[1].accept, /application\/rss\+xml/);
});

test('a page is read to its head, even when the closing tag is split between chunks', async t => {
  const head = '<html><head><title>A page</title><link rel="alternate" type="application/rss+xml" href="/feed">';
  stubHttps(t, () => ({ headers: html, chunks: [head + '</he', 'ad><body>', 'x'.repeat(64 * 1024)] }));
  const page = await fetchFeed('https://news.testsite.org/', { ...context(), page: true });
  assert.equal(page.body, head);
  assert.equal(page.partial, true);
  // Upper case, in one chunk.
  t.mock.restoreAll();
  stubHttps(t, () => ({ headers: html, chunks: ['<HEAD><TITLE>T</TITLE></HEAD><BODY>more</BODY>'] }));
  assert.equal((await fetchFeed('https://news.testsite.org/', { ...context(), page: true })).body, '<HEAD><TITLE>T</TITLE>');
});

test('a page larger than any limit is read to its first megabyte, whatever length it states', async t => {
  const chunk = 'x'.repeat(256 * 1024);
  const total = 40 * 1024 * 1024;
  stubHttps(t, () => ({ headers: { ...html, 'content-length': String(total) }, chunks: Array.from({ length: 12 }, () => chunk) }));
  const page = await fetchFeed('https://news.testsite.org/', { ...context(), page: true, maxBytes: 2 * 1024 * 1024 });
  assert.equal(page.body.length, PAGE_HEAD_BYTES);
  assert.equal(page.partial, true);
  // Without page mode, the same response is refused for its stated length, as a refresh refuses it.
  await assert.rejects(fetchFeed('https://news.testsite.org/', { ...context(), maxBytes: 2 * 1024 * 1024 }), FeedTooLargeError);
  // A short page with no head is read whole, and isn't partial.
  t.mock.restoreAll();
  stubHttps(t, () => ({ headers: html, chunks: ['<p>No head at all</p>'] }));
  const short = await fetchFeed('https://news.testsite.org/', { ...context(), page: true });
  assert.deepEqual([short.body, short.partial], ['<p>No head at all</p>', undefined]);
});

test('in page mode a feed is still held to the limit, and too large is not reported as interrupted', async t => {
  const chunk = 'x'.repeat(512 * 1024);
  stubHttps(t, () => ({ headers: { 'content-type': 'application/rss+xml' }, chunks: Array.from({ length: 5 }, () => chunk) }));
  await assert.rejects(fetchFeed('https://news.testsite.org/feed', { ...context(), page: true }), error => error instanceof FeedTooLargeError && /2 MB/.test(error.message));
  t.mock.restoreAll();
  stubHttps(t, () => ({ headers: { 'content-type': 'application/rss+xml', 'content-length': String(3 * 1024 * 1024) }, chunks: [chunk] }));
  await assert.rejects(fetchFeed('https://news.testsite.org/feed', { ...context(), page: true }), FeedTooLargeError);
  // A feed served as HTML is cut at the first megabyte, and says so.
  t.mock.restoreAll();
  stubHttps(t, () => ({ headers: html, chunks: ['<rss version="2.0">', 'x'.repeat(PAGE_HEAD_BYTES)] }));
  assert.equal((await fetchFeed('https://news.testsite.org/feed', { ...context(), page: true })).partial, true);
});

test('page mode still checks every redirect, and keeps to page mode across one', async t => {
  for (const location of ['https://127.0.0.1/private', 'http://8.8.8.8/page']) {
    const { request } = stubHttps(t, () => ({ status: 302, headers: { location } }));
    await assert.rejects(fetchFeed('https://news.testsite.org/', { ...context(), page: true }), /public HTTPS/);
    assert.equal(request.mock.callCount(), 1, location);
    t.mock.restoreAll();
  }
  const { asked } = stubHttps(t, url => url.hostname === 'news.testsite.org'
    ? { status: 301, headers: { location: 'https://www.testsite.org/' } }
    : { headers: html, chunks: ['<head><title>Moved</title></head><body></body>'] });
  const page = await fetchFeed('https://news.testsite.org/', { ...context(), page: true, etag: '"abc"' });
  assert.deepEqual([page.url, page.body, page.partial], ['https://www.testsite.org/', '<head><title>Moved</title>', true]);
  assert.match(asked[1].accept, /text\/html/, 'the second origin is asked for a page too');
});

test('planning through the real transport finds a feed linked in the head of a page over the limit', async t => {
  const head = `<html><head><title>News</title><meta name="x" content="${'x'.repeat(400 * 1024)}"><link rel="alternate" type="application/rss+xml" href="/rss.xml"></head>`;
  const { asked } = stubHttps(t, url => url.pathname === '/rss.xml'
    ? { headers: { 'content-type': 'application/rss+xml' }, chunks: ['<rss version="2.0"><channel><title>The news</title></channel></rss>'] }
    : { headers: { ...html, 'content-length': String(head.length + 2.5 * 1024 * 1024) }, chunks: [head, ...Array.from({ length: 10 }, () => 'p'.repeat(256 * 1024))] });
  const plan = await planConnection({ input: 'http://news.testsite.org/' });
  assert.deepEqual([plan.status, plan.source.name, plan.source.config.url], ['ready', 'The news', 'https://news.testsite.org/rss.xml']);
  assert.deepEqual(asked.map(({ url }) => url), ['https://news.testsite.org/', 'https://news.testsite.org/rss.xml'], 'only https, and nothing guessed');
  assert.doesNotMatch(asked[1].accept, /text\/html/, 'the feed is asked for as a feed');
});
