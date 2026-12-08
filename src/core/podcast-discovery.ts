import { createHash } from 'node:crypto';
import type { RelatedShow, ShowCredits } from './types.js';
import { z } from 'zod';
import { parseFeedUrl } from '../connectors/http.js';

/** How long before a show's last read an episode can be published and still count as new. */
export const NEW_EPISODE_MARGIN_MS = 2 * 86_400_000;

const publicFeed = z.string().max(4096).refine(value => {
  try { return parseFeedUrl(value).href === value; } catch { return false; }
});
export const showCredits = z.strictObject({
  hosts: z.array(z.strictObject({ name: z.string().min(1).max(128), profile: publicFeed.optional() })).max(20),
  recommendations: z.array(z.strictObject({ url: publicFeed, title: z.string().max(200) })).max(30),
});
export interface DiscoverySource { id: string; name: string; url: string; aliases: string[]; hosts: ShowCredits['hosts'] }
export const EMPTY_CREDITS: ShowCredits = { hosts: [], recommendations: [] };

const hostKey = (name: string) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

/** Publisher order first, then other followed shows with a matching credited host. Listing never reads a feed. */
export function relatedShows(id: string, credits: ShowCredits, sources: DiscoverySource[]) {
  const known = new Map<string, DiscoverySource>();
  for (const source of sources) {
    for (const url of [source.url, ...source.aliases]) known.set(url, source);
  }
  const rows = new Map<string, RelatedShow & { url: string }>();
  for (const entry of credits.recommendations) {
    const source = known.get(entry.url);
    const key = source?.url ?? entry.url;
    if (source?.id === id || rows.has(key)) continue;
    const site = new URL(entry.url).host;
    rows.set(key, {
      id: createHash('sha256').update(entry.url).digest('hex'), site, url: entry.url,
      name: source?.name || entry.title || site, sourceId: source?.id ?? null, publisher: true, hosts: [],
    });
  }
  for (const source of sources) {
    if (source.id === id) continue;
    const shared = [...new Set(credits.hosts.filter(host => source.hosts.some(other =>
      host.profile && other.profile ? host.profile === other.profile : hostKey(host.name) === hostKey(other.name)
    )).map(host => host.name))];
    if (!shared.length) continue;
    const row = rows.get(source.url);
    if (row) row.hosts = shared;
    else if (rows.size < 80) rows.set(source.url, { id: source.id, site: null, url: source.url, name: source.name, sourceId: source.id, publisher: false, hosts: shared });
  }
  return [...rows.values()];
}

/** Desktop surfaces get show names and a count. Publisher episode titles, markup and directional controls stay out. */
export function releaseNotice(shows: { name: string; count: number }[]) {
  if (!shows.length) return null;
  const count = shows.reduce((sum, show) => sum + show.count, 0);
  const names = shows.slice(0, 2).map(show => [...show.name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, 55).join('') || 'Podcast');
  const title = names.join(', ') + (shows.length > 2 ? ` and ${shows.length - 2} more` : '');
  return { title, body: count === 1 ? '1 new episode' : `${count} new episodes` };
}
