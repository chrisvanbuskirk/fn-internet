import { z } from 'zod';
import { literalText } from '../core/channel-types.js';
import type { Connector, IncomingItem, IncomingThread, IncomingThreadNode, IncomingThreadPost } from '../core/types.js';
import { MEDIA_COST_MICROS, PICTURES_PER_POST, POST_COST_MICROS, USER_COST_MICROS } from '../core/x-feed.js';
import { fetchApiJson, ProviderRefusedError, type ApiFetcher } from './api-http.js';
import { imageUrl } from './images.js';
import { steadyImage } from './post-text.js';
import { indexXMedia, normalizeXTweet } from './x-home.js';

const username = z.string().trim().regex(/^[A-Za-z0-9_]{1,15}$/).transform(value => value.toLowerCase());
const configSchema = z.object({ username, limit: z.number().int().min(5).max(20).default(10) }).strict();
const id = /^[0-9]{1,19}$/;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: string) => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();

/**
 * Hard caps and worst-case cost ceiling for one explicit X conversation load (target + parent/quote + up to 10 recent replies):
 * each post, who wrote it, and up to four pictures, which X bills too.
 */
export const X_THREAD_MAX_REPLIES = 10;
export const X_THREAD_MAX_POSTS = 13;
export const X_THREAD_MAX_MICROS = X_THREAD_MAX_POSTS * (POST_COST_MICROS + USER_COST_MICROS + PICTURES_PER_POST * MEDIA_COST_MICROS);
/** What X bills for what a load returned. Pictures are counted once each, as X does within a day. */
const threadBill = (posts: number, users: number, pictures: number) =>
  Math.min(X_THREAD_MAX_MICROS, posts * POST_COST_MICROS + users * USER_COST_MICROS + pictures * MEDIA_COST_MICROS);

const TWEET_FIELDS = 'author_id,created_at,conversation_id,in_reply_to_user_id,referenced_tweets,attachments,public_metrics,entities,note_tweet,possibly_sensitive';
const USER_FIELDS = 'name,username,profile_image_url';
const MEDIA_FIELDS = 'url,preview_image_url,type,alt_text,width,height';

interface XUser { name: string; handle: string; avatar?: string }

function collectUsers(raw: unknown, out: Map<string, XUser>): number {
  if (!Array.isArray(raw)) return 0;
  let count = 0;
  for (const entry of raw) {
    if (!record(entry) || typeof entry.id !== 'string' || !id.test(entry.id)) continue;
    count++;
    const handle = typeof entry.username === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(entry.username) ? entry.username : '';
    const name = literalText(entry.name, 200) || (handle ? `@${handle}` : 'X user');
    const avatar = steadyImage(entry.profile_image_url);
    out.set(entry.id, { name, handle, ...(avatar ? { avatar } : {}) });
  }
  return count;
}

function referencedId(entry: Record<string, unknown>, type: 'replied_to' | 'quoted'): string | undefined {
  if (!Array.isArray(entry.referenced_tweets)) return undefined;
  for (const ref of entry.referenced_tweets) {
    if (record(ref) && ref.type === type && typeof ref.id === 'string' && id.test(ref.id)) return ref.id;
  }
  return undefined;
}

function toThreadPost(
  entry: Record<string, unknown>,
  usersById: ReadonlyMap<string, XUser>,
  mediaByKey: ReadonlyMap<string, readonly Record<string, unknown>[]>,
  replies: IncomingThreadNode[],
  moreReplies: boolean,
): IncomingThreadPost {
  const tweetId = String(entry.id);
  const author = typeof entry.author_id === 'string' ? usersById.get(entry.author_id) : undefined;
  const { post, publishedAt } = normalizeXTweet(entry, mediaByKey, author);
  const url = author?.handle ? `https://x.com/${author.handle}/status/${tweetId}` : `https://x.com/i/status/${tweetId}`;
  return { kind: 'post', externalId: tweetId, url, ...(publishedAt ? { publishedAt } : {}), post, replies, moreReplies };
}

/** Bounded author posts, authorized by the account OAuth connection or an optional app token. */
export function createXConnector(fetcher: ApiFetcher = fetchApiJson): Connector {
  return {
    id: 'x', name: 'X', description: 'Posts from X accounts you choose or import from your follows. Connect your account or use a developer bearer token. X charges for API reads.',
    configSchema,
    credentials: [{ id: 'x.bearerToken', label: 'X bearer token', required: true,
      description: 'Optional alternative to OAuth above (you do not need both). Lets you follow individual public @handles by hand, but cannot import who you follow or use your shared X timeline.',
      setupUrl: 'https://console.x.com/' }],
    async sync(source, context) {
      const config = configSchema.parse(source.config);
      context.signal.throwIfAborted();
      const bearerToken = context.accessToken ?? context.credential('x.bearerToken');
      if (!bearerToken) throw new Error('Connect your X account or add a developer bearer token in Settings.');
      let userId = source.cursor?.username === config.username && typeof source.cursor.userId === 'string' && id.test(source.cursor.userId) ? source.cursor.userId : undefined;
      if (!userId) {
        const user = await fetcher(`https://api.x.com/2/users/by/username/${config.username}`, { signal: context.signal, bearerToken });
        if (!record(user) || !record(user.data) || typeof user.data.id !== 'string' || !id.test(user.data.id)) throw new Error('X returned an invalid account response.');
        userId = user.data.id;
      }
      context.signal.throwIfAborted();
      const url = new URL(`https://api.x.com/2/users/${userId}/tweets`);
      url.searchParams.set('max_results', String(config.limit));
      url.searchParams.set('tweet.fields', 'created_at,attachments');
      url.searchParams.set('expansions', 'attachments.media_keys');
      url.searchParams.set('media.fields', 'url,preview_image_url');
      url.searchParams.set('exclude', 'retweets,replies');
      const previousId = source.cursor?.username === config.username && source.cursor.userId === userId && typeof source.cursor.sinceId === 'string' && id.test(source.cursor.sinceId) ? source.cursor.sinceId : undefined;
      if (previousId) url.searchParams.set('since_id', previousId);
      const response = await fetcher(url.href, { signal: context.signal, bearerToken });
      context.signal.throwIfAborted();
      if (!record(response) || response.errors || (response.data !== undefined && !Array.isArray(response.data))) throw new Error('X returned an invalid posts response.');
      if (response.data === undefined && (!record(response.meta) || response.meta.result_count !== 0)) throw new Error('X returned an invalid posts response.');
      const items: IncomingItem[] = [];
      const media = record(response.includes) && Array.isArray(response.includes.media) ? response.includes.media : [];
      const seen = new Set<string>();
      let sinceId = previousId;
      const candidates = (Array.isArray(response.data) ? response.data : []).slice(0, config.limit);
      for (const entry of candidates) {
        if (!record(entry) || typeof entry.id !== 'string' || !id.test(entry.id) || typeof entry.text !== 'string' || seen.has(entry.id)) continue;
        const body = text(entry.text);
        if (!body) continue;
        seen.add(entry.id);
        const date = typeof entry.created_at === 'string' ? new Date(entry.created_at) : null;
        const keys = record(entry.attachments) && Array.isArray(entry.attachments.media_keys) ? entry.attachments.media_keys : [];
        const attachment = media.find(value => record(value) && keys.includes(value.media_key));
        const artwork = record(attachment) ? imageUrl(attachment.url) ?? imageUrl(attachment.preview_image_url) : undefined;
        items.push({ externalId: entry.id, kind: 'post', url: `https://x.com/${config.username}/status/${entry.id}`,
          title: body.slice(0, 300), summary: body.slice(0, 1000), author: `@${config.username}`,
          ...(artwork ? { imageUrl: artwork } : {}),
          ...(date && Number.isFinite(date.getTime()) ? { publishedAt: date.toISOString() } : {}) });
        if (!sinceId || BigInt(entry.id) > BigInt(sinceId)) sinceId = entry.id;
      }
      return { items, ...(candidates.length > items.length ? { examined: candidates.length } : {}), cursor: { username: config.username, userId, ...(sinceId ? { sinceId } : {}) } };
    },
    async thread(target, context): Promise<IncomingThread> {
      const tweetId = target.externalId.trim();
      if (!id.test(tweetId)) throw new Error('That is not an X post.');
      context.signal.throwIfAborted();
      if (!context.accessToken) throw new Error('Connect your X account or add a developer bearer token in Settings.');

      // Call 1: fetch the target post plus its immediate parent and/or quoted post (at most 3 tweets and 3 users).
      const lookupUrl = new URL(`https://api.x.com/2/tweets/${tweetId}`);
      lookupUrl.search = new URLSearchParams({
        'tweet.fields': TWEET_FIELDS,
        expansions: 'author_id,referenced_tweets.id,referenced_tweets.id.author_id,attachments.media_keys',
        'user.fields': USER_FIELDS,
        'media.fields': MEDIA_FIELDS,
      }).toString();
      const lookup = await fetcher(lookupUrl.href, { signal: context.signal, bearerToken: context.accessToken, oauthProvider: 'x' });
      context.signal.throwIfAborted();
      if (!record(lookup) || !record(lookup.data) || typeof lookup.data.id !== 'string' || !id.test(lookup.data.id)) {
        throw new Error('X returned an invalid post response.');
      }
      if (lookup.data.id !== tweetId) throw new Error('X returned a different conversation.');

      const usersById = new Map<string, XUser>();
      const mediaByKey = new Map<string, Record<string, unknown>[]>();
      const tweetsById = new Map<string, Record<string, unknown>>();
      const targetTweet = lookup.data;
      tweetsById.set(tweetId, targetTweet);

      let billedPosts = 1;
      let billedUsers = 0;
      if (record(lookup.includes)) {
        billedUsers += collectUsers(lookup.includes.users, usersById);
        indexXMedia(lookup.includes.media, mediaByKey);
        if (Array.isArray(lookup.includes.tweets)) {
          for (const extra of lookup.includes.tweets.slice(0, 2)) {
            if (!record(extra) || typeof extra.id !== 'string' || !id.test(extra.id) || typeof extra.text !== 'string') continue;
            billedPosts++;
            if (!tweetsById.has(extra.id)) tweetsById.set(extra.id, extra);
          }
        }
      }

      const conversationId = typeof targetTweet.conversation_id === 'string' && id.test(targetTweet.conversation_id)
        ? targetTweet.conversation_id
        : tweetId;

      // Call 2: fetch up to X_THREAD_MAX_REPLIES recent conversation posts without referenced_tweets expansion so billing stays capped.
      const extraNotes: string[] = [];
      let full = false;
      const searchUrl = new URL('https://api.x.com/2/tweets/search/recent');
      searchUrl.search = new URLSearchParams({
        query: `conversation_id:${conversationId}`,
        max_results: String(X_THREAD_MAX_REPLIES),
        'tweet.fields': TWEET_FIELDS,
        expansions: 'author_id,attachments.media_keys',
        'user.fields': USER_FIELDS,
        'media.fields': MEDIA_FIELDS,
      }).toString();
      try {
        const search = await fetcher(searchUrl.href, { signal: context.signal, bearerToken: context.accessToken, oauthProvider: 'x' });
        context.signal.throwIfAborted();
        if (record(search)) {
          if (record(search.includes)) {
            billedUsers += collectUsers(search.includes.users, usersById);
            indexXMedia(search.includes.media, mediaByKey);
          }
          const rows = Array.isArray(search.data) ? search.data.slice(0, X_THREAD_MAX_REPLIES) : [];
          for (const row of rows) {
            if (!record(row) || typeof row.id !== 'string' || !id.test(row.id) || typeof row.text !== 'string') continue;
            billedPosts++;
            if (!tweetsById.has(row.id)) tweetsById.set(row.id, row);
          }
          if (record(search.meta) && typeof search.meta.next_token === 'string' && search.meta.next_token) {
            extraNotes.push(`Only the ${X_THREAD_MAX_REPLIES} most recent replies are shown.`);
          }
        }
      } catch (error) {
        if (error instanceof ProviderRefusedError && error.status === 403) {
          extraNotes.push('Your X API plan did not allow reading recent replies.');
        } else {
          // Call 1 already reached X; attach its billed cost so Threads.fetch settles Call 1 accurately instead of treating Call 2 neverConnected as 0.
          const call1Micros = threadBill(billedPosts, billedUsers, mediaByKey.size);
          if (error instanceof Error) Object.assign(error, { billedMicros: call1Micros });
          throw error;
        }
      }

      // Build ancestors walking replied_to upward from the target post, oldest first.
      const ancestors: IncomingThreadNode[] = [];
      const ancestorIds = new Set<string>([tweetId]);
      let moreAncestors = false;
      let cursorParent = referencedId(targetTweet, 'replied_to');
      while (cursorParent && ancestors.length < context.limits.ancestors) {
        if (ancestorIds.has(cursorParent)) break;
        const parentTweet = tweetsById.get(cursorParent);
        if (!parentTweet) { moreAncestors = true; break; }
        ancestorIds.add(cursorParent);
        ancestors.unshift(toThreadPost(parentTweet, usersById, mediaByKey, [], false));
        cursorParent = referencedId(parentTweet, 'replied_to');
      }
      if (cursorParent && !ancestorIds.has(cursorParent)) moreAncestors = true;

      // Capture the quoted post if Call 1 expanded it.
      const quotedId = referencedId(targetTweet, 'quoted');
      const quotedTweet = quotedId && quotedId !== tweetId ? tweetsById.get(quotedId) : undefined;
      const quoted = quotedTweet ? toThreadPost(quotedTweet, usersById, mediaByKey, [], false) : undefined;

      // Build reply tree chronologically by tweet ID.
      const excluded = new Set<string>(ancestorIds);
      if (quotedId && quotedId !== tweetId && referencedId(quotedTweet ?? {}, 'replied_to') !== tweetId) {
        excluded.add(quotedId);
      }
      const candidates = [...tweetsById.values()]
        .filter(entry => typeof entry.id === 'string' && !excluded.has(entry.id))
        .sort((a, b) => {
          const left = BigInt(String(a.id));
          const right = BigInt(String(b.id));
          return left < right ? -1 : left > right ? 1 : 0;
        });

      const childrenByParent = new Map<string, Record<string, unknown>[]>();
      for (const candidate of candidates) {
        const parentId = referencedId(candidate, 'replied_to');
        if (!parentId) continue;
        const bucket = childrenByParent.get(parentId) ?? [];
        bucket.push(candidate);
        childrenByParent.set(parentId, bucket);
      }

      const used = new Set<string>(excluded);
      let keptCount = ancestors.length + (quoted ? 1 : 0);
      const buildNode = (entry: Record<string, unknown>, level: number): IncomingThreadPost | null => {
        const entryId = String(entry.id);
        if (used.has(entryId)) return null;
        if (keptCount >= context.limits.posts) { full = true; return null; }
        used.add(entryId);
        keptCount++;
        const childEntries = level < context.limits.depth ? (childrenByParent.get(entryId) ?? []) : [];
        const children: IncomingThreadNode[] = [];
        for (const child of childEntries) {
          const built = buildNode(child, level + 1);
          if (built) children.push(built);
        }
        const metrics = record(entry.public_metrics) ? entry.public_metrics : {};
        const saidReplies = Number.isSafeInteger(metrics.reply_count) ? Number(metrics.reply_count) : 0;
        return toThreadPost(entry, usersById, mediaByKey, children, saidReplies > children.length);
      };

      const replies: IncomingThreadNode[] = [];
      for (const direct of childrenByParent.get(tweetId) ?? []) {
        const built = buildNode(direct, 1);
        if (built) replies.push(built);
      }
      // When viewing the root conversation post, include recent conversation replies whose intermediate parent was outside the 10-post window.
      if (tweetId === conversationId) {
        for (const candidate of candidates) {
          if (used.has(String(candidate.id))) continue;
          const built = buildNode(candidate, 1);
          if (built) replies.push(built);
        }
      }

      const billedMicros = threadBill(billedPosts, billedUsers, mediaByKey.size);
      return {
        ancestors,
        moreAncestors,
        ...(quoted ? { quoted } : {}),
        replies,
        full,
        billedMicros,
        notes: ['X only returns replies from the last 7 days.', ...extraNotes],
      };
    },
  };
}

export const xConnector = createXConnector();
