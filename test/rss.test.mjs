import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import dns from 'node:dns/promises';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createRssConnector, rssConnector } from '../dist/connectors/rss.js';
import { articleUrl, FeedTooLargeError, feedDeadlineMs, fetchFeed, isPublicAddress, parseFeedUrl, PODCAST_FEED_BYTES, WEBSITE_FEED_BYTES } from '../dist/connectors/http.js';

const fixture = name => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const context = () => ({ signal: new AbortController().signal });
const source = (cursor = null) => ({
  id: 'test-source', connectorId: 'rss', name: 'Fixture',
  config: { url: 'https://news.testsite.org/feed.xml' }, enabled: true, weight: 1,
  createdAt: '2026-11-01T00:00:00Z', lastSyncedAt: null, lastError: null, cursor,
});

test('RSS normalizes content, skips unsafe/missing entries and duplicate IDs', async () => {
  const body = await fixture('rss.xml');
  const connector = createRssConnector(async url => ({ status: 200, body, url, etag: '"v1"', lastModified: 'Sun, 01 Nov 2026 08:00:00 GMT' }));
  const batch = await connector.sync(source(), context());
  assert.equal(batch.items.length, 2);
  assert.deepEqual(batch.items[0], {
    externalId: 'story-1', url: 'https://news.testsite.org/first', title: 'Real & useful',
    kind: 'article', summary: 'Hello reader & friends.', author: 'Example Writer',
    publishedAt: '2026-11-01T08:00:00.000Z',
  });
  assert.equal(batch.items[1].externalId, 'https://news.testsite.org/relative');
  assert.equal(batch.items[1].publishedAt, undefined);
  assert.deepEqual(batch.cursor, { imageMetadataVersion: 1, commentsMetadataVersion: 1, etag: '"v1"', lastModified: 'Sun, 01 Nov 2026 08:00:00 GMT' });
});

test('Atom preserves stable entry IDs and produces plain text', async () => {
  const body = await fixture('atom.xml');
  const connector = createRssConnector(async url => ({ status: 200, body, url }));
  const { items } = await connector.sync(source(), context());
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, 'tag:testsite.org,2026:one');
  assert.equal(items[0].title, 'A small web');
  assert.equal(items[0].summary, 'Thoughtful & original.');
  assert.equal(items[0].author, 'A Writer');
  assert.equal(items[0].publishedAt, '2026-11-01T10:00:00.000Z');
});

test('conditional refresh passes validators and 304 preserves the cursor', async () => {
  const cursor = { imageMetadataVersion: 1, commentsMetadataVersion: 1, etag: '"v1"', lastModified: 'Sun, 01 Nov 2026 08:00:00 GMT' };
  const connector = createRssConnector(async (url, options) => {
    assert.equal(options.etag, cursor.etag);
    assert.equal(options.lastModified, cursor.lastModified);
    return { status: 304, body: '', url };
  });
  assert.deepEqual(await connector.sync(source(cursor), context()), { items: [], notModified: true, cursor });
});

test('RSS extracts public comments URLs, drops bare Hacker News Comments summaries, and skips unsafe or duplicate links', async () => {
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Hacker News</title>
  <item>
    <title>External story</title>
    <link>https://example.org/article</link>
    <comments>https://news.ycombinator.com/item?id=101</comments>
    <description><![CDATA[<a href="https://news.ycombinator.com/item?id=101">Comments</a>]]></description>
  </item>
  <item>
    <title>Story with real summary</title>
    <link>https://example.org/second</link>
    <comments>https://lobste.rs/s/abc123</comments>
    <description>Useful summary text.</description>
  </item>
  <item>
    <title>Ask HN: same link and comments</title>
    <link>https://news.ycombinator.com/item?id=102</link>
    <comments>https://news.ycombinator.com/item?id=102</comments>
    <description><![CDATA[<a href="https://news.ycombinator.com/item?id=102">Comments</a>]]></description>
  </item>
  <item>
    <title>Unsafe comments link ignored</title>
    <link>https://example.org/third</link>
    <comments>javascript:alert(1)</comments>
    <description>Comments</description>
  </item>
</channel></rss>`;
  const connector = createRssConnector(async (url, options) => {
    // Older cursors without commentsMetadataVersion bypass conditional validators once to backfill commentsUrl.
    assert.equal(options.etag, undefined);
    assert.equal(options.lastModified, undefined);
    return { status: 200, body, url, etag: '"hn-1"' };
  });
  const batch = await connector.sync(source({ imageMetadataVersion: 1, etag: '"old"' }), context());
  assert.equal(batch.items.length, 4);
  assert.equal(batch.items[0].url, 'https://example.org/article');
  assert.equal(batch.items[0].commentsUrl, 'https://news.ycombinator.com/item?id=101');
  assert.equal(batch.items[0].summary, undefined);
  assert.equal(batch.items[1].commentsUrl, 'https://lobste.rs/s/abc123');
  assert.equal(batch.items[1].summary, 'Useful summary text.');
  assert.equal(batch.items[2].commentsUrl, undefined);
  assert.equal(batch.items[3].commentsUrl, undefined);
  assert.equal(batch.items[3].summary, 'Comments');
  assert.equal(batch.cursor?.commentsMetadataVersion, 1);
});

test('a malformed Atom date does not discard valid entries', async () => {
  const body = (await fixture('atom.xml')).replace('2026-11-01T10:00:00Z', 'not-a-date').replace('2026-11-01T12:00:00Z', 'also-invalid');
  const connector = createRssConnector(async url => ({ status: 200, body, url }));
  const { items } = await connector.sync(source(), context());
  assert.equal(items.length, 1);
  assert.equal(items[0].externalId, 'tag:testsite.org,2026:one');
});

test('rejects non-feed documents, custom entities and oversized bodies', async () => {
  for (const body of ['<html><body>Not a feed</body></html>', '<!DOCTYPE rss [<!ENTITY x "value">]><rss version="2.0"><channel/></rss>', 'x'.repeat(2 * 1024 * 1024 + 1)]) {
    const connector = createRssConnector(async url => ({ status: 200, body, url }));
    await assert.rejects(connector.sync(source(), context()));
  }
});

test('caps item counts and text lengths', async () => {
  const entry = i => `<item><guid>${i}</guid><title>${'T'.repeat(400)}</title><link>https://news.testsite.org/${i}</link><description>${'S'.repeat(1200)}</description></item>`;
  const body = `<rss version="2.0"><channel><title>Fixture</title>${Array.from({ length: 1002 }, (_, i) => entry(i)).join('')}</channel></rss>`;
  const connector = createRssConnector(async url => ({ status: 200, body, url }));
  const { items } = await connector.sync(source(), context());
  assert.equal(items.length, 1000);
  assert.equal(items[0].title.length, 300);
  assert.equal(items[0].summary.length, 1000);
});

test('strict feed URLs reject local networks, mapped IPs, credentials and insecure transport', () => {
  const urls = ['http://news.testsite.org/feed', 'https://localhost/feed', 'https://anything.local/feed', 'https://127.0.0.1/feed', 'https://2130706433/feed', 'https://10.0.0.1/feed', 'https://[::1]/feed', 'https://[::ffff:127.0.0.1]/feed', 'https://user:pass@news.testsite.org/feed', 'https://news.testsite.org/feed#fragment'];
  const connector = createRssConnector();
  for (const url of urls) assert.equal(connector.configSchema.safeParse({ url }).success, false, url);
  assert.equal(connector.configSchema.safeParse({ url: source().config.url, extra: true }).success, false);
  assert.equal(parseFeedUrl(source().config.url).href, source().config.url);
  assert.equal(articleUrl('data:text/html,bad', source().config.url), undefined);
});

test('public IP checks include IPv4, IPv6 and special-use networks', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '192.0.2.1', '224.0.0.1', '::1', '::', 'fc00::1', 'fe80::1', '::ffff:192.168.1.1', '2001:db8::1']) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPublicAddress(address), true, address);
});

function stubHttps(t, responseFactory, inspect = () => {}) {
  return t.mock.method(https, 'request', (url, options, callback) => {
    inspect(url, options);
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = error => { if (error) req.emit('error', error); return req; };
    req.end = () => {
      queueMicrotask(() => {
        const { status = 200, headers = {}, body = '', abortsOnDestroy = false } = responseFactory(url);
        const res = new PassThrough();
        res.statusCode = status;
        res.headers = headers;
        if (abortsOnDestroy) {
          const destroy = res.destroy.bind(res);
          res.destroy = error => { res.emit('aborted'); return destroy(error); };
        }
        callback(res);
        if (!res.destroyed) res.end(body);
      });
    };
    return req;
  });
}

test('HTTPS resolves once and pins the checked address into the connection', async t => {
  const resolver = t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  stubHttps(t, () => ({ body: '<rss/>' }), (url, options) => {
    assert.equal(url.hostname, 'news.testsite.org');
    assert.equal(options.agent, false);
    options.lookup('news.testsite.org', {}, (error, address, family) => {
      assert.equal(error, null); assert.equal(address, '8.8.8.8'); assert.equal(family, 4);
    });
  });
  assert.equal((await fetchFeed(source().config.url, context())).body, '<rss/>');
  assert.equal(resolver.mock.callCount(), 1);
});

test('rejects DNS answers containing private addresses before opening a connection', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }]);
  const request = stubHttps(t, () => ({}));
  await assert.rejects(fetchFeed(source().config.url, context()), /non-public/);
  assert.equal(request.mock.callCount(), 0);
});

test('redirects cannot reach local networks or downgrade HTTPS', async t => {
  for (const location of ['https://127.0.0.1/private', 'https://[::ffff:127.0.0.1]/private', 'http://8.8.8.8/feed']) {
    const request = stubHttps(t, () => ({ status: 302, headers: { location } }));
    await assert.rejects(fetchFeed('https://8.8.8.8/feed', context()), /public HTTPS/);
    assert.equal(request.mock.callCount(), 1);
    request.mock.restore();
  }
});

test('redirects recheck DNS and stop after three hops', async t => {
  const resolver = t.mock.method(dns, 'lookup', async host => [{ address: host === 'news.testsite.org' ? '8.8.8.8' : '10.0.0.1', family: 4 }]);
  const request = stubHttps(t, () => ({ status: 302, headers: { location: 'https://private.testsite.org/feed' } }));
  await assert.rejects(fetchFeed(source().config.url, context()), /non-public/);
  assert.equal(resolver.mock.callCount(), 2);
  assert.equal(request.mock.callCount(), 1);
  request.mock.restore();
  const loop = stubHttps(t, () => ({ status: 302, headers: { location: '/again' } }));
  await assert.rejects(fetchFeed('https://8.8.8.8/feed', context()), /redirect limit/);
  assert.equal(loop.mock.callCount(), 4);
});

test('network response size is bounded even without Content-Length', async t => {
  stubHttps(t, () => ({ body: 'x'.repeat(2 * 1024 * 1024 + 1) }));
  await assert.rejects(fetchFeed('https://8.8.8.8/feed', context()), /2 MB/);
});

test('a response cut off at the limit is reported as too large, not as interrupted', async t => {
  // A real response reports itself as aborted when destroyed, which is what made this say "interrupted".
  stubHttps(t, () => ({ body: 'x'.repeat(2 * 1024 * 1024 + 1), abortsOnDestroy: true }));
  await assert.rejects(fetchFeed('https://8.8.8.8/feed', context()), FeedTooLargeError);
});

test('trusted connector size limits are clamped, validated and retained across redirects', async t => {
  const payload = 'x'.repeat(3 * 1024 * 1024);
  const request = stubHttps(t, url => url.hostname === '8.8.8.8'
    ? { status: 302, headers: { location: 'https://1.1.1.1/feed' } }
    : { body: payload });
  assert.equal((await fetchFeed('https://8.8.8.8/feed', { ...context(), maxBytes: 8 * 1024 * 1024 })).body.length, payload.length);
  request.mock.restore();
  stubHttps(t, () => ({ body: 'x'.repeat(32 * 1024 * 1024 + 1) }));
  await assert.rejects(fetchFeed('https://8.8.8.8/feed', { ...context(), maxBytes: 100 * 1024 * 1024 }), /32 MB/);
  for (const maxBytes of [0, -1, NaN, Infinity, 1.5]) {
    await assert.rejects(fetchFeed('https://8.8.8.8/feed', { ...context(), maxBytes }), /positive integer/);
  }
});

test('aborted sync does not start a fetch', async () => {
  const controller = new AbortController();
  controller.abort(new Error('Canceled'));
  let called = false;
  const connector = createRssConnector(async () => { called = true; throw new Error('unexpected'); });
  await assert.rejects(connector.sync(source(), { signal: controller.signal }), /Canceled/);
  assert.equal(called, false);
});

test('aborting during DNS lookup stops the fetch', { timeout: 1000 }, async t => {
  t.mock.method(dns, 'lookup', () => new Promise(() => {}));
  const controller = new AbortController();
  const fetching = fetchFeed(source().config.url, { signal: controller.signal });
  controller.abort(new Error('Canceled during DNS'));
  await assert.rejects(fetching, /Canceled during DNS/);
});

test('a larger allowance gets longer to arrive, and only then', async t => {
  assert.equal(feedDeadlineMs(2 * 1024 * 1024), 15_000);
  assert.equal(feedDeadlineMs(PODCAST_FEED_BYTES), 65_536);
  const timeouts = t.mock.method(AbortSignal, 'timeout');
  const asked = () => timeouts.mock.calls.map(call => call.arguments[0]);
  stubHttps(t, () => ({ body: '<rss/>' }));
  await fetchFeed('https://8.8.8.8/feed', { ...context(), maxBytes: PODCAST_FEED_BYTES });
  assert.ok(asked().includes(65_536), `asked for ${asked()}`);
  timeouts.mock.resetCalls();
  await fetchFeed('https://8.8.8.8/feed', { ...context(), maxBytes: 2 * 1024 * 1024 });
  assert.ok(asked().includes(15_000) && !asked().includes(65_536), `asked for ${asked()}`);
});

test('the registered website connector reads a feed up to 8 MiB through the real transport, and no more', async t => {
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  const item = i => `<item><guid>${i}</guid><title>Post ${i}</title><link>https://news.testsite.org/${i}</link><description>${'Words. '.repeat(1_500)}</description></item>`;
  const long = `<rss version="2.0"><channel><title>Long</title>${Array.from({ length: 300 }, (_, i) => item(i)).join('')}</channel></rss>`;
  assert.ok(long.length > 3 * 1024 * 1024, 'over the old 2 MiB limit');
  const request = stubHttps(t, () => ({ body: long }));
  const batch = await rssConnector.sync(source(), context());
  assert.equal(batch.items.length, 300);
  request.mock.restore();
  stubHttps(t, () => ({ body: 'x'.repeat(WEBSITE_FEED_BYTES + 1), abortsOnDestroy: true }));
  await assert.rejects(rssConnector.sync(source(), context()), error => error instanceof FeedTooLargeError && /8 MB/.test(error.message));
});
