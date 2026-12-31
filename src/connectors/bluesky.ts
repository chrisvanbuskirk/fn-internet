import { z } from 'zod';
import { literalText } from '../core/channel-types.js';
import { usableLinks, type PostDetails, type PostLink, type PostMedia, type PostPerson } from '../core/posts.js';
import type { Connector, IncomingItem, IncomingThread, IncomingThreadNode, ThreadContext, ThreadTarget } from '../core/types.js';
import { fetchApiJson, ProviderBusyError, type ApiFetcher } from './api-http.js';
import { byteSpan, mediaTitle, oneLine, steadyImage, validDate, webAddress, withoutControls } from './post-text.js';

const handle = /^(?=.{3,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const did = /^did:(?:plc:[a-z2-7]{24}|web:[A-Za-z0-9._:%-]{1,240})$/;
export const blueskyDid = z.string().regex(did);
export const blueskyActor = z.string().trim().max(253).refine(value => handle.test(value) || did.test(value), 'Use a Bluesky handle or DID.');
/** What people type for a profile: `@name`, a bare `name`, or its address. A name with no domain is on Bluesky's own. */
export function blueskyActorFromInput(input: string): string {
  const text = input.trim();
  const name = (/^https:\/\/(?:www\.)?bsky\.app\/profile\/([^/?#]+)/i.exec(text)?.[1] ?? text).replace(/^@/, '');
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(name) ? `${name}.bsky.social` : name;
}
const configSchema = z.object({ actor:blueskyActor }).strict();
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

const POSTS_PER_SOURCE = 30;
// Someone mostly replying to strangers could fill a whole page, so it reads on, a little.
const ENOUGH_POSTS = 20;
const MOST_PAGES = 3;
const SENSITIVE_LABELS = new Set(['porn', 'sexual', 'nudity', 'graphic-media']);
const counted = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : undefined;

const labeled = (labels: unknown) => Array.isArray(labels) && labels.some(label => record(label) && SENSITIVE_LABELS.has(String(label.val)));

function personFrom(author: Record<string, unknown>): PostPerson | null {
  const id = typeof author.handle === 'string' && handle.test(author.handle) ? author.handle : typeof author.did === 'string' && did.test(author.did) ? author.did : null;
  if (!id) return null;
  const avatar = steadyImage(author.avatar);
  return { name: literalText(author.displayName, 200) || id.slice(0, 200), handle: id, ...(avatar ? { avatar } : {}) };
}

/** Links, mentions, and tags, which Bluesky marks by byte. Its text has no markup at all. */
function linksFrom(words: string, facets: unknown): PostLink[] {
  if (!Array.isArray(facets)) return [];
  const links: PostLink[] = [];
  for (const facet of facets.slice(0, 100)) {
    if (!record(facet) || !record(facet.index) || !Array.isArray(facet.features) || !record(facet.features[0])) continue;
    const span = byteSpan(words, facet.index.byteStart, facet.index.byteEnd);
    if (!span) continue;
    const feature = facet.features[0];
    if (feature.$type === 'app.bsky.richtext.facet#link') {
      const href = webAddress(feature.uri);
      if (href) links.push({ ...span, href, kind: 'link' });
    } else if (feature.$type === 'app.bsky.richtext.facet#mention' && typeof feature.did === 'string' && did.test(feature.did)) {
      links.push({ ...span, href: `https://bsky.app/profile/${encodeURIComponent(feature.did)}`, kind: 'mention' });
    } else if (feature.$type === 'app.bsky.richtext.facet#tag' && typeof feature.tag === 'string' && feature.tag.length <= 640) {
      links.push({ ...span, href: `https://bsky.app/hashtag/${encodeURIComponent(feature.tag)}`, kind: 'tag' });
    }
  }
  return usableLinks(words, links);
}

function mediaFrom(embed: Record<string, unknown>): PostMedia[] {
  if (Array.isArray(embed.images)) return embed.images.slice(0, 4).filter(record).map(entry => {
    const preview = steadyImage(entry.thumb);
    const alt = literalText(entry.alt, 2000);
    const ratio = record(entry.aspectRatio) ? entry.aspectRatio : {};
    return { kind: 'image' as const, ...(preview ? { preview } : {}), ...(alt ? { alt } : {}), ...(counted(ratio.width) && counted(ratio.height) ? { width: ratio.width as number, height: ratio.height as number } : {}) };
  });
  if (typeof embed.thumbnail === 'string' || typeof embed.playlist === 'string') {
    const preview = steadyImage(embed.thumbnail);
    const alt = literalText(embed.alt, 2000);
    return [{ kind: 'video', ...(preview ? { preview } : {}), ...(alt ? { alt } : {}) }];
  }
  return [];
}

function cardFrom(embed: Record<string, unknown>): PostDetails['card'] {
  const external = record(embed.external) ? embed.external : null;
  const url = webAddress(external?.uri);
  const title = literalText(external?.title, 300);
  if (!external || !url || !title) return undefined;
  const description = literalText(external.description, 600);
  const image = steadyImage(external.thumb);
  return { url, title, ...(description ? { description } : {}), ...(image ? { image } : {}) };
}

function quoteFrom(embed: Record<string, unknown>): PostDetails['quote'] {
  // A post can quote one directly, or beside its own pictures, and a blocked or missing one has no author.
  const outer = record(embed.record) ? embed.record : null;
  const quoted = outer && record(outer.record) ? outer.record : outer;
  if (!quoted || !record(quoted.author) || !record(quoted.value) || typeof quoted.uri !== 'string') return undefined;
  const author = personFrom(quoted.author);
  if (!author) return undefined;
  const words = withoutControls(typeof quoted.value.text === 'string' ? quoted.value.text : '').slice(0, 3000);
  const match = /^at:\/\/(did:[^/?#\s]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._:-]{1,512})$/.exec(quoted.uri);
  const inner = Array.isArray(quoted.embeds) && record(quoted.embeds[0]) ? quoted.embeds[0] : {};
  const at = validDate(quoted.value.createdAt);
  return { author, text: words, links: linksFrom(words, quoted.value.facets).slice(0, 50), media: mediaFrom(record(inner.media) ? inner.media : inner),
    ...(labeled(quoted.labels) ? { sensitive: true } : {}),
    ...(match ? { url: `https://bsky.app/profile/${encodeURIComponent(match[1]!)}/post/${encodeURIComponent(match[2]!)}` } : {}), ...(at ? { at } : {}) };
}

/** Why a post Bluesky says this one quotes can't be shown: it was deleted, or blocked or detached by someone. */
function quoteMissingFrom(embed: Record<string, unknown>): PostDetails['quoteUnavailable'] {
  const outer = record(embed.record) ? embed.record : null;
  const quoted = outer && record(outer.record) ? outer.record : outer;
  // Feeds, lists, and starter packs can be quoted too, and they aren't posts.
  if (!quoted || typeof quoted.uri !== 'string' || !/^at:\/\/[^/]+\/app\.bsky\.feed\.post\//.test(quoted.uri)) return undefined;
  if (quoted.notFound === true) return 'deleted';
  return quoted.blocked === true || quoted.detached === true ? 'withheld' : undefined;
}

const POST_URI = /^at:\/\/(did:[^/?#\s]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._:-]{1,512})$/;

/** One post as Bluesky's AppView shows it, checked and in the app's words, with nothing about how it was reached. */
function normalized(post: Record<string, unknown>) {
  if (typeof post.uri !== 'string' || post.uri.length > 2048 || !record(post.record) || typeof post.record.text !== 'string' || !record(post.author)) return null;
  const match = POST_URI.exec(post.uri);
  if (!match || !did.test(match[1]!) || post.author.did !== match[1]) return null;
  const author = personFrom(post.author);
  if (!author) return null;
  const words = withoutControls(post.record.text).slice(0, 10_000);
  const embed = record(post.embed) ? post.embed : {};
  const visual = record(embed.media) ? embed.media : embed;
  const media = mediaFrom(visual);
  const card = cardFrom(visual);
  const quote = quoteFrom(embed);
  const quoteUnavailable = quote ? undefined : quoteMissingFrom(embed);
  const line = oneLine(words) || mediaTitle(media) || card?.title || (quote ? oneLine(quote.text) : '');
  if (!line) return null;
  const firstImage = Array.isArray(visual.images) && record(visual.images[0]) ? visual.images[0] : {};
  const external = record(visual.external) ? visual.external : {};
  const sensitive = labeled(post.labels);
  const artwork = sensitive ? undefined : steadyImage(firstImage.thumb) ?? steadyImage(visual.thumbnail) ?? steadyImage(external.thumb);
  const details: PostDetails = {
    text: words, links: linksFrom(words, post.record.facets), author, media,
    ...(card ? { card } : {}), ...(quote ? { quote } : {}), ...(quoteUnavailable ? { quoteUnavailable } : {}),
    counts: { replies: counted(post.replyCount), reposts: counted(post.repostCount), likes: counted(post.likeCount), quotes: counted(post.quoteCount) },
    ...(sensitive ? { sensitive: true } : {}),
  };
  const postedAt = validDate(post.record.createdAt);
  return {
    externalId: post.uri, did: match[1]!, url: `https://bsky.app/profile/${encodeURIComponent(match[1]!)}/post/${encodeURIComponent(match[2]!)}`,
    post: details, line, isReply: record(post.record.reply), ...(artwork ? { artwork } : {}), ...(postedAt ? { postedAt } : {}),
  };
}

const THREAD_POST = 'app.bsky.feed.defs#threadViewPost';
const THREAD_GAPS = new Set(['app.bsky.feed.defs#notFoundPost', 'app.bsky.feed.defs#blockedPost']);

/**
 * The conversation around one post, through the same keyless AppView. It asks for no more than the limits, stops at
 * them whatever comes back, and visits each post once, so a reply that claims to be its own parent ends the walk.
 */
async function readThread(fetcher: ApiFetcher, { externalId }: ThreadTarget, { signal, limits }: ThreadContext): Promise<IncomingThread> {
  if (!POST_URI.test(externalId) || externalId.length > 2048) throw new Error('That is not a Bluesky post.');
  const url = new URL('https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread');
  url.searchParams.set('uri', externalId);
  url.searchParams.set('depth', String(limits.depth));
  url.searchParams.set('parentHeight', String(limits.ancestors));
  const response = await fetcher(url.href, { signal });
  signal.throwIfAborted();
  const root = record(response) ? response.thread : null;
  if (!record(root) || root.$type !== THREAD_POST || !record(root.post) || root.post.uri !== externalId) throw new Error('Bluesky returned a different conversation.');
  const seen = new Set<string>([externalId]);
  let posts = 0;
  let full = false;
  const node = (value: unknown, level: number): IncomingThreadNode | null => {
    if (!record(value)) return null;
    if (posts >= limits.posts) { full = true; return null; }
    const uri = record(value.post) ? value.post.uri : value.uri;
    if (typeof uri === 'string') {
      if (seen.has(uri)) return null;
      seen.add(uri);
    }
    if (THREAD_GAPS.has(String(value.$type)) || value.$type !== THREAD_POST || !record(value.post)) {
      posts++;
      return { kind: 'unavailable', ...(typeof uri === 'string' && POST_URI.test(uri) ? { externalId: uri } : {}), replies: [] };
    }
    const shown = normalized(value.post);
    posts++;
    if (!shown) return { kind: 'unavailable', replies: [] };
    const replies: IncomingThreadNode[] = [];
    if (level < limits.depth && Array.isArray(value.replies)) {
      for (const reply of value.replies.slice(0, limits.posts + 1)) {
        const child = node(reply, level + 1);
        if (child) replies.push(child);
      }
    }
    const said = shown.post.counts?.replies ?? 0;
    return { kind: 'post', externalId: shown.externalId, url: shown.url, ...(shown.postedAt ? { publishedAt: shown.postedAt } : {}), post: shown.post, replies,
      moreReplies: full || said > replies.length };
  };
  const ancestors: IncomingThreadNode[] = [];
  let parent: unknown = root.parent;
  let moreAncestors = false;
  while (record(parent) && ancestors.length < limits.ancestors) {
    const entry = node(parent, limits.depth);
    if (!entry) break;
    // Its replies are this conversation, so it has none of its own to show.
    ancestors.unshift(entry.kind === 'post' ? { ...entry, moreReplies: false } : entry);
    // A post that's still a reply goes back further than this load read.
    moreAncestors = entry.kind === 'post' && record(parent.post) && record(parent.post.record) && record(parent.post.record.reply) && !record(parent.parent);
    parent = parent.parent;
  }
  if (record(parent)) moreAncestors = true;
  const replies: IncomingThreadNode[] = [];
  if (Array.isArray(root.replies)) {
    for (const reply of root.replies.slice(0, limits.posts + 1)) {
      const child = node(reply, 1);
      if (child) replies.push(child);
    }
  }
  return { ancestors, moreAncestors, replies, full, notes: ["It's Bluesky's public view, so it can differ from what you see signed in."] };
}

/** Public author posts through Bluesky's keyless AppView; no account session required. */
export function createBlueskyConnector(fetcher: ApiFetcher = fetchApiJson): Connector {
  return {
    id: 'bluesky', name: 'Bluesky', description: 'Follow public Bluesky accounts by handle. No API key or account login is required.',
    configSchema,
    async sync(source, context) {
      const config = configSchema.parse(source.config);
      context.signal.throwIfAborted();
      const items: IncomingItem[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      // Their own picture, from a post of theirs or a repost they made. Collecting is free, and a follow check is daily.
      let avatarUrl: string | undefined;
      const theirs = (person: unknown) => record(person) && (person.did === config.actor
        || (typeof person.handle === 'string' && person.handle.toLowerCase() === config.actor.toLowerCase()));
      let examined = 0;
      const result = () => ({ items, ...(examined > items.length ? { examined } : {}), ...(avatarUrl ? { avatarUrl } : {}) });
      for (let page = 0; page < MOST_PAGES && items.length < ENOUGH_POSTS; page++) {
        const url = new URL('https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed');
        url.searchParams.set('actor', config.actor);
        url.searchParams.set('limit', String(POSTS_PER_SOURCE));
        url.searchParams.set('filter', 'posts_with_replies');
        url.searchParams.set('includePins', 'false');
        if (cursor) url.searchParams.set('cursor', cursor);
        let response: unknown;
        try { response = await fetcher(url.href, { signal: context.signal }); }
        catch (error) {
          // What the first page brought is still good.
          if (!page) throw error;
          return { ...result(), incomplete: true, ...(error instanceof ProviderBusyError ? { slowedDown: true } : {}) };
        }
        context.signal.throwIfAborted();
        if (!record(response) || response.error || !Array.isArray(response.feed)) {
          if (!page) throw new Error('Bluesky returned an invalid author feed.');
          return { ...result(), incomplete: true };
        }
        for (const entry of response.feed.slice(0, POSTS_PER_SOURCE)) {
          examined++;
          if (!record(entry) || !record(entry.post)) continue;
          if (!avatarUrl) {
            const by = record(entry.reason) && entry.reason.$type === 'app.bsky.feed.defs#reasonRepost' ? entry.reason.by : entry.post.author;
            if (theirs(by)) avatarUrl = steadyImage((by as Record<string, unknown>).avatar);
          }
          const shown = normalized(entry.post);
          if (!shown || seen.has(shown.externalId)) continue;
          const repost = record(entry.reason) && entry.reason.$type === 'app.bsky.feed.defs#reasonRepost' ? entry.reason : null;
          const reposter = repost && record(repost.by) ? personFrom(repost.by) : null;
          // Someone you follow is already collected, so a repost of them would show their post twice.
          if (repost && (!reposter || context.following?.has(shown.did))) continue;
          const parent = record(entry.reply) && record(entry.reply.parent) && record(entry.reply.parent.author) ? entry.reply.parent.author : null;
          // The way a home timeline does: a reply shows if you follow who it answers.
          if (!repost && shown.isReply && !(parent && typeof parent.did === 'string' && (parent.did === shown.did || context.following?.has(parent.did)))) continue;
          seen.add(shown.externalId);
          const parentPerson = parent ? personFrom(parent) : null;
          const publishedAt = repost ? validDate(repost.indexedAt) ?? shown.postedAt : shown.postedAt;
          const details: PostDetails = {
            ...shown.post,
            ...(reposter ? { repostedBy: reposter } : {}),
            ...(parentPerson ? { replyTo: { handle: parentPerson.handle, name: parentPerson.name } } : {}),
            ...(repost && shown.postedAt ? { postedAt: shown.postedAt } : {}),
          };
          items.push({ externalId: shown.externalId, kind: 'post', url: shown.url,
            title: shown.line.slice(0, 300), summary: shown.line.slice(0, 1000), author: `@${shown.post.author!.handle.slice(0, 199)}`,
            ...(shown.artwork ? { imageUrl: shown.artwork } : {}), ...(publishedAt ? { publishedAt } : {}), post: details });
        }
        const next = response.cursor;
        if (response.feed.length < POSTS_PER_SOURCE || typeof next !== 'string' || !next || next.length > 2048 || next === cursor) break;
        cursor = next;
      }
      return result();
    },
    thread: (target, context) => readThread(fetcher, target, context),
  };
}

export const blueskyConnector = createBlueskyConnector();
