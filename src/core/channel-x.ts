import { z } from 'zod';
import { CHANNEL_ACTIONS, CHANNEL_READS, literalText, NEVER_SENT, nothingHappened, POST_ACTIONS, providerRefused, sendFailed, validRows, type Channel, type ChannelAction, type ChannelActInput, type ChannelEntry, type ChannelHost, type ChannelPage, type ChannelRead, type ChannelListInput, type ChannelPostOptions, type ChannelReadInput, type ChannelSent, type ChannelTarget, type PostView } from './channel-types.js';
import { POST_COST_MICROS } from './x-feed.js';
import { neverConnected } from '../connectors/network.js';

/**
 * Checked against X's pricing page on November 3, 2026. It does not say which line a like, follow, mute, or block
 * falls under, so those use "User Interaction: Create" and "Interaction: Delete". These are local limits, not an invoice.
 */
export const X_PRICES = { readPost: POST_COST_MICROS, readUser: 10_000, readMessage: 10_000, post: 15_000, postWithLink: 200_000, message: 15_000, interaction: 15_000, undo: 10_000, bookmark: 5_000, readList: 5_000, listCreate: 10_000, listManage: 5_000 } as const;

const READ_SCOPES: Partial<Record<ChannelRead, string>> = { likes: 'like.read', bookmarks: 'bookmark.read', messages: 'dm.read', lists: 'list.read', list: 'list.read' };
const ACTION_SCOPES: Record<ChannelAction, string> = { like: 'like.write', unlike: 'like.write', repost: 'tweet.write', unrepost: 'tweet.write', follow: 'follows.write', unfollow: 'follows.write', mute: 'mute.write', unmute: 'mute.write', block: 'block.write', unblock: 'block.write', bookmark: 'bookmark.write', unbookmark: 'bookmark.write', delete: 'tweet.write' };
const RECONNECT = 'That needs more permission on X. The person can reconnect X with full access on its page in Settings.';
const BASE = 'https://api.x.com/2';
// X refuses fewer than these on some reads, and charges for what it returns.
const MIN_RESULTS: Partial<Record<ChannelRead, number>> = { search: 10, mentions: 5, person: 5, likes: 5 };
const POST_FIELDS = { 'tweet.fields': 'created_at,author_id,referenced_tweets', expansions: 'author_id', 'user.fields': 'username,name' };
const USER_FIELDS = { 'user.fields': 'username,name,description' };
const TEXT_CHARS = 600;
// X escapes these three in post text, and nothing else.
const xText = (value: unknown, limit: number) => literalText(typeof value === 'string' ? value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : value, limit);

const numericId = z.string().regex(/^[0-9]{1,19}$/);
const user = z.object({ id: numericId, username: z.string().regex(/^[A-Za-z0-9_]{1,15}$/), name: z.string().max(2000).optional(), description: z.string().max(4000).optional() });
const post = z.object({ id: numericId, text: z.string().max(100_000), author_id: numericId.optional(), created_at: z.string().max(40).optional(), referenced_tweets: z.array(z.object({ type: z.string().max(40), id: numericId })).max(10).optional() });
const quotedPost = z.object({ id: numericId, author_id: numericId.optional() });
const dmEvent = z.object({ id: numericId, text: z.string().max(100_000).optional(), sender_id: numericId.optional(), dm_conversation_id: z.string().max(100).optional(), created_at: z.string().max(40).optional() });
const pageShape = <T extends z.ZodType>(row: T) => z.object({ data: validRows(row).optional(), includes: z.object({ users: validRows(user, 200).optional(), tweets: validRows(quotedPost, 200).optional() }).optional(), meta: z.object({ next_token: z.string().min(1).max(2048).regex(/^[\x21-\x7e]+$/).optional() }).optional() });
const oneShape = <T extends z.ZodType>(row: T) => z.object({ data: row, includes: z.object({ users: z.array(user).max(10).optional(), tweets: validRows(quotedPost, 20).optional() }).optional() });
const created = z.object({ data: z.object({ id: numericId }) });
const listRow = z.object({ id: numericId, name: z.string().max(200), description: z.string().max(2000).optional() });
const LIST_NAME_CHARS = 25;
const POLL_OPTION_CHARS = 25;
const accepted = z.object({ data: z.record(z.string(), z.unknown()) });
// X says a name doesn't exist with a normal answer that holds only errors.
const noSuchUser = z.object({ data: z.never().optional(), errors: z.array(z.unknown()).min(1) });
const NO_SUCH_ACCOUNT = 'Could not find that X account, so nothing was sent.';
const NO_ANSWER_ABOUT_ACCOUNT = 'X did not answer about that account, so nothing was sent.';

/** A post's address or ID. Anything else is refused before a request is made. */
export function xPostId(target: string): string | null {
  const text = target.trim();
  if (/^[0-9]{1,19}$/.test(text)) return text;
  return /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/status(?:es)?\/([0-9]{1,19})(?:[/?#].*)?$/i.exec(text)?.[1] ?? /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/i\/(?:web\/)?status\/([0-9]{1,19})(?:[/?#].*)?$/i.exec(text)?.[1] ?? null;
}

/** A handle, an account's numeric ID, or the address of a profile. */
export function xPerson(target: string): { id: string } | { handle: string } | null {
  const text = target.trim();
  if (/^[0-9]{5,19}$/.test(text)) return { id: text };
  const handle = /^(?:(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/|@)?([A-Za-z0-9_]{1,15})\/?$/i.exec(text)?.[1];
  return handle ? { handle } : null;
}

/** Whether X will probably charge the higher price for a link. It may overstate, which is the safe way round. */
export const xHasLink = (text: string) => /https?:\/\/|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b/i.test(text);

// Whole cents read normally, and a price like $0.015 has to show all of itself.
const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(micros % 10_000 ? 3 : 2)}`;
const REMEMBERED_REPLIES = 2000;
type ReplyState = 'summoned' | 'unsummoned' | 'unknown';
const mentionsHandle = (text: string, username: string) => /^[A-Za-z0-9_]{1,15}$/.test(username) && new RegExp(`(?:^|[^A-Za-z0-9_])@${username}(?![A-Za-z0-9_])`, 'i').test(text);
const xStatusAuthor = (url: string) => /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/[0-9]{1,19}(?:[/?#].*)?$/i.exec(url)?.[1] ?? null;

export class XChannel implements Channel {
  readonly id = 'x';
  readonly reads: ReadonlySet<ChannelRead> = new Set(CHANNEL_READS);
  // X removed likes and follows from self-serve tiers on April 16, 2026; unliking and unfollowing stay available.
  readonly actions: ReadonlySet<ChannelAction> = new Set(CHANNEL_ACTIONS.filter(action => action !== 'like' && action !== 'follow'));
  private readonly replyStates = new Map<string, ReplyState>();
  constructor(private readonly host: ChannelHost, private readonly allowed: () => boolean) {}

  unsupportedAction(action: ChannelAction): string {
    if (action === 'like') return 'X removed liking posts from self-serve plans, so this app cannot like posts on X.';
    if (action === 'follow') return 'X removed following accounts from self-serve plans, so this app cannot follow accounts on X.';
    return `x has no ${action} here.`;
  }

  private myUsername(): string | undefined {
    return this.host.accounts.statuses().items.find(item => item.provider === 'x')?.account?.username;
  }

  private rememberReplyState(postId: string, state: ReplyState): void {
    // Once a post is known to have mentioned or quoted us (for example from /mentions), reading it elsewhere never downgrades it.
    const existing = this.replyStates.get(postId);
    const next: ReplyState = existing === 'summoned' || state === 'summoned' ? 'summoned' : existing === 'unknown' || state === 'unknown' ? 'unknown' : state;
    this.replyStates.delete(postId);
    this.replyStates.set(postId, next);
    for (const key of this.replyStates.keys()) {
      if (this.replyStates.size <= REMEMBERED_REPLIES) break;
      this.replyStates.delete(key);
    }
  }

  /** Whether a post this app has already read is known to have neither mentioned the account nor quoted one of its posts. */
  private replyState(postId: string): ReplyState | null {
    const seen = this.replyStates.get(postId);
    if (seen) return seen;
    const stored = this.host.store.itemByExternalId('x', postId);
    if (!stored) return null;
    const username = this.myUsername();
    if (!username) return 'unknown';
    const text = stored.post?.text ?? stored.summary ?? stored.title;
    if (stored.author?.replace(/^@/, '').toLowerCase() === username.toLowerCase()) return 'unknown';
    if (mentionsHandle(text, username)) return 'summoned';
    if (stored.post?.quotesUrl) {
      const quotedAuthor = stored.post.quote?.author.handle ?? xStatusAuthor(stored.post.quotesUrl);
      if (!quotedAuthor || quotedAuthor.toLowerCase() === 'i') return 'unknown';
      if (quotedAuthor.toLowerCase() === username.toLowerCase()) return 'summoned';
    }
    return 'unsummoned';
  }

  refusal(): string | null {
    if (!this.allowed()) return 'Using X is off. The person can turn it on on its page in Settings.';
    return this.host.accounts.accountIdentity('x') ? null : 'Connect X in Settings first. That has to be done by the person.';
  }

  identity(kind: ChannelTarget, target: string): string | null {
    if (kind === 'post') return xPostId(target);
    if (kind === 'list') return /^[0-9]{1,19}$/.test(target.trim()) ? target.trim() : null;
    const person = xPerson(target);
    return !person ? null : 'id' in person ? person.id : `@${person.handle.toLowerCase()}`;
  }

  private affordable(micros: number): string | null {
    const identity = this.host.accounts.accountIdentity('x');
    if (!identity) return null;
    const { remainingMicros } = this.host.store.xBudget(identity.id, this.host.now());
    return remainingMicros >= micros ? null : `Today's X allowance has ${dollars(remainingMicros)} left and this needs ${dollars(micros)}. The person can raise it on the X page in Settings.`;
  }

  private granted(scope: string): boolean {
    return this.host.accounts.grantedScopes('x').includes(scope);
  }

  private looksUp(read: ChannelRead, target: string | undefined): boolean {
    return Boolean(target) && ['person', 'following', 'followers', 'messages'].includes(read) && 'handle' in (xPerson(target!) ?? {});
  }

  /** The most this read can cost, which is what gets reserved. */
  private readCost({ read, limit, target }: ChannelReadInput): number {
    const count = Math.max(limit, MIN_RESULTS[read] ?? 1);
    const lookup = this.looksUp(read, target) ? X_PRICES.readUser : 0;
    if (read === 'post') return X_PRICES.readPost + X_PRICES.readUser;
    if (read === 'lists') return count * X_PRICES.readList;
    if (read === 'profile') return X_PRICES.readUser;
    if (read === 'following' || read === 'followers') return lookup + count * X_PRICES.readUser;
    if (read === 'messages') return lookup + count * (X_PRICES.readMessage + X_PRICES.readUser);
    return lookup + count * (X_PRICES.readPost + X_PRICES.readUser);
  }

  readRefusal(input: ChannelReadInput): string | null {
    const { read, query, target } = input;
    const scope = READ_SCOPES[read];
    if (scope && !this.granted(scope)) return RECONNECT;
    if (read === 'search' && !query) return 'A search needs a query.';
    if (read === 'post' && !(target && xPostId(target))) return 'That needs the address or ID of a post.';
    if (read === 'list' && !(target && /^[0-9]{1,19}$/.test(target))) return 'That needs the ID of a list.';
    if (['person', 'profile'].includes(read) && !target) return 'That needs a handle.';
    if (read !== 'post' && read !== 'list' && target && !xPerson(target)) return 'That is not an X handle.';
    return this.affordable(this.readCost(input));
  }

  postRefusal(text: string, { replyTo, quote, poll }: ChannelPostOptions): string | null {
    if (!this.granted('tweet.write')) return RECONNECT;
    if (quote !== undefined) return 'X only allows quote posts on its Enterprise plan. A repost is the nearest thing.';
    if (replyTo !== undefined) {
      const postId = xPostId(replyTo);
      if (!postId) return 'That needs the address or ID of a post.';
      if (this.replyState(postId) === 'unsummoned') return 'X rejects replies unless the post\'s author mentioned your account or quoted one of your posts, and this post did neither.';
    }
    if (poll?.options.some(option => option.length > POLL_OPTION_CHARS)) return `X limits poll choices to ${POLL_OPTION_CHARS} characters.`;
    return this.affordable(this.postPrice(text));
  }

  private postPrice(text: string): number {
    return xHasLink(text) ? X_PRICES.postWithLink : X_PRICES.post;
  }

  postCost(text: string, { replyTo }: ChannelPostOptions): string[] {
    return [
      ...(replyTo === undefined ? [] : ['X rejects replies unless the post\'s author mentioned you or quoted one of your posts, so X may refuse this.']),
      xHasLink(text) ? `X charges ${dollars(X_PRICES.postWithLink)} for a post with a link, and this looks like it has one.` : `X charges ${dollars(X_PRICES.post)} for a post, or ${dollars(X_PRICES.postWithLink)} with a link.`,
    ];
  }

  private listPrice({ action, person }: ChannelListInput): number {
    return (action === 'create' ? X_PRICES.listCreate : X_PRICES.listManage) + (person && 'handle' in (xPerson(person) ?? {}) ? X_PRICES.readUser : 0);
  }

  listRefusal(input: ChannelListInput): string | null {
    if (!this.granted('list.write')) return RECONNECT;
    if (input.name && input.name.length > LIST_NAME_CHARS) return `X limits list names to ${LIST_NAME_CHARS} characters.`;
    if (input.list !== undefined && !/^[0-9]{1,19}$/.test(input.list)) return 'That needs the ID of a list.';
    if (input.person !== undefined && !xPerson(input.person)) return 'That is not an X handle.';
    return this.affordable(this.listPrice(input));
  }

  listCost(input: ChannelListInput): string[] {
    return [`X charges about ${dollars(this.listPrice(input))} for this.`];
  }

  private actPrice({ action, target }: ChannelActInput): number {
    const price = action === 'bookmark' || action === 'unbookmark' ? X_PRICES.bookmark : action === 'delete' || action.startsWith('un') ? X_PRICES.undo : X_PRICES.interaction;
    return price + (!POST_ACTIONS.has(action) && 'handle' in (xPerson(target) ?? {}) ? X_PRICES.readUser : 0);
  }

  actRefusal(input: ChannelActInput): string | null {
    if (!this.actions.has(input.action)) return this.unsupportedAction(input.action);
    if (!this.granted(ACTION_SCOPES[input.action])) return RECONNECT;
    if (POST_ACTIONS.has(input.action) ? !xPostId(input.target) : !xPerson(input.target)) return POST_ACTIONS.has(input.action) ? 'That needs the address or ID of a post.' : 'That is not an X handle.';
    return this.affordable(this.actPrice(input));
  }

  actCost(input: ChannelActInput): string[] {
    return [`X charges about ${dollars(this.actPrice(input))} for this.`];
  }

  private messagePrice(to: string): number {
    return X_PRICES.message + ('handle' in (xPerson(to) ?? {}) ? X_PRICES.readUser : 0);
  }

  messageRefusal(to: string, _text: string): string | null {
    if (!this.granted('dm.write')) return RECONNECT;
    if (!xPerson(to)) return 'That is not an X handle.';
    return this.affordable(this.messagePrice(to));
  }

  messageCost(to: string): string[] {
    return [`X charges about ${dollars(this.messagePrice(to))} for this.`];
  }

  /** Takes the money first. What has been taken stays taken if anything goes wrong, because X may still have charged. */
  private async begin(micros: number) {
    const identity = this.host.accounts.accountIdentity('x');
    if (!identity) throw new Error('Connect X in Settings first. That has to be done by the person.');
    const token = await this.host.accounts.accessToken('x');
    this.host.accounts.assertIdentity('x', identity);
    if (!token) throw new Error('Connect X in Settings first. That has to be done by the person.');
    const reserved = this.host.store.reserveXSpend(identity.id, micros, this.host.now());
    if (!reserved) throw new Error('Today\'s X allowance does not cover this. The person can raise it on the X page in Settings.');
    return { me: identity.id, token, days: reserved.days, username: this.host.accounts.statuses().items.find(item => item.provider === 'x')?.account?.username };
  }

  private get(path: string, params: Record<string, string | undefined>, token: string): Promise<unknown> {
    const url = new URL(`${BASE}${path}`);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
    return this.host.api(url.href, { bearerToken: token, oauthProvider: 'x', signal: AbortSignal.timeout(15_000) });
  }

  private async personId(target: string, token: string): Promise<string> {
    const person = xPerson(target);
    if (!person) throw new Error('That is not an X handle.');
    if ('id' in person) return person.id;
    // Only X saying so counts as there being no such account. A timeout or a broken answer says nothing about what it charged.
    let answer: unknown;
    try { answer = await this.get(`/users/by/username/${person.handle}`, USER_FIELDS, token); }
    catch (error) { throw new Error(providerRefused(error) ? NO_SUCH_ACCOUNT : NO_ANSWER_ABOUT_ACCOUNT, { cause: error }); }
    const found = oneShape(user).safeParse(answer);
    if (found.success) return found.data.data.id;
    throw new Error(noSuchUser.safeParse(answer).success ? NO_SUCH_ACCOUNT : NO_ANSWER_ABOUT_ACCOUNT);
  }

  private posts(response: unknown, one: boolean, context: { me: string; username?: string | undefined; fromMentions?: boolean }): { items: ChannelEntry[]; next: string | null; users: number } {
    const page = one ? (({ data, includes }) => ({ data: [data], includes, meta: undefined }))(oneShape(post).parse(response)) : pageShape(post).parse(response);
    const users = new Map((page.includes?.users ?? []).map(entry => [entry.id, entry]));
    const quotedTweets = new Map((page.includes?.tweets ?? []).map(entry => [entry.id, entry]));
    const items = (page.data ?? []).map((entry): PostView => {
      const author = entry.author_id ? users.get(entry.author_id) : undefined;
      const replyingTo = entry.referenced_tweets?.find(reference => reference.type === 'replied_to')?.id;
      const quoted = (entry.referenced_tweets ?? []).filter(reference => reference.type === 'quoted');
      const quotesMe = quoted.some(reference => quotedTweets.get(reference.id)?.author_id === context.me);
      const unknownQuote = quoted.some(reference => quotedTweets.get(reference.id)?.author_id === undefined);
      const mentioned = Boolean(context.fromMentions || (context.username && mentionsHandle(entry.text, context.username)));
      const state: ReplyState = mentioned || quotesMe ? 'summoned' : entry.author_id === context.me || unknownQuote ? 'unknown' : 'unsummoned';
      this.rememberReplyState(entry.id, state);
      return { kind: 'post', id: entry.id, url: `https://x.com/${author?.username ?? 'i'}/status/${entry.id}`, author: { ...(author ? { handle: author.username, name: literalText(author.name, 200) } : {}) }, text: xText(entry.text, TEXT_CHARS), ...(entry.created_at ? { at: entry.created_at } : {}), ...(replyingTo ? { replyingTo } : {}) };
    });
    return { items, next: page.meta?.next_token ?? null, users: page.includes?.users?.length ?? 0 };
  }

  private people(response: unknown): { items: ChannelEntry[]; next: string | null } {
    const page = pageShape(user).parse(response);
    return { items: (page.data ?? []).map(entry => ({ kind: 'person', id: entry.id, handle: entry.username, name: literalText(entry.name, 200), about: literalText(entry.description, 400) })), next: page.meta?.next_token ?? null };
  }

  private ownedLists(response: unknown): { items: ChannelEntry[]; next: string | null } {
    const page = pageShape(listRow).parse(response);
    return { items: (page.data ?? []).map(entry => ({ kind: 'list', id: entry.id, name: literalText(entry.name, 200), about: literalText(entry.description, 400) })), next: page.meta?.next_token ?? null };
  }

  private messages(response: unknown): { items: ChannelEntry[]; next: string | null; users: number } {
    const page = pageShape(dmEvent).parse(response);
    const users = new Map((page.includes?.users ?? []).map(entry => [entry.id, entry]));
    return {
      items: (page.data ?? []).map(entry => ({ kind: 'message', id: entry.id, ...(entry.dm_conversation_id ? { conversation: entry.dm_conversation_id } : {}), ...(entry.sender_id ? { from: users.get(entry.sender_id)?.username ?? entry.sender_id } : {}), text: xText(entry.text, TEXT_CHARS), ...(entry.created_at ? { at: entry.created_at } : {}) })),
      next: page.meta?.next_token ?? null, users: page.includes?.users?.length ?? 0,
    };
  }

  async read(input: ChannelReadInput): Promise<ChannelPage> {
    const { read, query, target, limit, cursor } = input;
    const worst = this.readCost(input);
    const { me, token, days, username } = await this.begin(worst);
    const postContext = { me, username, fromMentions: read === 'mentions' };
    let lookedUp = 0;
    try {
      const results = String(Math.max(limit, MIN_RESULTS[read] ?? 1));
      const paging = cursor ? { pagination_token: cursor } : {};
      const subject = target && read !== 'post' && read !== 'profile' && read !== 'list' ? await this.personId(target, token) : me;
      if (this.looksUp(read, target)) lookedUp = X_PRICES.readUser;
      let page: { items: ChannelEntry[]; next: string | null; users?: number };
      let each: number = X_PRICES.readPost;
      if (read === 'post') page = this.posts(await this.get(`/tweets/${xPostId(target!)}`, POST_FIELDS, token), true, postContext);
      else if (read === 'lists') { page = this.ownedLists(await this.get(`/users/${me}/owned_lists`, { max_results: results, 'list.fields': 'description', ...paging }, token)); each = X_PRICES.readList; }
      else if (read === 'list') page = this.posts(await this.get(`/lists/${target}/tweets`, { max_results: results, ...POST_FIELDS, ...paging }, token), false, postContext);
      else if (read === 'profile') {
        const person = xPerson(target!)!;
        const { data } = oneShape(user).parse(await this.get('id' in person ? `/users/${person.id}` : `/users/by/username/${person.handle}`, USER_FIELDS, token));
        page = { items: [{ kind: 'person', id: data.id, handle: data.username, name: literalText(data.name, 200), about: literalText(data.description, 400) }], next: null };
        each = 0;
      } else if (read === 'following' || read === 'followers') { page = this.people(await this.get(`/users/${subject}/${read}`, { max_results: results, ...USER_FIELDS, ...paging }, token)); each = X_PRICES.readUser; }
      else if (read === 'messages') {
        const path = target ? `/dm_conversations/with/${subject}/dm_events` : '/dm_events';
        page = this.messages(await this.get(path, { max_results: results, event_types: 'MessageCreate', 'dm_event.fields': 'id,text,sender_id,dm_conversation_id,created_at', expansions: 'sender_id', 'user.fields': 'username,name', ...paging }, token));
        each = X_PRICES.readMessage;
      } else if (read === 'search') page = this.posts(await this.get('/tweets/search/recent', { query: query!, max_results: results, ...POST_FIELDS, ...(cursor ? { next_token: cursor } : {}) }, token), false, postContext);
      else {
        const paths: Record<string, string> = { home: `/users/${me}/timelines/reverse_chronological`, mentions: `/users/${me}/mentions`, person: `/users/${subject}/tweets`, likes: `/users/${me}/liked_tweets`, bookmarks: `/users/${me}/bookmarks` };
        page = this.posts(await this.get(paths[read]!, { max_results: results, ...POST_FIELDS, ...paging }, token), false, postContext);
      }
      const charged = read === 'profile' ? X_PRICES.readUser : lookedUp + page.items.length * each + (page.users ?? 0) * X_PRICES.readUser;
      if (charged < worst) this.host.store.releaseXSpend(me, days, worst - charged);
      return { items: page.items, next: page.next, chargedMicros: charged };
    } catch (error) {
      const notFound = error instanceof Error && error.message === NO_SUCH_ACCOUNT;
      // X charges for what it returns. A refusal returned nothing, nor did an X that was never reached, and anything else may have been charged.
      if (notFound || nothingHappened(error)) this.host.store.releaseXSpend(me, days, worst - lookedUp);
      throw new Error(notFound ? 'Could not find that X account.' : 'X did not return that. It may need more permission, or a limit was reached.');
    }
  }

  async post(text: string, { replyTo, poll }: ChannelPostOptions): Promise<ChannelSent> {
    const reply = replyTo === undefined ? null : xPostId(replyTo);
    if (replyTo !== undefined && !reply) throw new Error(NEVER_SENT('X'));
    const price = this.postPrice(text);
    const { me, token, days, username } = await this.begin(price);
    try {
      const { data } = created.parse(await this.host.write(`${BASE}/tweets`, { text, ...(reply ? { reply: { in_reply_to_tweet_id: reply } } : {}), ...(poll ? { poll: { options: poll.options, duration_minutes: poll.minutes } } : {}) }, { signal: AbortSignal.timeout(15_000), bearerToken: token }));
      return { id: data.id, url: `https://x.com/${username ?? 'i'}/status/${data.id}` };
    } catch (error) {
      // When X clearly refuses the post (HTTP 4xx), or was never reached, nothing was created or billed, so give back the reservation.
      if (nothingHappened(error)) this.host.store.releaseXSpend(me, days, price);
      throw sendFailed('X', error);
    }
  }

  private async resolvePerson(target: string, token: string, me: string, days: string[], price: number): Promise<{ id: string; lookedUp: number }> {
    const person = xPerson(target);
    try {
      const id = await this.personId(target, token);
      return { id, lookedUp: person && 'handle' in person ? X_PRICES.readUser : 0 };
    } catch (error) {
      if (error instanceof Error && (error.message === NO_SUCH_ACCOUNT || error.message === 'That is not an X handle.' || neverConnected(error))) {
        this.host.store.releaseXSpend(me, days, price);
      }
      throw error;
    }
  }

  async act(input: ChannelActInput): Promise<ChannelSent> {
    const { action, target } = input;
    if (!this.actions.has(action)) throw new Error(this.unsupportedAction(action));
    const postId = POST_ACTIONS.has(action) ? xPostId(target) : null;
    if (POST_ACTIONS.has(action) && !postId) throw new Error(NEVER_SENT('X'));
    const price = this.actPrice(input);
    const { me, token, days } = await this.begin(price);
    const resolved = POST_ACTIONS.has(action) ? { id: '', lookedUp: 0 } : await this.resolvePerson(target, token, me, days, price);
    if (!POST_ACTIONS.has(action) && resolved.id === me) {
      this.host.store.releaseXSpend(me, days, price - resolved.lookedUp);
      throw new Error('That is your own account.');
    }
    const personId = resolved.id;
    const routes: Partial<Record<ChannelAction, { method: 'POST' | 'DELETE'; path: string; body?: Record<string, string> }>> = {
      unlike: { method: 'DELETE', path: `/users/${me}/likes/${postId}` },
      repost: { method: 'POST', path: `/users/${me}/retweets`, body: { tweet_id: postId! } }, unrepost: { method: 'DELETE', path: `/users/${me}/retweets/${postId}` },
      bookmark: { method: 'POST', path: `/users/${me}/bookmarks`, body: { tweet_id: postId! } }, unbookmark: { method: 'DELETE', path: `/users/${me}/bookmarks/${postId}` },
      delete: { method: 'DELETE', path: `/tweets/${postId}` },
      unfollow: { method: 'DELETE', path: `/users/${me}/following/${personId}` },
      mute: { method: 'POST', path: `/users/${me}/muting`, body: { target_user_id: personId } }, unmute: { method: 'DELETE', path: `/users/${me}/muting/${personId}` },
      block: { method: 'POST', path: `/users/${me}/blocking`, body: { target_user_id: personId } }, unblock: { method: 'DELETE', path: `/users/${me}/blocking/${personId}` },
    };
    const route = routes[action]!;
    try {
      accepted.parse(await this.host.write(`${BASE}${route.path}`, route.body, { signal: AbortSignal.timeout(15_000), bearerToken: token, method: route.method }));
      return {};
    } catch (error) {
      if (nothingHappened(error)) this.host.store.releaseXSpend(me, days, price - resolved.lookedUp);
      throw sendFailed('X', error);
    }
  }

  async list(input: ChannelListInput): Promise<ChannelSent> {
    const { action, name, list, person } = input;
    const price = this.listPrice(input);
    const { me, token, days } = await this.begin(price);
    const resolved = person ? await this.resolvePerson(person, token, me, days, price) : { id: '', lookedUp: 0 };
    const personId = resolved.id;
    const routes = {
      create: { method: 'POST', path: '/lists', body: { name } },
      delete: { method: 'DELETE', path: `/lists/${list}`, body: undefined },
      add: { method: 'POST', path: `/lists/${list}/members`, body: { user_id: personId } },
      remove: { method: 'DELETE', path: `/lists/${list}/members/${personId}`, body: undefined },
    } as const;
    const route = routes[action];
    try {
      const response = accepted.parse(await this.host.write(`${BASE}${route.path}`, route.body, { signal: AbortSignal.timeout(15_000), bearerToken: token, method: route.method }));
      return typeof response.data.id === 'string' ? { id: response.data.id } : {};
    } catch (error) {
      if (nothingHappened(error)) this.host.store.releaseXSpend(me, days, price - resolved.lookedUp);
      throw sendFailed('X', error);
    }
  }

  async message(to: string, text: string): Promise<ChannelSent> {
    const price = this.messagePrice(to);
    const { me, token, days } = await this.begin(price);
    const { id: personId, lookedUp } = await this.resolvePerson(to, token, me, days, price);
    if (personId === me) {
      this.host.store.releaseXSpend(me, days, price - lookedUp);
      throw new Error('That is your own account.');
    }
    try {
      accepted.parse(await this.host.write(`${BASE}/dm_conversations/with/${personId}/messages`, { text }, { signal: AbortSignal.timeout(15_000), bearerToken: token }));
      return {};
    } catch (error) {
      if (nothingHappened(error)) this.host.store.releaseXSpend(me, days, price - lookedUp);
      throw sendFailed('X', error);
    }
  }
}
