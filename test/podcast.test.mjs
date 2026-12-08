import test from 'node:test';
import assert from 'node:assert/strict';
import { createPodcastConnector, podcastConnector } from '../dist/connectors/podcast.js';
import { createRssConnector } from '../dist/connectors/rss.js';

const source = {
  id: 'podcast-fixture', connectorId: 'podcast', name: 'Synthetic show',
  config: { url: 'https://podcasts.testsite.org/show.xml' }, enabled: true, weight: 1,
  createdAt: '2026-11-01T00:00:00Z', lastSyncedAt: null, lastError: null, cursor: null,
};
const body = `<?xml version="1.0"?><rss version="2.0"><channel>
  <title>Synthetic show</title><link>https://podcasts.testsite.org/</link><description>Test feed</description>
  <item><guid isPermaLink="false">stable-episode-42</guid><title>Episode 42: A useful conversation</title>
    <link>https://podcasts.testsite.org/episodes/42</link><description><![CDATA[<p>Episode notes.</p>]]></description>
    <enclosure url="https://audio.testsite.org/episode-42.mp3" type="audio/mpeg" length="12345"/>
    <pubDate>Sun, 01 Nov 2026 09:00:00 GMT</pubDate>
  </item>
</channel></rss>`;

test('podcast RSS keeps stable episode identity and links to the episode page, not audio', async () => {
  let calls = 0;
  const connector = createPodcastConnector(async (url, options) => {
    calls++;
    assert.equal(url, source.config.url);
    if (calls === 2) {
      assert.equal(options.etag, '"episode-feed"');
      return { status: 304, url, body: '' };
    }
    return { status: 200, url, body, etag: '"episode-feed"' };
  });
  const context = { signal: new AbortController().signal };
  const first = await connector.sync(source, context);
  assert.equal(first.items.length, 1);
  assert.deepEqual(first.items[0], {
    externalId: 'stable-episode-42', url: 'https://podcasts.testsite.org/episodes/42',
    title: 'Episode 42: A useful conversation', summary: 'Episode notes.', kind: 'article',
    publishedAt: '2026-11-01T09:00:00.000Z',
    podcast: { audioUrl: 'https://audio.testsite.org/episode-42.mp3', mime: 'audio/mpeg', bytes: 12345, transcripts: [], notes: 'Episode notes.' },
  });
  const second = await connector.sync({ ...source, cursor: first.cursor }, context);
  assert.deepEqual(second, { items: [], notModified: true, cursor: first.cursor });
  assert.equal(connector.id, 'podcast');
});

test('podcast configuration retains the strict public HTTPS RSS boundary', () => {
  assert.deepEqual(podcastConnector.configSchema.parse({ url: 'https://PODCASTS.testsite.org/show.xml' }), source.config);
  for (const config of [{ url: 'http://podcasts.testsite.org/show.xml' }, { url: 'https://127.0.0.1/feed' }, { url: 'https://user:secret@podcasts.testsite.org/feed' }, { url: source.config.url, accountToken: 'not-supported' }]) {
    assert.equal(podcastConnector.configSchema.safeParse(config).success, false);
  }
});

test('podcasts without landing pages can open safe audio enclosures without fetching audio', async () => {
  const withoutLink = body.replace('<link>https://podcasts.testsite.org/episodes/42</link>', '');
  const fetchedUrls = [];
  const fetcher = async url => { fetchedUrls.push(url); return { status: 200, url, body: withoutLink }; };
  const context = { signal: new AbortController().signal };
  const episode = (await createPodcastConnector(fetcher).sync(source, context)).items[0];
  assert.equal(episode.externalId, 'stable-episode-42');
  assert.equal(episode.url, 'https://audio.testsite.org/episode-42.mp3');
  assert.equal(episode.kind, 'article');
  assert.deepEqual(fetchedUrls, [source.config.url], 'only the RSS feed is fetched');
  assert.equal((await createRssConnector(fetcher).sync(source, context)).items.length, 0, 'ordinary RSS does not adopt enclosure links');
  for (const url of ['javascript:alert(1)', 'https://user:secret@audio.testsite.org/file.mp3', 'https://127.0.0.1/file.mp3']) {
    const unsafe = withoutLink.replace('https://audio.testsite.org/episode-42.mp3', url);
    const connector = createPodcastConnector(async feedUrl => ({ status: 200, url: feedUrl, body: unsafe }));
    assert.equal((await connector.sync(source, context)).items.length, 0, url);
  }
  const nonAudio = withoutLink.replace('type="audio/mpeg"', 'type="application/zip"');
  assert.equal((await createPodcastConnector(async url => ({ status: 200, url, body: nonAudio })).sync(source, context)).items.length, 0);
});

test('podcast enclosure prefixes are removed without changing episode identity or fetching audio', async () => {
  const feedUrl = source.config.url, page = 'https://podcasts.testsite.org/episodes/42';
  const direct = 'https://media.testsite.org/Episode.mp3?sig=Z%2Bq&key=two';
  const tracked = 'https://op3.dev/e/pdst.fm/e/' + direct.slice(8);
  const feed = body.replace('<guid isPermaLink="false">stable-episode-42</guid>', '').replace('https://audio.testsite.org/episode-42.mp3', tracked.replace('&', '&amp;'));
  const requests = [];
  const read = async xml => (await createPodcastConnector(async url => {
    requests.push(url); return { status: 200, url, body: xml };
  }).sync(source, { signal: new AbortController().signal })).items[0];
  assert.equal((await read(feed)).url, page);
  const withoutPage = feed.replace(`<link>${page}</link>`, '').replace('<description><![CDATA[<p>Episode notes.</p>', '<description><![CDATA[<img src="cover.jpg"><p>Episode notes.</p>');
  const item = await read(withoutPage);
  assert.equal(item.externalId, tracked, 'the fallback identity remains the one stored before the upgrade');
  assert.equal(item.url, direct);
  assert.equal(item.podcast.audioUrl, direct);
  assert.equal(item.imageUrl, 'https://media.testsite.org/cover.jpg');
  const opaque = await read(withoutPage.replace(tracked.replace('&', '&amp;'), 'https://pdst.fm/e/opaque'));
  // Kept as the feed gave it, and never played or downloaded from (see podcastAudio).
  assert.equal(opaque.podcast.audioUrl, 'https://pdst.fm/e/opaque');
  assert.equal(opaque.url, 'https://pdst.fm/e/opaque');
  assert.equal(opaque.title, item.title);
  assert.deepEqual(requests, [feedUrl, feedUrl, feedUrl]);
});

test('podcasts permit bounded larger archives while ordinary RSS retains its 2 MB cap', async () => {
  const largeFeed = body.replace('Episode notes.', 'x'.repeat(3 * 1024 * 1024));
  const limits = [];
  const fetcher = async (url, options) => { limits.push(options.maxBytes); return { status: 200, url, body: largeFeed }; };
  const context = { signal: new AbortController().signal };
  await assert.rejects(createRssConnector(fetcher).sync(source, context), /2 MB/);
  const parsed = await createPodcastConnector(fetcher).sync(source, context);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].summary.length, 1000);
  assert.deepEqual(limits, [2 * 1024 * 1024, 32 * 1024 * 1024]);
  const tooLarge = createPodcastConnector(async url => ({ status: 200, url, body: 'x'.repeat(32 * 1024 * 1024 + 1) }));
  await assert.rejects(tooLarge.sync(source, context), /32 MB/);
  assert.equal(podcastConnector.configSchema.safeParse({ ...source.config, maxBytes: 100_000_000 }).success, false);
});

test('a feed with more episodes than it keeps gives the newest, whichever way round it lists them', async () => {
  const source = { id: 'long', connectorId: 'podcast', name: 'Long', config: { url: 'https://podcasts.testsite.org/long.xml' }, enabled: true, weight: 1, cursor: null };
  const day = index => new Date(Date.UTC(2020, 0, 1) + index * 86_400_000).toUTCString();
  const episode = (index, date = day(index)) => `<item><title>Episode ${index}</title><link>https://podcasts.testsite.org/${index}</link><guid>${index}</guid>${date ? `<pubDate>${date}</pubDate>` : ''}</item>`;
  const titles = async indexes => {
    const body = `<rss version="2.0"><channel><title>Long</title>${indexes.map(([index, date]) => episode(index, date)).join('')}</channel></rss>`;
    const batch = await createPodcastConnector(async url => ({ status: 200, url, body })).sync(source, { signal: AbortSignal.timeout(30_000), credential: () => undefined });
    return batch.items.map(item => Number(item.title.split(' ')[1]));
  };
  const range = (from, to) => Array.from({ length: to - from }, (_, index) => from + index);
  const dated = indexes => indexes.map(index => [index, day(index)]);

  const oldestFirst = await titles(dated(range(0, 1_500)));
  assert.deepEqual([oldestFirst.length, oldestFirst[0], oldestFirst.at(-1)], [1_000, 500, 1_499], 'an oldest-first feed keeps getting new episodes');
  const newestFirst = await titles(dated(range(0, 1_500).reverse()));
  assert.deepEqual([newestFirst.length, newestFirst[0], newestFirst.at(-1)], [1_000, 1_499, 500]);
  const undated = await titles(range(0, 1_500).map(index => [index, '']));
  assert.deepEqual([undated.length, undated[0], undated.at(-1)], [1_000, 0, 999], 'with no dates, the order it lists them is all there is');
  // The newest can have no usable date. A newest-first feed keeps them on top, and an oldest-first one keeps them at the end.
  const topUndated = await titles([...range(1_200, 1_250).map(index => [index, '']), ...dated(range(0, 1_200).reverse())]);
  assert.deepEqual([topUndated.length, topUndated[0], topUndated[49], topUndated[50], topUndated.at(-1)], [1_000, 1_200, 1_249, 1_199, 250]);
  const topBadDates = await titles([...range(1_200, 1_250).map(index => [index, 'not a date']), ...dated(range(0, 1_200).reverse())]);
  assert.deepEqual([topBadDates[0], topBadDates[49], topBadDates.at(-1)], [1_200, 1_249, 250]);
  const endUndated = await titles([...dated(range(0, 1_200)), ...range(1_200, 1_250).map(index => [index, ''])]);
  assert.deepEqual([endUndated.length, endUndated[0], endUndated.at(-1)], [1_000, 250, 1_249]);
  // One pinned trailer doesn't turn the list round, whichever way it runs.
  const pinned = await titles([[5_000, day(5_000)], ...dated(range(0, 1_500))]);
  assert.deepEqual([pinned.length, pinned[0], pinned.at(-1)], [1_000, 500, 1_499]);
  const oldPinned = await titles([[5_000, day(-5_000)], ...dated(range(0, 1_500).reverse())]);
  assert.deepEqual([oldPinned.length, oldPinned[0], oldPinned.at(-1)], [1_000, 5_000, 501]);
  const allShown = await titles(dated(range(0, 1_000)));
  assert.deepEqual([allShown.length, allShown[0]], [1_000, 0], 'a feed within the limit keeps its order and everything in it');
});

test('a podcast feed gets longer to refresh, because it can take longer to arrive', () => {
  assert.equal(createPodcastConnector().syncDeadlineMs, 65_536 + 15_000);
  assert.equal(createRssConnector().syncDeadlineMs, undefined);
});

test('Podcasting 2.0 transcripts, chapters and duration keep safe metadata without fetching it', async () => {
  const xml = body.replace('<rss version="2.0">', '<rss version="2.0" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">').replace('</item>', `<itunes:duration>01:02:03</itunes:duration>
    <podcast:transcript url="https://audio.testsite.org/42.vtt" type="text/vtt" language="en"/>
    <podcast:transcript url="https://127.0.0.1/private" type="text/plain"/>
    <podcast:chapters url="https://audio.testsite.org/42.json" type="application/json+chapters"/>
  </item>`);
  const requests = [];
  const connector = createPodcastConnector(async (url, options) => {
    requests.push(url); assert.equal(options.etag, undefined, 'old metadata-only feed caches are refreshed once');
    return { status: 200, url, body: xml };
  });
  const result = await connector.sync({ ...source, cursor: { etag: 'old' } }, { signal: AbortSignal.timeout(30000) });
  assert.equal(result.items[0].podcast.duration, 3723);
  assert.deepEqual(result.items[0].podcast.transcripts, [{ url: 'https://audio.testsite.org/42.vtt', type: 'text/vtt', language: 'en' }]);
  assert.equal(result.items[0].podcast.chaptersUrl, 'https://audio.testsite.org/42.json');
  assert.deepEqual(requests, [source.config.url]);
});
