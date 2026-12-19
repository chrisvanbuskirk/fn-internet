import type { PostDetails } from './posts.js';

const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'mc_cid', 'mc_eid', 'ref_src', 's', 't']);

/** Normalizes a public http(s) URL for cross-medium link matching and blogroll aggregation. */
export function normalizeLink(raw: string | undefined | null): { canonical: string; host: string } | null {
  if (!raw || typeof raw !== 'string') return null;
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (!host || host === 'localhost' || /^(\d+\.){3}\d+$/.test(host) || host.includes(':')) return null;
  url.hash = '';
  url.hostname = url.hostname.toLowerCase();
  for (const key of [...url.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (lower.startsWith('utm_') || TRACKING_PARAMS.has(lower)) url.searchParams.delete(key);
  }
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) url.pathname = url.pathname.slice(0, -1);
  return { canonical: url.href, host };
}

/** Extracts every normalized public link carried by an item (its own URL, comments URL, and social post links/cards). */
export function extractItemLinks(item: { url?: string | null; commentsUrl?: string | null; post?: PostDetails | null }): { canonical: string; host: string }[] {
  const found = new Map<string, { canonical: string; host: string }>();
  const add = (raw: string | undefined | null) => {
    const norm = normalizeLink(raw);
    if (norm && !found.has(norm.canonical)) found.set(norm.canonical, norm);
  };
  add(item.url);
  add(item.commentsUrl);
  const visitPost = (post: PostDetails | undefined | null) => {
    if (!post) return;
    if (Array.isArray(post.links)) for (const link of post.links) if (link?.kind === 'link') add(link.href);
    add(post.card?.url);
  };
  visitPost(item.post);
  if (item.post?.quote) {
    if (Array.isArray(item.post.quote.links)) for (const link of item.post.quote.links) if (link?.kind === 'link') add(link.href);
    add(item.post.quote.url);
  }
  return [...found.values()];
}

/** Platform / URL-shortener hosts excluded from blogroll discovery suggestions. */
export const BLOGROLL_EXCLUDED_HOSTS: ReadonlySet<string> = new Set([
  'x.com', 'twitter.com', 't.co', 'bsky.app', 'bsky.social', 'youtube.com', 'youtu.be',
  'bit.ly', 'tinyurl.com', 'ow.ly', 'buff.ly', 'dlvr.it', 'ift.tt', 'goo.gl', 'lnkd.in',
  'instagram.com', 'facebook.com', 'threads.net', 'tiktok.com', 'reddit.com', 'redd.it',
  'apple.co', 'podcasts.apple.com', 'open.spotify.com', 'spotify.com',
]);
