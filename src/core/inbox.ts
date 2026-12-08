import { z } from 'zod';
import { ProviderBusyError, type ApiFetcher } from '../connectors/api-http.js';
import { mastodonMentions } from '../connectors/mastodon.js';
import { mastodonOwner } from './channel-mastodon.js';
import { postImage, type PostImageSlot } from './posts.js';
import type { Store } from './store.js';
import type { InboxEvent, InboxPage, InboxRefresh } from './types.js';

/** One refresh reads at most this many pages of mentions. More waiting is said, and the next refresh goes on from there. */
const MOST_PAGES = 3;
const DEADLINE_MS = 30_000;
const BUSY = 'Mastodon asked to slow down. Try again in a few minutes.';
const FAILED = "Your Mastodon server didn't return your mentions. Try again later.";

export interface InboxHost {
  store: Store;
  api: ApiFetcher;
  now(): number;
  /** The connected Mastodon account, whose token was checked against its server, or null. */
  account(): { id: string; instance: string; username: string } | null;
  /** The saved token. It throws when keys are locked, which is never the same as not configured. */
  token(): string | undefined;
  /** The library's own copies of these posts, so a mention already collected can open beside the list. */
  held(externalIds: string[]): Map<string, { id: string; read: boolean; saved: boolean }>;
}

const position = (event: { at: string; id: string }) => Buffer.from(JSON.stringify([event.at, event.id]), 'utf8').toString('base64url');
function readPosition(text: string): { at: string; id: string } | null {
  if (text.length > 400 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const parsed = z.tuple([z.string().min(1).max(64), z.string().regex(/^[0-9]{1,30}$/)]).safeParse(JSON.parse(Buffer.from(text, 'base64url').toString('utf8')));
    return parsed.success ? { at: parsed.data[0], id: parsed.data[1] } : null;
  } catch { return null; }
}

export class InboxConflict extends Error {
  constructor(readonly current: InboxEvent) { super('Someone changed this mention in the meantime. Here is how it stands now.'); }
}

/**
 * Mentions of the person's own Mastodon account, read only when a person on this computer asks. They're kept apart
 * from the library's items, so nothing that searches, ranks, or reads the library for a model ever sees them, and each
 * belongs to the account it was read from. Read and Done are this app's own, and change nothing on Mastodon.
 */
export class Inbox {
  private pending: Promise<InboxRefresh> | null = null;

  constructor(private readonly host: InboxHost) {}

  list(input: unknown = {}): InboxPage {
    const query = z.object({
      show: z.enum(['open', 'unread', 'done']).default('open'),
      limit: z.number().int().min(1).max(100).default(30),
      after: z.string().min(1).max(400).transform((text, context) => {
        const found = readPosition(text);
        if (!found) context.addIssue({ code: 'custom', message: "That after value isn't one this list returned. Start again without it." });
        return found ?? z.NEVER;
      }).optional(),
    }).strict().parse(input);
    const account = this.host.account();
    if (!account) return { account: null, lastCheckedAt: null, lastError: null, moreWaiting: false, items: [], total: 0, unread: 0, nextAfter: null };
    const key = mastodonOwner(account);
    const state = this.host.store.inboxState(key);
    const { total, unread, rows } = this.host.store.inboxList(key, query.show, query.after, query.limit + 1);
    const shown = rows.slice(0, query.limit);
    const held = this.host.held(shown.map(row => row.externalId));
    const items = shown.flatMap(row => this.event(row, held));
    const last = shown.at(-1);
    return { account: { username: account.username, server: account.instance }, lastCheckedAt: state.lastCheckedAt, lastError: state.lastError, moreWaiting: state.moreWaiting,
      items, total, unread, nextAfter: rows.length > query.limit && last ? position(last) : null };
  }

  /** Reads new mentions. Two asks share one read, and a failure keeps every mention already here. */
  refresh(): Promise<InboxRefresh> {
    this.pending ??= this.read().finally(() => { this.pending = null; });
    return this.pending;
  }

  update(id: string, input: unknown): InboxEvent {
    const change = z.object({ read: z.boolean().optional(), done: z.boolean().optional(), revision: z.number().int().min(1).optional() }).strict()
      .refine(value => value.read !== undefined || value.done !== undefined, 'Provide read or done.').parse(input);
    const account = this.host.account();
    const key = account ? mastodonOwner(account) : null;
    const wanted = z.string().regex(/^[0-9]{1,30}$/).safeParse(id);
    const result = key && wanted.success ? this.host.store.inboxUpdate(key, wanted.data, change, change.revision) : 'missing';
    const current = key && wanted.success ? this.host.store.inboxGet(key, wanted.data) : null;
    const shown = current ? this.event(current, this.host.held([current.externalId]))[0] : undefined;
    if (result === 'missing' || !shown) throw new Error('Mention not found.');
    if (result === 'stale') throw new InboxConflict(shown);
    return shown;
  }

  /** One of a mention's pictures, by name. The address is the one its server gave. */
  picture(id: string, slot: PostImageSlot): string | undefined {
    const account = this.host.account();
    const wanted = z.string().regex(/^[0-9]{1,30}$/).safeParse(id);
    const event = account && wanted.success ? this.host.store.inboxGet(mastodonOwner(account), wanted.data) : null;
    return event?.post ? postImage(event.post, slot) : undefined;
  }

  private event(row: ReturnType<Store['inboxGet']> & object, held: Map<string, { id: string; read: boolean; saved: boolean }>): InboxEvent[] {
    if (!row.actor || !row.post) return [];
    const copy = held.get(row.externalId);
    return [{ id: row.id, kind: row.kind, actor: row.actor, post: row.post, url: row.url, at: row.at, read: row.read, done: row.done, revision: row.revision, ...(copy ? { item: copy } : {}) }];
  }

  private async read(): Promise<InboxRefresh> {
    const account = this.host.account();
    if (!account) return { status: 'skipped', reason: 'not_connected', added: 0, moreWaiting: false };
    let token: string | undefined;
    try { token = this.host.token(); } catch { return { status: 'skipped', reason: 'locked', added: 0, moreWaiting: false }; }
    if (!token) return { status: 'skipped', reason: 'not_connected', added: 0, moreWaiting: false };
    const key = mastodonOwner(account);
    const at = () => new Date(this.host.now()).toISOString();
    let since = this.host.store.inboxState(key).newestId;
    // The first read takes the newest page only. Mentions from before it aren't read.
    const first = since === null;
    let added = 0;
    let moreWaiting = false;
    try {
      for (let page = 0; page < MOST_PAGES; page++) {
        const result = await mastodonMentions(account.instance, token, account.id, since, AbortSignal.timeout(DEADLINE_MS), this.host.api);
        const now = this.host.account();
        // Another account was connected while this one was being read, so nothing read for the old one is kept under it now.
        if (!now || mastodonOwner(now) !== key) return { status: 'skipped', reason: 'account_changed', added, moreWaiting: false };
        moreWaiting = !first && result.full && page === MOST_PAGES - 1;
        added += this.host.store.inboxAdd(key, result.mentions, result.newestId, moreWaiting, at());
        if (first || !result.full || result.newestId === since) break;
        since = result.newestId;
      }
      return { status: 'ok', added, moreWaiting };
    } catch (error) {
      const message = error instanceof ProviderBusyError ? BUSY : FAILED;
      this.host.store.inboxAttempt(key, at(), message);
      return { status: 'error', error: message, added, moreWaiting: false };
    }
  }
}
