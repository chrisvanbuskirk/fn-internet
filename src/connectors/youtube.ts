import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { Connector, IncomingItem } from '../core/types.js';
import { createRssConnector, plainText } from './rss.js';
import type { FeedFetcher } from './http.js';
import { fetchApiJson, type ApiFetcher } from './api-http.js';
import { youtubeArtwork } from './images.js';
import { plainYoutubeDescription } from '../core/youtube-chapters.js';

const configSchema = z.object({
  channelId: z.string().length(24).regex(/^UC[A-Za-z0-9_-]{22}$/, 'Use the 24-character YouTube channel ID beginning with UC.').optional(),
  playlistId: z.string().min(10).max(100).regex(/^[A-Za-z0-9_-]+$/).optional(),
}).strict().refine(value => Boolean(value.channelId) !== Boolean(value.playlistId), 'Provide one public channel or playlist.');

/** How long to wait before asking YouTube's feed once more after a 404. */
export const YOUTUBE_FEED_RETRY_MS = 2_000;

/** Channel uploads via a core-supplied OAuth token, API key, or public RSS fallback. */
export function createYoutubeConnector(fetcher?: FeedFetcher, apiFetcher: ApiFetcher = fetchApiJson, retryMs = YOUTUBE_FEED_RETRY_MS): Connector {
  const rss = createRssConnector(fetcher);
  return {
    id: 'youtube',
    name: 'YouTube',
    description: 'Videos from imported subscriptions or channels you choose, using your connected account, an API key, or public RSS.',
    credentials: [{ id: 'youtube.apiKey', label: 'YouTube Data API key', required: false,
      description: 'Optional alternative for public channel lookup and uploads. Connecting your YouTube account also imports your subscriptions and needs no API key.',
      setupUrl: 'https://console.cloud.google.com/apis/credentials' }],
    configSchema,
    async sync(source, context) {
      const { channelId, playlistId } = configSchema.parse(source.config);
      const apiKey = context.credential?.('youtube.apiKey');
      if (apiKey || context.accessToken) {
        context.signal.throwIfAborted();
        const options = context.accessToken ? { signal: context.signal, bearerToken: context.accessToken, oauthProvider: 'youtube' as const } : { signal: context.signal, apiKey };
        const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
        const entries = (value: unknown): unknown[] => {
          const data = record(value);
          if (!Array.isArray(data.items)) throw new Error('YouTube returned an unexpected response.');
          return data.items;
        };
        let uploads = playlistId ?? (typeof source.cursor?.uploadsPlaylist === 'string' && /^[A-Za-z0-9_-]{10,100}$/.test(source.cursor.uploadsPlaylist) ? source.cursor.uploadsPlaylist : undefined);
        if (!uploads) {
          const channels = new URL('https://www.googleapis.com/youtube/v3/channels');
          channels.search = new URLSearchParams({ part: 'contentDetails', id: channelId! }).toString();
          const channel = record(entries(await apiFetcher(channels.href, options))[0]);
          const related = record(record(channel.contentDetails).relatedPlaylists);
          if (typeof related.uploads !== 'string' || !/^[A-Za-z0-9_-]{10,100}$/.test(related.uploads)) throw new Error('YouTube channel was not found or has no public uploads.');
          uploads = related.uploads;
        }
        const playlist = new URL('https://www.googleapis.com/youtube/v3/playlistItems');
        playlist.search = new URLSearchParams({ part: 'snippet,contentDetails,status', playlistId: uploads, maxResults: '20' }).toString();
        const items: IncomingItem[] = [];
        const seen = new Set<string>();
        const candidates = entries(await apiFetcher(playlist.href, options)).slice(0, 20);
        for (const value of candidates) {
          const entry = record(value);
          const snippet = record(entry.snippet);
          const details = record(entry.contentDetails);
          const videoId = details.videoId ?? record(snippet.resourceId).videoId;
          const title = plainText(snippet.title, 300);
          if (typeof videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(videoId) || !title || seen.has(videoId) || record(entry.status).privacyStatus === 'private') continue;
          seen.add(videoId);
          const date = details.videoPublishedAt ?? snippet.publishedAt;
          const timestamp = typeof date === 'string' ? Date.parse(date) : NaN;
          const summary = plainText(snippet.description, 1000);
          const fullDesc = plainYoutubeDescription(snippet.description, 100_000);
          const text = fullDesc && (fullDesc.text.length > summary.length || fullDesc.text.includes('\n')) ? fullDesc : undefined;
          const author = plainText(snippet.videoOwnerChannelTitle ?? snippet.channelTitle, 200);
          items.push({ externalId: `yt:video:${videoId}`, kind: 'video', title, url: `https://www.youtube.com/watch?v=${videoId}`,
            imageUrl: youtubeArtwork(snippet.thumbnails, videoId),
            ...(summary ? { summary } : {}),
            ...(text ? { text: text.text, ...(text.truncated ? { textTruncated: true } : {}) } : {}),
            ...(author ? { author } : {}),
            ...(Number.isFinite(timestamp) ? { publishedAt: new Date(timestamp).toISOString() } : {}) });
        }
        context.signal.throwIfAborted();
        return { items, ...(candidates.length > items.length ? { examined: candidates.length } : {}), cursor: { uploadsPlaylist: uploads } };
      }
      if (!channelId) throw new Error('Connect YouTube or add a YouTube Data API key in Connections to follow a public playlist.');
      const url = new URL('https://www.youtube.com/feeds/videos.xml');
      url.searchParams.set('channel_id', channelId);
      const read = () => rss.sync({ ...source, config: { url: url.href } }, context);
      // YouTube's feed answers 404 now and then for a channel that has one, so it's asked once more before that counts.
      const batch = await read().catch(async (error: unknown) => {
        if (!(error instanceof Error) || error.message !== 'Feed returned HTTP 404.') throw error;
        await sleep(retryMs, undefined, { signal: context.signal });
        return read();
      });
      return { ...batch, items: batch.items.map(({ textWhole: _textWhole, ...item }) => ({ ...item, kind: 'video' as const })) };
    },
  };
}

export const youtubeConnector = createYoutubeConnector();
