import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createService } from '../dist/index.js';
import { createYoutubeConnector, youtubeConnector } from '../dist/connectors/youtube.js';

const channelId = 'UC_x5XG1OV2P6uZZ5FSM9Ttw';
const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
const source = cursor => ({ id: 'youtube-fixture', connectorId: 'youtube', name: 'Video fixture',
  config: { channelId }, enabled: true, weight: 1, createdAt: '2026-11-01T00:00:00Z',
  lastSyncedAt: null, lastError: null, cursor });
const context = () => ({ signal: new AbortController().signal });
const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
  <id>yt:channel:${channelId}</id><title>Synthetic channel fixture</title>
  <entry><id>yt:video:abcdefghijk</id><yt:videoId>abcdefghijk</yt:videoId><yt:channelId>${channelId}</yt:channelId>
    <title>A thoughtful video</title><link rel="alternate" href="https://www.youtube.com/watch?v=abcdefghijk"/>
    <author><name>Synthetic creator</name></author><published>2026-11-01T10:00:00Z</published>
    <summary>One useful idea.</summary>
  </entry>
</feed>`;

test('YouTube derives the fixed channel feed URL and normalizes stable video items', async () => {
  const requests = [];
  const connector = createYoutubeConnector(async (url, options) => {
    requests.push({ url, options });
    return { status: 200, url, body: atom, etag: '"yt-one"' };
  });
  const first = await connector.sync(source(null), context());
  const second = await connector.sync(source(first.cursor), context());
  assert.equal(requests[0].url, feedUrl);
  assert.equal(requests[1].options.etag, '"yt-one"');
  assert.deepEqual(first.items, second.items);
  assert.deepEqual(first.items[0], {
    externalId: 'yt:video:abcdefghijk', kind: 'video', title: 'A thoughtful video',
    url: 'https://www.youtube.com/watch?v=abcdefghijk', author: 'Synthetic creator',
    publishedAt: '2026-11-01T10:00:00.000Z', summary: 'One useful idea.',
  });
  assert.deepEqual(first.cursor, { imageMetadataVersion: 1, etag: '"yt-one"' });
});

test('YouTube preserves conditional refresh cursor and cancellation behavior', async () => {
  const cursor = { imageMetadataVersion: 1, etag: '"yt-one"', lastModified: 'Sun, 01 Nov 2026 10:00:00 GMT' };
  const connector = createYoutubeConnector(async (url, options) => {
    assert.equal(options.lastModified, cursor.lastModified);
    return { status: 304, url, body: '' };
  });
  assert.deepEqual(await connector.sync(source(cursor), context()), { items: [], notModified: true, cursor });
  const controller = new AbortController(); controller.abort(new Error('Canceled'));
  await assert.rejects(connector.sync(source(cursor), { signal: controller.signal }), /Canceled/);
});

test('YouTube configuration rejects handles, URLs, extra fields and channel-ID injection before fetching', async () => {
  let fetched = false;
  const connector = createYoutubeConnector(async () => { fetched = true; throw new Error('unexpected fetch'); });
  for (const config of [
    { channelId: '@GoogleDevelopers' }, { channelId: 'https://youtube.com/channel/' + channelId },
    { channelId: 'UCshort' }, { channelId: channelId + '&url=https://127.0.0.1/' },
    { channelId: channelId + '\n' }, { channelId: channelId.toLowerCase() },
    { channelId, url: 'https://127.0.0.1/feed' }, { channelId, token: 'not-supported' },
  ]) {
    assert.equal(connector.configSchema.safeParse(config).success, false);
    await assert.rejects(connector.sync({ ...source(null), config }, context()));
  }
  assert.equal(fetched, false);
  assert.equal(youtubeConnector.configSchema.safeParse({ channelId }).success, true);
});

test('default service advertises registered connectors and YouTube credential requirements honestly', t => {
  const dir = mkdtempSync(join(tmpdir(), 'fn-internet-youtube-'));
  const service = createService(dir);
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  const connectors = service.connectorList();
  assert.deepEqual(connectors.map(connector => connector.id), ['rss', 'youtube', 'podcast', 'x', 'bluesky', 'mastodon', 'site']);
  assert.equal(connectors.find(connector => connector.id === 'youtube').configSchema.properties.channelId.type, 'string');
});

test('YouTube API keys switch to bounded public uploads without changing video identity', async () => {
  const requests = [];
  const connector = createYoutubeConnector(async () => { throw new Error('RSS should not be fetched when API key is configured'); }, async (url, options) => {
    requests.push({ url: new URL(url), options });
    if (new URL(url).pathname.endsWith('/channels')) return { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU_x5XG1OV2P6uZZ5FSM9Ttw' } } }] };
    return { items: [
      { contentDetails: { videoId: 'abcdefghijk', videoPublishedAt: '2026-11-01T10:00:00Z' }, snippet: { title: 'A &amp; B', description: '<p>A useful idea.</p>', channelTitle: 'Creator' }, status: { privacyStatus: 'public' } },
      { contentDetails: { videoId: 'private0000' }, snippet: { title: 'Private video' }, status: { privacyStatus: 'private' } },
      { contentDetails: { videoId: 'abcdefghijk' }, snippet: { title: 'Duplicate' } },
      { contentDetails: { videoId: 'not-valid' }, snippet: { title: 'Bad ID' } },
    ] };
  });
  const ctx = { ...context(), credential: id => id === 'youtube.apiKey' ? 'synthetic-key' : undefined };
  const first = await connector.sync(source(null), ctx);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].externalId, 'yt:video:abcdefghijk');
  assert.equal(first.items[0].title, 'A & B');
  assert.equal(first.items[0].summary, 'A useful idea.');
  assert.equal(requests[1].url.searchParams.get('maxResults'), '20');
  assert.equal(requests[0].url.href.includes('synthetic-key'), false);
  assert.equal(requests[0].options.apiKey, 'synthetic-key');
  await connector.sync(source(first.cursor), ctx);
  assert.equal(requests.length, 3, 'validated uploads playlist is reused');
  assert.equal(connector.credentials[0].required, false, 'public RSS remains available without a key');
});

test('a 404 from YouTube\'s feed is asked once more, and only a second one counts', async () => {
  let asked = 0;
  const flaky = createYoutubeConnector(async url => (asked += 1) === 1 ? { status: 404, url, body: '' } : { status: 200, url, body: atom }, undefined, 1);
  const batch = await flaky.sync(source(null), context());
  assert.equal(asked, 2);
  assert.equal(batch.items[0].externalId, 'yt:video:abcdefghijk');
  asked = 0;
  const gone = createYoutubeConnector(async url => { asked += 1; return { status: 404, url, body: '' }; }, undefined, 1);
  await assert.rejects(gone.sync(source(null), context()), /HTTP 404/);
  assert.equal(asked, 2, 'never more than twice');
  asked = 0;
  const failing = createYoutubeConnector(async url => { asked += 1; return { status: 500, url, body: '' }; }, undefined, 1);
  await assert.rejects(failing.sync(source(null), context()), /HTTP 500/);
  assert.equal(asked, 1, 'other failures are not asked again');
  const controller = new AbortController();
  const waiting = createYoutubeConnector(async url => { setTimeout(() => controller.abort(new Error('Canceled')), 20); return { status: 404, url, body: '' }; }, undefined, 60_000);
  await assert.rejects(waiting.sync(source(null), { signal: controller.signal }), /Canceled|abort/i, 'a cancel ends the wait');
});
