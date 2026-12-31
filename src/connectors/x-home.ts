import { decodeEntities, literalText } from '../core/channel-types.js';
import { MAX_POST_MEDIA, usableLinks, type PostDetails, type PostLink, type PostMedia } from '../core/posts.js';
import { fetchApiJson, type ApiFetcher } from './api-http.js';
import { oneLine, steadyImage, validDate, webAddress, withoutControls } from './post-text.js';
import type { IncomingItem } from '../core/types.js';

const record = (value: unknown): Record<string,unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string,unknown> : {};
const id = (value: unknown): value is string => typeof value === 'string' && /^[0-9]{1,19}$/.test(value);
const counted = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined;
const MEDIA_KINDS = new Map<string, PostMedia['kind']>([['photo', 'image'], ['video', 'video'], ['animated_gif', 'gif']]);

/**
 * A post's words with its short addresses replaced by real ones. X's positions don't always match its escaped text,
 * so each piece is found in the text itself, in the order X gives them.
 */
export function xWords(raw: string, entities: Record<string,unknown>, quotedId: string | undefined) {
  const pieces: { start: number; find: string; show: string | null; href?: string; kind?: PostLink['kind'] }[] = [];
  let card: PostDetails['card'];
  let quotesUrl: string | undefined;
  const list = (name: string) => Array.isArray(entities[name]) ? (entities[name] as unknown[]).slice(0, 100).map(record) : [];
  for (const entry of list('urls')) {
    if (typeof entry.url !== 'string' || !entry.url) continue;
    const href = webAddress(entry.expanded_url) ?? webAddress(entry.url);
    const start = Number(entry.start) || 0;
    if (entry.media_key !== undefined) { pieces.push({ start, find: entry.url, show: null }); continue; }
    if (quotedId && href && new RegExp(`/status(?:es)?/${quotedId}(?:[/?#]|$)`).test(href)) { quotesUrl = href; pieces.push({ start, find: entry.url, show: null }); continue; }
    pieces.push({ start, find: entry.url, show: typeof entry.display_url === 'string' ? entry.display_url : href ?? entry.url, ...(href ? { href, kind: 'link' as const } : {}) });
    const title = literalText(entry.title, 300);
    if (!card && href && title) {
      const description = literalText(entry.description, 600);
      const images = Array.isArray(entry.images) ? entry.images.map(record) : [];
      const image = steadyImage(images[0]?.url);
      card = { url: href, title, ...(description ? { description } : {}), ...(image ? { image } : {}) };
    }
  }
  for (const entry of list('mentions')) if (typeof entry.username === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(entry.username)) pieces.push({ start: Number(entry.start) || 0, find: `@${entry.username}`, show: `@${entry.username}`, href: `https://x.com/${entry.username}`, kind: 'mention' });
  for (const entry of list('hashtags')) if (typeof entry.tag === 'string' && entry.tag.length <= 200) pieces.push({ start: Number(entry.start) || 0, find: `#${entry.tag}`, show: `#${entry.tag}`, href: `https://x.com/hashtag/${encodeURIComponent(entry.tag)}`, kind: 'tag' });
  pieces.sort((a, b) => a.start - b.start);
  let text = '';
  let from = 0;
  const links: PostLink[] = [];
  const words = (value: string) => withoutControls(decodeEntities(value));
  for (const piece of pieces) {
    const at = raw.indexOf(piece.find, from);
    if (at < 0) continue;
    text += words(raw.slice(from, at));
    from = at + piece.find.length;
    if (piece.show === null) continue;
    const start = text.length;
    text += words(piece.show);
    if (piece.href && piece.kind) links.push({ start, end: text.length, href: piece.href, kind: piece.kind });
  }
  text = (text + words(raw.slice(from))).trimEnd().slice(0, 10_000);
  // A long post's entities can leave the quote out, but it's still that post.
  const quote = quotesUrl ?? (quotedId ? `https://x.com/i/status/${quotedId}` : undefined);
  return { text, links: usableLinks(text, links), ...(card ? { card } : {}), ...(quote ? { quotesUrl: quote } : {}) };
}

/** Groups expanded X media objects by media_key while preserving multiple entries for a key. */
export function indexXMedia(raw: unknown, out = new Map<string, Record<string, unknown>[]>()) {
  if (!Array.isArray(raw)) return out;
  for (const rawMedia of raw) {
    const entry = record(rawMedia);
    if (typeof entry.media_key !== 'string') continue;
    const bucket = out.get(entry.media_key);
    if (bucket) bucket.push(entry);
    else out.set(entry.media_key, [entry]);
  }
  return out;
}

/** Normalizes a raw X API v2 tweet object (with expanded media and optional author user) into our PostDetails shape. */
export function normalizeXTweet(
  entry: Record<string, unknown>,
  mediaByKey: ReadonlyMap<string, readonly Record<string, unknown>[]>,
  author?: { name: string; handle: string; avatar?: string },
): { post: PostDetails; artwork?: string; publishedAt?: string; line: string } {
  const keys = record(entry.attachments).media_keys;
  const attachments = Array.isArray(keys)
    ? [...new Set(keys)].flatMap(key => typeof key === 'string' ? (mediaByKey.get(key) ?? []) : []).slice(0, MAX_POST_MEDIA)
    : [];
  const artwork = steadyImage(attachments[0]?.url) ?? steadyImage(attachments[0]?.preview_image_url);
  const long = record(entry.note_tweet);
  const referenced = Array.isArray(entry.referenced_tweets) ? entry.referenced_tweets.map(record) : [];
  const quotedId = referenced.find(value => value.type === 'quoted' && id(value.id))?.id as string | undefined;
  const parsed = xWords(typeof long.text === 'string' && long.text ? long.text : String(entry.text ?? ''), record(typeof long.text === 'string' && long.text ? long.entities : entry.entities), quotedId);
  const postMedia = attachments.map((value): PostMedia => {
    const preview = steadyImage(value.url) ?? steadyImage(value.preview_image_url);
    const alt = literalText(value.alt_text, 2000);
    return { kind: MEDIA_KINDS.get(String(value.type)) ?? 'image', ...(preview ? { preview } : {}), ...(alt ? { alt } : {}), ...(counted(value.width) && counted(value.height) ? { width: value.width as number, height: value.height as number } : {}) };
  });
  const metrics = record(entry.public_metrics);
  const line = oneLine(parsed.text);
  const sensitive = entry.possibly_sensitive === true;
  const publishedAt = validDate(entry.created_at);
  const post: PostDetails = {
    ...parsed,
    ...(author ? { author } : {}),
    media: postMedia,
    counts: { replies: counted(metrics.reply_count), reposts: counted(metrics.retweet_count), likes: counted(metrics.like_count), quotes: counted(metrics.quote_count) },
    ...(sensitive ? { sensitive: true } : {}),
  };
  return { post, ...(artwork && !sensitive ? { artwork } : {}), ...(publishedAt ? { publishedAt } : {}), line };
}

export async function fetchXHome(accountId: string, token: string, limit: number, sinceId: string | null, api: ApiFetcher = fetchApiJson) {
  if (!id(accountId) || !Number.isInteger(limit) || limit < 5 || limit > 100 || (sinceId !== null && !id(sinceId))) throw new Error('Invalid X timeline request.');
  const url = new URL(`https://api.x.com/2/users/${accountId}/timelines/reverse_chronological`);
  url.search = new URLSearchParams({ max_results: String(limit), exclude: 'retweets,replies', 'tweet.fields': 'author_id,created_at,attachments,public_metrics,entities,note_tweet,referenced_tweets,possibly_sensitive', expansions: 'attachments.media_keys', 'media.fields': 'url,preview_image_url,type,alt_text,width,height' }).toString();
  if (sinceId) url.searchParams.set('since_id', sinceId);
  const response = record(await api(url.href, { bearerToken: token, oauthProvider: 'x', signal: AbortSignal.timeout(15_000) }));
  const rows = response.data === undefined && record(response.meta).result_count === 0 ? [] : response.data;
  if (response.errors || response.error || !Array.isArray(rows) || rows.length > limit) throw new Error('X returned an invalid timeline.');
  const mediaByKey = indexXMedia(record(response.includes).media);
  const seen = new Set<string>();
  const items: { authorId: string; item: IncomingItem }[] = [];
  let newest = sinceId;
  for (const raw of rows) {
    const entry = record(raw);
    if (!id(entry.id) || !id(entry.author_id) || typeof entry.text !== 'string' || seen.has(entry.id)) throw new Error('X returned an invalid post identity.');
    seen.add(entry.id);
    if (!newest || BigInt(entry.id) > BigInt(newest)) newest = entry.id;
    const { post, artwork, publishedAt, line } = normalizeXTweet(entry, mediaByKey);
    const title = line.slice(0,300) || post.media.find(value => value.alt)?.alt?.slice(0,300) || 'X post';
    items.push({ authorId: entry.author_id, item: { externalId: entry.id, url: `https://x.com/i/status/${entry.id}`, title, summary: line.slice(0,1000) || title, kind: 'post',
      ...(publishedAt ? { publishedAt } : {}), ...(artwork ? { imageUrl: artwork } : {}), post } });
  }
  // X bills each picture it includes, once, however many posts carry it.
  return { items, returned: rows.length, billedMedia: mediaByKey.size, newestId: newest, hasMore: Boolean(record(response.meta).next_token) };
}

/** What a quoted post can be on X, without who wrote it, which comes from who you follow or a lookup of its own. */
export interface XQuotedPost { authorId: string; quote: Omit<NonNullable<PostDetails['quote']>, 'author'> }
/** Why X wouldn't give a quoted post: it was deleted, or it's from an account that only its followers can read. */
export type XQuoteMissing = 'deleted' | 'private';
const MAX_QUOTE_CHARS = 3000;
const QUOTE_FIELDS = 'author_id,created_at,attachments,entities,note_tweet,possibly_sensitive';

const idList = (ids: readonly string[]) => {
  if (!ids.length || ids.length > 100 || new Set(ids).size !== ids.length || !ids.every(id)) throw new Error('Invalid X lookup request.');
  return ids.join(',');
};

/** The posts in a lookup X couldn't give, by why. Anything else it complains about leaves the post to ask for again. */
function missingFrom(errors: unknown, asked: ReadonlySet<string>) {
  const missing = new Map<string, XQuoteMissing>();
  if (!Array.isArray(errors)) return missing;
  for (const raw of errors.slice(0, 200)) {
    const entry = record(raw);
    const which = typeof entry.resource_id === 'string' ? entry.resource_id : entry.value;
    if (typeof which !== 'string' || !asked.has(which) || typeof entry.type !== 'string') continue;
    if (entry.type.endsWith('/resource-not-found')) missing.set(which, 'deleted');
    else if (entry.type.endsWith('/not-authorized-for-resource')) missing.set(which, 'private');
  }
  return missing;
}

/**
 * Quoted posts by their IDs, with their words, links, and pictures. X bills each post it returns and each picture, and
 * nothing for who wrote them, which this doesn't ask for. A quoted post that quotes another keeps that one as a link.
 */
export async function fetchXQuotedPosts(ids: readonly string[], token: string, api: ApiFetcher = fetchApiJson) {
  const url = new URL('https://api.x.com/2/tweets');
  url.search = new URLSearchParams({ ids: idList(ids), 'tweet.fields': QUOTE_FIELDS, expansions: 'attachments.media_keys', 'media.fields': 'url,preview_image_url,type,alt_text,width,height' }).toString();
  const response = record(await api(url.href, { bearerToken: token, oauthProvider: 'x', signal: AbortSignal.timeout(15_000) }));
  const rows = response.data ?? [];
  if (response.error || !Array.isArray(rows) || rows.length > ids.length) throw new Error('X returned an invalid post lookup.');
  const asked = new Set(ids);
  const media = Array.isArray(record(response.includes).media) ? record(response.includes).media as unknown[] : [];
  const mediaByKey = indexXMedia(media);
  const posts = new Map<string, XQuotedPost>();
  for (const raw of rows) {
    const entry = record(raw);
    if (!id(entry.id) || !asked.has(entry.id) || !id(entry.author_id) || typeof entry.text !== 'string' || posts.has(entry.id)) throw new Error('X returned an invalid post identity.');
    // Its own quote isn't read, so the link to it stays in its words.
    const { post, publishedAt } = normalizeXTweet({ ...entry, referenced_tweets: undefined }, mediaByKey);
    const text = post.text.slice(0, MAX_QUOTE_CHARS).trimEnd();
    const links = post.links.filter(link => link.end <= text.length).slice(0, 50);
    posts.set(entry.id, { authorId: entry.author_id, quote: { text, links, media: post.media, ...(publishedAt ? { at: publishedAt } : {}), ...(post.sensitive ? { sensitive: true } : {}) } });
  }
  const missing = missingFrom(response.errors, asked);
  for (const found of posts.keys()) missing.delete(found);
  // X charges for each distinct picture it includes, whichever post it belongs to.
  return { posts, missing, billedPosts: rows.length, billedMedia: mediaByKey.size };
}

/** People by their IDs: a name, a handle, and a picture. X bills each one it returns. */
export async function fetchXUsers(ids: readonly string[], token: string, api: ApiFetcher = fetchApiJson) {
  const url = new URL('https://api.x.com/2/users');
  url.search = new URLSearchParams({ ids: idList(ids), 'user.fields': 'name,username,profile_image_url' }).toString();
  const response = record(await api(url.href, { bearerToken: token, oauthProvider: 'x', signal: AbortSignal.timeout(15_000) }));
  const rows = response.data ?? [];
  if (response.error || !Array.isArray(rows) || rows.length > ids.length) throw new Error('X returned an invalid people lookup.');
  const asked = new Set(ids);
  const people = new Map<string, PostDetails['author'] & {}>();
  for (const raw of rows) {
    const entry = record(raw);
    if (!id(entry.id) || !asked.has(entry.id) || people.has(entry.id)) throw new Error('X returned an invalid person.');
    if (typeof entry.username !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(entry.username)) continue;
    const avatar = steadyImage(entry.profile_image_url);
    people.set(entry.id, { name: literalText(entry.name, 200) || entry.username, handle: entry.username, ...(avatar ? { avatar } : {}) });
  }
  // Someone X says isn't there, or won't show, such as a suspended account.
  const missing = new Set([...missingFrom(response.errors, asked).keys()].filter(person => !people.has(person)));
  return { people, missing, billedUsers: rows.length };
}
