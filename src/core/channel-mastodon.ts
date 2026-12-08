import { createHash } from 'node:crypto';
import { z } from 'zod';
import { mastodonInstance } from '../connectors/mastodon.js';
import { AccountError } from './accounts.js';
import { CHANNEL_ACTIONS, CHANNEL_READS, htmlText, literalText, MAYBE_SENT, POST_ACTIONS, sendFailed, validRows, type Channel, type ChannelAction, type ChannelActInput, type ChannelEntry, type ChannelHost, type ChannelPage, type ChannelRead, type ChannelListInput, type ChannelPostOptions, type ChannelReadInput, type ChannelSent, type ChannelTarget, type PostView } from './channel-types.js';

const ACCOUNT_SETTING = 'channel.mastodon.account';
// A page holds at most this many, on the servers whose limits are documented.
const MOST_PER_PAGE = 40;
const TEXT_CHARS = 600;
const DEFAULT_MAX_CHARACTERS = 500;
const DEFAULT_URL_CHARACTERS = 23;
const SESSION_REUSE_MS = 30 * 60_000;
const REMEMBERED_AUTHORS = 2000;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export { mastodonInstance };
const storedAccount = z.object({ instance: mastodonInstance, id: z.string().regex(/^[0-9]{1,30}$/), username: z.string().max(300), maxCharacters: z.number().int().min(1).max(1_000_000), urlCharacters: z.number().int().min(1).max(1_000).default(DEFAULT_URL_CHARACTERS), quotes: z.boolean().default(false) });
type StoredAccount = z.infer<typeof storedAccount>;
const accountShape = z.object({ id: z.string().regex(/^[0-9]{1,30}$/), username: z.string().max(300), acct: z.string().max(300), display_name: z.string().max(2000).optional(), note: z.string().max(10_000).optional() });
const statusBody = z.object({ id: z.string().regex(/^[0-9]{1,30}$/), url: z.string().max(4000).nullish(), content: z.string().max(200_000).optional(), created_at: z.string().max(40).optional(), in_reply_to_id: z.string().max(30).nullish(), account: accountShape });
const statusShape = statusBody.extend({ reblog: statusBody.nullish() });
const statuses = validRows(statusShape);
const notifications = validRows(z.object({ id: z.string().regex(/^[0-9]{1,30}$/), status: statusShape.nullish() }));
const people = validRows(accountShape);
const conversations = validRows(z.object({ id: z.string().max(100), accounts: validRows(accountShape, 50), last_status: statusShape.nullish() }));
const searchResult = z.object({ accounts: people.optional(), statuses: statuses.optional() });
const instanceShape = z.object({ configuration: z.object({ statuses: z.object({ max_characters: z.number().int().min(1).max(1_000_000), characters_reserved_per_url: z.number().int().min(1).max(1_000).optional() }) }), api_versions: z.object({ mastodon: z.number().int() }).optional() });
const listRows = validRows(z.object({ id: z.string().regex(/^[0-9]{1,30}$/), title: z.string().max(200) }));
// Mastodon added quote posts in version 7 of its API, and an older server would post without the quote.
const QUOTES_FROM_API_VERSION = 7;

/** Whose follows these are. An account's number only means something on its own server. */
export const mastodonOwner = (account: { id: string; instance: string }) => `${account.id}@${account.instance}`;

/** A status's ID on this server, or an address that this server may be able to look up. */
export function mastodonPost(target: string, instance: string): { id: string } | { url: string } | null {
  const text = target.trim();
  if (/^[0-9]{1,30}$/.test(text)) return { id: text };
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const own = url.hostname === instance ? /^\/@[^/]+\/([0-9]{1,30})\/?$/.exec(url.pathname)?.[1] : undefined;
  return own ? { id: own } : { url: url.href };
}

/** Threads' own addresses. A profile there that shares to the fediverse is name@threads.net, whichever of them its address uses. */
export const THREADS_HOSTS: ReadonlySet<string> = new Set(['threads.com', 'www.threads.com', 'threads.net', 'www.threads.net']);

// Mastodon's rule for a remote account's username: dots and hyphens only between other characters. Accounts on this server have neither.
// The two character classes don't overlap, so matching can't backtrack.
const REMOTE_NAME = '[a-z0-9_]+(?:[.-]+[a-z0-9_]+)*';
const MOST_NAME_CHARS = 30;

/** A username as Mastodon allows one on another server, such as first.last on Threads. */
export const remoteName = (name: string): boolean => name.length <= MOST_NAME_CHARS && new RegExp(`^${REMOTE_NAME}$`, 'i').test(name);

const REMOTE_MENTION = new RegExp(`(^|[^/\\w])@(${REMOTE_NAME})@[a-z0-9-]+(?:\\.[a-z0-9-]+)+`, 'gi');
const TRAILING_PUNCTUATION = /[.,!?;:'"”’]+$/;
const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

function stripUrlTail(token: string): [string, string] {
  let end = token.length;
  while (end > 0) {
    const ch = token[end - 1]!;
    if (TRAILING_PUNCTUATION.test(ch)) { end -= 1; continue; }
    const open = CLOSERS[ch];
    if (open) {
      const slice = token.slice(0, end);
      const opens = slice.split(open).length - 1;
      const closes = slice.split(ch).length - 1;
      if (closes > opens) { end -= 1; continue; }
    }
    break;
  }
  return [token.slice(0, end), token.slice(end)];
}

/**
 * Counts a Mastodon status the way Mastodon's StatusLengthValidator does: graphemes, each http/https link as
 * `urlCharacters` (23 by default), `@name@server` as `@name`, plus any content warning text.
 */
export function mastodonLength(text: string, spoilerText = '', urlCharacters = DEFAULT_URL_CHARACTERS): number {
  const placeholder = 'x'.repeat(urlCharacters);
  const withUrls = text.replace(/https?:\/\/\S+/gi, token => {
    const [url, tail] = stripUrlTail(token);
    return url.length > 'https://'.length ? `${placeholder}${tail}` : token;
  });
  const countable = withUrls.replace(REMOTE_MENTION, '$1@$2');
  const count = (value: string) => [...GRAPHEMES.segment(value)].length;
  return count(countable) + (spoilerText ? count(spoilerText) : 0);
}

const replyMentionPrefix = (author: string, own: boolean, text: string) => own || text.toLowerCase().includes(`@${author.toLowerCase()}`) ? '' : `@${author} `;

function mastodonUrlAuthor(target: string, instance: string): { acct: string; own: boolean } | null {
  let url: URL;
  try { url = new URL(target.trim()); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const match = /^\/@([a-z0-9_.-]+)(?:@([a-z0-9.-]+))?\/[0-9]{1,30}\/?$/i.exec(url.pathname);
  if (!match) return null;
  const name = match[1]!;
  const domain = (match[2] ?? url.hostname).toLowerCase();
  const acct = domain === instance ? name : `${name}@${domain}`;
  return { acct, own: false };
}

/** An account's ID on this server, or a handle in any of the forms people write it. */
export function mastodonPerson(target: string): { id: string } | { acct: string } | null {
  const text = target.trim();
  if (/^[0-9]{1,30}$/.test(text)) return { id: text };
  const page = new RegExp(`^https://([a-z0-9.-]+)/@(${REMOTE_NAME})(?:@([a-z0-9.-]+))?/?(\\?[^#\\s]*)?$`, 'i').exec(text);
  if (page) {
    const site = page[1]!.toLowerCase();
    const threads = THREADS_HOSTS.has(site);
    // Threads adds a query when it copies a profile's address. Other servers' profile addresses don't, so one with a query stays refused.
    if (page[2]!.length > MOST_NAME_CHARS || (page[4] && !threads)) return null;
    // threads.com answers no WebFinger lookup, so the handle always names threads.net.
    return { acct: `${page[2]}@${page[3] ?? (threads ? 'threads.net' : site)}`.toLowerCase() };
  }
  const handle = new RegExp(`^@?(${REMOTE_NAME})@([a-z0-9-]+(?:\\.[a-z0-9-]+)+)$`, 'i').exec(text);
  if (handle) return remoteName(handle[1]!) ? { acct: `${handle[1]}@${handle[2]}`.toLowerCase() } : null;
  const local = /^@?([A-Za-z0-9_]{1,30})$/.exec(text);
  return local ? { acct: local[1]!.toLowerCase() } : null;
}

export class MastodonChannel implements Channel {
  readonly id = 'mastodon';
  readonly reads: ReadonlySet<ChannelRead> = new Set(CHANNEL_READS);
  readonly actions: ReadonlySet<ChannelAction> = new Set(CHANNEL_ACTIONS);
  private verified: { until: number; token: string } | null = null;
  private readonly seenAuthors = new Map<string, { acct: string; own: boolean }>();
  constructor(private readonly host: ChannelHost, private readonly allowed: () => boolean) {}

  private rememberAuthor(id: string, acct: string, own: boolean): void {
    this.seenAuthors.delete(id);
    this.seenAuthors.set(id, { acct, own });
    for (const key of this.seenAuthors.keys()) {
      if (this.seenAuthors.size <= REMEMBERED_AUTHORS) break;
      this.seenAuthors.delete(key);
    }
  }

  account(): StoredAccount | null {
    const parsed = storedAccount.safeParse(this.host.store.settingGet(ACCOUNT_SETTING));
    return parsed.success ? parsed.data : null;
  }

  private tokenConfigured(): boolean {
    return this.host.credentials.status('mastodon.accessToken').configured;
  }

  /** Checks the saved token against a server, and remembers whose it is. Only a person can do this. */
  async connect(instance: string): Promise<void> {
    const name = mastodonInstance.parse(instance);
    const current = this.account();
    // A checked token belongs to its server. Saving another server's token disconnects this one first.
    if (current && current.instance !== name) throw new AccountError(`This token belongs to ${current.instance}. Save a token from ${name} first.`);
    const token = this.host.credentials.get('mastodon.accessToken');
    if (!token) throw new AccountError('Save a Mastodon access token first.');
    const read = (path: string) => this.host.api(`https://${name}${path}`, { bearerToken: token, oauthProvider: 'mastodon', instance: name, signal: AbortSignal.timeout(15_000) });
    let me: z.infer<typeof accountShape>;
    try { me = accountShape.parse(await read('/api/v1/accounts/verify_credentials')); }
    catch { throw new AccountError('That server did not accept the token. Check the server name and the token.'); }
    // Older servers leave this out, and the usual limit then applies.
    const limits = instanceShape.safeParse(await read('/api/v2/instance').catch(() => null));
    const account = { instance: name, id: me.id, username: `${me.username}@${name}`, maxCharacters: limits.success ? limits.data.configuration.statuses.max_characters : DEFAULT_MAX_CHARACTERS, urlCharacters: limits.success ? limits.data.configuration.statuses.characters_reserved_per_url ?? DEFAULT_URL_CHARACTERS : DEFAULT_URL_CHARACTERS, quotes: limits.success && (limits.data.api_versions?.mastodon ?? 0) >= QUOTES_FROM_API_VERSION } satisfies StoredAccount;
    this.host.store.atomically(() => {
      this.host.store.settingSet(ACCOUNT_SETTING, account);
      this.host.store.accountSourcesRelease('mastodon', mastodonOwner(account));
    });
    this.verified = null;
  }

  /** A new token hasn't been checked against anything, so it can't go to the server the old one was checked against. */
  forget(): void {
    this.host.store.settingSet(ACCOUNT_SETTING, null);
    this.verified = null;
  }

  refusal(): string | null {
    if (!this.allowed()) return 'Using Mastodon is off. The person can turn it on on its page in Connections.';
    if (!this.account()) return 'No Mastodon account is connected. The person can connect one on its page in Connections.';
    return this.tokenConfigured() ? null : 'No Mastodon access token is saved. The person can add one on its page in Connections.';
  }

  identity(kind: ChannelTarget, target: string): string | null {
    const instance = this.account()?.instance ?? '';
    if (kind === 'list') return /^[0-9]{1,30}$/.test(target.trim()) ? target.trim() : null;
    if (kind === 'post') {
      const post = mastodonPost(target, instance);
      return !post ? null : 'id' in post ? post.id : post.url;
    }
    const person = mastodonPerson(target);
    if (!person) return null;
    if ('id' in person) return person.id;
    // Someone on this server has no server in their name.
    return `@${person.acct.endsWith(`@${instance}`) ? person.acct.slice(0, -instance.length - 1) : person.acct}`;
  }

  readRefusal({ read, query, target }: ChannelReadInput): string | null {
    if (read === 'search' && !query) return 'A search needs a query.';
    if (read === 'post' && !(target && mastodonPost(target, this.account()?.instance ?? ''))) return 'That needs the address or ID of a post.';
    if (read === 'list' && !(target && /^[0-9]{1,30}$/.test(target))) return 'That needs the ID of a list.';
    if (['person', 'profile'].includes(read) && !target) return 'That needs a handle.';
    if (read !== 'post' && read !== 'list' && target && !mastodonPerson(target)) return 'That is not a Mastodon handle.';
    return null;
  }

  postRefusal(text: string, { replyTo, quote }: ChannelPostOptions): string | null {
    const account = this.account();
    if (quote !== undefined && !account?.quotes) return 'This Mastodon server is too old for quote posts. Reconnect it on its page in Connections if it has been updated.';
    if ([replyTo, quote].some(target => target !== undefined && !mastodonPost(target, account?.instance ?? ''))) return 'That needs the address or ID of a post.';
    if (!account) return null;
    let mention = '';
    if (replyTo !== undefined) {
      const parsed = mastodonPost(replyTo, account.instance);
      const seen = parsed && 'id' in parsed ? this.seenAuthors.get(parsed.id) : undefined;
      const author = seen ?? mastodonUrlAuthor(replyTo, account.instance);
      if (author) {
        const own = author.own || author.acct.toLowerCase() === account.username.split('@')[0]!.toLowerCase();
        mention = replyMentionPrefix(author.acct, own, text);
      }
    }
    if (mastodonLength(`${mention}${text}`, '', account.urlCharacters) > account.maxCharacters) {
      return mention ? `This server limits posts to ${account.maxCharacters} characters, counting who it replies to.` : `This server limits posts to ${account.maxCharacters} characters.`;
    }
    return null;
  }

  listRefusal({ list, person }: ChannelListInput): string | null {
    if (list !== undefined && !/^[0-9]{1,30}$/.test(list)) return 'That needs the ID of a list.';
    return person !== undefined && !mastodonPerson(person) ? 'That is not a Mastodon handle.' : null;
  }

  listCost({ action }: ChannelListInput): string[] {
    return action === 'add' ? ['Mastodon only lets you add people you follow.'] : [];
  }

  actRefusal({ action, target }: ChannelActInput): string | null {
    if (POST_ACTIONS.has(action)) return mastodonPost(target, this.account()?.instance ?? '') ? null : 'That needs the address or ID of a post.';
    return mastodonPerson(target) ? null : 'That is not a Mastodon handle.';
  }

  messageRefusal(to: string, text: string): string | null {
    const person = mastodonPerson(to);
    if (!person || !('acct' in person)) return 'That needs a Mastodon handle.';
    const account = this.account();
    return account && mastodonLength(`@${person.acct} ${text}`, '', account.urlCharacters) > account.maxCharacters ? `This server limits messages to ${account.maxCharacters} characters, counting who it goes to.` : null;
  }

  postCost(_text: string, { replyTo }: ChannelPostOptions): string[] {
    return replyTo === undefined ? [] : ['Mastodon delivers a reply by mentioning its author, so their handle goes at the front.'];
  }
  actCost(): string[] { return []; }
  messageCost(to: string): string[] {
    const person = mastodonPerson(to);
    return [`Mastodon delivers this by mentioning them, so @${person && 'acct' in person ? person.acct : to} goes at the front. The people running both servers can read direct messages.`];
  }

  /** Checks the token still belongs to the connected account. Writes check every time, and reads every half hour. */
  private async session(fresh: boolean): Promise<{ account: StoredAccount; token: string }> {
    const refusal = this.refusal();
    if (refusal) throw new Error(refusal);
    const account = this.account()!;
    const token = this.host.credentials.get('mastodon.accessToken')!;
    const fingerprint = createHash('sha256').update(token).digest('hex');
    if (fresh || !this.verified || this.verified.token !== fingerprint || this.verified.until <= this.host.now()) {
      this.verified = null;
      let me: z.infer<typeof accountShape>;
      try { me = accountShape.parse(await this.host.api(`https://${account.instance}/api/v1/accounts/verify_credentials`, { bearerToken: token, oauthProvider: 'mastodon', instance: account.instance, signal: AbortSignal.timeout(15_000) })); }
      catch { throw new Error('Mastodon did not accept the token, so nothing was sent. Check it on its page in Connections.'); }
      if (me.id !== account.id) throw new Error('That token belongs to a different account, so nothing was sent.');
      this.verified = { until: this.host.now() + SESSION_REUSE_MS, token: fingerprint };
    }
    return { account, token };
  }

  private async get(path: string, params: Record<string, string | undefined>, fresh = false): Promise<unknown> {
    const { account, token } = await this.session(fresh);
    const url = new URL(`https://${account.instance}${path}`);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.append(key, value);
    return this.host.api(url.href, { bearerToken: token, oauthProvider: 'mastodon', instance: account.instance, signal: AbortSignal.timeout(15_000) });
  }

  private entry(status: z.infer<typeof statusShape>): PostView {
    const shown = status.reblog ?? status;
    const account = this.account()!;
    this.rememberAuthor(shown.id, shown.account.acct, shown.account.id === account.id);
    const url = shown.url && /^https:\/\//i.test(shown.url) ? shown.url : `https://${account.instance}/@${shown.account.acct}/${shown.id}`;
    return { kind: 'post', id: shown.id, url, author: { handle: shown.account.acct, name: literalText(shown.account.display_name, 200) }, text: htmlText(shown.content, TEXT_CHARS), ...(shown.created_at ? { at: shown.created_at } : {}), ...(shown.in_reply_to_id ? { replyingTo: shown.in_reply_to_id } : {}) };
  }

  private person(account: z.infer<typeof accountShape>): ChannelEntry {
    return { kind: 'person', id: account.id, handle: account.acct, name: literalText(account.display_name, 200), about: htmlText(account.note, 400) };
  }

  /** Remote accounts are only known to a server once it has looked them up, which is what asking it to resolve does. */
  private async personId(target: string, fresh = false): Promise<string> {
    const person = mastodonPerson(target);
    if (!person) throw new Error('That is not a Mastodon handle.');
    if ('id' in person) return person.id;
    const { accounts } = searchResult.parse(await this.get('/api/v2/search', { q: person.acct, type: 'accounts', resolve: 'true', limit: '5' }, fresh));
    const instance = this.account()!.instance;
    const local = person.acct.endsWith(`@${instance}`) ? person.acct.slice(0, -instance.length - 1) : person.acct;
    const found = accounts?.find(entry => entry.acct.toLowerCase() === local);
    if (!found) throw new Error('Could not find that Mastodon account, so nothing was sent.');
    return found.id;
  }

  private async postId(target: string, fresh = false): Promise<string> {
    const post = mastodonPost(target, this.account()!.instance);
    if (!post) throw new Error('That needs the address or ID of a post.');
    if ('id' in post) return post.id;
    const found = searchResult.parse(await this.get('/api/v2/search', { q: post.url, type: 'statuses', resolve: 'true', limit: '1' }, fresh)).statuses?.[0];
    if (!found) throw new Error('Could not find that post, so nothing was sent.');
    return found.id;
  }

  async read({ read, query, target, limit, cursor }: ChannelReadInput): Promise<ChannelPage> {
    const size = String(Math.min(limit, MOST_PER_PAGE));
    try {
      const { account } = await this.session(false);
      let page: { items: ChannelEntry[]; next: string | null };
      const posts = (rows: z.infer<typeof statuses>, cursors = true) => ({ items: rows.map(row => this.entry(row)), next: cursors ? rows.at(-1)?.id ?? null : null });
      if (read === 'home') page = posts(statuses.parse(await this.get('/api/v1/timelines/home', { limit: size, max_id: cursor })));
      else if (read === 'list') page = posts(statuses.parse(await this.get(`/api/v1/timelines/list/${target}`, { limit: size, max_id: cursor })));
      else if (read === 'lists') page = { items: listRows.parse(await this.get('/api/v1/lists', {})).map((entry): ChannelEntry => ({ kind: 'list', id: entry.id, name: literalText(entry.title, 200) })), next: null };
      else if (read === 'person') page = posts(statuses.parse(await this.get(`/api/v1/accounts/${await this.personId(target!)}/statuses`, { limit: size, max_id: cursor })));
      // These two page by a header the transport does not keep, so only the first page is offered.
      else if (read === 'likes') page = posts(statuses.parse(await this.get('/api/v1/favourites', { limit: size })), false);
      else if (read === 'bookmarks') page = posts(statuses.parse(await this.get('/api/v1/bookmarks', { limit: size })), false);
      else if (read === 'post') page = { items: [this.entry(statusShape.parse(await this.get(`/api/v1/statuses/${await this.postId(target!)}`, {})))], next: null };
      else if (read === 'profile') page = { items: [this.person(accountShape.parse(await this.get(`/api/v1/accounts/${await this.personId(target!)}`, {})))], next: null };
      else if (read === 'search') {
        const offset = Number(cursor ?? 0);
        const rows = searchResult.parse(await this.get('/api/v2/search', { q: query!, type: 'statuses', limit: size, ...(offset ? { offset: String(offset) } : {}) })).statuses ?? [];
        page = { items: rows.map(row => this.entry(row)), next: rows.length ? String(offset + rows.length) : null };
      } else if (read === 'mentions') {
        const rows = notifications.parse(await this.get('/api/v1/notifications', { 'types[]': 'mention', limit: size, max_id: cursor }));
        page = { items: rows.flatMap(row => row.status ? [this.entry(row.status)] : []), next: rows.at(-1)?.id ?? null };
      } else if (read === 'following' || read === 'followers') {
        page = { items: people.parse(await this.get(`/api/v1/accounts/${target ? await this.personId(target) : account.id}/${read}`, { limit: size })).map(entry => this.person(entry)), next: null };
      } else {
        const wanted = target ? mastodonPerson(target) : null;
        const rows = conversations.parse(await this.get('/api/v1/conversations', { limit: size }));
        const matching = wanted ? rows.filter(row => row.accounts.some(entry => 'id' in wanted ? entry.id === wanted.id : entry.acct.toLowerCase() === wanted.acct || `${entry.acct}@${account.instance}`.toLowerCase() === wanted.acct)) : rows;
        page = { items: matching.flatMap((row): ChannelEntry[] => row.last_status ? [{ kind: 'message', id: row.last_status.id, conversation: row.id, from: row.last_status.account.acct, text: htmlText(row.last_status.content, TEXT_CHARS), ...(row.last_status.created_at ? { at: row.last_status.created_at } : {}) }] : []), next: null };
      }
      return { ...page, chargedMicros: 0 };
    } catch (error) {
      if (error instanceof Error && /token|not found|Could not find/.test(error.message)) throw new Error(error.message.replace(', so nothing was sent', ''));
      throw new Error('Mastodon did not return that. The token may need more permission, or a limit was reached.');
    }
  }

  private async send(path: string, body?: Record<string, unknown>): Promise<unknown> {
    const { account, token } = await this.session(true);
    try {
      return await this.host.write(`https://${account.instance}${path}`, body, { signal: AbortSignal.timeout(15_000), bearerToken: token, instance: account.instance });
    } catch (error) { throw sendFailed('Mastodon', error); }
  }

  private async sendStatus(body: Record<string, unknown>): Promise<ChannelSent> {
    const status = statusBody.pick({ id: true, url: true }).safeParse(await this.send('/api/v1/statuses', body));
    if (!status.success) throw new Error(MAYBE_SENT('Mastodon'));
    return { id: status.data.id, ...(status.data.url ? { url: status.data.url } : {}) };
  }

  async post(text: string, { replyTo, quote, poll }: ChannelPostOptions): Promise<ChannelSent> {
    const extra: Record<string, unknown> = { ...(poll ? { poll: { options: poll.options, expires_in: poll.minutes * 60 } } : {}) };
    if (quote !== undefined) {
      try { extra.quoted_status_id = await this.postId(quote); }
      catch { throw new Error('Could not find that post, so nothing was sent.'); }
    }
    if (replyTo === undefined) return this.sendStatus({ status: text, visibility: 'public', ...extra });
    let parent: z.infer<typeof statusShape>;
    try { parent = statusShape.parse(await this.get(`/api/v1/statuses/${await this.postId(replyTo)}`, {})); }
    catch { throw new Error('Could not find that post, so nothing was sent.'); }
    const author = parent.account.acct;
    const account = this.account()!;
    const mention = replyMentionPrefix(author, parent.account.id === account.id, text);
    const status = `${mention}${text}`;
    if (mastodonLength(status, '', account.urlCharacters) > account.maxCharacters) throw new Error(`This server limits posts to ${account.maxCharacters} characters, counting who it replies to.`);
    return this.sendStatus({ status, visibility: 'public', in_reply_to_id: parent.id, ...extra });
  }

  async act({ action, target }: ChannelActInput): Promise<ChannelSent> {
    const words: Partial<Record<ChannelAction, string>> = { like: 'favourite', unlike: 'unfavourite', repost: 'reblog', unrepost: 'unreblog', bookmark: 'bookmark', unbookmark: 'unbookmark' };
    if (POST_ACTIONS.has(action)) {
      let id: string;
      try { id = await this.postId(target); } catch { throw new Error('Could not find that post, so nothing was sent.'); }
      if (action !== 'delete') { await this.send(`/api/v1/statuses/${id}/${words[action]}`); return {}; }
      const { account, token } = await this.session(true);
      try { await this.host.write(`https://${account.instance}/api/v1/statuses/${id}`, undefined, { signal: AbortSignal.timeout(15_000), bearerToken: token, instance: account.instance, method: 'DELETE' }); return {}; }
      catch (error) { throw sendFailed('Mastodon', error); }
    }
    let id: string;
    try { id = await this.personId(target); } catch { throw new Error('Could not find that Mastodon account, so nothing was sent.'); }
    if (id === this.account()!.id) throw new Error('That is your own account.');
    await this.send(`/api/v1/accounts/${id}/${action}`);
    return {};
  }

  async list({ action, name, list, person }: ChannelListInput): Promise<ChannelSent> {
    if (action === 'create') {
      const made = z.object({ id: z.string().max(30) }).safeParse(await this.send('/api/v1/lists', { title: name }));
      return made.success ? { id: made.data.id } : {};
    }
    const { account, token } = await this.session(true);
    let id: string | undefined;
    if (person) {
      try { id = await this.personId(person); } catch { throw new Error('Could not find that Mastodon account, so nothing was sent.'); }
    }
    const path = action === 'delete' ? `/api/v1/lists/${list}` : `/api/v1/lists/${list}/accounts`;
    const options = { signal: AbortSignal.timeout(15_000), bearerToken: token, instance: account.instance };
    try {
      await this.host.write(`https://${account.instance}${path}`, id ? { account_ids: [id] } : undefined, { ...options, ...(action === 'add' ? {} : { method: 'DELETE' as const }) });
      return {};
    } catch (error) { throw sendFailed('Mastodon', error); }
  }

  async message(to: string, text: string): Promise<ChannelSent> {
    const person = mastodonPerson(to);
    if (!person || !('acct' in person)) throw new Error('That needs a Mastodon handle.');
    try { await this.personId(to); } catch { throw new Error('Could not find that Mastodon account, so nothing was sent.'); }
    await this.sendStatus({ status: `@${person.acct} ${text}`, visibility: 'direct' });
    return {};
  }
}
