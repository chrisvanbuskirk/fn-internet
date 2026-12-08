import { parseFeedUrl } from '../connectors/http.js';

// Documented measurement prefixes. Publisher paths and signatures are opaque beyond a recognized prefix.
const analytics = new Map<string, RegExp>([
  ['dts.podtrac.com', /^\/redirect\.[a-z0-9]+\//i],
  ['www.podtrac.com', /^\/pts\/redirect\.[a-z0-9]+\//i],
  ['podtrac.com', /^\/pts\/redirect\.[a-z0-9]+\//i],
  ['prfx.byspotify.com', /^\/e\//],
  ['pdst.fm', /^\/e\//],
  ['pscrb.fm', /^\/rss\/p\//],
  ['verifi.podscribe.com', /^\/rss\/p\//],
  ['claritaspod.com', /^\/measure\//],
  ['mgln.ai', /^\/e\/[a-z0-9_-]+\//i],
  ['pfx.vpixl.com', /^\/[a-z0-9_-]+\//i],
  ['arttrk.com', /^\/p\/[a-z0-9_-]+\//i],
  ['tracking.swap.fm', /^\/track\/[a-z0-9_-]+\//i],
  ['s.gum.fm', /^\/s-[a-z0-9_-]+\//i],
  ['op3.dev', /^\/e(?:,pg=[a-f0-9-]+)?\//i],
  ['chtbl.com', /^\/track\/[a-z0-9_-]+\//i],
  ['chrt.fm', /^\/track\/[a-z0-9_-]+\//i],
  ['pdcn.co', /^\/e\//],
]);

/** Remove known measurement prefixes without resolving or contacting them. A recognized audio host needs a usable destination. */
export function podcastAddress(value: string, page = false): string | undefined {
  try {
    let url = new URL(value);
    for (let depth = 0; ; depth++) {
      const prefix = analytics.get(url.hostname.toLowerCase().replace(/\.$/, ''));
      if (!prefix) return depth ? url.href : value;
      const match = prefix.exec(url.pathname);
      if (!match) return page && depth === 0 ? value : undefined;
      if (depth === 16 || url.username || url.password || url.hash || !['https:', 'http:'].includes(url.protocol)) return undefined;
      // Slice the original query along with the path. Rebuilding searchParams can invalidate the audio host's signature.
      const target = url.href.slice(url.origin.length + match[0].length);
      const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(target);
      if (!hasScheme && !/^[^/\\?#@]+\//.test(target)) return undefined;
      url = parseFeedUrl(hasScheme ? target : `https://${target}`);
    }
  } catch { return undefined; }
}

/** Where an episode's audio can be fetched without a known measurement prefix, or nothing when only a tracker's own address is known. */
export function podcastAudio(podcast: { audioUrl?: string } | undefined): string | undefined {
  return podcast?.audioUrl ? podcastAddress(podcast.audioUrl) : undefined;
}

/**
 * Takes known prefixes off what an episode stores. An address in a form this doesn't know stays as the feed gave it:
 * playback and downloads still won't use it (`podcastAudio`), but nothing stored is lost if the list of forms grows,
 * and a library upgrade can never take an episode's only audio or link away.
 */
export function podcastLinks<T extends { url: string; imageUrl?: string; podcast?: { audioUrl?: string } }>(item: T): T {
  const original = item.podcast?.audioUrl;
  const audio = original ? podcastAddress(original) ?? original : undefined;
  const url = original === item.url ? audio! : podcastAddress(item.url, true) ?? item.url;
  const imageUrl = item.imageUrl && (podcastAddress(item.imageUrl) ?? item.imageUrl);
  if (url === item.url && audio === original && imageUrl === item.imageUrl) return item;
  const next = { ...item, url };
  if (imageUrl !== item.imageUrl) {
    if (imageUrl) next.imageUrl = imageUrl;
    else delete next.imageUrl;
  }
  if (audio !== original) {
    next.podcast = { ...item.podcast };
    if (audio) next.podcast.audioUrl = audio;
    else delete next.podcast.audioUrl;
  }
  return next;
}
