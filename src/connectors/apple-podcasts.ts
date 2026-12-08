import { fetchApiJson, ProviderRefusedError, type ApiFetcher } from './api-http.js';
import { parseFeedUrl } from './http.js';
import { plainText } from './rss.js';
import type { FoundFeed } from '../core/types.js';

export const APPLE_MAX_ROWS = 25;
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** Apple's address is untrusted and can be plain HTTP. Only one that could be public HTTPS is kept, and fetching it checks the rest. */
function feedAddress(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) return null;
  try { return parseFeedUrl(value.trim().replace(/^http:\/\//i, 'https://')).href; } catch { return null; }
}

/** One of Apple's rows, or nothing. Its artwork stays behind, because Apple only allows that for promoting its own store. */
export function appleShow(value: unknown): FoundFeed | null {
  const row = record(value);
  const id = row.collectionId;
  if (row.kind !== 'podcast' || !Number.isSafeInteger(id) || (id as number) <= 0) return null;
  const name = plainText(row.collectionName, 200);
  if (!name) return null;
  const author = plainText(row.artistName, 200);
  const genre = plainText(row.primaryGenreName, 60);
  const episodes = row.trackCount;
  return {
    id: String(id), name, feedUrl: feedAddress(row.feedUrl),
    ...(author ? { author } : {}),
    ...(genre ? { genre } : {}),
    ...(Number.isSafeInteger(episodes) && (episodes as number) >= 0 ? { episodes: episodes as number } : {}),
  };
}

export function appleShows(response: unknown, limit = APPLE_MAX_ROWS): FoundFeed[] {
  const rows = record(response).results;
  if (!Array.isArray(rows)) throw new Error('Apple returned an unexpected response.');
  const shows = new Map<string, FoundFeed>();
  for (const row of rows.slice(0, 1_000)) {
    const show = appleShow(row);
    if (show && !shows.has(show.id)) shows.set(show.id, show);
    if (shows.size >= limit) break;
  }
  return [...shows.values()];
}

export interface AppleSearch { term: string; country: string; limit?: number; signal: AbortSignal; fetcher?: ApiFetcher }

/** Sends these words and the country to Apple. No key, account, or cookie goes with them. */
export async function searchApplePodcasts({ term, country, limit = APPLE_MAX_ROWS, signal, fetcher = fetchApiJson }: AppleSearch): Promise<FoundFeed[]> {
  const rows = Math.min(limit, APPLE_MAX_ROWS);
  const url = new URL('https://itunes.apple.com/search');
  url.search = new URLSearchParams({ media: 'podcast', entity: 'podcast', term, country, limit: String(rows) }).toString();
  return appleShows(await fetcher(url.href, { signal }), rows);
}

/** IDs from Apple's older top-shows feed, in chart order. It's the one feed that filters by genre, and it carries no feed address. A chart with none means the feed has changed. */
export function appleChartIds(response: unknown, limit = APPLE_MAX_ROWS): string[] {
  const entry = record(record(response).feed).entry;
  // A chart of one isn't a list here.
  const entries: unknown[] = Array.isArray(entry) ? entry : entry ? [entry] : [];
  const ids = new Set<string>();
  for (const row of entries.slice(0, 1_000)) {
    const id = record(record(record(row).id).attributes)['im:id'];
    if (typeof id === 'string' && /^[0-9]{1,15}$/.test(id)) ids.add(id);
    if (ids.size >= limit) break;
  }
  if (!ids.size) throw new Error('Apple returned an unexpected response.');
  return [...ids];
}

export interface AppleTop { country: string; genreId?: string; limit?: number; signal: AbortSignal; fetcher?: ApiFetcher }

/** A chart, then a lookup of its shows for their feeds. Only the country and the genre go out. A lookup missing most of them counts as a failure. */
export async function topApplePodcasts({ country, genreId, limit = APPLE_MAX_ROWS, signal, fetcher = fetchApiJson }: AppleTop): Promise<{ feeds: FoundFeed[]; complete: boolean }> {
  const rows = Math.min(limit, APPLE_MAX_ROWS);
  const chart = `https://itunes.apple.com/${country.toLowerCase()}/rss/toppodcasts/limit=${rows}${genreId ? `/genre=${genreId}` : ''}/json`;
  const ids = appleChartIds(await fetcher(chart, { signal }), rows);
  const lookup = `https://itunes.apple.com/lookup?id=${ids.join(',')}&entity=podcast&country=${country}`;
  const shows = new Map(appleShows(await fetcher(lookup, { signal }), rows).map(show => [show.id, show]));
  const feeds = ids.flatMap(id => shows.get(id) ?? []);
  if (feeds.length < Math.ceil(ids.length / 2)) throw new Error('Apple returned an unexpected response.');
  return { feeds, complete: feeds.length === ids.length };
}

/** Whether Apple has a catalog for a country. It asks for something fixed, so a 400 can only be about the country, and no one's words go with it. */
export async function appleCoversCountry({ country, signal, fetcher = fetchApiJson }: { country: string; signal: AbortSignal; fetcher?: ApiFetcher }): Promise<boolean> {
  const url = new URL('https://itunes.apple.com/search');
  url.search = new URLSearchParams({ media: 'podcast', entity: 'podcast', term: 'podcast', country, limit: '1' }).toString();
  try {
    await fetcher(url.href, { signal });
    return true;
  } catch (error) {
    if (error instanceof ProviderRefusedError && error.status === 400) return false;
    throw error;
  }
}
