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
