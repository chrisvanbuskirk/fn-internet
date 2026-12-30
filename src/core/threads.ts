import { randomBytes } from 'node:crypto';
import { ProviderBusyError } from '../connectors/api-http.js';
import { neverConnected } from '../connectors/network.js';
import { CredentialsUnavailable } from './credentials.js';
import { postDetails } from './posts.js';
import type { Connector, IncomingThread, IncomingThreadNode, IncomingThreadPost, Item, PostDetails, ThreadContext, ThreadCost, ThreadLimits, ThreadNode, ThreadView } from './types.js';

/** What one load may read. These are the app's limits, not the provider's, and a connector stops at them. */
export const THREAD_LIMITS: ThreadLimits = { ancestors: 10, depth: 2, posts: 40 };
const DEADLINE_MS = 30_000;
/** A conversation is kept in memory only, for this long, and never written to the library. */
const LIFETIME_MS = 15 * 60_000;
const MOST_KEPT = 20;
const MOST_LOADING = 4;
/** Asking again this soon gets what was just read, so a held key or a loop can't keep a provider busy. */
const AGAIN_AFTER_MS = 30_000;

/** A watch reads a conversation again this often, for this long, and only this many at once. */
export const WATCH_EVERY_MS = 15 * 60_000;
const WATCH_MS = 2 * 60 * 60_000;
export const MOST_WATCHES = 5;

export class ThreadConfirmError extends Error {}
export class ThreadWatchUnsupportedError extends Error {}

export interface ThreadReservation {
  /** Settles a paid reservation after the provider responds cleanly; pass null to keep the full reservation on uncertain failures. */
  settle(actualMicros: number | null): void;
}

export interface ThreadHost {
  item(id: string): Item;
  connector(id: string): Connector | undefined;
  /** Which post the connector reads around, or why this one can't have a conversation. Decided from stored state. */
  target(item: Item): { ref?: string } | { refusal: string };
  /** Upfront cost disclosure for paid providers (such as X), or null when free. */
  cost?(item: Item): ThreadCost | null;
  /** Reserves paid spend before contacting a paid provider. Returns an error string when allowance is insufficient. */
  reserve?(item: Item, cost: ThreadCost): Promise<ThreadReservation | { error: string }>;
  /** What the connector needs to read, such as a Mastodon server and its token. Null when it can't read now. */
  access(connectorId: string): Promise<Pick<ThreadContext, 'instance' | 'accessToken'> | null>;
  /** The library's own copies of these posts, from live sources of that connector. */
  held(connectorId: string, externalIds: string[]): Map<string, { id: string; read: boolean; saved: boolean }>;
  /** Which of these a person removed from the library. */
  removed(connectorId: string, externalIds: string[]): Set<string>;
  now(): number;
}

interface Kept { connectorId: string; provider: string; thread: IncomingThread; refs: Map<IncomingThreadNode, string>; fetchedAt: number }

/**
 * The conversation around a post, read on request and kept in memory for a while. Reading a view never fetches.
 * Nothing here writes the library: a conversation can't add a source, change Today, or bring back a removed post.
 */
export class Threads {
  private readonly kept = new Map<string, Kept>();
  /** Each shown post's details by its ref, so a window can ask for a picture by name and never by address. */
  private readonly pictures = new Map<string, PostDetails>();
  private readonly loading = new Map<string, Promise<ThreadView>>();
  /** Conversations a person on this computer asked to have read again for a while. In memory, so a restart ends them. */
  private readonly watches = new Map<string, { until: number; checkedAt: number; seen: Set<string>; fresh: number }>();

  constructor(private readonly host: ThreadHost) {}

  /** Whether loading this item's conversation requires explicit cost confirmation. */
  requiresConfirmation(itemId: string): boolean {
    const item = this.host.item(itemId);
    if (this.refusal(item)) return false;
    return Boolean(this.host.cost?.(item)?.confirmRequired);
  }

  /** What's already been read for this item, or why there's nothing to read. No request is ever made. */
  read(itemId: string): ThreadView {
    const item = this.host.item(itemId);
    const refusal = this.refusal(item);
    if (refusal) return { itemId: item.id, status: 'unsupported', reason: refusal, ancestors: [], replies: [], notes: [] };
    this.forgetOld();
    const kept = this.kept.get(item.id);
    this.forgetWatches();
    const cost = this.host.cost?.(item) ?? null;
    const extra = { ...(cost ? { cost } : {}), canWatch: !cost };
    return kept
      ? this.withWatch({ ...this.view(item, kept), ...extra })
      : { itemId: item.id, status: 'not_loaded', provider: this.host.connector(item.connectorId)!.name, ancestors: [], replies: [], notes: [], ...extra };
  }

  /** Reads the conversation from its provider, within the limits. Two asks for one item share one request. */
  load(itemId: string, options: { confirm?: boolean } = {}): Promise<ThreadView> {
    const item = this.host.item(itemId);
    if (this.refusal(item)) return Promise.resolve(this.read(item.id));
    const cost = this.host.cost?.(item) ?? null;
    if (cost?.confirmRequired && !options.confirm) {
      return Promise.reject(new ThreadConfirmError(`Confirm before loading this conversation. ${cost.summary}`));
    }
    const pending = this.loading.get(item.id);
    if (pending) return pending;
    const kept = this.kept.get(item.id);
    if (kept && this.host.now() - kept.fetchedAt < AGAIN_AFTER_MS) return Promise.resolve(this.read(item.id));
    if (this.loading.size >= MOST_LOADING) return Promise.resolve({ ...this.read(item.id), error: 'Too many conversations are loading. Try again in a moment.' });
    const request = this.fetch(item, cost).finally(() => this.loading.delete(item.id));
    this.loading.set(item.id, request);
    // Loading it is looking at it, so a watch counts new replies from here.
    return request.then(view => { this.looked(item.id); return this.withWatch(view); });
  }

  /** Reads the conversation again every 15 minutes for two hours. It needs a loaded conversation, and at most five run at once. */
  async watch(itemId: string): Promise<ThreadView> {
    const item = this.host.item(itemId);
    if (this.refusal(item)) return this.read(item.id);
    if (this.host.cost?.(item)) {
      throw new ThreadWatchUnsupportedError("Watching conversations isn't available for paid providers like X.");
    }
    this.forgetWatches();
    if (!this.watches.has(item.id) && this.watches.size >= MOST_WATCHES) return { ...this.read(item.id), error: `You can watch ${MOST_WATCHES} conversations at once. Stop one first.` };
    const view = this.kept.has(item.id) ? this.read(item.id) : await this.load(item.id);
    const kept = this.kept.get(item.id);
    if (view.status !== 'loaded' || !kept) return view;
    this.watches.set(item.id, { until: this.host.now() + WATCH_MS, checkedAt: kept.fetchedAt, seen: replyIds(kept.thread), fresh: 0 });
    return this.read(item.id);
  }

  unwatch(itemId: string): ThreadView {
    const item = this.host.item(itemId);
    this.watches.delete(item.id);
    return this.read(item.id);
  }

  /** Watched conversations whose next read is due. Expired watches end here. */
  due(): string[] {
    this.forgetWatches();
    const now = this.host.now();
    return [...this.watches].filter(([, watch]) => now - watch.checkedAt >= WATCH_EVERY_MS).map(([itemId]) => itemId);
  }

  /**
   * Reads a watched conversation again, once, however long it's been: after sleep there's one catch-up, not one for
   * every missed turn. A failure keeps what was read, and waits for the next turn rather than trying again at once.
   */
  async check(itemId: string): Promise<void> {
    const watch = this.watches.get(itemId);
    if (!watch) return;
    watch.checkedAt = this.host.now();
    let item: Item;
    try { item = this.host.item(itemId); } catch { this.watches.delete(itemId); return; }
    if (this.refusal(item) || this.host.cost?.(item)) { this.watches.delete(itemId); return; }
    const pending = this.loading.get(item.id) ?? this.fetch(item, null).finally(() => this.loading.delete(item.id));
    this.loading.set(item.id, pending);
    await pending;
    const kept = this.kept.get(item.id);
    if (!kept) return;
    for (const id of replyIds(kept.thread)) if (!watch.seen.has(id)) { watch.seen.add(id); watch.fresh++; }
  }

  private looked(itemId: string): void {
    const watch = this.watches.get(itemId);
    const kept = this.kept.get(itemId);
    if (!watch || !kept) return;
    watch.seen = replyIds(kept.thread);
    watch.fresh = 0;
    watch.checkedAt = kept.fetchedAt;
  }

  private withWatch(view: ThreadView): ThreadView {
    const watch = this.watches.get(view.itemId);
    return watch && view.status === 'loaded' ? { ...view, watch: { until: new Date(watch.until).toISOString(), checkedAt: new Date(watch.checkedAt).toISOString(), newReplies: watch.fresh } } : view;
  }

  private forgetWatches(): void {
    const now = this.host.now();
    for (const [itemId, watch] of this.watches) if (now >= watch.until) this.watches.delete(itemId);
  }

  /** The address of one of a shown post's pictures, by its ref and slot name. */
  picture(ref: string): PostDetails | undefined {
    this.forgetOld();
    return this.pictures.get(ref);
  }

  private refusal(item: Item): string | null {
    if (item.kind !== 'post') return 'Only posts have conversations.';
    if (!this.host.connector(item.connectorId)?.thread) return "Conversations aren't available for these posts yet.";
    const target = this.host.target(item);
    return 'refusal' in target ? target.refusal : null;
  }

  private async fetch(item: Item, cost: ThreadCost | null): Promise<ThreadView> {
    const connector = this.host.connector(item.connectorId)!;
    const failed = (error: string) => ({ ...this.read(item.id), error });
    const access = await this.host.access(item.connectorId).catch(error => error instanceof CredentialsUnavailable ? 'locked' as const : null);
    if (access === 'locked') return failed(`Saved keys are locked or can't be read, so ${connector.name}'s conversations can't be read right now.`);
    if (!access) return failed(`${connector.name} isn't connected, so its conversations can't be read.`);
    let reservation: ThreadReservation | null = null;
    if (cost && this.host.reserve) {
      const reserved = await this.host.reserve(item, cost);
      if ('error' in reserved) return failed(reserved.error);
      reservation = reserved;
    }
    let thread: IncomingThread;
    try {
      const target = this.host.target(item);
      thread = await connector.thread!({ externalId: item.externalId, ...('ref' in target ? { ref: target.ref } : {}) }, { signal: AbortSignal.timeout(DEADLINE_MS), limits: THREAD_LIMITS, ...access });
      reservation?.settle(thread.billedMicros ?? cost?.maxMicros ?? null);
    } catch (error) {
      // If nothing reached the provider before failing, refund the unsent portion (0 if Call 1 never connected, or Call 1's actual cost if Call 2 never connected).
      if (neverConnected(error)) {
        const spent = error instanceof Error && 'billedMicros' in error && typeof (error as { billedMicros?: unknown }).billedMicros === 'number'
          ? (error as { billedMicros: number }).billedMicros
          : 0;
        reservation?.settle(spent);
      } else {
        // Conservative settlement: if the network call failed after connecting, keep the reservation because X may still have billed.
        reservation?.settle(null);
      }
      // What the provider said stays out of it, and whatever was read before is still shown.
      return failed(error instanceof ProviderBusyError ? `${connector.name} asked to slow down. Try again in a few minutes.` : `${connector.name} didn't return this conversation. Try again later.`);
    }
    const kept: Kept = { connectorId: item.connectorId, provider: connector.name, thread: bounded(thread), refs: new Map(), fetchedAt: this.host.now() };
    this.forget(item.id);
    this.kept.set(item.id, kept);
    for (const itemId of [...this.kept.keys()]) {
      if (this.kept.size <= MOST_KEPT) break;
      if (!this.watches.has(itemId)) this.forget(itemId);
    }
    const extra = { ...(cost ? { cost } : {}), canWatch: !cost };
    return { ...this.view(item, kept), ...extra };
  }

  private view(item: Item, kept: Kept): ThreadView {
    const roots = [...kept.thread.ancestors, ...(kept.thread.quoted ? [kept.thread.quoted] : []), ...kept.thread.replies];
    const ids = [...walk(roots)].flatMap(node => node.externalId ? [node.externalId] : []);
    const held = this.host.held(kept.connectorId, ids);
    const removed = this.host.removed(kept.connectorId, ids);
    const shown = (node: IncomingThreadNode): ThreadNode => {
      let ref = kept.refs.get(node);
      if (!ref) {
        ref = randomBytes(12).toString('base64url');
        kept.refs.set(node, ref);
      }
      const replies = node.replies.map(shown);
      if (node.externalId && removed.has(node.externalId)) return { kind: 'removed', ref, replies };
      if (node.kind === 'unavailable') return { kind: 'unavailable', ref, replies };
      this.pictures.set(ref, node.post);
      const copy = held.get(node.externalId);
      return { kind: 'post', ref, url: node.url, ...(node.publishedAt ? { publishedAt: node.publishedAt } : {}), post: node.post, ...(copy ? { item: copy } : {}), replies, moreReplies: node.moreReplies };
    };
    const ancestors = kept.thread.ancestors.map(shown);
    const quoted = kept.thread.quoted ? shown(kept.thread.quoted) : undefined;
    const replies = kept.thread.replies.map(shown);
    return {
      itemId: item.id, status: 'loaded', provider: kept.provider,
      fetchedAt: new Date(kept.fetchedAt).toISOString(), expiresAt: new Date(kept.fetchedAt + LIFETIME_MS).toISOString(),
      ancestors, ...(quoted ? { quoted } : {}), replies, notes: notes(kept),
    };
  }

  private forget(itemId: string): void {
    const kept = this.kept.get(itemId);
    if (!kept) return;
    for (const ref of kept.refs.values()) this.pictures.delete(ref);
    this.kept.delete(itemId);
  }

  private forgetOld(): void {
    const now = this.host.now();
    // A watched conversation is read again before it would go, and is kept while it's watched.
    for (const [itemId, kept] of this.kept) if (now - kept.fetchedAt >= LIFETIME_MS && !this.watches.has(itemId)) this.forget(itemId);
  }
}

/** Every reply's ID, at any level, so a watch can tell which arrived since it last looked. */
function replyIds(thread: IncomingThread): Set<string> {
  return new Set([...walk(thread.replies)].flatMap(node => node.externalId ? [node.externalId] : []));
}

function* walk(nodes: IncomingThreadNode[]): Generator<IncomingThreadNode> {
  for (const node of nodes) {
    yield node;
    yield* walk(node.replies);
  }
}

/** The core's limits, whatever a connector returned, and only posts that pass the same check as a stored one. */
function bounded(thread: IncomingThread): IncomingThread {
  let left = THREAD_LIMITS.posts;
  let full = thread.full;
  const take = (nodes: IncomingThreadNode[], level: number): IncomingThreadNode[] => {
    const kept: IncomingThreadNode[] = [];
    for (const node of nodes) {
      if (left <= 0) { full = true; break; }
      left--;
      const replies = level < THREAD_LIMITS.depth ? take(node.replies, level + 1) : [];
      const cut = node.replies.length > replies.length;
      if (node.kind === 'unavailable') { kept.push({ kind: 'unavailable', ...(node.externalId ? { externalId: node.externalId } : {}), replies }); continue; }
      const post = postDetails.safeParse(node.post);
      if (!post.success) { kept.push({ kind: 'unavailable', replies }); continue; }
      kept.push({ ...node, post: post.data, replies, moreReplies: node.moreReplies || cut });
    }
    return kept;
  };
  const ancestors = take(thread.ancestors.slice(-THREAD_LIMITS.ancestors), THREAD_LIMITS.depth);
  let quoted: IncomingThreadPost | undefined;
  if (thread.quoted && left > 0) {
    left--;
    const parsedQuote = postDetails.safeParse(thread.quoted.post);
    if (parsedQuote.success) quoted = { ...thread.quoted, post: parsedQuote.data, replies: [], moreReplies: false };
  }
  const replies = take(thread.replies, 1);
  return { ancestors, moreAncestors: thread.moreAncestors || thread.ancestors.length > ancestors.length, ...(quoted ? { quoted } : {}), replies, full,
    ...(thread.withheld ? { withheld: true } : {}), notes: (thread.notes ?? []).slice(0, 3).map(note => note.slice(0, 300)) };
}

function notes({ provider, thread }: Kept): string[] {
  const lines = [`This is what ${provider} returned. It can leave out replies.`];
  if (thread.moreAncestors) lines.push('The conversation started before the earliest post shown.');
  if (!thread.replies.length) lines.push(`${provider} returned no replies.`);
  if (thread.full) lines.push(`Only the first ${THREAD_LIMITS.posts} posts are shown.`);
  if (thread.withheld) lines.push('Followers-only posts and direct messages are left out, with their replies.');
  lines.push(...thread.notes ?? []);
  if ([...walk(thread.replies)].some(node => node.kind === 'post' && node.moreReplies)) lines.push(`Some replies aren't shown. Open a post on ${provider} to see the rest.`);
  return lines;
}
