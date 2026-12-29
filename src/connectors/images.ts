import { parseFeedUrl } from './http.js';
import { tagsNamed, withoutScripts } from './markup.js';

/** Image metadata is untrusted. Never admit credentials, private hosts or non-HTTPS schemes. */
export function imageUrl(value: unknown, base?: string): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) return undefined;
  try {
    const decoded = value.trim().replace(/&amp;/gi, '&');
    const url = new URL(decoded, base);
    url.hash = '';
    if (url.port && url.port !== '443') return undefined;
    // The core checks an image by running it through this again, so what comes out has to pass, or the whole feed fails.
    // Spaces can take an address past the limit, and an address that changes when read twice is no address.
    const href = parseFeedUrl(url.href).href;
    return href.length <= 4096 && !/&amp;/i.test(href) ? href : undefined;
  } catch { return undefined; }
}

export function youtubeImage(videoId: string): string | undefined {
  return /^[A-Za-z0-9_-]{11}$/.test(videoId) ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : undefined;
}

export function youtubeArtwork(thumbnails: unknown, videoId: string): string | undefined {
  const values = thumbnails && typeof thumbnails === 'object' ? thumbnails as Record<string, { url?: unknown }> : {};
  for (const size of ['maxres', 'standard', 'high', 'medium', 'default']) {
    const url = imageUrl(values[size]?.url);
    if (url) return url;
  }
  return youtubeImage(videoId);
}

/** rss-parser's custom media fields retain XML attributes in `$`. */
export function feedArtwork(value: unknown, base: string, depth = 0): string | undefined {
  if (depth > 4 || !value) return undefined;
  if (typeof value === 'string') return imageUrl(value, base);
  if (Array.isArray(value)) {
    for (const entry of value.slice(0, 20)) { const url = feedArtwork(entry, base, depth + 1); if (url) return url; }
    return undefined;
  }
  if (typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const attrs = record.$ && typeof record.$ === 'object' ? record.$ as Record<string, unknown> : record;
  if (typeof attrs.type === 'string' && !attrs.type.startsWith('image/')) return undefined;
  if (typeof attrs.medium === 'string' && attrs.medium !== 'image') return undefined;
  for (const candidate of [attrs.url, attrs.href, record.url, record.href, record.image, record['media:thumbnail'], record['media:content']]) {
    const url = feedArtwork(candidate, base, depth + 1); if (url) return url;
  }
  return undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const listOf = (value: unknown): unknown[] => value === undefined ? [] : (Array.isArray(value) ? value : [value]).slice(0, 20);

/** A picture this many pixels wide is enough for the reading pane. A wider one only costs more to fetch. */
const WIDE_ENOUGH = 800;

/**
 * The picture for an entry whose feed offers several, which is usually one picture in several sizes, often smallest
 * first, with a thumbnail beside them. The app draws the address it keeps as it is, so a 140 pixel one looks blurred.
 * It takes the first that's wide enough, and otherwise the widest. One with no width counts as enough, unless the feed
 * calls it a thumbnail. Undefined when the feed says nothing that helps to choose.
 */
export function largestArtwork(contents: unknown, thumbnails: unknown, group: unknown, base: string): string | undefined {
  const offered: { url: string; width: number | undefined; thumbnail: boolean }[] = [];
  const offer = (entry: unknown, thumbnail: boolean) => {
    const attrs = isRecord(entry) && isRecord(entry.$) ? entry.$ : undefined;
    const url = imageUrl(attrs?.url, base);
    if (!attrs || !url) return;
    // Media RSS lists videos and sound the same way, so a picture has to say it is one.
    if (!thumbnail && attrs.medium !== 'image' && !(typeof attrs.type === 'string' && attrs.type.startsWith('image/'))
      && (attrs.medium !== undefined || attrs.type !== undefined || !/\.(?:jpe?g|png|webp|gif|avif)$/i.test(new URL(url).pathname))) return;
    const width = Number.parseInt(String(attrs.width), 10);
    offered.push({ url, width: width > 0 ? width : undefined, thumbnail });
  };
  const all = [...listOf(contents), ...listOf(group).flatMap(entry => isRecord(entry) ? listOf(entry['media:content']) : [])];
  for (const entry of all) offer(entry, false);
  for (const entry of listOf(thumbnails)) offer(entry, true);
  for (const entry of [...all, ...listOf(group)]) if (isRecord(entry)) for (const inside of listOf(entry['media:thumbnail'])) offer(inside, true);
  const enough = offered.find(({ width, thumbnail }) => width === undefined ? !thumbnail : width >= WIDE_ENOUGH);
  if (enough) return enough.url;
  return offered.filter(({ width }) => width !== undefined).sort((one, other) => other.width! - one.width!)[0]?.url;
}

export function htmlArtwork(value: unknown, base: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  const html = withoutScripts(value.slice(0, 200_000));
  for (const tag of tagsNamed(html, 'img')) {
    const width = /\bwidth\s*=\s*["']?(\d+)/i.exec(tag);
    const height = /\bheight\s*=\s*["']?(\d+)/i.exec(tag);
    if ((width && Number(width[1]) <= 2) || (height && Number(height[1]) <= 2)) continue;
    const match = /\b(?:data-src|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(tag);
    const url = imageUrl(match?.[1] ?? match?.[2] ?? match?.[3], base);
    if (url) return url;
  }
  for (const tag of tagsNamed(html, 'video')) {
    const cover = imageUrl(/\bposter\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1], base);
    if (cover) return cover;
  }
  for (const tag of tagsNamed(html, 'iframe')) {
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    if (!src) continue;
    try {
      const url = new URL(src, base);
      if (url.protocol !== 'https:' || !['www.youtube.com', 'www.youtube-nocookie.com', 'youtube.com', 'youtube-nocookie.com'].includes(url.hostname)) continue;
      const id = /^\/embed\/([A-Za-z0-9_-]{11})(?:\/|$)/.exec(url.pathname)?.[1];
      if (id) return youtubeImage(id);
    } catch { /* Invalid embedded links have no artwork. */ }
  }
  return undefined;
}
