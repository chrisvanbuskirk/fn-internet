import type { Connector } from '../core/types.js';
import type { FeedReadKind } from './feed-reader.js';
import { feedDeadlineMs, PODCAST_FEED_BYTES, type FeedFetcher } from './http.js';
import { createRssConnector } from './rss.js';

/** Podcast page/audio links from RSS; no audio downloading, proxying, or account sync. */
export function createPodcastConnector(fetcher?: FeedFetcher, options: { readDeadlineMs?: number; readKind?: FeedReadKind } = {}): Connector {
  const rss = createRssConnector(fetcher, { maxBytes: PODCAST_FEED_BYTES, allowAudioEnclosureLinks: true, ...options });
  return {
    ...rss,
    id: 'podcast',
    name: 'Podcasts',
    description: 'Follow podcast episodes from public HTTPS RSS feeds, opening publisher pages or audio links.',
    syncDeadlineMs: feedDeadlineMs(PODCAST_FEED_BYTES) + 15_000,
  };
}

export const podcastConnector = createPodcastConnector();
