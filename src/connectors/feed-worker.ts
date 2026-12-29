import { createHash } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
// @ts-expect-error rss-parser publishes no types for this file.
import parserUtils from 'rss-parser/lib/utils.js';
import Parser from 'rss-parser';
import type { IncomingItem } from '../core/types.js';
import type { FeedRead, FeedReadJob, FeedReadReply } from './feed-reader.js';
import { articleUrl } from './http.js';
import { feedArtwork, htmlArtwork, largestArtwork } from './images.js';
import { articleText, firstTitle, plainText, stopsEarly } from './markup.js';
import { plainYoutubeDescription } from '../core/youtube-chapters.js';
import { podcastAddress, podcastLinks } from '../core/podcast-audio.js';
import { podcastDetails, type PodcastDetails } from '../core/podcast-types.js';
import { parseFeedUrl } from './http.js';

/** Runs on a worker thread, in a process started by feed-reader.ts. It is the only place a feed's XML gets parsed. */

const MOST_ITEMS = 1_000;
/** The most of one article that is kept whole. The core cuts at the same place, and this saves sending more across. */
const MOST_TEXT = 100_000;

// rss-parser makes a plain-text copy of each item with a regular expression that takes quadratic time on hostile text.
// Nothing here reads that copy, so it doesn't get made.
parserUtils.getSnippet = () => '';

type Entry = { id?: string; author?: string; 'content:encoded'?: string; [key: string]: unknown };

const parser = new Parser<Record<string, unknown>, Entry>({
  customFields: {
    feed: ['itunes:image', 'media:thumbnail', 'podcast:podroll',
      // @ts-expect-error rss-parser's channel field type omits keepArray, which its channel parser supports.
      ['podcast:person', 'podcastPeople', { keepArray: true }]],
    // An RSS item's description, kept under a name of its own, is how an RSS item is told from an Atom entry: the
    // parser files both a description and an Atom entry's content under `content`.
    item: ['id', ['description', 'rssDescription'], 'media:thumbnail', 'media:content', 'media:group', 'itunes:image',
      // Every size of an entry's picture. Without keepArray only the first is kept, which is often the smallest.
      ['media:thumbnail', 'mediaThumbnails', { keepArray: true }], ['media:content', 'mediaContents', { keepArray: true }], 'podcast:chapters', ['podcast:transcript', 'podcastTranscripts', { keepArray: true }]] },
  xml2js: {
    // rss-parser converts Atom dates before returning entries; discard invalid dates first.
    valueProcessors: [(value: string, name: string) =>
      ['published', 'updated'].includes(name) && !Number.isFinite(Date.parse(value)) ? '' : value],
  },
});

function stableId(value: unknown, fallback: string): string {
  const id = typeof value === 'string' && value.trim() ? value.trim() : fallback;
  return id.length <= 2_048 ? id : `sha256:${createHash('sha256').update(id).digest('hex')}`;
}

const dateOf = (entry: { isoDate?: unknown; pubDate?: unknown }): number => {
  const date = entry.isoDate ?? entry.pubDate;
  return typeof date === 'string' ? Date.parse(date) : NaN;
};

/** Optional podcast fields never make an otherwise usable episode fail. All XML work stays in this process. */
function podcastOf(entry: Record<string, any>, base: string): PodcastDetails {
  const address = (value: unknown) => { try { return typeof value === 'string' ? parseFeedUrl(new URL(value, base).href).href : undefined; } catch { return undefined; } };
  const enclosure = entry.enclosure;
  const audioUrl = /^audio\/[a-z0-9.+-]+$/i.test(String(enclosure?.type)) ? address(enclosure?.url) : undefined;
  const parts = String(entry.itunes?.duration ?? '').split(':').map(Number);
  const seconds = parts.length <= 3 && parts.every(value => Number.isFinite(value) && value >= 0) ? parts.reduce((sum, value) => sum * 60 + value, 0) : 0;
  const transcripts = (Array.isArray(entry.podcastTranscripts) ? entry.podcastTranscripts : []).slice(0, 5).flatMap((value: any) => {
    const attrs = value?.$ ?? value;
    const parsed = podcastDetails.shape.transcripts.element.safeParse({ url: address(attrs?.url), type: attrs?.type, ...(typeof attrs?.language === 'string' ? { language: attrs.language } : {}) });
    return parsed.success ? [parsed.data] : [];
  });
  const chaptersUrl = address(entry['podcast:chapters']?.$?.url);
  const bytes = Number(enclosure?.length);
  return { transcripts, ...(audioUrl ? { audioUrl, mime: String(enclosure.type).toLowerCase(), ...(Number.isSafeInteger(bytes) && bytes > 0 && bytes <= 10_000_000_000 ? { bytes } : {}) } : {}),
    ...(seconds > 0 && seconds <= 604800 ? { duration: seconds } : {}), ...(chaptersUrl ? { chaptersUrl } : {}),
    notes: plainText(entry['content:encoded'] ?? entry.content ?? entry.summary ?? entry.contentSnippet, 16000) };
}

/**
 * The end of the list the newest entries are on. It goes by position, because an entry with no usable date can still be
 * the newest one. Which way the list runs comes from most of its neighbours, so one pinned trailer can't turn it round.
 */
function newest<T extends { isoDate?: unknown; pubDate?: unknown }>(entries: T[]): T[] {
  if (entries.length <= MOST_ITEMS) return entries;
  let rising = 0;
  let falling = 0;
  let last = NaN;
  for (const entry of entries) {
    const at = dateOf(entry);
    if (!Number.isFinite(at)) continue;
    if (at > last) rising += 1;
    else if (at < last) falling += 1;
    last = at;
  }
  return rising > falling ? entries.slice(-MOST_ITEMS) : entries.slice(0, MOST_ITEMS);
}

/**
 * What the feed calls itself. The parser keeps only the text of a title with markup in it, so `<b>My</b> Show` comes
 * back as ` Show`, and an Atom xhtml title not as text at all. This looks at the channel's own title in the XML too, and
 * uses it when it says at least what the parser found. If it doesn't, it may be some other title, and the parser wins.
 */
function feedName(body: string, parsed: unknown): string {
  const entries = /<(?:item|entry)[\s>/]/i.exec(body)?.index ?? body.length;
  let head = body.slice(0, entries);
  const image = /<image[\s>]/i.exec(head);
  const imageEnd = image ? /<\/image\s*>/i.exec(head) : null;
  if (image && imageEnd) head = head.slice(0, image.index) + head.slice(imageEnd.index);
  const written = plainText(firstTitle(head)?.replace(/<!\[CDATA\[|\]\]>/gi, ''), 200);
  const found = plainText(parsed, 200);
  return written.includes(found) ? written : found;
}

function showDiscovery(feed: Record<string, any>) {
  const hosts = new Map<string, { name: string; profile?: string }>();
  for (const person of feed.podcastPeople ?? []) {
    const role = String(person?.$?.role ?? 'host').trim().toLowerCase();
    if (!['host', 'co-host', 'cohost'].includes(role)) continue;
    const name = plainText(typeof person === 'string' ? person : person?._, 128);
    if (!name) continue;
    let profile: string | undefined;
    if (typeof person?.$?.href === 'string' && person.$.href.length <= 4096) {
      try { const href = parseFeedUrl(person.$.href).href; if (href.length <= 4096) profile = href; } catch { /* The credit still names a host. */ }
    }
    hosts.set(profile ?? name.toLowerCase(), { name, ...(profile ? { profile } : {}) });
    if (hosts.size === 20) break;
  }
  const entries = feed['podcast:podroll']?.['podcast:remoteItem'];
  const recommendations = new Map<string, { url: string; title: string }>();
  for (const entry of Array.isArray(entries) ? entries : []) {
    const attrs = entry?.$;
    if (typeof attrs?.feedUrl !== 'string' || attrs.feedUrl.length > 4096 || (attrs.medium && attrs.medium !== 'podcast')) continue;
    try {
      const url = parseFeedUrl(attrs.feedUrl).href;
      if (url.length <= 4096 && !recommendations.has(url)) recommendations.set(url, { url, title: plainText(attrs.title, 200) });
    } catch { /* A publisher can list a GUID alone or an unusable address. */ }
    if (recommendations.size === 30) break;
  }
  return { hosts: [...hosts.values()], recommendations: [...recommendations.values()] };
}

function mediaGroupDescription(group: unknown): string | undefined {
  if (!group || typeof group !== 'object') return undefined;
  const raw = (group as Record<string, unknown>)['media:description'];
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) {
    const first = raw[0];
    if (typeof first === 'string') return first;
    if (first && typeof first === 'object' && typeof (first as Record<string, unknown>)._ === 'string') return (first as Record<string, string>)._;
  }
  return undefined;
}

function hasDisallowedDeclaration(body: string): boolean {
  // Strip closed CDATA sections so article code blocks quoting `<!DOCTYPE html>` do not break valid feeds,
  // while still rejecting XML prolog DTDs and any `<!DOCTYPE` / `<!ENTITY` declarations outside CDATA.
  const withoutCdata = body.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  return /<!DOCTYPE|<!ENTITY/i.test(withoutCdata);
}

async function read({ body, url: base, audioLinks }: FeedReadJob): Promise<FeedRead> {
  if (hasDisallowedDeclaration(body)) throw new Error('Feed document types and custom entities are not supported.');
  const feed = await parser.parseString(body);
  const items: IncomingItem[] = [];
  const seen = new Set<string>();
  const entries = newest(feed.items);
  for (const entry of entries) {
    const title = plainText(entry.title, 300);
    const audioLink = audioLinks && typeof entry.enclosure?.type === 'string' && /^audio\/[a-z0-9.+-]+$/i.test(entry.enclosure.type.trim())
      ? articleUrl(entry.enclosure.url, base) : undefined;
    const originalUrl = articleUrl(entry.link, base) ?? audioLink;
    if (!title || !originalUrl) continue;
    const externalId = stableId(entry.guid ?? entry.id, originalUrl);
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    const mediaDesc = audioLinks ? undefined : mediaGroupDescription(entry['media:group']);
    const isYoutubeFeed = /^https?:\/\/(?:www\.)?youtube\.com\//i.test(base);
    const rawSummary = plainText(entry['content:encoded'] ?? entry.content ?? entry.summary ?? entry.contentSnippet ?? mediaDesc, 1_000);
    // What the feed carries of the article: content:encoded, an Atom entry's content, or an RSS description. It's kept
    // only when it says more than the summary does, or has paragraphs the summary ran together. A podcast's notes are
    // kept as its notes. For YouTube Atom feeds, media:group/media:description holds the line-broken description; for
    // other feeds, any media:description goes through articleText so HTML tags are always stripped.
    const rawBody = entry['content:encoded'] ?? entry.content;
    const whole = audioLinks ? undefined
      : rawBody ? articleText(rawBody, MOST_TEXT)
        : mediaDesc ? (isYoutubeFeed ? plainYoutubeDescription(mediaDesc, MOST_TEXT) : articleText(mediaDesc, MOST_TEXT))
          : undefined;
    const text = whole && (whole.text.length > rawSummary.length || whole.text.includes('\n')) ? whole : undefined;
    // It's called the whole article only when that's clear: it came from where feeds put whole articles, which an RSS
    // description or media:description isn't, none of it was cut, and it doesn't end the way an excerpt does. Anything
    // else is kept as what the feed carries, so the article itself stays on offer.
    const fromArticle = Boolean(rawBody) && (typeof entry['content:encoded'] === 'string' || entry.rssDescription === undefined);
    const textWhole = Boolean(text) && fromArticle && !text!.truncated && !stopsEarly(text!.text);
    const author = plainText(entry.creator ?? entry.author, 200);
    const timestamp = dateOf(entry);
    const year = new Date(timestamp).getUTCFullYear();
    const episode = audioLinks ? podcastLinks({ url: originalUrl, podcast: podcastOf(entry, base) }) : { url: originalUrl };
    const { url } = episode;
    const rawCommentsUrl = audioLinks ? undefined : articleUrl(entry.comments, base);
    const commentsUrl = rawCommentsUrl && rawCommentsUrl !== url ? rawCommentsUrl : undefined;
    const summary = commentsUrl && rawSummary.toLowerCase() === 'comments' ? '' : rawSummary;
    const artwork = largestArtwork(entry.mediaContents, entry.mediaThumbnails, entry['media:group'], url)
      ?? feedArtwork(entry['media:thumbnail'], url) ?? feedArtwork(entry['media:content'], url)
      ?? feedArtwork(entry['media:group'], url) ?? feedArtwork(entry.itunes, url)
      ?? feedArtwork(entry['itunes:image'], url) ?? feedArtwork(entry.enclosure, url)
      ?? htmlArtwork(entry['content:encoded'] ?? entry.content ?? entry.summary, url);
    const imageUrl = audioLinks && artwork ? podcastAddress(artwork) ?? artwork : artwork;
    items.push({
      externalId, ...episode, ...(commentsUrl ? { commentsUrl } : {}), title, kind: 'article',
      ...(summary ? { summary } : {}),
      ...(text ? { text: text.text, ...(text.truncated ? { textTruncated: true } : {}), ...(textWhole ? { textWhole: true } : {}) } : {}),
      ...(author ? { author } : {}),
      ...(imageUrl ? { imageUrl } : {}),
      ...(Number.isFinite(timestamp) && year >= 0 && year <= 9999 ? { publishedAt: new Date(timestamp).toISOString() } : {}),
    });
  }
  const artwork = feedArtwork(feed.image, base) ?? feedArtwork(feed.itunes, base)
    ?? feedArtwork(feed['itunes:image'], base) ?? feedArtwork(feed['media:thumbnail'], base);
  const podcastFeed = audioLinks && (Object.keys(feed.itunes ?? {}).length > 0 || feed.items.some(entry => /^audio\//i.test(entry.enclosure?.type ?? '')));
  return { name: feedName(body, feed.title), items, ...(entries.length > items.length ? { examined: entries.length } : {}), ...(audioLinks ? { podcastDiscovery: showDiscovery(feed) } : {}), ...(podcastFeed ? { podcastFeed: true } : {}), ...(artwork ? { imageUrl: artwork } : {}) };
}

const reply = (message: FeedReadReply) => parentPort?.postMessage(message);
read(workerData as FeedReadJob).then(
  feed => reply({ read: feed }),
  (error: unknown) => reply({ refused: error instanceof Error ? error.message.slice(0, 300) : 'The app could not read that feed.' }),
);
