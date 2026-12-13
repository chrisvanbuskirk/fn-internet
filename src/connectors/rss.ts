import { z } from 'zod';
import type { Connector } from '../core/types.js';
import { readFeed, type FeedReadKind } from './feed-reader.js';
import { fetchFeed, parseFeedUrl, feedByteLimit, feedSizeError, WEBSITE_FEED_BYTES, type FeedFetcher } from './http.js';

export { plainText } from './markup.js';

const configSchema = z.object({
  url: z.string().max(8_192).refine(value => {
    try { parseFeedUrl(value); return true; } catch { return false; }
  }, 'Use a public HTTPS feed URL without credentials or a fragment.').transform(value => parseFeedUrl(value).href),
}).strict();

function cursorString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 1_024 && !/[\r\n\x00]/.test(value) ? value : undefined;
}

export function createRssConnector(fetcher: FeedFetcher = fetchFeed, options: { maxBytes?: number; allowAudioEnclosureLinks?: boolean; readDeadlineMs?: number | undefined; readKind?: FeedReadKind | undefined } = {}): Connector {
  const maxBytes = feedByteLimit(options.maxBytes);
  return {
    id: 'rss',
    name: 'RSS / Atom',
    description: 'Read public HTTPS RSS and Atom feeds with conditional refreshes.',
    configSchema,
    async sync(source, context) {
      const config = configSchema.parse(source.config);
      const tracksComments = source.connectorId === 'rss';
      const metadataCurrent = source.cursor?.imageMetadataVersion === 1
        && (!options.allowAudioEnclosureLinks || source.cursor?.podcastMetadataVersion === 2)
        && (!tracksComments || source.cursor?.commentsMetadataVersion === 1);
      context.signal.throwIfAborted();
      const response = await fetcher(config.url, {
        signal: context.signal,
        etag: metadataCurrent ? cursorString(source.cursor?.etag) : undefined,
        lastModified: metadataCurrent ? cursorString(source.cursor?.lastModified) : undefined,
        maxBytes,
      });
      context.signal.throwIfAborted();
      if (response.status === 304) return { items: [], notModified: true, cursor: source.cursor ?? {} };
      if (response.status !== 200) throw new Error(`Feed returned HTTP ${response.status}.`);
      if (Buffer.byteLength(response.body, 'utf8') > maxBytes) throw feedSizeError(maxBytes);
      const feed = await readFeed({ body: response.body, url: response.url, audioLinks: Boolean(options.allowAudioEnclosureLinks) }, { signal: context.signal, deadlineMs: options.readDeadlineMs, kind: options.readKind });
      const etag = cursorString(response.etag);
      const lastModified = cursorString(response.lastModified);
      return { items: feed.items, ...(feed.examined === undefined ? {} : { examined: feed.examined }), name: feed.name, ...(feed.podcastDiscovery ? { podcastDiscovery: feed.podcastDiscovery } : {}), ...(feed.imageUrl ? { imageUrl: feed.imageUrl } : {}), cursor: { imageMetadataVersion: 1, ...(tracksComments ? { commentsMetadataVersion: 1 } : {}), ...(options.allowAudioEnclosureLinks ? { podcastMetadataVersion: 2 } : {}), ...(etag ? { etag } : {}), ...(lastModified ? { lastModified } : {}) } };
    },
  };
}

export const rssConnector = createRssConnector(fetchFeed, { maxBytes: WEBSITE_FEED_BYTES });
