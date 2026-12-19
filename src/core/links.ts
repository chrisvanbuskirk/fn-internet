import type { PostDetails } from './posts.js';

const GLOBAL_TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'mc_cid', 'mc_eid', 'ref_src']);
const X_TRACKING_PARAMS = new Set(['s', 't']);
const PRIVATE_TLDS = ['.local', '.internal', '.lan', '.localhost', '.home.arpa'];

/** Normalizes a public http(s) URL for cross-medium link matching and blogroll aggregation. */
export function normalizeLink(raw: string | undefined | null): { canonical: string; host: string } | null {
  if (!raw || typeof raw !== 'string') return null;
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  const rawHost = url.hostname.toLowerCase();
  if (!rawHost || rawHost.endsWith('.') || !rawHost.includes('.') || rawHost === 'localhost' || /^(\d+\.){3}\d+$/.test(rawHost) || rawHost.includes(':')) return null;
  if (PRIVATE_TLDS.some(suffix => rawHost.endsWith(suffix))) return null;
  const host = rawHost.replace(/^www\./, '');
  if (!host.includes('.')) return null;
  // Normalize scheme and www. so http://www.example.com/a and https://example.com/a match in the link graph.
  url.protocol = 'https:';
  url.hostname = host;
  url.hash = '';
  const isX = host === 'x.com' || host === 'twitter.com';
  for (const key of [...url.searchParams.keys()]) {
    const lower = key.toLowerCase();
    if (lower.startsWith('utm_') || GLOBAL_TRACKING_PARAMS.has(lower) || (isX && X_TRACKING_PARAMS.has(lower))) {
      url.searchParams.delete(key);
    }
  }
  url.searchParams.sort();
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '') || '/';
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

/** Platform, aggregator, and URL-shortener hosts excluded from blogroll discovery suggestions. */
export const BLOGROLL_EXCLUDED_HOSTS: ReadonlySet<string> = new Set([
  'x.com', 'mobile.x.com', 'twitter.com', 'mobile.twitter.com', 't.co',
  'bsky.app', 'bsky.social', 'youtube.com', 'm.youtube.com', 'youtu.be',
  'bit.ly', 'tinyurl.com', 'ow.ly', 'buff.ly', 'dlvr.it', 'ift.tt', 'goo.gl', 'lnkd.in',
  'instagram.com', 'facebook.com', 'm.facebook.com', 'threads.net', 'tiktok.com',
  'reddit.com', 'old.reddit.com', 'redd.it', 'news.ycombinator.com', 'lobste.rs',
  'apple.co', 'podcasts.apple.com', 'open.spotify.com', 'spotify.com',
]);
