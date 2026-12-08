import { fetchApiJson, type ApiFetcher, type ApiFetchOptions } from './api-http.js';
import { plainText } from './rss.js';
import type { FoundFeed } from '../core/types.js';

export const YOUTUBE_MAX_ROWS = 25;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** The person's own way in: a connected account, or their Data API key. */
export type YoutubeAuth = { bearerToken: string; oauthProvider: 'youtube' } | { apiKey: string };

/** The one address a found channel is added by. It's YouTube's own feed for the channel, and only its ID is ever read back. */
export function youtubeChannelFeed(channelId: string): string {
  return `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
}

/** The channel ID in one of those addresses, or null for anything else, however close. */
export function youtubeChannelFromFeed(value: string): string | null {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.hostname !== 'www.youtube.com' || url.pathname !== '/feeds/videos.xml' || url.username || url.password || url.port || url.hash) return null;
  const id = url.searchParams.get('channel_id');
  return [...url.searchParams.keys()].length === 1 && id && CHANNEL_ID.test(id) ? id : null;
}

/** One of YouTube's channel rows, or nothing. Thumbnails stay behind, so no address from the answer is ever fetched. */
export function youtubeChannel(value: unknown): FoundFeed | null {
  const row = record(value);
  const snippet = record(row.snippet);
  const id = record(row.id).channelId ?? snippet.channelId;
  if (typeof id !== 'string' || !CHANNEL_ID.test(id)) return null;
  const name = plainText(snippet.title ?? snippet.channelTitle, 200);
  if (!name) return null;
  const description = plainText(snippet.description, 200);
  return { id, name, feedUrl: youtubeChannelFeed(id), ...(description ? { description } : {}) };
}

export function youtubeChannels(response: unknown, limit = YOUTUBE_MAX_ROWS): FoundFeed[] {
  const rows = record(response).items;
  if (!Array.isArray(rows)) throw new Error('YouTube returned an unexpected response.');
  const channels = new Map<string, FoundFeed>();
  for (const row of rows.slice(0, 1_000)) {
    const channel = youtubeChannel(row);
    if (channel && !channels.has(channel.id)) channels.set(channel.id, channel);
    if (channels.size >= limit) break;
  }
  return [...channels.values()];
}

export interface YoutubeSearch { term: string; auth: YoutubeAuth; limit?: number; signal: AbortSignal; fetcher?: ApiFetcher }

/**
 * Sends these words to YouTube's channel search, with the person's own account or key. No country goes with them.
 * The key goes in a header, never the address.
 */
export async function searchYoutubeChannels({ term, auth, limit = YOUTUBE_MAX_ROWS, signal, fetcher = fetchApiJson }: YoutubeSearch): Promise<FoundFeed[]> {
  const rows = Math.min(limit, YOUTUBE_MAX_ROWS);
  const url = new URL('https://www.googleapis.com/youtube/v3/search');
  url.search = new URLSearchParams({ part: 'snippet', type: 'channel', q: term, maxResults: String(rows), safeSearch: 'moderate' }).toString();
  return youtubeChannels(await fetcher(url.href, { signal, ...auth } satisfies ApiFetchOptions), rows);
}

/** The channel's name from YouTube, read before it's added, or null when YouTube has no such public channel. */
export async function lookUpYoutubeChannel({ channelId, auth, signal, fetcher = fetchApiJson }: { channelId: string; auth: YoutubeAuth; signal: AbortSignal; fetcher?: ApiFetcher }): Promise<string | null> {
  if (!CHANNEL_ID.test(channelId)) return null;
  const url = new URL('https://www.googleapis.com/youtube/v3/channels');
  url.search = new URLSearchParams({ part: 'snippet', id: channelId }).toString();
  const rows = record(await fetcher(url.href, { signal, ...auth } satisfies ApiFetchOptions)).items;
  if (rows !== undefined && !Array.isArray(rows)) throw new Error('YouTube returned an unexpected response.');
  const row = record(rows?.[0]);
  return row.id === channelId ? plainText(record(row.snippet).title, 200) || null : null;
}
