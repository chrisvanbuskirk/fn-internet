import { z } from 'zod';
import { ProviderRefusedError, type ApiFetcher, type ProviderWriter } from '../connectors/api-http.js';
import { neverConnected } from '../connectors/network.js';
import type { AccountManager } from './accounts.js';
import type { CredentialStore } from './credentials.js';
import type { Store } from './store.js';

/** Channels are registered explicitly in `channels.ts`. A new one adds an id here and a class there. */
export const CHANNELS = ['x', 'bluesky', 'mastodon'] as const;
export type ChannelId = typeof CHANNELS[number];
export const CHANNEL_NAMES: Record<ChannelId, string> = { x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon' };

export const CHANNEL_READS = ['home', 'mentions', 'search', 'person', 'post', 'profile', 'likes', 'bookmarks', 'following', 'followers', 'messages', 'lists', 'list'] as const;
export type ChannelRead = typeof CHANNEL_READS[number];
export const CHANNEL_ACTIONS = ['like', 'unlike', 'repost', 'unrepost', 'follow', 'unfollow', 'mute', 'unmute', 'block', 'unblock', 'bookmark', 'unbookmark', 'delete'] as const;
export type ChannelAction = typeof CHANNEL_ACTIONS[number];

export const LIST_ACTIONS = ['create', 'delete', 'add', 'remove'] as const;
export type ListAction = typeof LIST_ACTIONS[number];

export const POST_ACTIONS: ReadonlySet<ChannelAction> = new Set(['like', 'unlike', 'repost', 'unrepost', 'bookmark', 'unbookmark', 'delete']);
/** Public moves a misled model could aim at someone, so their target has to come from the person's own words. */
export const NAMED_ACTIONS: ReadonlySet<ChannelAction> = new Set(['repost', 'follow', 'delete']);
/** Only the person sees these. Everything else a channel does shows under their name, so its card is level `send`. */
export const PRIVATE_ACTIONS: ReadonlySet<ChannelAction> = new Set(['mute', 'unmute', 'bookmark', 'unbookmark']);

/** What a target can point at. Each is its own namespace, because a person's ID can be the same number as a post's. */
export type ChannelTarget = 'post' | 'person' | 'list';

export interface ChannelReadInput { read: ChannelRead; query?: string | undefined; target?: string | undefined; limit: number; cursor?: string | undefined }
export interface ChannelActInput { action: ChannelAction; target: string }
export interface ChannelPoll { options: string[]; minutes: number }
export interface ChannelPostOptions { replyTo?: string | undefined; quote?: string | undefined; poll?: ChannelPoll | undefined }
export interface ChannelListInput { action: ListAction; name?: string | undefined; list?: string | undefined; person?: string | undefined }

export interface PostView { kind: 'post'; id: string; url: string; author: { handle?: string; name?: string }; text: string; at?: string; replyingTo?: string }
export interface PersonView { kind: 'person'; id: string; handle: string; name?: string; about?: string }
export interface MessageView { kind: 'message'; id: string; conversation?: string; from?: string; text: string; at?: string }
export interface ListView { kind: 'list'; id: string; name: string; about?: string }
export type ChannelEntry = PostView | PersonView | MessageView | ListView;
export interface ChannelPage { items: ChannelEntry[]; next: string | null; chargedMicros: number }
export interface ChannelSent { url?: string; id?: string }

/** What a channel needs from the app. Everything it does goes through these, so a test can stand in for all of them. */
export interface ChannelHost {
  store: Store;
  credentials: CredentialStore;
  accounts: AccountManager;
  api: ApiFetcher;
  write: ProviderWriter;
  now(): number;
}

export interface Channel {
  readonly id: ChannelId;
  readonly reads: ReadonlySet<ChannelRead>;
  readonly actions: ReadonlySet<ChannelAction>;
  /** Why an action omitted from `actions` is unavailable here, when the channel has a specific reason. */
  unsupportedAction?(action: ChannelAction): string;
  /** Why this channel can't be used at all right now, for a model or a person to read. */
  refusal(): string | null;
  /**
   * The one spelling of what a target points at, by how this channel would act on it, so two ways of writing one thing
   * compare equal. A handle starts with `@` and an ID doesn't. Null when it isn't one of these.
   */
  identity(kind: ChannelTarget, target: string): string | null;
  /** Why this read or action can't run. It decides from stored state, and never makes a request. */
  readRefusal(input: ChannelReadInput): string | null;
  postRefusal(text: string, options: ChannelPostOptions): string | null;
  listRefusal(input: ChannelListInput): string | null;
  actRefusal(input: ChannelActInput): string | null;
  messageRefusal(to: string, text: string): string | null;
  /** Lines for a card. They stay the same while a card waits, because a card that changes fails. */
  postCost(text: string, options: ChannelPostOptions): string[];
  listCost(input: ChannelListInput): string[];
  actCost(input: ChannelActInput): string[];
  messageCost(to: string): string[];
  read(input: ChannelReadInput): Promise<ChannelPage>;
  post(text: string, options: ChannelPostOptions): Promise<ChannelSent>;
  list(input: ChannelListInput): Promise<ChannelSent>;
  act(input: ChannelActInput): Promise<ChannelSent>;
  message(to: string, text: string): Promise<ChannelSent>;
}

export const NEVER_SENT = (name: string) => `${name} did not accept this, so nothing was sent.`;
export const NOT_REACHED = (name: string) => `${name} couldn't be reached, so nothing was sent.`;
export const MAYBE_SENT = (name: string) => `This may or may not have gone through. Check ${name} before trying again.`;
/** Whether a failed card could have sent something, so the same words must not be offered again. */
export const mayHaveGoneOut = (outcome: string | null) => Boolean(outcome?.startsWith('This may or may not'));
export const providerRefused = (error: unknown) => error instanceof ProviderRefusedError;
/** Whether a failed request did nothing at the provider: it said no, or it was never reached. */
export const nothingHappened = (error: unknown) => providerRefused(error) || neverConnected(error);
/** What a failed write can honestly say. A provider's own text never reaches it. */
export const sendFailed = (name: string, error: unknown) => new Error(providerRefused(error) ? NEVER_SENT(name) : neverConnected(error) ? NOT_REACHED(name) : MAYBE_SENT(name));

/** One odd row from a stranger should cost that row, not the whole page. */
export const validRows = <Row extends z.ZodType>(row: Row, most = 100) => z.array(z.unknown()).max(most).transform(rows => rows.flatMap((entry): z.output<Row>[] => {
  const parsed = row.safeParse(entry);
  return parsed.success ? [parsed.data] : [];
}));

/** Text a provider gives as plain text. Angle brackets stay, because a reader can see them, and a card has to show what they see. */
export function literalText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Entities become what they show, once, so an escaped bracket stays visible. */
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (!entity.startsWith('#')) return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
    const number = entity[1]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff) ? String.fromCodePoint(number) : '';
  });
}

/** HTML from a server, read once. Tags that end a line leave a space and the rest leave nothing, because a server splits one address across several. */
export function htmlText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return '';
  const text = decodeEntities(value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<\/?(?:p|br|div|li|blockquote)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, ''));
  return literalText(text, limit);
}
