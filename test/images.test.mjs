import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { z } from 'zod';
import { InternetService } from '../dist/core/service.js';
import { ImageCache } from '../dist/core/images.js';
import { imageUrl, htmlArtwork } from '../dist/connectors/images.js';
import { fetchImage, fetchModelImage } from '../dist/connectors/http.js';
import { createRssConnector } from '../dist/connectors/rss.js';
import { createYoutubeConnector } from '../dist/connectors/youtube.js';
import { createXConnector } from '../dist/connectors/x.js';
import { createBlueskyConnector } from '../dist/connectors/bluesky.js';
import { createWebServer, closeWebServer } from '../dist/adapters/web.js';

// A read keeps a day's selection only for today and tomorrow here, so these tests read tomorrow, which no refresh
// picks again, as a stored day.
const dayHere = (offset = 0) => { const at = new Date(); at.setDate(at.getDate() + offset); return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`; };
const KEPT_DAY = dayHere(1);
const OTHER_KEPT_DAY = dayHere(0);

const context = () => ({ signal: AbortSignal.timeout(5000), credential: () => 'synthetic-token' });
const source = { config: { url: 'https://news.testsite.org/feed' }, cursor: { etag: 'old' } };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDVQAAAAASUVORK5CYII=', 'base64');
const image = { body: png, contentType: 'image/png' };

test('feed artwork supports Media RSS, embedded article images, episode and show artwork, with a one-time metadata refresh', async () => {
  const body = `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>Fixture</title>
    <itunes:image href="https://cdn.testsite.org/show.jpg"/>
    <item><guid>one</guid><title>Media</title><link>https://news.testsite.org/one</link><media:content url="https://cdn.testsite.org/photo.jpg" medium="image"/></item>
    <item><guid>two</guid><title>HTML</title><link>https://news.testsite.org/two</link><description><![CDATA[<img width="1" src="https://cdn.testsite.org/pixel"><img src="/article.jpg?a=1&amp;b=2">]]></description></item>
    <item><guid>three</guid><title>Episode</title><link>https://news.testsite.org/three</link><itunes:image href="https://cdn.testsite.org/episode.jpg"/></item>
    <item><guid>four</guid><title>Safe fallback</title><link>https://news.testsite.org/four</link><media:thumbnail url="https://127.0.0.1/private"/></item>
  </channel></rss>`;
  let calls = 0;
  const connector = createRssConnector(async (url, options) => {
    assert.equal(options.etag, calls++ ? 'new' : undefined);
    return { status: 200, url, body, etag: 'new' };
  });
  const result = await connector.sync(source, context());
  assert.equal(result.imageUrl, 'https://cdn.testsite.org/show.jpg');
  assert.deepEqual(result.items.map(item => item.imageUrl), ['https://cdn.testsite.org/photo.jpg', 'https://news.testsite.org/article.jpg?a=1&b=2', 'https://cdn.testsite.org/episode.jpg', undefined]);
  await connector.sync({ ...source, cursor: result.cursor }, context());
  for (const url of ['http://cdn.testsite.org/a', 'data:image/png,bad', 'https://user:pass@cdn.testsite.org/a', 'https://[::1]/a', 'https://100.64.0.1/a']) assert.equal(imageUrl(url), undefined);
  assert.equal(htmlArtwork('<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>', source.config.url), 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg');
  assert.equal(htmlArtwork('<video poster="/poster.jpg"></video>', source.config.url), 'https://news.testsite.org/poster.jpg');
  assert.equal(htmlArtwork('<iframe src="https://attacker.testsite.org/embed/abcdefghijk"></iframe>', source.config.url), undefined);
});

test('an entry that offers several sizes of a picture keeps one wide enough to read beside, not the first', async () => {
  const pictures = async (...entries) => {
    const body = `<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Fixture</title>${entries.map((entry, index) => `<item><guid>${index}</guid><title>Story ${index}</title><link>https://news.testsite.org/${index}</link>${entry}</item>`).join('')}</channel></rss>`;
    const { items } = await createRssConnector(async url => ({ status: 200, url, body })).sync(source, context());
    return items.map(item => item.imageUrl?.replace('https://cdn.testsite.org/', ''));
  };
  const picture = (name, attributes = '') => `<media:content url="https://cdn.testsite.org/${name}" ${attributes}/>`;
  const thumbnail = (name, attributes = '') => `<media:thumbnail url="https://cdn.testsite.org/${name}" ${attributes}/>`;
  assert.deepEqual(await pictures(
    picture('140.jpg', 'width="140"') + picture('460.jpg', 'width="460"') + picture('700.jpg', 'width="700"'),
    picture('140.jpg', 'width="140"') + picture('1200.jpg', 'width="1200"') + picture('4000.jpg', 'width="4000"'),
    thumbnail('small.jpg', 'width="240"') + picture('full.jpg', 'medium="image"'),
    thumbnail('small.jpg') + picture('full', 'type="image/jpeg" width="620"'),
    `<media:group>${picture('150.jpg', 'medium="image" width="150"')}${picture('1024.jpg', 'medium="image" width="1024"')}</media:group>`,
  ), ['700.jpg', '1200.jpg', 'full.jpg', 'full', '1024.jpg']);
  // A gallery's first picture is the story's, however large the others are.
  assert.deepEqual(await pictures(picture('lead.jpg', 'medium="image" width="1000"') + picture('other.jpg', 'medium="image" width="3000"')), ['lead.jpg']);
  // A video isn't a picture, whatever its size, and neither is an address that says nothing about itself.
  assert.deepEqual(await pictures(
    picture('clip.mp4', 'medium="video" width="1920"') + thumbnail('still.jpg', 'width="480"'),
    picture('player.swf', 'type="application/x-shockwave-flash" width="1920"') + thumbnail('still.jpg'),
    picture('clip', 'width="1920"') + thumbnail('still.jpg'),
    `<media:content url="https://127.0.0.1/private.jpg" medium="image" width="1920"/>${thumbnail('still.jpg', 'width="wide"')}`,
  ), ['still.jpg', 'still.jpg', 'still.jpg', 'still.jpg']);
});

test('YouTube, X attachments and Bluesky embeds retain their actual thumbnails', async () => {
  const youtube = createYoutubeConnector(undefined, async () => ({ items: [{ contentDetails: { videoId: 'abcdefghijk' }, snippet: { title: 'Video', thumbnails: { high: { url: 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg' } } } }] }));
  const videos = await youtube.sync({ config: { playlistId: 'UU0123456789012345678901' } }, context());
  assert.equal(videos.items[0].imageUrl, 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg');
  const x = createXConnector(async value => {
    const url = new URL(value);
    assert.equal(url.searchParams.get('expansions'), 'attachments.media_keys');
    assert.ok(url.searchParams.get('tweet.fields').includes('attachments'));
    return { data: [{ id: '456', text: 'Photo', attachments: { media_keys: ['key'] } }], includes: { media: [{ media_key: 'other', url: 'https://cdn.testsite.org/wrong.jpg' }, { media_key: 'key', preview_image_url: 'https://cdn.testsite.org/right.jpg' }] } };
  });
  assert.equal((await x.sync({ config: { username: 'fixture' }, cursor: { username: 'fixture', userId: '123' } }, context())).items[0].imageUrl, 'https://cdn.testsite.org/right.jpg');
  const did = 'did:plc:abcdefghijklmnopqrstuvwx';
  const bsky = createBlueskyConnector(async () => ({ feed: [{ post: { uri: `at://${did}/app.bsky.feed.post/one`, author: { did }, record: { text: 'Photo' }, embed: { media: { images: [{ thumb: 'https://cdn.bsky.app/photo.jpg' }] } } } }] }));
  assert.equal((await bsky.sync({ config: { actor: did } }, context())).items[0].imageUrl, 'https://cdn.bsky.app/photo.jpg');
});

test('an episode without a picture shows its show, and a story shows no logo in place of one', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'li-images-'));
  const logo = 'https://cdn.testsite.org/logo.gif';
  const feed = id => ({ id, name: id, description: 'Synthetic', configSchema: z.object({}), sync: async () => ({ items: [{ externalId: `${id}-one`, url: `https://news.testsite.org/${id}`, title: `One from ${id}`, kind: 'article' }], imageUrl: logo }) });
  const service = new InternetService(dir, [feed('rss'), feed('podcast')]);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  for (const connectorId of ['rss', 'podcast']) service.sourceAdd({ connectorId, name: connectorId, config: {} });
  await service.sync();
  const pictureOf = connectorId => service.itemList().items.find(item => item.connectorId === connectorId).imageUrl;
  assert.equal(pictureOf('podcast'), logo);
  assert.equal(pictureOf('rss'), undefined);
  assert.equal(service.sourceList().items.find(source => source.connectorId === 'rss').imageUrl, logo, 'the source keeps its logo');
});

test('metadata enrichment preserves IDs, reading state, editions and the video still fallback', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'li-images-'));
  let artwork;
  const connector = { id: 'youtube', name: 'Fixture', description: 'Synthetic', configSchema: z.object({}), sync: async () => ({ items: [{ externalId: 'yt:video:abcdefghijk', url: 'https://news.testsite.org/one', title: 'One', kind: 'video', ...(artwork ? { imageUrl: artwork } : {}) }], imageUrl: 'https://cdn.testsite.org/show.jpg' }) };
  let service = new InternetService(dir, [connector]);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  const originalSource = service.sourceAdd({ connectorId: 'youtube', name: 'Fixture', config: {} });
  await service.sync();
  const original = service.itemList().items[0];
  assert.equal(original.imageUrl, 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg');
  const edition = service.dailyEdition({ date: KEPT_DAY });
  service.itemUpdate(original.id, { read: true, saved: true });
  artwork = 'https://cdn.testsite.org/article.jpg';
  assert.equal((await service.sync(originalSource.id))[0].inserted, 0);
  const updated = service.itemList().items[0];
  assert.equal(updated.id, original.id); assert.ok(updated.read && updated.saved);
  assert.equal(updated.imageUrl, artwork);
  assert.equal(service.dailyEdition({ date: KEPT_DAY }).items[0].id, edition.items[0].id);
  assert.equal(service.dailyEdition({ date: KEPT_DAY }).items[0].imageUrl, artwork);
  artwork = undefined;
  await service.sync();
  assert.equal(service.itemList().items[0].imageUrl, 'https://cdn.testsite.org/article.jpg');
});

test('image cache shares requests and show artwork, bounds concurrency and suppresses repeated failures', async () => {
  let calls = 0, active = 0, maxActive = 0;
  const cache = new ImageCache(async () => { calls++; active++; maxActive = Math.max(maxActive, active); await new Promise(resolve => setImmediate(resolve)); active--; return image; });
  await Promise.all(Array.from({ length: 20 }, (_, i) => cache.get(`https://cdn.testsite.org/${i % 10}.png`)));
  assert.equal(calls, 10); assert.ok(maxActive <= 4);
  await cache.get('https://cdn.testsite.org/0.png'); assert.equal(calls, 10);
  let errors = 0;
  const failure = new ImageCache(async () => { errors++; throw new Error('private upstream details'); });
  for (let i = 0; i < 2; i++) await assert.rejects(failure.get('https://cdn.testsite.org/no.png'), error => error.message === 'Thumbnail unavailable.');
  assert.equal(errors, 1);
});

test('image transport rejects private DNS/redirects, oversized bodies, and anything that isn\'t a picture, whatever it says it is', async t => {
  let response = { status: 200, headers: { 'content-type': 'image/png' }, body: png };
  let privateDns = false, requests = 0;
  t.mock.method(dns, 'lookup', async () => [{ address: privateDns ? '127.0.0.1' : '8.8.8.8', family: 4 }]);
  t.mock.method(https, 'request', (url, options, callback) => {
    requests++; assert.equal(options.headers.Authorization, undefined); assert.equal(options.headers.Cookie, undefined);
    const req = new EventEmitter(); req.setTimeout = () => req; req.destroy = () => req;
    req.end = () => queueMicrotask(() => { const res = new PassThrough(); res.statusCode = response.status; res.headers = response.headers; callback(res); if (!res.destroyed) res.end(response.body); });
    return req;
  });
  assert.deepEqual(await fetchImage('https://cdn.testsite.org/photo.png', context().signal), image);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const html = Buffer.from('<!doctype html><title>Not a picture</title>');
  for ([response.headers, response.body] of [
    [{ 'content-type': 'image/svg+xml' }, svg], [{ 'content-type': 'image/png' }, svg], [{ 'content-type': 'image/png' }, html],
    [{ 'content-type': 'image/jpeg' }, Buffer.alloc(0)], [{}, html], [{ 'content-type': 'text/html' }, png], [{ 'content-type': 'application/xml' }, png],
  ]) {
    await assert.rejects(fetchImage('https://cdn.testsite.org/photo', context().signal), /supported raster/);
  }
  response = { status: 200, headers: {}, body: Buffer.alloc(4 * 1024 * 1024 + 1) };
  await assert.rejects(fetchImage('https://cdn.testsite.org/photo', context().signal), /4 MB/);
  response = { status: 302, headers: { location: 'https://127.0.0.1/private' }, body: Buffer.alloc(0) };
  await assert.rejects(fetchImage('https://cdn.testsite.org/photo', context().signal), /public HTTPS/);
  privateDns = true; const prior = requests;
  await assert.rejects(fetchImage('https://cdn.testsite.org/photo', context().signal), /non-public/);
  assert.equal(requests, prior);
});

test('a picture a server calls by the wrong name is taken for what its bytes are, as some podcast hosts send artwork', async t => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const avif = Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from('ftypavif'), Buffer.alloc(8)]);
  let response;
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  t.mock.method(https, 'request', (url, options, callback) => {
    const req = new EventEmitter(); req.setTimeout = () => req; req.destroy = () => req;
    req.end = () => queueMicrotask(() => { const res = new PassThrough(); res.statusCode = 200; res.headers = response.headers; callback(res); if (!res.destroyed) res.end(response.body); });
    return req;
  });
  for (const [label, body, type] of [
    ['image/png', jpeg, 'image/jpeg'], ['image/jpg', jpeg, 'image/jpeg'], ['image/jpeg', png, 'image/png'],
    ['application/octet-stream', png, 'image/png'], ['binary/octet-stream', jpeg, 'image/jpeg'], [undefined, png, 'image/png'],
  ]) {
    response = { headers: label ? { 'content-type': label } : {}, body };
    assert.deepEqual(await fetchImage('https://cdn.testsite.org/art', context().signal), { body, contentType: type }, `${label} with ${type}`);
    assert.deepEqual(await fetchModelImage('https://cdn.testsite.org/art', context().signal), { body, contentType: type }, `${label} with ${type}, for a model`);
  }
  // A model takes no AVIF, by its bytes or its name, and something that only says it's a picture is a broken one.
  response = { headers: { 'content-type': 'image/png' }, body: avif };
  assert.deepEqual(await fetchImage('https://cdn.testsite.org/art', context().signal), { body: avif, contentType: 'image/avif' });
  await assert.rejects(fetchModelImage('https://cdn.testsite.org/art', context().signal), { name: 'ImageUnsupportedFormatError' });
  response = { headers: { 'content-type': 'image/svg+xml' }, body: Buffer.from('<svg/>') };
  await assert.rejects(fetchModelImage('https://cdn.testsite.org/art', context().signal), { name: 'ImageUnsupportedFormatError' });
  response = { headers: { 'content-type': 'image/jpg' }, body: Buffer.from('<!doctype html>') };
  await assert.rejects(fetchModelImage('https://cdn.testsite.org/art', context().signal), /not a valid raster/);
});

test('same-origin image endpoint serves only an existing item image and retains private API protections', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'li-image-http-'));
  const connector = { id: 'fixture', name: 'Fixture', description: 'Synthetic', configSchema: z.object({}), sync: async () => ({ items: [{ externalId: 'one', url: 'https://news.testsite.org/one', title: 'One', kind: 'article', imageUrl: 'https://cdn.testsite.org/photo.png' }] }) };
  let requests = 0;
  const service = new InternetService(dir, [connector], {}, async () => { requests++; return image; });
  service.sourceAdd({ connectorId: 'fixture', name: 'Fixture', config: {} }); await service.sync();
  const id = service.itemList().items[0].id;
  const server = createWebServer(service); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await closeWebServer(server); service.close(); rmSync(dir, { recursive: true, force: true }); });
  const call = (path = `/api/v1/items/${id}/image`, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path, headers, method }, res => { const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })); }); req.on('error', reject); req.end();
  });
  const response = await call(); assert.equal(response.status, 200); assert.deepEqual(response.body, png);
  // A thumbnail doesn't change, so a client may keep its own copy for a day, by its tag.
  assert.equal(response.headers['content-type'], 'image/png'); assert.equal(response.headers['cache-control'], 'private, max-age=86400');
  assert.match(response.headers.etag, /^"[0-9a-f]{32}"$/);
  const kept = await call(undefined, { 'if-none-match': response.headers.etag });
  assert.equal(kept.status, 304); assert.equal(kept.body.length, 0); assert.equal(kept.headers.etag, response.headers.etag);
  assert.ok(response.headers['content-security-policy'].includes("img-src 'self' data:"));
  assert.equal((await call(undefined, {}, 'HEAD')).body.length, 0); assert.equal(requests, 1);
  assert.equal((await call(undefined, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await call(`/api/v1/items/${id}/image?url=https://127.0.0.1/`)).status, 400);
  assert.equal((await call('/api/v1/items/nonexistent/image')).status, 404);
});
