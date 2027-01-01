import type { AnswerTiming } from './agent-activity.js';
import type { SettingControl, SettingsSection } from './settings-map.js';
import type { z } from 'zod';

import type { Keep } from './retention.js';
export interface PodcastHost { name: string; profile?: string | undefined }
export interface ShowCredits { hosts: PodcastHost[]; recommendations: { url: string; title: string }[] }
export interface RelatedShow { id: string; name: string; site: string | null; sourceId: string | null; publisher: boolean; hosts: string[] }
export interface PodcastChapter { startTime: number; endTime?: number; title: string }
export interface AdRange { start: number; end: number }
export interface AdBreak extends AdRange { source: 'chapter' | 'transcript' | 'reviewed' }
export interface ReviewedMarkers { batch: string; ranges: AdRange[] }
export interface PodcastDetails {
  audioUrl?: string; mime?: string; bytes?: number; duration?: number; notes?: string;
  transcripts: { url: string; type: 'text/plain' | 'text/html' | 'text/vtt' | 'application/x-subrip' | 'application/json'; language?: string }[];
  chaptersUrl?: string;
}

export interface Source {
  id: string;
  connectorId: string;
  name: string;
  config: Record<string, unknown>;
  enabled: boolean;
  weight: number;
  createdAt: string;
  lastSyncedAt: string | null;
  lastError: string | null;
  cursor: Record<string, unknown> | null;
  imageUrl?: string;
  avatarUrl?: string;
  /** Hours of the day this refreshes at. Empty means only when asked, and null means it follows its section. */
  schedule: number[] | null;
  lastAttemptAt: string | null;
  /** How long this keeps things: a number of days or `all`. Null means it follows its section. */
  retention: Keep | null;
  /** Optional folder name for organizing sources, such as websites in the sidebar. */
  folder?: string | null;
}

export interface PostLink { start: number; end: number; href: string; kind: 'link' | 'mention' | 'tag' }
export interface PostPerson { name: string; handle: string; avatar?: string | undefined }
export interface PostMedia { kind: 'image' | 'video' | 'gif' | 'audio'; preview?: string | undefined; alt?: string | undefined; width?: number | undefined; height?: number | undefined }
export interface PostDetails {
  text: string;
  links: PostLink[];
  author?: PostPerson | undefined;
  media: PostMedia[];
  card?: { url: string; title: string; description?: string | undefined; site?: string | undefined; image?: string | undefined } | undefined;
  quote?: { author: PostPerson; text: string; links: PostLink[]; media: PostMedia[]; url?: string | undefined; at?: string | undefined; warning?: string | undefined; sensitive?: boolean | undefined } | undefined;
  quotesUrl?: string | undefined;
  quoteUnavailable?: 'deleted' | 'private' | 'withheld' | undefined;
  repostedBy?: PostPerson | undefined;
  replyTo?: { handle: string; name?: string | undefined } | undefined;
  counts?: { replies?: number | undefined; reposts?: number | undefined; likes?: number | undefined; quotes?: number | undefined } | undefined;
  warning?: string | undefined;
  sensitive?: boolean | undefined;
  postedAt?: string | undefined;
}

export interface IncomingItem {
  externalId: string;
  url: string;
  /** Optional discussion or comments page for this item, such as an RSS `<comments>` link. */
  commentsUrl?: string;
  title: string;
  summary?: string;
  author?: string;
  publishedAt?: string;
  kind: 'article' | 'video' | 'post';
  imageUrl?: string;
  /** What a social post is, beyond its words. */
  post?: PostDetails;
  podcast?: PodcastDetails;
  /** The provider's own number for this post on the server it was read through, when that isn't its externalId. Never shown. */
  ref?: string;
  /**
   * Everything the item says, when the source gives more than the summary holds: plain text, one paragraph a line, and
   * never markup. The core keeps at most 100,000 characters of it, beside the item and out of every list.
   */
  text?: string;
  /** The source had more than `text` holds. */
  textTruncated?: boolean;
  /**
   * The connector is sure `text` is the whole article. A feed often carries only an excerpt, so a connector says this
   * only when it can tell, and text without it is kept as what the source carried. Text that was cut is never whole.
   */
  textWhole?: boolean;
}

/** The most of an item's whole text that is kept. A source that gives more is cut here, and the item says so. */
export const MAX_ITEM_TEXT = 100_000;
/** Where an item's whole text came from. Only `feed` is collected so far, and the rest are for sources still to come. */
export type ItemTextOrigin = 'feed' | 'site' | 'saved' | 'private_feed' | 'mail';
/** An item's whole text, read one item at a time. It is strangers' words, and plain text. */
export interface ItemText {
  itemId: string;
  /** One paragraph a line. */
  text: string;
  /** The source had more than was kept. */
  truncated: boolean;
  /**
   * Surely the whole article. When this and `truncated` are both false the text is what the source carried, which may
   * be only an excerpt, so the article itself is still worth offering.
   */
  whole: boolean;
  origin: ItemTextOrigin;
  keptAt: string;
}

export interface Item extends Omit<IncomingItem, 'text' | 'textTruncated' | 'textWhole'> {
  /** The library holds text for this item beside its summary, which `ItemText` reads. A list never carries the text itself. */
  hasText?: true;
  /** That text is surely the whole article. */
  textWhole?: true;
  /**
   * That text is the first part of an article too long to keep whole. With neither this nor `textWhole`, the text is
   * what the source carried, which may be only an excerpt, so the article itself is still worth offering.
   */
  textTruncated?: true;
  id: string;
  sourceId: string;
  connectorId: string;
  sourceName: string;
  fetchedAt: string;
  read: boolean;
  saved: boolean;
}

export type CredentialId = 'x.bearerToken' | 'youtube.apiKey' | 'bluesky.appPassword' | 'mastodon.accessToken' | 'anthropic.apiKey' | 'brave.apiKey' | 'firecrawl.apiKey' | 'perplexity.apiKey' | 'elevenlabs.apiKey' | 'openai.apiKey' | 'xai.apiKey' | 'localModel.apiKey';

/** Valid agent model identifier shared across chat, automations, and local model discovery (allows org/model and @quant tags, forbids leading '-' and '..'). */
const MODEL_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]{0,119}$/;
export const isValidModelId = (value: unknown): value is string => typeof value === 'string' && MODEL_ID_REGEX.test(value) && !value.includes('..');
export interface CredentialDefinition {
  id: CredentialId;
  label: string;
  description: string;
  setupUrl: string;
  required: boolean;
}
export interface CredentialStatus {
  id: CredentialId;
  configured: boolean;
  /** Where this key is, or where keys in this library go. `none` means nothing has been saved yet. */
  storage: 'private-file' | 'os-store' | 'none';
  updatedAt?: string;
}
/**
 * How a library's keys are kept right now. None of it needs the key, and none of it is a value.
 * `unchecked` means they're encrypted and nothing has asked the store yet, `missing` that the store has no key for them
 * or nothing says which it would be, and `unreadable` that the settings can't be read or aren't right. `paused` names
 * what can't be used until this is put right.
 */
export interface KeysStatus {
  state: 'none' | 'no-store' | 'encrypted' | 'unchecked' | 'waiting' | 'locked' | 'missing' | 'plain' | 'moving' | 'going-back' | 'unreadable';
  store: 'keychain' | 'credential-manager' | 'secret-service' | null;
  paused: string[];
}
export interface ConnectionPlanInput {
  input: string;
  kind?: 'rss' | 'podcast' | 'youtube' | 'x' | 'bluesky';
}

export interface SyncContext {
  signal: AbortSignal;
  /** A refreshed OAuth token for this connector's provider, supplied only by the core. */
  accessToken?: string;
  /** The one Mastodon server that token was checked against, supplied only by the core. */
  instance?: string;
  /** Who the connected account follows, and the account itself, by the provider's stable IDs. */
  following?: ReadonlySet<string>;
  /** Only credentials declared by this connector are accessible; never persist or return them. */
  credential(id: string): string | undefined;
  /** The app's own browser, already held to one site, supplied only by the core and only to the `site` connector. */
  site?: SiteReader;
}

/** One link on a page the app's browser read. All of it is the page's, so all of it is untrusted. */
export interface SiteLink {
  href: string;
  /** Where on the page it sat: inside an `article`, inside `main`, or anywhere else. */
  region: 'article' | 'main' | 'page';
}
/**
 * What the app's browser read from one page, already cut to fixed sizes. Every string in it came from the page, so it
 * is strangers' words: plain text, never markup, and never anything to follow.
 */
export interface SitePage {
  /** Where the browser ended up, which the guard has already held to the site. */
  address: string;
  status: number;
  /** The site's own server said it was turning this browser away. */
  refused: boolean;
  title: string;
  links: SiteLink[];
  /** `property` or `name` of each `meta` the recipe reads, lower case, with its content. */
  meta: Record<string, string>;
  /** The page's structured data, as the text of each block. The recipe parses it, within limits. */
  structured: string[];
  /** The visible text of the page's `article` element, or its `main`, or nothing. */
  text: string;
  /** The page had more text than was read. */
  textCut: boolean;
}
/**
 * Why collection stopped at a site: it showed a challenge or refused, asked for a sign-in, gave several paid articles in
 * a row as their openings only, or kept sending the browser somewhere other than the article it was asked for.
 */
export type SiteStop = 'challenge' | 'sign_in_needed' | 'teaser' | 'sent_elsewhere';
/** The most candidates one read of a source may report, and the most items it may return. The core refuses more. */
export const MOST_BATCH = 1_000;
/** How the `site` connector reaches a page. It can go nowhere but the site this run is for, and it can only read. */
export interface SiteReader {
  /** The site's own host, which every address has to be on. */
  host: string;
  /** The name of the recipe in `src/core/site-recipes.ts` that picks this site's links. */
  recipe: string;
  /** The most pages one section opens in a run. */
  limit: number;
  /** This section has never been collected, so what it doesn't open now is passed over for good. */
  first: boolean;
  /** Goes to an address on the site and reads it. Throws a `SiteError` when it can't, or when the site stops the run. */
  read(address: string): Promise<SitePage>;
  /** The library already holds this article, passed it over, or a person removed it. */
  seen(externalId: string): boolean;
}
export interface SyncBatch {
  items: IncomingItem[];
  cursor?: Record<string, unknown>;
  notModified?: boolean;
  /** Candidates examined within the connector's read limits, before filtering. Omitted when all became items. */
  examined?: number;
  /** A later page failed after earlier pages had already been read. */
  incomplete?: boolean;
  /**
   * Candidates the connector looked at and deliberately didn't keep: a page that turned out not to be an article, or
   * what a first collection left unopened. They're remembered, so a later refresh doesn't open them again.
   */
  passed?: string[];
  /** A site stopped the run here. What was read before it is kept, and nothing more of that site is opened. */
  stopped?: SiteStop;
  /** Article pages a site's recipe found no text in. They're among `passed`, and a run that kept nothing says so. */
  noText?: number;
  /** Publisher/show artwork, used when an item has no individual image. */
  imageUrl?: string;
  podcastDiscovery?: ShowCredits;
  /** What a feed calls itself, for naming it when it's added. A refresh doesn't rename anything. */
  name?: string;
  /** A person's own picture, when their posts say who they are. It replaces the one a follow check stored. */
  avatarUrl?: string;
  /** The provider asked to be left alone partway through, so what's here is what it got. */
  slowedDown?: boolean;
}

/** Someone followed or added on X, Bluesky, or Mastodon. Each is a source, and their ID is the source's. */
/** Someone offered while a person types @ in a message to the agent. `mention` is what to write so it can only mean them. */
export interface PersonMention extends Pick<Person, 'id' | 'network' | 'name' | 'handle' | 'avatar' | 'favorite'> {
  /** Their handle with @, or their name when no post has given a handle yet, with the network added when someone else shares it. */
  mention: string;
}

/** How many people one change can name, which is what fits on a card a person can read. */
export const MOST_PEOPLE_AT_ONCE = 25;

export interface Person {
  id: string;
  network: 'x' | 'bluesky' | 'mastodon';
  name: string;
  /** Their handle as their newest post of their own gave it, so a rename follows. Null until a post has arrived. */
  handle: string | null;
  /** Whether there's a picture at /sources/{id}/avatar. */
  avatar: boolean;
  /** Their page on the network's own website, built by the core from what it stored. Null when it can't be known yet. */
  profileUrl: string | null;
  favorite: boolean;
  /** Whether their posts are collected. Pausing changes only this app, never who the account follows. */
  collecting: boolean;
  /** Whether the connected account still follows them, or null for someone added by hand. */
  following: boolean | null;
  lastCollectedAt: string | null;
  lastError: string | null;
  /** Their newest post here: when, and how it begins, as plain text. A stranger's words. Null when nothing of theirs is stored. */
  latest: { at: string; text: string } | null;
  /** How many of their posts here are unread. */
  unread: number;
}
export interface PeoplePage { items: Person[]; total: number; limit: number; nextAfter: string | null }

/** A mention of the person's own Mastodon account. It's theirs, so it's kept apart from items and never reaches a model. */
export interface InboxEvent {
  /** The notification's number on their server. */
  id: string;
  /** A reply to one of their posts, or any other mention. */
  kind: 'mention' | 'reply';
  actor: PostPerson;
  post: PostDetails;
  url: string;
  at: string;
  read: boolean;
  /** Handled. Neither this nor read changes anything on Mastodon. */
  done: boolean;
  /** Goes up with each change, so a change sent with an older one is refused instead of undoing a newer one. */
  revision: number;
  /** The same post in the library, if it's there. */
  item?: { id: string; read: boolean; saved: boolean };
}
export interface InboxPage {
  account: { username: string; server: string } | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  /** The last refresh stopped at its limit, and the next one goes on from there. */
  moreWaiting: boolean;
  items: InboxEvent[];
  total: number;
  unread: number;
  nextAfter: string | null;
}
export interface InboxRefresh { status: 'ok' | 'skipped' | 'error'; reason?: 'not_connected' | 'locked' | 'account_changed'; added: number; moreWaiting: boolean; error?: string }

/** How much of a conversation one load may read. The core sets these, and a connector stops at them. */
export interface ThreadLimits { ancestors: number; depth: number; posts: number }
export interface ThreadContext {
  signal: AbortSignal;
  limits: ThreadLimits;
  /** The one Mastodon server and token a connector may use, supplied only by the core. */
  instance?: string;
  accessToken?: string;
}
/** A post in a conversation, as the provider returned it. All of it is a stranger's. */
export interface IncomingThreadPost {
  kind: 'post';
  externalId: string;
  url: string;
  publishedAt?: string;
  post: PostDetails;
  replies: IncomingThreadNode[];
  /** It has replies this load didn't read. */
  moreReplies: boolean;
}
/** A place in a conversation the provider wouldn't show. It doesn't say why, so neither does the app. */
export interface IncomingThreadGap { kind: 'unavailable'; externalId?: string; replies: IncomingThreadNode[] }
export type IncomingThreadNode = IncomingThreadPost | IncomingThreadGap;
export interface IncomingThread {
  /** Oldest first, ending with the post just before this one. */
  ancestors: IncomingThreadNode[];
  /** The conversation goes back further than this load read. */
  moreAncestors: boolean;
  /** The post this post quoted, when expanded on demand (such as on X). */
  quoted?: IncomingThreadPost;
  replies: IncomingThreadNode[];
  /** The load stopped at its limit on posts. */
  full: boolean;
  /** Posts that aren't public were left out, along with their replies. */
  withheld?: boolean;
  /** What this provider's conversations can't show, in the app's words. */
  notes?: string[];
  /** Actual estimated spend in USD micro-dollars from this load, used by the core to settle budget reservations. */
  billedMicros?: number;
}
/** Which post a connector reads the conversation of: its own ID, and the server's number for it where that differs. */
export interface ThreadTarget { externalId: string; ref?: string | undefined }

/** Upfront cost and limit disclosure for a paid conversation provider (such as X). */
export interface ThreadCost {
  /** Worst-case cost in USD micro-dollars (e.g. 455_000 for $0.455). */
  maxMicros: number;
  /** Hard cap on posts fetched in one load. */
  maxPosts: number;
  /** Plain-language explanation of the post cap and cost ceiling. */
  summary: string;
  /** True when POST /items/{id}/thread requires `{ confirm: true }`. */
  confirmRequired: boolean;
}

/** A post in a conversation, for a window. `ref` names it for its pictures, so a client never chooses an address. */
export interface ThreadPost {
  kind: 'post';
  ref: string;
  url: string;
  publishedAt?: string;
  post: PostDetails;
  /** The same post in the library, if it's there. */
  item?: { id: string; read: boolean; saved: boolean };
  replies: ThreadNode[];
  moreReplies: boolean;
}
export interface ThreadGap { kind: 'unavailable' | 'removed'; ref: string; replies: ThreadNode[] }
export type ThreadNode = ThreadPost | ThreadGap;
export interface ThreadView {
  itemId: string;
  /** `not_loaded` means nothing has been read yet. Reading a view never fetches anything. */
  status: 'loaded' | 'not_loaded' | 'unsupported';
  /** Why there's no conversation here, for unsupported. */
  reason?: string;
  /** Who it came from, by name, such as Bluesky. */
  provider?: string;
  fetchedAt?: string;
  expiresAt?: string;
  ancestors: ThreadNode[];
  /** The post this post quoted, when expanded during a conversation load. */
  quoted?: ThreadNode;
  replies: ThreadNode[];
  /** What this does and doesn't show, in the app's words. Never a claim that a conversation is complete. */
  notes: string[];
  /** Why the latest load failed. What was loaded before stays. */
  error?: string;
  /** Present for paid providers like X that require explicit confirmation before fetching. */
  cost?: ThreadCost;
  /** Whether background watching is supported for this conversation (false for paid providers like X). */
  canWatch?: boolean;
  /** Being read again every so often, until a time, and how many replies arrived since the person last loaded it. */
  watch?: { until: string; checkedAt: string; newReplies: number };
}

/** Connectors fetch and normalize only. The core owns persistence and user state. */
export interface Connector {
  id: string;
  name: string;
  description: string;
  configSchema: z.ZodType<Record<string, unknown>>;
  credentials?: CredentialDefinition[];
  /** How long a refresh may take, for one that can legitimately take longer than usual. */
  syncDeadlineMs?: number;
  sync(source: Source, context: SyncContext): Promise<SyncBatch>;
  /** The conversation around one of its posts, by that post's own ID. Only a connector that can read one has this. */
  thread?(target: ThreadTarget, context: ThreadContext): Promise<IncomingThread>;
}

/** A feed a directory service offered. All of it came from that service, so it is untrusted. */
export interface FoundFeed {
  id: string;
  name: string;
  author?: string;
  genre?: string;
  episodes?: number;
  /** What a channel says about itself, shortened. */
  description?: string;
  /** Public HTTPS only. Null means it can't be added. */
  feedUrl: string | null;
}

export interface FeedSearchResult extends FoundFeed {
  connectorId: string;
  added: boolean;
  /** The source this library already has for this feed. */
  sourceId?: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  nextOffset: number | null;
}

export interface ItemQuery {
  sourceId?: string;
  connectorId?: string;
  connectorIds?: readonly string[];
  folder?: string;
  author?: string;
  since?: string;
  until?: string;
  unread?: boolean;
  saved?: boolean;
  query?: string;
  limit?: number;
  offset?: number;
  /** A list's nextAfter, to continue after the last item it returned. */
  after?: string;
}

/** Where an item falls in a list's order: newest first, then by ID. */
export interface ItemPosition { at: string; id: string }

/** Items, and nextAfter to continue from the last one. Marking items read along the way can't make it skip any, as an offset can. */
export interface ItemPage extends Page<Item> { nextAfter: string | null }
/** A list a client can carry on with from `nextAfter`, which holds still as the list changes, where an offset would skip or repeat. */
export interface PositionedPage<T> extends Page<T> { nextAfter: string | null }

/**
 * What the last collection learned about a site's sign-in. Nothing says `signed_in`: a page marked as paid can come
 * back as a long opening as easily as whole, so reading one proves nothing, and the owner chose to keep it that way.
 * `unchecked` means the last run finished with nothing to say against the sign-in.
 */
export type SiteState = 'unchecked' | 'signed_in' | 'needs_sign_in' | 'challenge';
/** A site a person reads with their own sign-in. Its sections are sources whose connector is `site`. */
export interface Site {
  id: string;
  host: string;
  name: string;
  /** Where the sign-in window opens. It can be on another host, as a publisher's account pages often are. */
  signInUrl: string;
  recipe: string;
  state: SiteState;
  /** The site's own switch for the agent. Nothing turns it on yet, so it is always false. */
  shared: boolean;
  checkedAt: string | null;
  addedAt: string;
}
export interface SiteSection { id: string; name: string; address: string; enabled: boolean; lastSyncedAt: string | null; lastError: string | null; items: number }
export interface SiteView extends Site { sections: SiteSection[] }
/** Every site, and what this computer can do about them right now. */
export interface SiteList {
  /** Whether Google Chrome is installed here. Nothing is collected without it, and the app never downloads a browser. */
  browser: { installed: boolean };
  /** The site whose sign-in window is open, or being collected, if any. Only one thing uses the app's browser at a time. */
  signingIn: string | null;
  collecting: string | null;
  items: SiteView[];
}

export interface SyncResult {
  sourceId: string;
  sourceName: string;
  status: 'ok' | 'error' | 'skipped';
  fetched: number;
  inserted: number;
  error?: string;
}

export interface EditionItem extends Item { score: number; reasons: string[] }
/** Where a podcast episode is, as the change sequence carries it. `downloaded` is whether the server holds its audio. */
export interface QueuedEpisode { id: string; title: string; sourceName: string; downloaded: boolean; downloading: boolean }
export interface UpNext { items: QueuedEpisode[]; revision: string }
export interface UpNextEdit { id: string; action: 'add' | 'move' | 'remove'; position?: number; revision?: string }
export interface RecentlyPlayedEpisode { id: string; sourceId: string; sourceName: string; title: string; position: number; duration: number; completed: boolean; downloaded: boolean; playedAt: string }
export interface RecentlyPlayedPodcasts { items: RecentlyPlayedEpisode[] }
export interface EpisodeChange { itemId: string; position: number; duration: number; completed: boolean; pinned: boolean; downloaded: boolean; queuePosition: number | null }

/**
 * What changed after a cursor, oldest first. Keep `cursor` and send it back as `since` next time. `reset` means the
 * cursor can't be carried on from (another library, a restored one, or too long ago): fetch the lists again, then carry on
 * from this `cursor`. A source's counts and an item's source name are as they were when that row last changed.
 */
export interface ChangeFeed {
  cursor: string;
  reset: boolean;
  more: boolean;
  items: Item[];
  sources: SourceView[];
  episodes: EpisodeChange[];
  /** Only for a caller that may use the agent, because chats are its record. A chat's messages are read with the chat. */
  chats?: AgentChat[];
  notes: Note[];
  gone: ChangeGone[];
}
/** Something removed since the cursor. A chat's removal only comes to a caller that gets chats. */
export interface ChangeGone { kind: 'item' | 'source' | 'chat' | 'note'; id: string }

/**
 * What an error means, for a program. The sentence beside it is for a person and can be reworded; a code can't change
 * meaning, and a new one only goes at the end. `docs/api.html#errors` says what a client does with each.
 */
export const ERROR_CODES = [
  'invalid_request', 'unknown_parameter', 'sign_in_required', 'invalid_token', 'scope_missing', 'this_computer_only',
  'marker_missing', 'origin_refused', 'not_allowed', 'not_found', 'method_not_allowed', 'busy', 'stale', 'limit_reached',
  'not_set_up', 'conflict', 'too_large', 'unsupported_media_type', 'range_not_satisfiable', 'rate_limited',
  'provider_failed', 'unavailable', 'internal', 'key_reused', 'owner_account_only', 'offline',
] as const;
export type ErrorCode = typeof ERROR_CODES[number];

/** The code an error gets when nothing more particular is known about it, by its HTTP status. */
export function errorCodeFor(status: number): ErrorCode {
  const codes: Record<number, ErrorCode> = {
    400: 'invalid_request', 401: 'sign_in_required', 403: 'not_allowed', 404: 'not_found', 405: 'method_not_allowed',
    409: 'conflict', 413: 'too_large', 415: 'unsupported_media_type', 416: 'range_not_satisfiable', 422: 'key_reused', 429: 'rate_limited',
    502: 'provider_failed', 503: 'unavailable',
  };
  return codes[status] ?? 'internal';
}

export interface Edition {
  generatedAt: string;
  items: EditionItem[];
  candidateCount: number;
  limit: number;
  perSource: number;
}

/** A dated, durable selection; item reading state is hydrated on each request. */
export interface DailyEdition extends Edition {
  date: string;
  completed: number;
  total: number;
  /** Whether this is the day's selection, kept as it is. False is only an answer, picked again on each read. */
  kept: boolean;
}

/** One thing a page holds, built by the frame's script. A string is text, and never markup. */
export interface HomePageElement { t: string; a?: Record<string, string>; c?: HomePageNode[]; image?: string }
export type HomePageNode = string | HomePageElement;
/**
 * A page someone wrote for Home, or the one showing. Choosing a theme isn't listed, because a theme is always the same
 * page, and the theme menu already has it. `name` says whose page it is and which theme it began as.
 */
export interface HomeVersion { id: number; author: string; label: string; name: string; createdAt: string; afterReading: boolean; pinned: boolean; current: boolean }
export interface HomeStarterChoice { id: string; name: string; description: string }
/** A named Home page, with its own versions and Undo. Its name is the person's words or a theme's. */
export interface HomeDesign { id: string; name: string }
export interface HomeDesignList {
  items: (HomeDesign & { createdAt: string; showing: boolean; scheduled: boolean; version: number; label: string })[];
  max: number;
}
/** Which design shows from when. Each runs until the next time, and the last one of the day runs on past midnight. */
export interface HomeSchedule {
  times: { at: string; design: string; name: string }[];
  showing: HomeDesign;
  shownBy: HomeView['shownBy'];
  changesAt: string | null;
  /** Home's day, which is yesterday's date after midnight until the first design of the morning starts. */
  day: string;
  canUndo: boolean;
  max: number;
}
/** What a client needs to draw Home. It holds no address, so nothing on a page can go anywhere but a library item. */
export interface HomeView {
  /** The design showing, which the core chooses from the schedule. The same as `design.id`. */
  pageId: string;
  design: HomeDesign;
  designs: HomeDesign[];
  /** Why this design: the schedule says so, it was picked from the bar until the next time, or there's no schedule. */
  shownBy: 'schedule' | 'chosen' | 'only';
  /** When another design may show: the schedule's next time, which also ends a pick from the bar. The window loads Home again then. */
  changesAt: string | null;
  /** What shows from `changesAt`, when it's another design. */
  next: HomeDesign | null;
  /** Home's day, whose items it shows. After midnight it stays yesterday's until the first design of the morning starts. */
  date: string;
  /** Whether someone has chosen a page. Until then this is the first starter page, and the app doesn't open to it. */
  chosen: boolean;
  /** Which version this is. 0 means the first starter page, with nothing stored. */
  version: number;
  author: string;
  label: string;
  changedAt: string | null;
  afterReading: boolean;
  canUndo: boolean;
  tree: HomePageNode[];
  css: string;
  /** The items on the page. Opening or saving anything else is refused by the window. */
  items: { id: string; read: boolean; saved: boolean }[];
  /** Note IDs embedded on the page, when any data-note widgets resolved. Opening any other note is refused by the window. */
  notes?: string[];
  /** Whether a list on the page keeps going as it's scrolled, so the window asks for more with GET /home/more. */
  more: boolean;
  /** Why this page isn't being shown. The tree is empty, and a client shows Today. */
  problem: string | null;
  /** The last draw of this page never finished, so it may freeze the window again. */
  unfinished: boolean;
  starters: HomeStarterChoice[];
}

/**
 * The next items a list with data-more adds as the page is scrolled, built from its template. `next` is what to ask after
 * next time. `stale` means the version or day asked about isn't the one in force, and the window reloads Home.
 */
export type HomeMore =
  | { stale: true }
  | { stale: false; tree: HomePageNode[]; items: { id: string; read: boolean; saved: boolean }[]; next: number; last: boolean };

export interface EditionSelection {
  generatedAt: string;
  candidateCount: number;
  limit: number;
  perSource: number;
  items: { id: string; score: number; reasons: string[] }[];
  /**
   * Whether this was picked once a refresh of everything had finished that day. One that wasn't came from an earlier day's
   * library, so the day's first refresh that brings anything in picks again, once, around what was already read or saved.
   */
  afterRefresh?: boolean;
}

/** One section's share of the library, for a sidebar: how many sources it has, how many are collecting, and what they hold. */
export interface SectionCounts { sources: number; collecting: number; items: number; unread: number; saved: number }

/**
 * A source as any client may see it. Its settings and cursor stay out, because a feed's address can carry a private
 * token, so `where` gives only the site's host, a channel's ID, or a person's handle.
 */
export type FullTextMode = 'auto' | 'on' | 'off';
export type FullTextPauseReason = 'paywalled' | 'blocked' | 'no_text';
export interface SourceFullTextStatus {
  mode: FullTextMode;
  pausedReason?: FullTextPauseReason;
  pausedAt?: string;
  lastFetched?: number;
  lastCheckedAt?: string;
}

export interface ItemFetchTextResult {
  status: 'fetched' | 'already_whole' | 'paywalled' | 'blocked' | 'no_text' | 'failed';
  message?: string;
  text?: ItemText;
  item?: Item;
}

export interface SourceFetchTextResult {
  sourceId: string;
  attempted: number;
  fetched: number;
  skipped: number;
  fullText: SourceFullTextStatus;
}

export interface SourceView extends Omit<Source, 'config' | 'cursor'> {
  where: string | null;
  favorite: boolean;
  /** The account whose follows or subscriptions brought it in, or null if it was added by hand. */
  managedBy: AccountSourceProvider | null;
  /** Whether that account still follows it. Null for one added by hand. */
  following: boolean | null;
  items: number;
  unread: number;
  saved: number;
  /** Public website full-article auto-fetch setting and backoff status. Only present on `rss` sources. */
  fullText?: SourceFullTextStatus;
  /** Present on `POST /sources` responses: true when newly created (or restored), false when an active source already existed. */
  created?: boolean;
}

export interface LibraryStatus {
  total: number;
  unread: number;
  saved: number;
  sourceCount: number;
  enabledSources: number;
  lastSyncedAt: string | null;
  /** Stable identifier of the open SQLite library; changes automatically when a backup is restored. */
  libraryId?: string;
  /** The same counts, section by section. A section with no sources isn't listed. */
  sections: Record<string, SectionCounts>;
  /** The sections bringing in new items. Everything already stored stays readable either way. */
  collecting: string[];
}

export type AccountProvider = 'x' | 'youtube';
export type AccountSourceProvider = AccountProvider | 'bluesky' | 'mastodon';
export interface AccountReconciliationStatus {
  intervalHours: number;
  lastCheckedAt: string | null;
  lastAttemptAt: string | null;
  nextCheckAt: string | null;
  lastError: string | null;
  managedSources: number;
}
export interface AccountStatus {
  provider: AccountProvider;
  label: string;
  /** `locked` means the system credential store can't be read right now, and says nothing about whether an account is saved. `damaged` means the saved record can't be read, and setting it up again replaces it. */
  status: 'needs_configuration' | 'needs_authorization' | 'connected' | 'locked' | 'damaged';
  clientConfigured: boolean;
  connected: boolean;
  /** fn internet has its own app with this provider, so signing in needs no setup. */
  builtInAvailable: boolean;
  /** Signing in here goes through that app, and not one someone set up. */
  builtInApp: boolean;
  account?: { id: string; name: string; username?: string };
  scopes: string[];
  setupUrl: string;
  reconciliation: AccountReconciliationStatus;
  /** X only: what checking follows costs, and why the schedule leaves it alone, if it does. Empty counts mean it isn't known yet. */
  followCheck?: { people: number | null; perPersonMicros: number; ownedPerPersonMicros: number; expectedMicros: number | null; mostPeople: number; mostMicros: number; stopped: XFollowCheckStop | null };
}
/** Why a scheduled check of X's follows doesn't run. Only a person's forced check gets past these. */
export type XFollowCheckStop = 'x_collection_off' | 'x_schedule_off';

/**
 * One thing the app's schedule does by itself, other than automations. None of these makes a model request.
 * `nextAt` is when it next runs, or null when it only runs if asked or is stopped. Each is set somewhere else, and this only reads.
 */
export type ScheduledJob =
  | { kind: 'refresh'; hours: number[]; nextAt: string | null }
  | { kind: 'section'; section: 'rss' | 'podcast' | 'youtube' | 'x' | 'bluesky' | 'mastodon'; hours: number[]; from: 'section' | 'default'; nextAt: string | null }
  | { kind: 'source'; sourceId: string; name: string; section: string; hours: number[]; nextAt: string | null }
  | { kind: 'downloads'; sourceId: string; name: string; hours: number[]; nextAt: string | null }
  | { kind: 'follows'; provider: AccountSourceProvider; everyHours: number; lastAt: string | null; nextAt: string | null; stopped: XFollowCheckStop | null }
  | { kind: 'cleanup'; lastAt: string | null; nextAt: string | null }
  /**
   * A time on Home's schedule, from which its design shows. Home follows the clock whenever it's read, so this runs with or
   * without the server's schedule. `showing` is true for the time in force, unless a design chosen from the bar is showing.
   */
  | { kind: 'home'; at: string; design: string; name: string; showing: boolean; nextAt: string };
export interface ScheduleOverview {
  /** Whether this server runs a schedule at all. Without one, nothing here runs by itself, except Home's designs. */
  scheduled: boolean;
  items: ScheduledJob[];
}

/**
 * Who started a refresh: the schedule (the app's, or the hourly job's `refresh`), the app on this computer or another device,
 * the agent (on its own, or on a card a person applied), or the CLI.
 */
export type RefreshStartedBy = 'schedule' | 'app' | 'device' | 'agent' | 'cli';
/** What a refresh set out to collect: whatever was due, everything, or one section. */
export type RefreshScope = 'due' | 'all' | 'rss' | 'podcast' | 'youtube' | 'bluesky' | 'mastodon' | 'site';
/** A source that couldn't refresh, or a follow check that failed. The error was cleaned of secrets before it was kept. */
export interface RefreshFailure { kind: 'source' | 'follows'; sourceId: string | null; name: string; section: string; error: string }
/**
 * One refresh of more than a single source, kept for 30 days so a person can see what happened after the message has gone.
 * `waited` counts, by section, sources left for the next refresh, as when a service seemed to be down.
 */
export interface RefreshRun {
  id: string; startedAt: string; finishedAt: string; startedBy: RefreshStartedBy; scope: RefreshScope;
  ok: number; failed: number; inserted: number; waited: Record<string, number>;
}
export const COLLECTION_REASONS = [
  'planned', 'started', 'checked', 'unchanged', 'empty', 'stopped', 'service_wait', 'rate_limit_wait',
  'credentials_locked', 'credentials_required', 'busy', 'paused', 'timeout', 'invalid_response',
  'rate_limited', 'failed', 'not_connected', 'no_people', 'cooldown', 'budget_exhausted', 'outside_shared_feed', 'shared_empty', 'partial_read', 'partial_rate_limit',
  'not_found', 'access_denied', 'service_unavailable',
  // A site a person signs in to: it showed a challenge or refused, it wants a sign-in, a paid article came back as its
  // opening only, Google Chrome isn't installed, or the app's browser was already in use.
  'challenge', 'sign_in_needed', 'teaser', 'no_browser', 'browser_busy',
  // A site kept sending the browser somewhere other than the article it was asked for.
  'sent_elsewhere',
  // This computer lost its connection partway through a refresh.
  'offline',
] as const;
export type CollectionReason = typeof COLLECTION_REASONS[number];
export const COLLECTION_SECTIONS = ['rss', 'podcast', 'youtube', 'bluesky', 'mastodon', 'x', 'other', 'site'] as const;
export type CollectionSection = typeof COLLECTION_SECTIONS[number];
export interface CollectionCounts {
  found: number; inserted: number; existing: number; passed: number; removed: number; outsideRetention: number; excluded: number;
}
export interface CollectionRun { id: string; startedAt: string; startedBy: RefreshStartedBy; scope: RefreshScope | 'source' | 'x' }
export interface CollectionEvent extends CollectionCounts {
  id: string; runId: string; sourceId: string | null; section: CollectionSection; startedBy: RefreshStartedBy; scope: CollectionRun['scope'];
  startedAt: string; finishedAt: string | null; reason: CollectionReason;
}
export interface CollectionPage { items: CollectionEvent[]; nextAfter: string | null }

/** A refresh with what failed in it. `unlisted` counts failures past the most that are kept for one refresh. */
export interface RefreshRunDetail extends RefreshRun { failures: RefreshFailure[]; unlisted: number }

/** One source of a running refresh, once it's done. `waited` is one left for the next refresh. Names come from feeds. */
export interface RefreshStep {
  sourceId: string | null; name: string; section: string; status: 'ok' | 'error' | 'waited'; inserted: number; error?: string;
  /** Why X's shared request didn't run in this refresh though X is on, and when it can again, if that's a time. */
  waiting?: { reason: 'cooldown' | 'budget_exhausted' | 'busy'; until?: string };
}
/**
 * A refresh of a section or everything, for following it source by source. Only the server running it has this, in memory:
 * the one running, and the last one to end, with `finishedAt`, until the next starts or the server stops. The refresh log
 * keeps the lasting record. `recent` is newest first.
 */
export interface RefreshProgress {
  startedAt: string; finishedAt: string | null; startedBy: RefreshStartedBy; scope: RefreshScope;
  total: number; done: number; inserted: number; failed: number;
  sections: Record<string, { total: number; done: number }>;
  current: { name: string; section: string } | null;
  recent: RefreshStep[];
  /** Someone asked it to stop. The source being fetched finishes, and the rest wait for the next refresh. */
  stopping?: boolean;
}
export interface AccountReconcileResult {
  provider: AccountSourceProvider;
  status: 'ok' | 'skipped' | 'error';
  reason?: 'not_connected' | 'not_due' | 'in_progress' | 'locked' | 'offline' | XFollowCheckStop;
  added: number;
  existing: number;
  /** Exact IDs of sources newly created during this reconciliation commit. */
  addedSourceIds?: string[];
  /** Managed sources newly absent, including those already manually paused. */
  removed: number;
  /** Previously absent sources followed again; manual choices may keep them paused. */
  restored: number;
  total: number;
  checkedAt: string | null;
  nextCheckAt: string | null;
  error?: string;
}
/** A validated provider identity, separate from mutable X usernames. */
export interface AccountSourceProposal {
  remoteId: string;
  connectorId: AccountSourceProvider;
  name: string;
  config: Record<string, unknown>;
  weight: number;
  avatarUrl?: string;
}

/**
 * Where a chat came from. `chat` is a conversation a person started on its own. `item` and `section` were asked on a
 * story or a section, `home` is one request on Home, `automation` is one run, and `program` was sent by another program.
 */
export type ChatOrigin = 'chat' | 'item' | 'section' | 'home' | 'automation' | 'program';
export const CHAT_ORIGINS: readonly ChatOrigin[] = ['chat', 'item', 'section', 'home', 'automation', 'program'];

/**
 * What a chat is about. A story has one chat. `title` is the story's own, written by strangers, and null once the story
 * is gone or for a caller it isn't shared with. A section has one chat for each local day.
 */
export type ChatContext =
  | { kind: 'item'; itemId: string; title: string | null; connectorId: string | null; removed: boolean }
  | { kind: 'section'; section: string; day: string };

export interface AgentChat {
  id: string;
  title: string;
  /** True once the person names it. Until then the title comes from the first question. */
  named: boolean;
  /** Set once the first question runs. A chat stays with one runtime. */
  runtime: string | null;
  /** The model a person chose for this chat. Null means whatever that CLI defaults to. */
  model: string | null;
  /** Archived chats leave the default list and stay searchable. Sending a message brings one back. */
  archived: boolean;
  messageCount: number;
  /** Set when the chat is one run of an automation. Such chats are listed with their automation, not with conversations. */
  automationId?: string;
  /** Where the chat was started, which never changes once it has a message. */
  origin: ChatOrigin;
  /** The story or section a chat is about, for the ones started on one. */
  context?: ChatContext;
  /** Cards in it still waiting for the person. */
  waiting: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * One run of an automation, for a list of every run. `failed` is whether its answer ended in an error, which the app
 * wrote, never the model. `waiting` is cards it made that are still open. The name is the person's own, from when it ran.
 */
export interface AutomationRun {
  chatId: string; automationId: string; name: string; startedAt: string; updatedAt: string; failed: boolean; waiting: number;
}

/** A podcast citation can also name a playback position in seconds. */
export type CitedItem = Item & { seconds?: number };

export type PodcastTranscriptSearch = PositionedPage<{
  id: string; title: string; sourceName: string; origin: 'publisher' | 'local' | 'elevenlabs';
  passages: { seconds: number | null; text: string }[];
}>;

/** What an answer cited, as it read then, so the record holds up after the item changes or goes. */
export interface AgentCitation {
  id: string;
  seconds?: number;
  title: string;
  sourceName: string;
  url: string;
}

export interface SectionFilter {
  query?: string;
  unread?: boolean;
  favorite?: boolean;
  connectorId?: string;
}

export type AgentImageSlot =
  | 'image' | 'card'
  | 'media-0' | 'media-1' | 'media-2' | 'media-3' | 'media-4' | 'media-5' | 'media-6' | 'media-7' | 'media-8' | 'media-9'
  | 'media-10' | 'media-11' | 'media-12' | 'media-13' | 'media-14' | 'media-15' | 'media-16' | 'media-17' | 'media-18' | 'media-19'
  | 'quote-media-0' | 'quote-media-1' | 'quote-media-2' | 'quote-media-3' | 'quote-media-4' | 'quote-media-5' | 'quote-media-6' | 'quote-media-7' | 'quote-media-8' | 'quote-media-9'
  | 'quote-media-10' | 'quote-media-11' | 'quote-media-12' | 'quote-media-13' | 'quote-media-14' | 'quote-media-15' | 'quote-media-16' | 'quote-media-17' | 'quote-media-18' | 'quote-media-19';

export type AgentScope =
  | { kind: 'item'; itemId: string; wholeArticle?: true; imageSlot?: AgentImageSlot }
  | { kind: 'section'; section: string; filter?: SectionFilter }
  | { kind: 'home' };

export interface TurnImage {
  slot: AgentImageSlot;
  contentType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  /** Standard base64-encoded raster image bytes (never a URL or local path). */
  data: string;
}

export interface AgentMessage {
  id: string;
  chatId: string;
  seq: number;
  role: 'user' | 'assistant';
  text: string;
  scope: AgentScope | null;
  citations: AgentCitation[];
  /** Which tools the answer used, and how each call ended. */
  tools: { name: string; status: string }[];
  runtime: string | null;
  /** The model a person chose for this answer. Null means whatever the CLI defaulted to. */
  model: string | null;
  /** False while an answer is being written. A crash leaves the text so far, marked as stopped. */
  complete: boolean;
  /** This message may carry words from outside: the answer read feed text, or an import or another program wrote it. */
  readUntrusted: boolean;
  /** A person sent this by clicking a reply the agent offered. It answers the agent, and doesn't count as their own words for anything that leaves this computer. */
  chosen?: boolean;
  /** Results this answer's web searches found that look like RSS or Atom feeds. Each has an add button, and only these addresses can be added from it. */
  feeds?: SearchFeed[];
  /** Verified web search results (public URLs returned directly by the core's web_search tool, never from model text or imports). */
  links?: SearchLink[];
  /** Podcasts and channels this answer named, each with an add button. The names are the model's, and nothing is looked up until the person clicks. */
  shows?: SuggestedShow[];
  /** Settings and user guide sections this answer pointed to, beneath it. The agent only names each by its id, and everything shown comes from the app's own lists. Imports never have any. */
  help?: AnswerHelp[];
  /** How long this answer took and where the time went, from what its runtime reported. While it's written, `now` says the step it's on. Answers from before this was kept, and imported ones, have none. */
  timing?: AnswerTiming;
  error: string | null;
  createdAt: string;
}

/** A web search result that looks like a feed: the search's own title and address, as plain text. */
export interface SearchFeed { title: string; url: string }
/** A verified web search result: the search provider's own title and public web address, as plain text. */
export interface SearchLink { title: string; url: string }
/**
 * Something the agent named, with an add button. A podcast or channel is looked up by its name in a directory, and a
 * website or a Bluesky person is read at `address`, a site's address or a person's handle, all only once it's clicked.
 * A podcast or channel a search or chart found carries that result's `id`, which the core checked, so a click adds that
 * one when several share its name.
 */
export interface SuggestedShow { name: string; kind: SuggestedKind; address?: string; id?: string }
/**
 * A setting, a source, a section, or a user guide section beneath an answer. A setting with a `control` is drawn as that
 * control, showing the value it has when it's shown, and the rest open Settings at their row (`section` and `anchor`) or
 * the place `hash` names. A source or section is drawn as its own control. A guide section links to its page on the site.
 */
export type AnswerHelp =
  | { kind: 'setting'; id: string; label: string; where: string; control?: SettingControl; section?: SettingsSection; anchor?: string; hash?: string }
  | { kind: 'guide'; id: string; guide: string; heading: string; url: string }
  /** One source's refresh times or keep rule, or a show's podcast settings, by its id. The window draws today's. */
  | { kind: 'source'; id: string; show: SourceHelp; name: string; connectorId: string }
  /** A section's refresh times or keep rule, such as every podcast's. */
  | { kind: 'group'; id: HelpGroup; show: GroupHelp; label: string };
/** What a chat shows for one source: when it refreshes, how long its items stay, or a show's downloads and alerts. */
export type SourceHelp = 'refresh' | 'keep' | 'podcast';
/** A section with its own refresh and keep rule, as `SCHEDULE_SECTIONS` in schedule.ts lists them. Spelled out, because the window reads this file. */
export type HelpGroup = 'rss' | 'podcast' | 'youtube' | 'x' | 'bluesky' | 'mastodon';
/** What a chat shows for a section: when it refreshes, or how long its items stay. */
export type GroupHelp = 'refresh' | 'keep';
export type SuggestedKind = 'podcast' | 'youtube' | 'website' | 'bluesky';

export interface AppSettingsChange {
  refreshEnabled?: boolean;
  keepRunning?: boolean;
  theme?: 'system' | 'light' | 'dark';
  /** How large the window draws everything, as a percentage. The window's own, like the theme. */
  textSize?: 80 | 90 | 100 | 110 | 125 | 150 | 175 | 200;
}

/** Moves the app's browser pane, which only the window can reach. */
export interface OpenPageChange {
  address: string;
}

/** Runs a search in Connections, where a model can't see the results. */
export interface DirectorySearchChange {
  query: string;
  kind: 'podcast' | 'youtube';
}

export type UiNavView = 'home' | 'today' | 'everything' | 'saved' | 'podcasts' | 'youtube' | 'people' | 'agent' | 'automations' | 'connections' | 'settings' | 'source' | 'folder';

/** Local navigation or reading-list action in the desktop window. Carries no external addresses and makes no network request. */
export type UiWindowAction =
  | { ui: 'open_item'; id: string; seconds?: number }
  | { ui: 'show_items'; title: string; ids: string[] }
  | { ui: 'open_note'; id: string }
  | { ui: 'open_view'; view: UiNavView; sourceId?: string; folder?: string; settingsSection?: string }
  | { ui: 'appearance'; theme?: 'system' | 'light' | 'dark'; textSize?: 80 | 90 | 100 | 110 | 125 | 150 | 175 | 200 };

/** Text a person or an agent wrote and kept. It belongs to the library, like anything else in it. */
export interface Note {
  id: string;
  title: string;
  body: string;
  createdBy: 'person' | 'agent';
  createdAt: string;
  updatedAt: string;
  hasAudio?: boolean;
}

/** Notes and chats that cite or focus on a specific library item. */
export interface ItemReferences {
  notes: { id: string; title: string; updatedAt: string }[];
  chats: { id: string; title: string; origin: ChatOrigin; updatedAt: string }[];
}

/** An unfollowed domain frequently linked by sources the user follows. */
export interface BlogrollEntry {
  host: string;
  links: number;
  sources: number;
  sampleSources: string[];
  sampleUrls: string[];
}

export interface AgentSearchHit {
  kind: 'title' | 'message' | 'proposal';
  chatId: string;
  chatTitle: string;
  archived: boolean;
  messageId: string | null;
  proposalId: string | null;
  role: 'user' | 'assistant' | null;
  createdAt: string;
  /** Plain text around the match, which may quote untrusted feed text. Never render it as HTML. */
  snippet: string;
  /** Start and end offsets of each match within the snippet. */
  highlights: [number, number][];
}

export interface ChatRecordCounts {
  schemaVersion: number;
  /** `texts` is how many items' whole text the file holds, which goes wherever a copy of it goes. */
  counts: { sources: number; items: number; chats: number; messages: number; proposals: number; notes: number; texts: number };
}

export interface BackupFile {
  kind: 'library' | 'chats';
  name: string;
  path: string;
  bytes: number;
  createdAt: string;
  automatic?: boolean;
}

export interface BackupSettings {
  schedule: 'off' | 'daily' | 'weekly';
  keep: number;
  copyTo: string | null;
  lastAutoAt: string | null;
  lastAutoError: string | null;
}

/** `copyProblem` is set when the backup was made and its copy for the second folder wasn't. */
export type LibraryBackup = BackupFile & ChatRecordCounts & { copyProblem?: string };
export type RestoredLibrary = { dataDir: string } & ChatRecordCounts;
/** `setAside` is the backup that now holds the library that was in use, or null if there wasn't one. */
export interface RestoredBackup { restored: string; setAside: string | null; counts: ChatRecordCounts['counts'] }

/** A change the agent proposed. Its text comes from the core, and only a person's decision runs it. */
/** The confirmation switches a card can offer to turn off: Settings, Agent, Web search & browser. */
export type StopAsking = 'web-search-confirmations' | 'browser-confirmations';

export interface AgentProposal {
  id: string;
  chatId: string;
  messageId: string;
  markerUndo?: { id: string; batch: string };
  /** Binds the decision to this tool and these arguments. */
  digest: string;
  /** How much a person has to weigh: `outbound` reaches outside this computer, `cost` can spend money, `send` acts publicly under their name, and `removes` deletes stored items. */
  level: 'one_click' | 'review' | 'outbound' | 'cost' | 'send' | 'removes';
  title: string;
  changes: string[];
  /** What only the window can do: host settings, opening a page, or local UI navigation. It claims the card, then does it. */
  windowChange: AppSettingsChange | OpenPageChange | DirectorySearchChange | UiWindowAction | null;
  /** The agent had read feed text by then, so that text may be where this idea came from. */
  afterReading: boolean;
  /** A switch on this computer that would have run this with no card. The card offers to turn it on, and the app decides that, never a model. */
  stopAsking?: StopAsking;
  status: 'open' | 'working' | 'applied' | 'declined' | 'failed' | 'expired';
  outcome: string | null;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
}

export type SubscriptionKind = 'rss' | 'podcast';
export type FeedImportResult =
  | { status: 'added' | 'existing'; name: string; connectorId: SubscriptionKind; sourceId?: string }
  | { status: 'skipped'; message: string };

export interface YouTubeChannelImportItem {
  channelId: string;
  name: string;
  status: 'added' | 'existing';
  sourceId: string;
}

export interface YouTubeChannelImportResult {
  added: number;
  existing: number;
  items: YouTubeChannelImportItem[];
}

export type OnboardingStatus = 'pending' | 'in_progress' | 'completed' | 'skipped';
export type OnboardingSocial = 'bluesky' | 'mastodon' | 'x';
export type OnboardingKind = 'websites' | 'podcasts' | 'youtube' | 'people';
export type OnboardingStepId =
  | 'welcome'
  | 'choose'
  | 'websites'
  | 'podcasts'
  | 'youtube'
  | 'people'
  | 'helper'
  | 'server'
  | 'finish'
  | 'agent'
  | 'social-pick'
  | 'social-bluesky'
  | 'social-mastodon'
  | 'social-x'
  | 'agent-chat'
  | 'launch';

export interface OnboardingState {
  status: OnboardingStatus;
  step: OnboardingStepId | null;
  selectedKinds: OnboardingKind[];
  selectedSocial: OnboardingSocial[];
  completedAt: string | null;
}

export interface OnboardingView {
  state: OnboardingState;
  shouldShow: boolean;
  /** Stable identifier of the open SQLite library; changes automatically when a backup is restored. */
  libraryId?: string;
}
