import { z } from 'zod';
import { literalText, validRows } from '../core/channel-types.js';
import { usableLinks, type PostDetails, type PostMedia, type PostPerson } from '../core/posts.js';
import type { Connector, IncomingItem, IncomingThread, IncomingThreadNode, ThreadContext, ThreadTarget } from '../core/types.js';
import { fetchApiJson, type ApiFetcher } from './api-http.js';
import { ProviderBusyError } from './api-http.js';
import { htmlPost, mediaTitle, oneLine, steadyImage, validDate, webAddress } from './post-text.js';

const POSTS_PER_SOURCE = 40;
// Someone mostly replying to strangers could fill a whole page, so it reads on, a little.
const ENOUGH_POSTS = 20;
const MOST_PAGES = 3;
const FOLLOWS_PER_PAGE = 80;
const accountNumber = z.string().regex(/^[0-9]{1,30}$/);
const counted = z.number().int().min(0).optional().catch(undefined);
/** A server's name, never an address, a port, or a path. The transport checks where it resolves to. */
export const mastodonInstance = z.string().trim().toLowerCase().max(253).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/);
const configSchema = z.object({ instance: mastodonInstance, accountId: accountNumber }).strict();
const accountShape = z.object({
  id: accountNumber, acct: z.string().min(1).max(300), display_name: z.string().max(2000).nullish(), avatar_static: z.string().max(4096).nullish(), avatar: z.string().max(4096).nullish(),
  emojis: validRows(z.object({ shortcode: z.string().max(100) }), 50).optional().catch(undefined),
});
const ownAccount = accountShape.extend({ following_count: z.number().int().min(0).optional() });
const mediaShape = z.object({
  type: z.string().max(20).nullish(), preview_url: z.string().max(4096).nullish(), description: z.string().max(5000).nullish(),
  meta: z.object({ small: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).optional() }).nullish().catch(undefined),
});
const cardShape = z.object({ url: z.string().max(4000), title: z.string().min(1).max(2000), description: z.string().max(5000).nullish(), provider_name: z.string().max(500).nullish(), image: z.string().max(4096).nullish() });
const statusBody = z.object({
  uri: z.string().min(1).max(2048), id: accountNumber, url: z.string().max(4000).nullish(), content: z.string().max(200_000).optional(),
  created_at: z.string().max(40).optional(), visibility: z.string().max(20), spoiler_text: z.string().max(5000).optional(), sensitive: z.boolean().optional(),
  in_reply_to_id: z.string().max(30).nullish(), in_reply_to_account_id: z.string().max(30).nullish(), account: accountShape,
  media_attachments: validRows(mediaShape, 20).optional().catch(undefined), mentions: validRows(z.object({ id: accountNumber, acct: z.string().min(1).max(300) }), 100).optional().catch(undefined),
  card: cardShape.nullish().catch(undefined), quote: z.unknown().optional(),
  replies_count: counted, reblogs_count: counted, favourites_count: counted,
});
const statusShape = statusBody.extend({ reblog: statusBody.nullish() });
const quoteShape = z.object({ state: z.string().max(40).nullish(), quoted_status: statusBody.nullish() });
const MEDIA_KINDS = new Map<string, PostMedia['kind']>([['image', 'image'], ['gifv', 'gif'], ['video', 'video'], ['audio', 'audio']]);
const SHOWN = new Set(['public', 'unlisted']);

/** A local account's `acct` leaves out its server, and a person is easier to place with it. A custom emoji is only its code here. */
function personFrom(account: z.infer<typeof accountShape>, instance: string): PostPerson {
  const handle = literalText(account.acct.includes('@') ? account.acct : `${account.acct}@${instance}`, 300) || account.id;
  let name = account.display_name ?? '';
  for (const { shortcode } of account.emojis ?? []) name = name.replaceAll(`:${shortcode}:`, '');
  const avatar = steadyImage(account.avatar_static) ?? steadyImage(account.avatar);
  return { name: literalText(name, 200) || handle.slice(0, 200), handle, ...(avatar ? { avatar } : {}) };
}

const mediaFrom = (status: z.infer<typeof statusBody>): PostMedia[] => (status.media_attachments ?? []).slice(0, 4).map(entry => {
  const preview = steadyImage(entry.preview_url);
  const alt = literalText(entry.description, 2000);
  return { kind: MEDIA_KINDS.get(entry.type ?? '') ?? 'image', ...(preview ? { preview } : {}), ...(alt ? { alt } : {}), ...(entry.meta?.small ? { width: entry.meta.small.width, height: entry.meta.small.height } : {}) };
});

function cardFrom(status: z.infer<typeof statusBody>): PostDetails['card'] {
  const url = webAddress(status.card?.url);
  const title = literalText(status.card?.title, 300);
  if (!status.card || !url || !title) return undefined;
  const description = literalText(status.card.description, 600);
  const site = literalText(status.card.provider_name, 200);
  const image = steadyImage(status.card.image);
  return { url, title, ...(description ? { description } : {}), ...(site ? { site } : {}), ...(image ? { image } : {}) };
}

/**
 * Why a post this one quotes can't be shown: deleted, private (followers-only, which is never kept), or withheld, which is
 * every other state Mastodon gives a quote that isn't accepted, such as waiting for its author or revoked.
 */
function quoteMissingFrom(status: z.infer<typeof statusBody>): PostDetails['quoteUnavailable'] {
  const parsed = quoteShape.safeParse(status.quote);
  if (!parsed.success || (!parsed.data.state && !parsed.data.quoted_status)) return undefined;
  const { state, quoted_status: quoted } = parsed.data;
  if (state === 'deleted') return 'deleted';
  if (state === 'unauthorized' || (quoted && !SHOWN.has(quoted.visibility))) return 'private';
  return state && state !== 'accepted' ? 'withheld' : undefined;
}

function quoteFrom(status: z.infer<typeof statusBody>, instance: string): PostDetails['quote'] {
  const parsed = quoteShape.safeParse(status.quote);
  const quoted = parsed.success ? parsed.data.quoted_status : null;
  if (!parsed.success || !quoted || (parsed.data.state && parsed.data.state !== 'accepted') || !SHOWN.has(quoted.visibility)) return undefined;
  const { text, links } = htmlPost(quoted.content, 3000);
  const url = webAddress(quoted.url) ?? webAddress(quoted.uri);
  const at = validDate(quoted.created_at);
  const warning = literalText(quoted.spoiler_text, 300);
  return { author: personFrom(quoted.account, instance), text, links: usableLinks(text, links).slice(0, 50), media: mediaFrom(quoted), ...(url ? { url } : {}), ...(at ? { at } : {}), ...(warning ? { warning } : {}), ...(quoted.sensitive ? { sensitive: true } : {}) };
}

/** One post as the person's server shows it, checked and in the app's words, with nothing about how it was reached. */
function statusPost(shown: z.infer<typeof statusBody>, instance: string) {
  const { text, links } = htmlPost(shown.content);
  const media = mediaFrom(shown);
  const card = cardFrom(shown);
  const quote = quoteFrom(shown, instance);
  const quoteUnavailable = quote ? undefined : quoteMissingFrom(shown);
  const line = oneLine(text) || mediaTitle(media) || card?.title || (quote ? oneLine(quote.text) : '');
  if (!line) return null;
  const warning = literalText(shown.spoiler_text, 300);
  const post: PostDetails = {
    text, links: usableLinks(text, links), author: personFrom(shown.account, instance), media,
    ...(card ? { card } : {}), ...(quote ? { quote } : {}), ...(quoteUnavailable ? { quoteUnavailable } : {}),
    counts: { replies: shown.replies_count, reposts: shown.reblogs_count, likes: shown.favourites_count },
    ...(warning ? { warning } : {}), ...(shown.sensitive ? { sensitive: true } : {}),
  };
  const postedAt = validDate(shown.created_at);
  // A title shows in lists and citations, so what a warning covers stays out of it.
  const title = (warning ? `Content warning: ${warning}` : line).slice(0, 300);
  const summary = (warning ? `Content warning: ${warning}. ${line}` : line).slice(0, 1000);
  return {
    post, title, summary, url: webAddress(shown.url) ?? webAddress(shown.uri) ?? `https://${instance}/@${encodeURIComponent(shown.account.acct)}/${shown.id}`,
    ...(postedAt ? { postedAt } : {}), ...(shown.sensitive ? {} : media[0]?.preview ? { artwork: media[0].preview } : {}),
  };
}

const contextShape = z.object({ ancestors: z.array(z.unknown()), descendants: z.array(z.unknown()) });
/** More than a load could use, so a huge thread is cut before it's checked. The transport already caps its size. */
const MOST_CONTEXT_ROWS = 400;

/**
 * The conversation around one post, through the person's own server with their token. The server only knows posts it
 * has received, and only public and unlisted posts are kept, as in collection: a followers-only post or a direct
 * message goes, with its replies, before anything else sees it.
 */
async function readThread(fetcher: ApiFetcher, { ref }: ThreadTarget, { signal, limits, instance, accessToken }: ThreadContext): Promise<IncomingThread> {
  if (!ref || !accountNumber.safeParse(ref).success) throw new Error('This post has no number on your server.');
  if (!instance || !accessToken) throw new Error('Connect this Mastodon account on its page in Settings.');
  const response = contextShape.parse(await fetcher(`https://${instance}/api/v1/statuses/${ref}/context`, { signal, bearerToken: accessToken, oauthProvider: 'mastodon', instance }));
  signal.throwIfAborted();
  const rows = (values: unknown[]) => values.slice(0, MOST_CONTEXT_ROWS).flatMap(value => { const row = statusBody.safeParse(value); return row.success ? [row.data] : []; });
  let posts = 0;
  let full = false;
  let withheld = false;
  const seen = new Set<string>([ref]);
  const node = (status: z.infer<typeof statusBody>): IncomingThreadNode | null => {
    if (seen.has(status.id)) return null;
    seen.add(status.id);
    if (posts >= limits.posts) { full = true; return null; }
    posts++;
    const said = SHOWN.has(status.visibility) ? statusPost(status, instance) : null;
    if (!said) return { kind: 'unavailable', replies: [] };
    return { kind: 'post', externalId: status.uri, url: said.url, ...(said.postedAt ? { publishedAt: said.postedAt } : {}), post: said.post, replies: [], moreReplies: false };
  };

  const earlier = rows(response.ancestors);
  const ancestors: IncomingThreadNode[] = [];
  for (const status of earlier.slice(-limits.ancestors)) {
    const entry = node(status);
    if (entry) ancestors.push(entry);
  }
  // The server didn't have what the oldest one answers, or there were more than the limit.
  const moreAncestors = earlier.length > limits.ancestors || Boolean(earlier[0]?.in_reply_to_id);

  const later = rows(response.descendants);
  const answers = new Map<string, z.infer<typeof statusBody>[]>();
  for (const status of later) {
    if (!status.in_reply_to_id) continue;
    answers.set(status.in_reply_to_id, [...(answers.get(status.in_reply_to_id) ?? []), status]);
  }
  const level = (parent: string, depth: number): IncomingThreadNode[] => {
    const found: IncomingThreadNode[] = [];
    for (const status of answers.get(parent) ?? []) {
      // Not public, so it goes with everything under it, and doesn't show as a gap either.
      if (!SHOWN.has(status.visibility)) { withheld = true; continue; }
      const entry = node(status);
      if (!entry) continue;
      if (entry.kind === 'post') {
        const below = depth < limits.depth ? level(status.id, depth + 1) : [];
        const waiting = (answers.get(status.id) ?? []).filter(reply => SHOWN.has(reply.visibility)).length;
        entry.replies = below;
        entry.moreReplies = full || waiting > below.length || (status.replies_count ?? 0) > below.length;
      }
      found.push(entry);
    }
    return found;
  };
  const replies = level(ref, 1);
  return { ancestors, moreAncestors, replies, full, ...(withheld ? { withheld: true } : {}),
    notes: ['Your server only has posts it has received, so replies from other servers can be missing.'] };
}

/**
 * Posts from one person, read through the person's own server with their token. The core names that server, so a
 * source can't send the token anywhere else.
 */
export function createMastodonConnector(fetcher: ApiFetcher = fetchApiJson): Connector {
  return {
    id: 'mastodon', name: 'Mastodon', description: 'Posts from the people your Mastodon account follows. Connect your account on its page in Settings.',
    configSchema,
    async sync(source, context) {
      const config = configSchema.parse(source.config);
      if (!context.accessToken || config.instance !== context.instance) throw new Error('Connect this Mastodon account on its page in Settings.');
      context.signal.throwIfAborted();
      const items: IncomingItem[] = [];
      const seen = new Set<string>();
      let examined = 0;
      const result = () => ({ items, ...(examined > items.length ? { examined } : {}) });
      let maxId: string | undefined;
      for (let page = 0; page < MOST_PAGES && items.length < ENOUGH_POSTS; page++) {
        const url = new URL(`https://${config.instance}/api/v1/accounts/${config.accountId}/statuses`);
        url.searchParams.set('limit', String(POSTS_PER_SOURCE));
        if (maxId) url.searchParams.set('max_id', maxId);
        let rows: z.infer<typeof statusShape>[];
        try {
          rows = validRows(statusShape, POSTS_PER_SOURCE * 2).parse(await fetcher(url.href, { signal: context.signal, bearerToken: context.accessToken, oauthProvider: 'mastodon', instance: config.instance }));
        } catch (error) {
          // What the first page brought is still good.
          if (!page) throw error;
          return { ...result(), incomplete: true, ...(error instanceof ProviderBusyError ? { slowedDown: true } : {}) };
        }
        context.signal.throwIfAborted();
        for (const row of rows.slice(0, POSTS_PER_SOURCE)) {
          examined++;
          const shown = row.reblog ?? row;
          // Followers-only posts and direct messages stay on the server, because what's collected here can reach a model.
          if (!SHOWN.has(row.visibility) || !SHOWN.has(shown.visibility) || row.account.id !== config.accountId || seen.has(shown.uri)) continue;
          // Someone you follow is already collected, so boosting them would show their post twice.
          if (row.reblog && context.following?.has(shown.account.id)) continue;
          // The way a home timeline does: a reply shows if you follow who it answers.
          const answers = shown.in_reply_to_account_id;
          if (!row.reblog && answers && answers !== shown.account.id && !context.following?.has(answers)) continue;
          const said = statusPost(shown, config.instance);
          if (!said) continue;
          seen.add(shown.uri);
          const replied = answers ? (answers === shown.account.id ? shown.account.acct : shown.mentions?.find(entry => entry.id === answers)?.acct) : undefined;
          const publishedAt = validDate(row.created_at);
          const post: PostDetails = {
            ...said.post,
            ...(row.reblog ? { repostedBy: personFrom(row.account, config.instance) } : {}),
            ...(replied ? { replyTo: { handle: literalText(replied, 300) || answers! } } : {}),
            ...(row.reblog && said.postedAt ? { postedAt: said.postedAt } : {}),
          };
          // The server's own number for the post, which its conversation route needs. Its ID is its address.
          items.push({ externalId: shown.uri, kind: 'post', url: said.url, title: said.title, summary: said.summary, author: `@${said.post.author!.handle.slice(0, 199)}`,
            ...(said.artwork ? { imageUrl: said.artwork } : {}), ...(publishedAt ? { publishedAt } : {}), post, ref: shown.id });
        }
        const last = rows.at(-1)?.id;
        if (rows.length < POSTS_PER_SOURCE || !last || last === maxId) break;
        maxId = last;
      }
      return result();
    },
    thread: (target, context) => readThread(fetcher, target, context),
  };
}

export const mastodonConnector = createMastodonConnector();

/** One mention of the account, as its server gave it, checked and in the app's words. */
export interface MastodonMention {
  id: string;
  kind: 'mention' | 'reply';
  actor: PostPerson;
  externalId: string;
  ref: string;
  url: string;
  at: string;
  post: PostDetails;
}

const notificationShape = z.object({ id: accountNumber, type: z.string().max(40), created_at: z.string().max(40).optional(), status: statusBody.nullish() });
export const MENTIONS_PER_PAGE = 40;

/**
 * Mentions of the account, through its own server with its token, continuing after `sinceId`. Only public and unlisted
 * posts come back: a direct message is a mention on Mastodon, so it's dropped here, as is a followers-only post, and
 * nothing else ever sees it. `newestId` still moves past them, so they aren't asked for again.
 */
export async function mastodonMentions(instance: string, token: string, accountId: string, sinceId: string | null, signal: AbortSignal, api: ApiFetcher = fetchApiJson) {
  const url = new URL(`https://${instance}/api/v1/notifications`);
  url.searchParams.append('types[]', 'mention');
  url.searchParams.set('limit', String(MENTIONS_PER_PAGE));
  if (sinceId) url.searchParams.set('min_id', sinceId);
  const raw = z.array(z.unknown()).max(MENTIONS_PER_PAGE * 2).parse(await api(url.href, own(instance, token, signal)));
  const mentions: MastodonMention[] = [];
  let newestId = sinceId;
  for (const value of raw) {
    const row = notificationShape.safeParse(value);
    if (!row.success) continue;
    if (!newestId || BigInt(row.data.id) > BigInt(newestId)) newestId = row.data.id;
    const status = row.data.status;
    if (row.data.type !== 'mention' || !status || !SHOWN.has(status.visibility)) continue;
    const said = statusPost(status, instance);
    const at = validDate(row.data.created_at) ?? said?.postedAt;
    if (!said || !at) continue;
    mentions.push({ id: row.data.id, kind: status.in_reply_to_account_id === accountId ? 'reply' : 'mention', actor: personFrom(status.account, instance),
      externalId: status.uri, ref: status.id, url: said.url, at, post: said.post });
  }
  return { mentions, newestId, full: raw.length >= MENTIONS_PER_PAGE };
}

export interface MastodonPerson { id: string; username: string; name: string; avatarUrl?: string }

const own = (instance: string, token: string, signal: AbortSignal) => ({ signal, bearerToken: token, oauthProvider: 'mastodon' as const, instance });

export async function mastodonMe(instance: string, token: string, signal: AbortSignal, api: ApiFetcher = fetchApiJson) {
  return ownAccount.parse(await api(`https://${instance}/api/v1/accounts/verify_credentials`, own(instance, token, signal)));
}

/** Where the next page starts. Only its number is used, so a server can't send the next request or its token anywhere else. */
export function mastodonNextPage(link: string | null): string | null {
  if (link === null) return null;
  if (link.length > 8192) throw new Error('Mastodon returned an invalid next page.');
  for (const entry of link.split(/,(?=\s*<)/)) {
    const [, address, parameters] = /^\s*<([^<>]*)>(.*)$/s.exec(entry) ?? [];
    if (address === undefined || !/;\s*rel\s*=\s*"?[^";]*\bnext\b/i.test(parameters ?? '')) continue;
    const maxId = accountNumber.safeParse(new URL(address).searchParams.get('max_id'));
    if (!maxId.success) throw new Error('Mastodon returned an invalid next page.');
    return maxId.data;
  }
  return null;
}

/** One page of who this account follows. Unlike a post, one bad row fails the page, because a list missing someone would pause them. */
export async function mastodonFollows(instance: string, token: string, accountId: string, maxId: string | undefined, signal: AbortSignal, api: ApiFetcher = fetchApiJson) {
  const url = new URL(`https://${instance}/api/v1/accounts/${accountNumber.parse(accountId)}/following`);
  url.searchParams.set('limit', String(FOLLOWS_PER_PAGE));
  if (maxId) url.searchParams.set('max_id', maxId);
  const page = { link: null as string | null };
  const rows = z.array(accountShape).max(FOLLOWS_PER_PAGE).parse(await api(url.href, { ...own(instance, token, signal), onLink: value => { page.link = value; } }));
  const people = rows.map((row): MastodonPerson => {
    const { handle, name, avatar } = personFrom(row, instance);
    return { id: row.id, username: handle, name, ...(avatar ? { avatarUrl: avatar } : {}) };
  });
  const nextMaxId = mastodonNextPage(page.link);
  // Some Mastodon-compatible servers omit Link: rel="next" when the final page happens to hold exactly 80 accounts.
  return { people, nextMaxId };
}
