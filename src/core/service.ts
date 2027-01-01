import { collectionCounts, collectionQuery, collectionRun } from './collection-log.js';
import { canonicalUrl, selectEditionItems } from './edition.js';
export { canonicalUrl };
import type { Automation, AutomationScope } from './automations.js';
import type { BackupSettings, CollectionReason, CollectionRun, ItemReferences, BlogrollEntry, OnboardingKind, OnboardingSocial, OnboardingState, OnboardingStepId, OnboardingView, YouTubeChannelImportItem, YouTubeChannelImportResult } from './types.js';
import { citationParts } from './citations.js';
import type { PodcastDigestWindow } from './podcast-digest.js';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, renameSync, statfsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { checkedBackupFolder, copyBackupToFolder, createBackup, deleteBackup, isUsableSqliteBackup, listBackups, pruneAutomaticBackups, secondCopyProblem } from './backups.js';
import { FAULT_WORDS, knownReason, libraryFault, OfflineError } from './failures.js';
import { DeviceAccess } from './devices.js';
import { BACKUP_SETTINGS, CHANGES_GONE_DAYS, HOME_FIRST_DESIGN, LIBRARY_FILE, ONBOARDING_STATE, searchTerms, Store } from './store.js';
import { afterField, readItemPosition } from './item-position.js';
import { ImageCache, KeptImages } from './images.js';
import type { QueueChange, UpNextPlan } from './podcast-types.js';
import { BriefingAudioStore, estimateSpeechCost, maxSpeechChars, noteTextDigest, noteToSpokenText, type NoteAudioMeta } from './briefing-audio.js';
import { PodcastLibrary, AudioMissing, PodcastError } from './podcasts.js';
import { Threads } from './threads.js';
import { X_THREAD_MAX_MICROS, X_THREAD_MAX_POSTS, X_THREAD_MAX_REPLIES } from '../connectors/x.js';
import { Inbox } from './inbox.js';
import { folderFilterValue, isoDateValue, normalizeIsoBound, researchInput, researchLibrary, searchPodcastTranscripts, type LibraryResearch, type ResearchOptions } from './research.js';
import { imageUrl } from '../connectors/images.js';
import { neverConnected, networkWords } from '../connectors/network.js';
import { fetchFeed, fetchImage, fetchPage, parseFeedUrl, parsePageUrl, WEBSITE_FEED_BYTES, type FeedFetcher, type ImageFetcher, type PageFetcher } from '../connectors/http.js';
import { classifyPublicFetchError, extractPublicArticle, pageContents } from './pages.js';
import { defaultElevenLabsCostMultiplier, ELEVENLABS_DEFAULT_MODEL, ELEVENLABS_DEFAULT_VOICE, ELEVENLABS_MODEL_PATTERN, ELEVENLABS_PRESET_MODELS, ELEVENLABS_PRESET_VOICES, fetchApiJson, fetchKeyedJson, listElevenLabsModels, listElevenLabsVoices, OPENAI_DEFAULT_VOICE, OPENAI_REALTIME_MODEL, OPENAI_TTS_VOICE_LIST, OPENAI_TTS_VOICES, postProviderJson, ProviderBusyError, ProviderRefusedError, ProviderUnavailableError, synthesizeSpeech, type ApiFetcher, type ElevenLabsModelsFetcher, type ElevenLabsVoicesFetcher, type KeyedFetcher, type ProviderWriter, type SpeechAudioMime, type SpeechModelOption, type SpeechProvider, type SpeechSynthesizer, type SpeechVoiceOption } from '../connectors/api-http.js';
import { mastodonFollows, mastodonMe } from '../connectors/mastodon.js';
import { mastodonOwner } from './channel-mastodon.js';
import { postImage, postWords, type AgentImageSlot, type PostDetails, type PostImageSlot } from './posts.js';
import { blueskyProfile, blueskyFollows, blueskyPackUri, blueskyStarterPack, blueskyStarterPackSearch, type BlueskyStarterPack, type PublicBlueskyIdentity } from '../connectors/bluesky-graph.js';
import { blueskyActor, blueskyActorFromInput } from '../connectors/bluesky.js';
import { ChannelAccess } from './channels.js';
import { fetchXHome, fetchXQuotedPosts, fetchXUsers } from '../connectors/x-home.js';
import { DAY_MS, DEFAULT_KEEP, keepCutoff, keepsLess, MAX_KEEP_DAYS, withinKeep, type Keep } from './retention.js';
import { atSlot, DEFAULT_REFRESH_HOURS, clockLabel, HOME_TIMES_MAX, homeDay, homeSlot, nextClock, homeTimesRefusal, isDue, nextRun, parseClock, SCHEDULE_SECTIONS, type HomeTime, type ScheduleSection } from './schedule.js';
import { budgetDay, MEDIA_COST_MICROS, POST_COST_MICROS, POSTS_PER_CHECK, QUOTE_MOST_MICROS, QUOTES_PER_CHECK, rankXItems, USER_COST_MICROS, X_COOLDOWN_MS, X_POST_MOST_MICROS, xFeedSettings, xFeedSettingsPatch, xFeedSettingsRevision, xFollowCheck, type XFeedSettings, type XFeedSettingsPatch } from './x-feed.js';
import { CATALOG, CATALOG_SECTIONS } from './catalog.js';
import { directoryAddInput, DirectorySearch, DirectorySearchError, ONLINE_DIRECTORIES, onlineDirectories, podcastReader, type DirectoryKind, type DirectorySearchInput, type DirectoryTopInput } from './directory-search.js';
import { lookUpYoutubeChannel, youtubeChannelFeed, youtubeChannelFromFeed, type YoutubeAuth } from '../connectors/youtube-search.js';
import { exportFeedSubscriptions } from './opml.js';
import { MAX_YOUTUBE_IMPORT_BATCH, YOUTUBE_CHANNEL_ID } from './youtube-csv.js';
import { checkFoundFeed, checkSubscriptionFeed } from './connections.js';
import { incomingItem } from './items.js';
import { CredentialDamaged, CredentialStore, CredentialsUnavailable, credentialId, type CredentialForget } from './credentials.js';
import { showCredits } from './podcast-discovery.js';
import { planConnection } from './connections.js';
import { KEY_PROVIDERS } from './providers.js';
import { LOCAL_MODEL_SETTING, LocalModelConfigError, parseLocalModelUrl, type LocalModelSettings } from './agent-local.js';
import { checkKey, KeyCheckError, type KeyCheckResult } from './key-check.js';
import { BRAVE_GAP_MS, CLI_SEARCH_INFO, DELEGATED_SEARCH_PROVIDERS, isCliSearchProvider, isDelegatedSearchProvider, KEYED_SEARCH_PROVIDERS, keyProvider, readWebPage, RequestPacer, searchNatively, searchWeb, type CliSearchProvider, type DelegatedSearchProvider, type KeyedSearchProvider, type NativeSearcher, type WebSearchHost, type WebSearchProvider } from './web-search.js';
import { createRssConnector } from '../connectors/rss.js';
import { AccountError, AccountManager, type AccountManagerOptions, type AccountProvider, type FollowPage } from './accounts.js';
import { assign, checkPage, cleanAssignments, continuingList, fillMore, fillPage, HomeChoiceError, type CheckedPage, type NoteForPage, type PageNode, HomeRefused, MAX_ITEMS, MAX_PAGE_BYTES, MORE_BATCH, MORE_LIMIT, moreKey, newWords, storedAssignments, type Assignments, type ItemForPage, type PageSource } from './home.js';
import { HOME_STARTERS } from './home-starters.js';
import type { AccountStatus, FeedImportResult, SubscriptionKind, ChangeFeed, AccountSourceProposal, AccountSourceProvider, AccountReconcileResult, ConnectionPlanInput, Connector, CredentialDefinition, CredentialStatus, KeysStatus, DailyEdition, Edition, EditionSelection, FeedSearchResult, FoundFeed, FullTextMode, FullTextPauseReason, HomeDesign, HomeDesignList, HomeMore, HomeSchedule, HomeVersion, HomeView, Item, ItemFetchTextResult, ItemPage, ItemQuery, LibraryStatus, Page, RefreshFailure, RefreshProgress, RefreshRun, RefreshRunDetail, RefreshScope, RefreshStartedBy, ScheduledJob, Source, SourceFetchTextResult, SourceFullTextStatus, SyncResult, ThreadCost, ThreadView, Person, PeoplePage, InboxEvent, InboxPage, InboxRefresh, BackupFile, LibraryBackup, Note, XFollowCheckStop, SourceView, PositionedPage } from './types.js';
import { isValidModelId, MOST_BATCH, MOST_PEOPLE_AT_ONCE, type ItemText, type PersonMention } from './types.js';

export { HomeChoiceError } from './home.js';
const RSS_FULL_TEXT_PREFIX = 'rss.fullText.';
const AUTO_FETCH_PER_SYNC = 5;
const AUTO_FETCH_PAGE_TIMEOUT_MS = 10_000;
const AUTO_FETCH_RUN_TIMEOUT_MS = 30_000;
const AUTO_FETCH_PAUSE_AFTER_BLOCK = 3;
const AUTO_FETCH_PAUSE_AFTER_NO_TEXT = 4;
const fullTextModeSchema = z.enum(['auto', 'on', 'off']);

interface StoredSourceFullText {
  mode: FullTextMode;
  pausedReason?: FullTextPauseReason;
  pausedAt?: string;
  consecutiveMisses?: number;
  lastFetched?: number;
  lastCheckedAt?: string;
}

const HOME_PAGE = HOME_FIRST_DESIGN;
const HOME_DESIGNS_MAX = 12;
const HOME_SCHEDULE = 'home.schedule';
const HOME_SCHEDULE_BEFORE = 'home.schedule.before';
// A design picked from Home's bar, shown until the schedule's next time, or for good with no schedule.
const HOME_CHOICE = 'home.choice';
const storedHomeTimes = z.array(z.strictObject({ at: z.number().int().min(0).max(1439), design: z.string().min(1).max(64) })).max(HOME_TIMES_MAX);
const storedHomeChoice = z.strictObject({ design: z.string().min(1).max(64), until: z.string().nullable() });
const designId = z.string().trim().min(1).max(64);
const designName = z.string().trim().min(1).max(40).refine(name => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name), 'A name is plain text on one line.');
const HOME_VERSIONS_KEPT = 50;
/** What a written page is called when nobody named it. */
const WRITTEN_LABELS: ReadonlySet<string> = new Set(['Written by the agent', 'Written by hand']);
/** A written page's own name, which says the theme it began as, so a page made from it began as the same one. */
const WRITTEN_NAME = /^(?:The agent's|Your) (.+)$/;
// Long enough to choose from a search and subscribe, and no longer.
const FOUND_SHOWS_KEPT_MS = 60 * 60_000;
const MAX_FOUND_SHOWS = 200;
const HOME_REFUSALS = {
  'hidden-source': 'This page hid where an item came from, so it isn\'t being shown.',
  'build-failed': 'This page could not be drawn.',
  froze: 'This page froze the window, so it isn\'t being shown.',
} as const;
const HOME_FILLS_KEPT_DAYS = 14;
// Past Today's selection, a page that keeps going takes a few more from each source than Today does, so a library with
// few sources still has something to scroll to.
const HOME_MORE_PER_SOURCE = 6;
const SOCIAL_CONNECTORS: ReadonlySet<string> = new Set(['x', 'bluesky', 'mastodon']);
/** X's settings carry its favorites, and they have always held at most this many. */
const MOST_FAVORITES = 500;
const NETWORK_LABELS = { x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon' } as const;
/** How long a change that ran with no card can be taken back, and how many are kept. They live in memory, so a restart forgets them. */
const UNDO_MS = 60 * 60_000;
const MOST_UNDOS = 20;
const X_WORD_LISTS = { hidden: { key: 'mutedWords', most: 30, label: 'hidden words' }, topics: { key: 'interests', most: 20, label: 'topics' } } as const;
export type XWordList = keyof typeof X_WORD_LISTS;
export type ReadAloudProvider = 'system' | SpeechProvider;
export interface SpeechSettings {
  provider: ReadAloudProvider;
  openaiVoice: string;
  elevenlabsVoice: string;
  elevenlabsVoiceName: string | null;
  elevenlabsModel: string;
  elevenlabsModelCostMultiplier: number;
  speed: number;
  skipConfirmation: boolean;
}
export interface WebSearchSettings {
  skipConfirmation: boolean;
  skipBrowserConfirmation: boolean;
}
export interface SpeechSettingsView extends SpeechSettings {
  providers: SpeechProvider[];
  openaiVoices: readonly SpeechVoiceOption[];
  elevenlabsPresets: readonly SpeechVoiceOption[];
  elevenlabsModelPresets: readonly SpeechModelOption[];
  pricing: {
    system: string;
    openai: string;
    elevenlabs: string;
  };
}
export interface SpeechVoicesResult {
  provider: SpeechProvider;
  voices: SpeechVoiceOption[];
  fetchedFromAccount: boolean;
}
export interface SpeechModelsResult {
  provider: SpeechProvider;
  models: SpeechModelOption[];
  fetchedFromAccount: boolean;
}
export interface SpeechPreviewResult {
  provider: SpeechProvider;
  voice: string;
  model: string;
  chars: number;
  maxChars: number;
  truncated: boolean;
  cost: string;
  digest: string;
}

const ELEVENLABS_VOICE_PATTERN = /^[A-Za-z0-9]{10,40}$/;
const SPEECH_SETTINGS_KEY = 'speech.settings';
const WEB_SEARCH_SETTINGS_KEY = 'agent.webSearch';
const webSearchSettingsInput = z.object({
  skipConfirmation: z.boolean().optional(),
  skipBrowserConfirmation: z.boolean().optional(),
}).strict().refine(
  value => value.skipConfirmation !== undefined || value.skipBrowserConfirmation !== undefined,
  'Provide at least one setting.',
);
const LOCAL_MODEL_CHAT_ENDPOINTS = 'agent.localModel.chatEndpoints';
const LOCAL_MODEL_AUTOMATION_ENDPOINTS = 'agent.localModel.automationEndpoints';

const personPosition = (person: { name: string; id: string }) => Buffer.from(JSON.stringify([person.name.toLowerCase(), person.id]), 'utf8').toString('base64url');
/** Where to continue a list of people kept newest post first. Someone with no posts yet has no time, and comes last. */
const personRecentPosition = (person: Pick<Person, 'id' | 'latest'>) => Buffer.from(JSON.stringify(['recent', person.latest?.at ?? null, person.id]), 'utf8').toString('base64url');
function readPersonRecentPosition(text: string): { at: string | null; id: string } | null {
  if (text.length > 600 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const parsed = z.tuple([z.literal('recent'), z.string().min(1).max(64).nullable(), z.string().min(1).max(200)]).safeParse(JSON.parse(Buffer.from(text, 'base64url').toString('utf8')));
    return parsed.success ? { at: parsed.data[1], id: parsed.data[2] } : null;
  } catch {
    return null;
  }
}
function readPersonPosition(text: string): { name: string; id: string } | null {
  if (text.length > 600 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const parsed = z.tuple([z.string().max(200), z.string().min(1).max(200)]).safeParse(JSON.parse(Buffer.from(text, 'base64url').toString('utf8')));
    return parsed.success ? { name: parsed.data[0], id: parsed.data[1] } : null;
  } catch { return null; }
}

const pagination = z.object({
  limit: z.number().int().min(1).max(100).default(20),
  offset: z.number().int().min(0).max(1_000_000).default(0),
}).strict();
export const MAX_NOTE_BODY = 12_000;
const noteInput = z.object({ id: z.string().min(1).max(200).optional(), title: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(MAX_NOTE_BODY) }).strict();
const onboardingStatusSchema = z.enum(['pending', 'in_progress', 'completed', 'skipped']);
const onboardingKindSchema = z.enum(['websites', 'podcasts', 'youtube', 'people']);
const onboardingSocialSchema = z.enum(['bluesky', 'mastodon', 'x']);
const onboardingStepSchema = z.enum(['welcome', 'choose', 'websites', 'podcasts', 'youtube', 'people', 'helper', 'server', 'finish', 'agent', 'social-pick', 'social-bluesky', 'social-mastodon', 'social-x', 'agent-chat', 'launch']);
const onboardingStateSchema = z.object({
  status: onboardingStatusSchema,
  step: onboardingStepSchema.nullable(),
  selectedKinds: z.array(onboardingKindSchema).max(4).optional(),
  selectedSocial: z.array(onboardingSocialSchema).max(3),
  completedAt: z.iso.datetime({ offset: true }).nullable(),
}).strict();
const onboardingUpdateSchema = z.object({
  status: onboardingStatusSchema.optional(),
  step: onboardingStepSchema.nullable().optional(),
  selectedKinds: z.array(onboardingKindSchema).max(4).optional(),
  selectedSocial: z.array(onboardingSocialSchema).max(3).optional(),
}).strict();
/** Single-line folder label; whitespace or empty clears the folder to null. Rejects control characters and prompt delimiters. */
const folderName = z.string()
  .refine(value => !/[\p{Cc}]/u.test(value), 'Folder name cannot contain control characters.')
  .transform(value => value.replace(/\s+/g, ' ').trim())
  .refine(value => value.length <= 60, 'Folder name must be 60 characters or fewer.')
  .transform(value => value || null);
const folderInput = z.union([folderName, z.null()]).optional();
const sourceChange = z.object({
  enabled: z.boolean().optional(), weight: z.number().min(0).max(10).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  folder: folderInput,
}).strict().refine(v => Object.values(v).some(x => x !== undefined), 'Provide at least one field to update.');
/** `at` is when the person made the change, on the device they made it on. A later change already made wins. */
const itemChange = z.object({ read: z.boolean().optional(), saved: z.boolean().optional(), at: z.iso.datetime({ offset: true }).optional() })
  .strict().refine(v => v.read !== undefined || v.saved !== undefined, 'Provide read or saved.');
const CHANGES_CURSOR = /^c1\.([0-9a-f-]{36})\.(\d{1,15})$/;
const changesInput = z.object({ since: z.string().max(80).optional(), limit: z.number().int().min(1).max(500).default(200) }).strict();
export class ChangesError extends Error {}
/** A day's selection that can't be picked again, because it isn't a day that's kept. */
export class EditionError extends Error {}
export class ThisComputerOnlyError extends Error {
  override name = 'ThisComputerOnlyError';
}
export class StaleStateError extends Error {
  override name = 'StaleStateError';
}

/** How long a device's `Idempotency-Key` holds its first answer. */
export const REQUEST_KEY_HOURS = 24;
/** The most of an answer kept for a key. A bigger one isn't kept, so the same request runs again. */
export const REQUEST_KEY_MOST_BYTES = 256 * 1024;
const REQUEST_KEY = /^[\x21-\x7e]{1,255}$/;
export class RequestKeyError extends Error {}
/** The same JSON whatever order its keys came in, so a client that writes them differently on a retry still matches. */
const settled = (value: unknown): unknown => Array.isArray(value) ? value.map(settled)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, entry]) => [key, settled(entry)]))
  : value;
function isTimeoutError(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error) || depth > 4) return false;
  if (error.name === 'TimeoutError') return true;
  if ('code' in error && error.code === 'ETIMEDOUT') return true;
  if (['Feed request timed out.', 'Provider request timed out.', 'That feed took too long to read.'].includes(error.message)) return true;
  return error.cause !== undefined && isTimeoutError(error.cause, depth + 1);
}

const NETWORK_DROP_CODES: ReadonlySet<string> = new Set(['ECONNRESET', 'EPIPE', 'ENETDOWN', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND']);
const NETWORK_DROP_MESSAGES: ReadonlySet<string> = new Set([
  'Feed response was interrupted.',
  'Provider response was interrupted.',
  'Feed host resolves to a non-public address.',
  'Provider host resolves to a non-public address.',
]);

function isNetworkDrop(error: unknown, depth = 0): boolean {
  if (!(error instanceof Error) || depth > 4) return false;
  if ('code' in error && typeof error.code === 'string' && NETWORK_DROP_CODES.has(error.code)) return true;
  if (NETWORK_DROP_MESSAGES.has(error.message)) return true;
  return error.cause !== undefined && isNetworkDrop(error.cause, depth + 1);
}

function collectionFailure(error: unknown, fallback: CollectionReason = 'failed'): CollectionReason {
  if (error instanceof z.ZodError) return 'invalid_response';
  if (error instanceof CredentialsUnavailable) return 'credentials_locked';
  if (error instanceof ProviderBusyError) return 'rate_limited';
  if (!(error instanceof Error)) return fallback;
  if (isTimeoutError(error)) return 'timeout';
  // Only the transport's fixed HTTP message is recognized. A publisher's own words never enter the event.
  const status = error instanceof ProviderRefusedError && error.status ? error.status
    : Number(/^(?:Feed|Provider) returned HTTP (\d{3})\.$/.exec(error.message)?.[1]);
  if (status === 429) return 'rate_limited';
  if (status === 401 || status === 403) return 'access_denied';
  if (status === 404 || status === 410) return 'not_found';
  if (error instanceof ProviderUnavailableError || (status >= 500 && status < 600)) return 'service_unavailable';
  return fallback;
}

/** One bad post can't cost the others. It loses what can't be shown, and goes only if the basics are bad too. */
function usableItem(row: unknown): z.output<typeof incomingItem> | null {
  const whole = incomingItem.safeParse(row);
  if (whole.success) return whole.data;
  if (!row || typeof row !== 'object' || !('post' in row)) return null;
  const { post: _post, ...plain } = row as Record<string, unknown>;
  const parsed = incomingItem.safeParse(plain);
  return parsed.success ? parsed.data : null;
}

/**
 * Kinds whose sources are all read from one service, so several that worked last time failing in a row means that service
 * is down or refusing, and asking it about the rest would only add to the pile. Websites and podcasts each have their own.
 */
const ONE_SERVICE: ReadonlySet<string> = new Set(['youtube', 'bluesky', 'mastodon']);
export const DOWN_AFTER = 3;
/** How many places are asked before this computer is taken to be offline, and how long an answer that it isn't holds. */
const REACH_HOSTS = 4;
const ONLINE_FOR_MS = 4_000;
/** Where a kind of source is read from, for the ones that don't say it themselves. */
const SERVICE_HOSTS: Readonly<Record<string, string>> = { youtube: 'www.youtube.com', bluesky: 'public.api.bsky.app', x: 'api.x.com' };
function hostOf(source: Source): string | null {
  const { url, instance } = source.config as { url?: unknown; instance?: unknown };
  if (typeof instance === 'string') return instance;
  if (typeof url === 'string' && URL.canParse(url)) {
    const parsed = new URL(url);
    return parsed.port && parsed.port !== '443' ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  }
  return SERVICE_HOSTS[source.connectorId] ?? null;
}

const MULTI_PART_TLDS: ReadonlySet<string> = new Set(['co.uk', 'org.uk', 'gov.uk', 'ac.uk', 'com.au', 'net.au', 'org.au', 'co.jp', 'co.nz', 'com.br', 'co.za']);
function registrableDomain(target: string): string {
  const host = target.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1').replace(/:\d+$/, '').toLowerCase();
  const labels = host.split('.').filter(Boolean);
  if (labels.length <= 2) return host;
  const tail2 = labels.slice(-2).join('.');
  return MULTI_PART_TLDS.has(tail2) ? labels.slice(-3).join('.') : tail2;
}
/**
 * How many sources a refresh reads at once, by lane, and the lanes run side by side. Websites, podcasts, and YouTube's
 * feeds share one, because every feed is parsed in turn by one reader that lets only four wait (`MOST_WAITING` in
 * `src/connectors/feed-reader.ts`), and four in flight can never overflow it. Bluesky is one public service with a
 * generous limit. Mastodon is the person's own server, which limits each account, so it gets two. A site a person signs
 * in to gets one: one section at a time, in the one browser, which opens one page at a time.
 */
export const AT_ONCE: Readonly<Record<string, number>> = { feeds: 4, bluesky: 4, mastodon: 2 };
const LANES: Readonly<Record<string, string>> = { rss: 'feeds', podcast: 'feeds', youtube: 'feeds' };
const laneOf = (connectorId: string) => LANES[connectorId] ?? connectorId;
/** How many finished sources a running refresh's progress keeps, newest first, so following one stays a small read. */
export const RECENT_STEPS = 200;

/** Coverage of the collection work, independent of a caller's existing ok/exit-code convention. */
export function syncOutcome(items: readonly SyncResult[], failedCheck = false): 'idle' | 'complete' | 'partial' | 'failed' {
  const attempted = items.filter(item => item.sourceId !== 'x-home' || item.status !== 'skipped');
  if (!attempted.length && !failedCheck) return 'idle';
  if (attempted.every(item => item.status === 'error')) return 'failed';
  return failedCheck || attempted.some(item => item.status !== 'ok') ? 'partial' : 'complete';
}

/** Whoever has waited longest goes first, so a service that cuts a pass short can't keep leaving out the same sources. */
const oldestFirst = (sources: Source[]) => {
  const attempted = (source: Source) => Date.parse(source.lastAttemptAt ?? source.lastSyncedAt ?? source.createdAt);
  return [...sources].sort((a, b) => attempted(a) - attempted(b));
};

/**
 * Where the library lives. One still in the folder the app used when it was called Little Internet is moved to this one,
 * whole, in a single rename, the first time anything looks for it. If that can't be done, it's used where it is.
 */
function libraryFolder(parent: string, name: string, formerName: string): string {
  const current = join(parent, name);
  const former = join(parent, formerName);
  if (existsSync(current) || !existsSync(former)) return current;
  try { renameSync(former, current); return current; }
  catch { return former; }
}

export function defaultDataDir(): string {
  const chosen = process.env.FN_INTERNET_DATA_DIR;
  if (chosen) return resolve(chosen);
  if (process.platform === 'darwin') return libraryFolder(join(homedir(), 'Library', 'Application Support'), 'fn internet', 'Little Internet');
  if (process.platform === 'win32') return libraryFolder(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'fn internet', 'Little Internet');
  const xdg = process.env.XDG_DATA_HOME;
  return libraryFolder(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'share'), 'fn-internet', 'little-internet');
}

/**
 * The page a stored version shows. A theme is the app's own page, so a version that is one shows the theme as it ships now,
 * whenever it was chosen. Otherwise an update to a theme would only reach someone who chose it again, and going back to
 * an earlier version would bring the old theme with it. A page a person or the agent wrote is always its stored text.
 */
function shownSource(version: { source: string; author: string; label: string | null }): string {
  return version.author === 'starter' ? HOME_STARTERS.find(entry => entry.name === version.label)?.source ?? version.source : version.source;
}

function localDate(at = Date.now()): string {
  const now = new Date(at);
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** The same time of day, the next day here. */
function dayAfter(at: number): number {
  const next = new Date(at);
  next.setDate(next.getDate() + 1);
  return next.getTime();
}

/** A site's host, without www, from an address written with or without its scheme, or null. */
function siteOf(address: string): string | null {
  try {
    const url = new URL(/^https?:\/\//i.test(address.trim()) ? address.trim() : `https://${address.trim()}`);
    return /^https?:$/.test(url.protocol) && url.hostname.includes('.') ? url.hostname.toLowerCase().replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}

/** An address compared without its scheme, www, or a trailing slash, or null. */
function sameAddress(address: string): string | null {
  const site = siteOf(address);
  if (!site) return null;
  const url = new URL(/^https?:\/\//i.test(address.trim()) ? address.trim() : `https://${address.trim()}`);
  return `${site}${url.pathname.replace(/\/+$/, '')}${url.search}`;
}

/** A show's name compared without case, spacing, or punctuation. */
function nameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** The application boundary used by the HTTP, CLI, and MCP adapters. */
const SCHEDULE_DEFAULT = 'schedule.default';
const SCHEDULE_SECTION = 'schedule.section.';
const scheduleSection = z.enum(SCHEDULE_SECTIONS);
const RETENTION_DEFAULT = 'retention.default';
const RETENTION_SECTION = 'retention.section.';
const RETENTION_BACKED_UP = 'retention.backedUp';
const RETENTION_SWEPT_ON = 'retention.sweptOn';
const RETENTION_LAST = 'retention.lastSweep';
// Compacting rewrites the whole file, so it waits until that gives back a good share of it.
const COMPACT_MIN_BYTES = 1_048_576;
const COMPACT_MIN_SHARE = 0.25;
// A long gap since the last clean up may mean the clock is wrong, and what goes doesn't come back by itself.
const BACKUP_AFTER_GAP_MS = 30 * DAY_MS;
// Enough at once that a slip would hurt. A copy from the last day already covers it, so clearing out many sources makes one.
const LARGE_REMOVAL = 100;
const keepRule = z.union([z.literal('all'), z.number().int().min(1).max(MAX_KEEP_DAYS)]);
const retentionChange = z.discriminatedUnion('scope', [
  z.strictObject({ scope: z.literal('default'), keep: keepRule }),
  z.strictObject({ scope: z.literal('section'), section: scheduleSection, keep: keepRule.nullable() }),
  z.strictObject({ scope: z.literal('source'), sourceId: z.string().min(1), keep: keepRule.nullable() }),
]);
type RetentionChange = z.infer<typeof retentionChange>;
const lastSweep = z.object({ at: z.string(), removed: z.number(), failed: z.boolean().optional() });
const inOrder = (hours: number[]) => [...new Set(hours)].sort((a, b) => a - b);
const scheduleHours = z.array(z.number().int().min(0).max(23)).max(24).transform(inOrder);
// The default can't be "only when asked", because the switch for that is whether the schedule runs at all.
const defaultHours = z.array(z.number().int().min(0).max(23)).min(1).max(24).transform(inOrder);

/** Bounded FIFO/TTL map for search results kept for an hour so the agent can only pick results a search found. */
class BoundedTtlMap<V> {
  private readonly items = new Map<string, { value: V; at: number }>();
  constructor(private readonly maxSize: number, private readonly ttlMs: number) {}
  prune(now = Date.now()): void {
    for (const [key, entry] of this.items) if (now - entry.at > this.ttlMs) this.items.delete(key);
  }
  set(key: string, value: V, now?: number): void {
    const at = now ?? (typeof value === 'object' && value !== null && 'at' in value && typeof (value as { at?: unknown }).at === 'number' ? (value as { at: number }).at : Date.now());
    this.items.delete(key);
    this.items.set(key, { value, at });
    while (this.items.size > this.maxSize) this.items.delete(this.items.keys().next().value!);
  }
  get(key: string, now = Date.now()): V | undefined {
    const entry = this.items.get(key);
    return entry && now - entry.at <= this.ttlMs ? entry.value : undefined;
  }
  *entries(now = Date.now()): IterableIterator<[string, V]> {
    for (const [key, entry] of this.items) if (now - entry.at <= this.ttlMs) yield [key, entry.value];
  }
}

export class InternetService {
  /** Keyed by kind and the company's ID, because a podcast and a channel could share one. */
  private readonly foundShows = new BoundedTtlMap<{ feedUrl: string; name: string }>(MAX_FOUND_SHOWS, FOUND_SHOWS_KEPT_MS);
  /** Starter packs the agent's search found, by address, with when, so it reads only a pack a search found. */
  private readonly foundPacks = new BoundedTtlMap<true>(MAX_FOUND_SHOWS, FOUND_SHOWS_KEPT_MS);
  /** Pages a web search found, by an ID of their own, so the agent can add one without ever choosing an address. */
  private readonly foundPages = new BoundedTtlMap<{ url: string; title: string }>(MAX_FOUND_SHOWS, FOUND_SHOWS_KEPT_MS);
  /** Brave's free plan takes one query a second, so its searches go one at a time. */
  private readonly bravePacer = new RequestPacer(BRAVE_GAP_MS);
  /** Keys being checked now, so a second click waits for the first. */
  private readonly keyChecks = new Set<string>();
  private readonly store: Store;
  private readonly dataPath: string;
  private readonly credentials: CredentialStore;
  private readonly accounts: AccountManager;
  private readonly images: ImageCache;
  /** People's pictures, kept on disk so every client gets them without asking the provider again. */
  private readonly faces: KeptImages;
  private readonly undoable = new Map<string, { text: string; until: number; restore: (here: boolean) => void }>();
  /** The refresh being followed, while it runs, and the last one followed to its end. See refreshProgress. */
  private progress: RefreshProgress | null = null;
  private lastProgress: RefreshProgress | null = null;
  private readonly providerApi: ApiFetcher;
  private readonly directory: DirectorySearch;
  /** Replaced by a stand-in wherever nothing may really go out, as in tests and the demo. */
  providerWrite: ProviderWriter = postProviderJson;
  pageFetcher: PageFetcher = fetchPage;
  feedFetcher: FeedFetcher = fetchFeed;
  /** Politely fetch public article pages after an `rss` feed commits excerpt items. Disabled in unit tests unless opted in. */
  autoFetchArticles = process.env.FN_INTERNET_NO_AUTO_ARTICLE_FETCH !== '1';
  /** Polite pause between consecutive plain-HTTP public article fetches on the same source. Tests may set 0. */
  autoFetchPauseMs = 400;
  /** Brave, Firecrawl, and Perplexity, each with the person's own key. */
  keyedFetcher: KeyedFetcher = fetchKeyedJson;
  /** OpenAI or ElevenLabs speech synthesis for personal audio briefings and desktop read-aloud. Replaced in tests so nothing really goes out. */
  speechSynthesizer: SpeechSynthesizer = synthesizeSpeech;
  /** Lists the user's ElevenLabs voices on explicit request. Replaced in tests so nothing really goes out. */
  speechVoicesFetcher: ElevenLabsVoicesFetcher = listElevenLabsVoices;
  /** Lists the user's ElevenLabs TTS models on explicit request. Replaced in tests so nothing really goes out. */
  speechModelsFetcher: ElevenLabsModelsFetcher = listElevenLabsModels;
  /**
   * Whether any of these hosts can be connected to. The app's own programs set it. Without it, as in a test, this computer
   * is taken to be online.
   */
  reach: ((hosts: readonly string[]) => Promise<boolean>) | null = null;
  /** Refreshes that stopped partway because this computer went offline. */
  private readonly cutOff = new WeakSet<CollectionRun>();
  private xQuotesBusy = false;
  private readonly briefingAudio: BriefingAudioStore;
  /** Incremented whenever the local model endpoint or saved API key changes (not on model-only or search-provider edits) so stale probes/turns invalidate immediately. */
  private localModelGen = 0;
  private readonly keysOpened = new Set<() => void>();
  private synthesizingNoteAudio = false;
  private synthesizingSpeech = false;
  /** Short-lived in-memory cache of synthesized read-aloud clips keyed by preview digest so retries never bill twice. */
  private readonly speechClipCache = new Map<string, { bytes: Buffer; mime: SpeechAudioMime; provider: SpeechProvider; voice: string; model: string; chars: number; until: number }>();
  /** Monotonic per-note revision counter bumped on edit, delete, or audio removal to prevent stale synthesis writes. */
  private readonly noteAudioEpoch = new Map<string, number>();
  private readonly now: () => number;
  private readonly connectors = new Map<string, Connector>();
  /** The person's own accounts, for the agent. */
  readonly channels: ChannelAccess;
  readonly podcasts: PodcastLibrary;
  /** Conversations around posts, read only when asked and kept in memory. */
  private readonly threads: Threads;
  /** Mentions of the person's Mastodon account, read only when someone on this computer asks. */
  private readonly mentions: Inbox;

  constructor(dataDir = defaultDataDir(), connectors: Connector[] = [], accountOptions: AccountManagerOptions = {}, imageFetcher: ImageFetcher = fetchImage) {
    for (const connector of connectors) {
      if (this.connectors.has(connector.id)) throw new Error(`Duplicate connector: ${connector.id}`);
      for (const entry of connector.credentials ?? []) credentialId(entry.id);
      this.connectors.set(connector.id, connector);
    }
    this.now = accountOptions.now ?? Date.now;
    this.dataPath = resolve(dataDir);
    this.credentials = new CredentialStore(resolve(dataDir), accountOptions.keyStore ? { keyStore: accountOptions.keyStore } : {});
    this.credentials.setOpenedListener(() => {
      // This runs while the keys are being taken in, and nothing it starts may get in the way of that.
      for (const listener of this.keysOpened) { try { listener(); } catch { /* The keys are open all the same. */ } }
    });
    this.accounts = new AccountManager(resolve(dataDir), { ...accountOptions, credentials: this.credentials });
    this.store = new Store(resolve(dataDir), { now: this.now });
    this.podcasts = new PodcastLibrary(this.store, this.dataPath, this.now, () => this.todayIds(), () => this.elevenLabsApiKey());
    this.briefingAudio = new BriefingAudioStore(this.dataPath);
    this.images = new ImageCache(imageFetcher);
    this.faces = new KeptImages(join(this.dataPath, 'images', 'people'), this.images);
    this.providerApi = accountOptions.apiFetcher ?? fetchApiJson;
    this.directory = new DirectorySearch({ fetcher: this.providerApi, now: this.now, auth: async connectorId => connectorId === 'youtube' ? this.youtubeAuth() : undefined });
    this.channels = new ChannelAccess({
      store: this.store, credentials: this.credentials, accounts: this.accounts, api: this.providerApi, now: this.now,
      // Read each time, because tests and the demo replace it.
      write: (url, body, options) => this.providerWrite(url, body, options),
    }, localDate);
    this.mentions = new Inbox({
      store: this.store, api: this.providerApi, now: this.now,
      account: () => this.channels.mastodonAccount() ?? null,
      // A locked store throws, and a refresh says so, rather than reading as not configured.
      token: () => {
        if (this.credentials.locked()) throw new CredentialsUnavailable('Keys are locked.');
        return this.credentials.get('mastodon.accessToken');
      },
      held: ids => this.store.itemsHeld('mastodon', ids),
    });
    this.threads = new Threads({
      item: id => this.store.itemGet(id),
      connector: id => this.connectors.get(id),
      target: item => this.threadTarget(item),
      cost: item => this.threadCost(item),
      reserve: (item, cost) => this.threadReserve(item, cost),
      // Bluesky's conversations are public and need nothing. Mastodon's go through the person's own server, with the
      // token that was checked against it, as collection does. X uses OAuth or a saved developer bearer token.
      access: async connectorId => {
        if (connectorId === 'bluesky') return {};
        if (connectorId === 'x') {
          this.credentials.requireUnlocked();
          const identity = this.accounts.accountIdentity('x');
          if (identity) {
            const accessToken = await this.accounts.accessToken('x');
            this.accounts.assertIdentity('x', identity);
            return accessToken ? { accessToken } : null;
          }
          const bearerToken = this.credentials.get('x.bearerToken');
          return bearerToken ? { accessToken: bearerToken } : null;
        }
        const account = connectorId === 'mastodon' ? this.channels.mastodonAccount() : null;
        const accessToken = account ? this.credentials.get('mastodon.accessToken') : undefined;
        return account && accessToken ? { instance: account.instance, accessToken } : null;
      },
      held: (connectorId, ids) => this.store.itemsHeld(connectorId, ids),
      removed: (connectorId, ids) => this.store.itemsRemoved(connectorId, ids),
      now: this.now,
    });
  }

  close(): void { this.podcasts.close(); this.store.close(); }

  status(): LibraryStatus { return { ...this.store.status(), collecting: this.collecting(), libraryId: this.store.libraryId() }; }

  onboardingGet(onThisComputer: boolean): OnboardingView {
    const raw = this.store.settingGet(ONBOARDING_STATE);
    const parsed = onboardingStateSchema.safeParse(raw);
    const state: OnboardingState = parsed.success
      ? { ...parsed.data, selectedKinds: parsed.data.selectedKinds ?? [] }
      : { status: 'completed', step: null, selectedKinds: [], selectedSocial: [], completedAt: null };
    const counts = this.store.status();
    const shouldShow = onThisComputer && (
      state.status === 'in_progress'
      || (state.status === 'pending' && counts.sourceCount === 0 && counts.total === 0)
    );
    return { state, shouldShow, libraryId: this.store.libraryId() };
  }

  onboardingUpdate(input: unknown): OnboardingView {
    const patch = onboardingUpdateSchema.parse(input);
    const current = this.onboardingGet(true).state;
    const status = patch.status ?? current.status;
    const selectedKinds: OnboardingKind[] = patch.selectedKinds !== undefined
      ? (['websites', 'podcasts', 'youtube', 'people'] as const).filter(id => patch.selectedKinds!.includes(id))
      : current.selectedKinds;
    const selectedSocial: OnboardingSocial[] = patch.selectedSocial !== undefined
      ? (['bluesky', 'mastodon', 'x'] as const).filter(id => patch.selectedSocial!.includes(id))
      : current.selectedSocial;
    const step: OnboardingStepId | null = patch.step !== undefined ? patch.step : current.step;
    const completedAt = patch.status === 'completed'
      ? (current.status === 'completed' && current.completedAt ? current.completedAt : new Date(this.now()).toISOString())
      : patch.status !== undefined
        ? null
        : current.completedAt;
    const next: OnboardingState = { status, step, selectedKinds, selectedSocial, completedAt };
    this.store.settingSet(ONBOARDING_STATE, next);
    return this.onboardingGet(true);
  }

  /** Which sections are bringing in new items: something there is on, and whatever it needs is connected. */
  private collecting(): string[] {
    const on = new Set(this.collectable().map(source => source.connectorId));
    const identity = this.accounts.accountIdentity('x');
    // Everyone on X is one shared timeline once that's set up, and it can be stopped without pausing anyone.
    if (this.store.xFeedConfigured() ? !identity || !this.store.xFeedState(identity.id).settings.enabled : !identity && !this.keySaved('x.bearerToken')) on.delete('x');
    return SCHEDULE_SECTIONS.filter(section => on.has(section));
  }

  async itemImage(id: string) {
    const item = this.store.itemGet(id);
    return item.imageUrl ? this.images.get(item.imageUrl) : undefined;
  }

  /** One of a post's images, by name. A client can't choose the address. */
  async itemPostImage(id: string, slot: PostImageSlot) {
    const { post } = this.store.itemGet(id);
    const address = post ? postImage(post, slot) : undefined;
    return address ? this.images.get(address) : undefined;
  }

  /**
   * Fetches one stored content image for an item by slot name for explicit model inspection.
   * Reuses the private image proxy (never an arbitrary URL), negotiates away from AVIF when possible,
   * and enforces model-supported raster formats and byte limits.
   */
  async itemAgentImage(id: string, slot: AgentImageSlot, signal?: AbortSignal) {
    const item = this.store.itemGet(id);
    const address = slot === 'image' ? item.imageUrl : item.post ? postImage(item.post, slot) : undefined;
    if (!address) return undefined;
    return this.images.getForModel(address, signal);
  }

  /**
   * Everyone on X, Bluesky, and Mastodon, across networks: by name, or with `sort: 'recent'`, whoever posted most recently
   * first. `after` continues from a position the last page returned, so changing a favorite or a pause while paging skips no one.
   */
  people(input: unknown = {}): PeoplePage {
    const wrongAfter = "That after value isn't one a list of people in this order returned. Start again without it.";
    const query = z.object({
      network: z.enum(['x', 'bluesky', 'mastodon']).optional(),
      collecting: z.boolean().optional(), favorite: z.boolean().optional(),
      query: z.string().trim().min(1).max(200).optional(),
      sort: z.enum(['name', 'recent']).default('name'),
      limit: z.number().int().min(1).max(100).default(50),
      after: z.string().min(1).max(600).optional(),
    }).strict().superRefine((value, context) => {
      if (value.after !== undefined && !(value.sort === 'recent' ? readPersonRecentPosition(value.after) : readPersonPosition(value.after))) context.addIssue({ code: 'custom', path: ['after'], message: wrongAfter });
    }).parse(input);
    const recent = query.sort === 'recent';
    const { total, rows } = this.store.people({
      connectorIds: query.network ? [query.network] : [...SOCIAL_CONNECTORS], collecting: query.collecting, favorite: query.favorite, words: query.query, sort: query.sort, limit: query.limit + 1,
      after: !recent && query.after ? readPersonPosition(query.after) ?? undefined : undefined,
      recentAfter: recent && query.after ? readPersonRecentPosition(query.after) ?? undefined : undefined,
    });
    const items = rows.slice(0, query.limit) as Person[];
    const last = items.at(-1);
    return { items, total, limit: query.limit, nextAfter: rows.length > query.limit && last ? (recent ? personRecentPosition(last) : personPosition(last)) : null };
  }

  /** What X's hidden words are now, for lists that show X's posts beside other networks'. None while no account is connected. */
  private xHiddenWords(): string[] {
    const account = this.accountStatus().items.find(item => item.provider === 'x')?.account;
    return account ? this.store.xFeedState(account.id).settings.mutedWords : [];
  }

  private peopleFilter(network: Person['network'] | undefined, favorite: boolean | undefined) {
    return { networks: network ? [network] : [...SOCIAL_CONNECTORS], favorite, hiddenWords: this.xHiddenWords() };
  }

  /**
   * Posts from everyone on X, Bluesky, and Mastodon in one list, newest first. It leaves out people who are quieted, and
   * what X's hidden words hide, so it shows what each network's own list would. Reads the library only: it never collects.
   */
  peoplePosts(input: unknown = {}): ItemPage {
    const { network, favorite, after, ...rest } = z.object({
      network: z.enum(['x', 'bluesky', 'mastodon']).optional(), favorite: z.boolean().optional(), unread: z.boolean().optional(),
      query: z.string().trim().min(1).max(200).optional(),
      limit: z.number().int().min(1).max(100).default(50),
      after: afterField,
    }).strict().parse(input);
    return this.store.itemList({ ...rest, offset: 0, people: this.peopleFilter(network, favorite), ...(after ? { after } : {}) });
  }

  /** Marks read what that list shows, and nothing it leaves out, in one transaction. */
  peoplePostsMarkRead(input: unknown = {}): { marked: number } {
    const { network, favorite, at, before, ...rest } = z.object({
      network: z.enum(['x', 'bluesky', 'mastodon']).optional(), favorite: z.boolean().optional(),
      query: z.string().trim().min(1).max(200).optional(),
      before: z.string().max(40).refine(value => !Number.isNaN(Date.parse(value)), 'Use an ISO timestamp for before.').optional(),
      at: z.string().max(40).refine(value => !Number.isNaN(Date.parse(value)), 'Use an ISO timestamp for at.').optional(),
    }).strict().parse(input);
    return this.store.itemsMarkRead({ ...rest, ...(before === undefined ? {} : { before: new Date(Date.parse(before)).toISOString() }), people: this.peopleFilter(network, favorite) }, this.changedAt(at));
  }

  /** Makes someone a favorite, or not. It changes ranking here and nothing at the provider, and costs nothing. */
  personFavorite(id: string, favorite: boolean): Person {
    const { favorite: wanted } = z.object({ favorite: z.boolean() }).strict().parse({ favorite });
    const source = this.store.sourceGet(z.string().min(1).max(200).parse(id));
    if (!SOCIAL_CONNECTORS.has(source.connectorId)) throw new AccountError('Only people on X, Bluesky, and Mastodon can be favorites.');
    if (wanted && !this.store.favoriteIds(source.connectorId).includes(source.id) && this.store.favoriteIds(source.connectorId).length >= MOST_FAVORITES) throw new AccountError(`You can have up to ${MOST_FAVORITES} favorites on each network.`);
    this.store.sourceFavorite(source.id, wanted);
    return this.store.people({ connectorIds: [source.connectorId], id: source.id, limit: 1 }).rows[0] as Person;
  }

  /**
   * What to write so it can only mean this person: their handle, and their whole name. The same handle or name can belong to
   * someone on another network, and often does, because people keep one name everywhere. Then it only counts with the network
   * after it, as in "@avery on Bluesky".
   */
  private personKeys(person: Person): { handle: string | null; name: string } {
    const shared = (words: string) => (this.store.people({ connectorIds: [...SOCIAL_CONNECTORS], words, limit: 100 }).rows as Person[])
      .some(other => other.id !== person.id && [other.handle, other.name].some(theirs => theirs?.toLowerCase() === words.toLowerCase()));
    const on = ` on ${NETWORK_LABELS[person.network]}`;
    return { handle: person.handle ? `@${person.handle}${shared(person.handle) ? on : ''}` : null, name: `${person.name}${shared(person.name) ? on : ''}` };
  }

  /** Every way of writing this person that names them and no one else. The agent's tools ask this before changing anyone with no card. */
  personNamings(id: string): string[] {
    const { handle, name } = this.personKeys(this.person(id));
    return handle ? [handle, name] : [name];
  }

  /**
   * People to offer while someone types @ in a message to the agent, across all three networks at once. A handle that starts
   * with what they typed comes first, then a name that does, then a word in a name, then anything that holds it, with favorites
   * ahead within each. Reads only the library.
   */
  peopleMentions(input: unknown = {}): { items: PersonMention[] } {
    const { query, limit } = z.object({ query: z.string().trim().max(100).default(''), limit: z.number().int().min(1).max(10).default(6) }).strict().parse(input);
    const words = query.replace(/^@/, '').toLowerCase();
    const all = [...SOCIAL_CONNECTORS];
    const found = (words
      ? this.store.people({ connectorIds: all, words, limit: 200 }).rows
      : [...this.store.people({ connectorIds: all, favorite: true, limit }).rows, ...this.store.people({ connectorIds: all, limit }).rows]) as Person[];
    const rank = (person: Person) => {
      const handle = person.handle?.toLowerCase() ?? '', name = person.name.toLowerCase();
      return !words ? 0 : handle.startsWith(words) ? 0 : name.startsWith(words) ? 1 : name.split(/[^\p{L}\p{N}]+/u).some(word => word.startsWith(words)) ? 2 : 3;
    };
    const seen = new Set<string>();
    return { items: found.filter(person => !seen.has(person.id) && seen.add(person.id))
      .sort((a, b) => rank(a) - rank(b) || Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map(person => {
        const { handle, name } = this.personKeys(person);
        return { id: person.id, network: person.network, name: person.name, handle: person.handle, avatar: person.avatar, favorite: person.favorite, mention: handle ?? name };
      }) };
  }

  /**
   * Makes several people favorites, or quiets them, all or none. Quieting pauses them here: their posts leave the lists, nothing
   * stored is removed, and nothing changes on the network. Resuming someone on X is left to the source's own change, which
   * states what X charges.
   */
  peopleSet(input: unknown): { people: Pick<Person, 'id' | 'name' | 'network' | 'handle'>[]; favorite?: boolean; quiet?: boolean; undo: string } {
    const { ids, favorite, quiet } = z.object({
      ids: z.array(z.string().min(1).max(200)).min(1).max(MOST_PEOPLE_AT_ONCE), favorite: z.boolean().optional(), quiet: z.boolean().optional(),
    }).strict().refine(value => value.favorite !== undefined || value.quiet !== undefined, 'Provide favorite or quiet.').parse(input);
    const before = [...new Set(ids)].map(id => {
      const source = this.store.sourceGet(id);
      if (!SOCIAL_CONNECTORS.has(source.connectorId)) throw new AccountError('Only people on X, Bluesky, and Mastodon can be favorites or quieted this way.');
      return this.store.people({ connectorIds: [source.connectorId], id: source.id, limit: 1 }).rows[0] as Person;
    });
    if (quiet === false && this.xResumeCosts() && before.some(person => person.network === 'x' && !person.collecting)) throw new AccountError('Resuming someone on X can cost money, so resume them one at a time, where the cost is stated.');
    if (favorite) {
      for (const network of new Set(before.map(person => person.network))) {
        const adding = before.filter(person => person.network === network && !person.favorite).length;
        if (this.store.favoriteIds(network).length + adding > MOST_FAVORITES) throw new AccountError(`You can have up to ${MOST_FAVORITES} favorites on each network.`);
      }
    }
    const restore = (people: readonly Person[]) => {
      for (const person of people) {
        this.store.sourceFavorite(person.id, person.favorite);
        if (this.store.sourceGet(person.id).enabled !== person.collecting) this.store.sourceUpdate(person.id, { enabled: person.collecting });
      }
    };
    const done: Person[] = [];
    try {
      for (const person of before) {
        done.push(person);
        if (favorite !== undefined) this.store.sourceFavorite(person.id, favorite);
        if (quiet !== undefined && person.collecting === quiet) this.store.sourceUpdate(person.id, { enabled: !quiet });
      }
    } catch (error) { restore(done); throw error; }
    const names = before.map(person => person.name).join(', ');
    return {
      people: before.map(({ id, name, network, handle }) => ({ id, name, network, handle })),
      ...(favorite !== undefined ? { favorite } : {}), ...(quiet !== undefined ? { quiet } : {}),
      undo: this.undoKeep(`Changed ${names}.`, here => {
        // Putting someone on X back can bring its weekly follow check back, which only this computer may do.
        if (!here && before.some(person => person.network === 'x' && person.collecting && this.sourceStartsXFollowCheck('x'))) throw new AccountError('That can only be taken back on the computer running fn internet.');
        restore(before);
      }),
    };
  }

  /** Adds or takes away X's hidden words or topics atomically, leaving the rest of the list intact on both forward and Undo operations. */
  xWords(input: unknown): { list: XWordList; added: string[]; removed: string[]; total: number; undo: string } {
    const term = z.string().trim().min(1).max(60);
    const { list, add, remove } = z.object({ list: z.enum(['hidden', 'topics']), add: z.array(term).max(10).default([]), remove: z.array(term).max(10).default([]) })
      .strict().refine(value => value.add.length + value.remove.length > 0, 'Provide a word to add or remove.').parse(input);
    const { key, most, label } = X_WORD_LISTS[list];
    const identity = this.accounts.accountIdentity('x');
    if (!identity) throw new AccountError('Connect your X account before changing X words.');
    this.accounts.assertIdentity('x', identity);
    const accountId = identity.id;
    const { added, removed, total } = this.store.atomically(() => {
      const current = this.store.xFeedState(accountId).settings;
      const had = current[key];
      const going = new Set(remove.map(word => word.toLowerCase()));
      const kept = had.filter(word => !going.has(word.toLowerCase()));
      const known = new Set(kept.map(word => word.toLowerCase()));
      const nextAdded = [...new Map(add.map(word => [word.toLowerCase(), word])).values()].filter(word => !known.has(word.toLowerCase()));
      const nextRemoved = had.filter(word => going.has(word.toLowerCase()));
      if (kept.length + nextAdded.length > most) throw new AccountError(`X keeps up to ${most} ${label}. Take some away first.`);
      const nextList = [...kept, ...nextAdded];
      this.store.xConfigure(accountId, { ...current, [key]: nextList }, false);
      return { added: nextAdded, removed: nextRemoved, total: nextList.length };
    });
    return {
      list, added, removed, total,
      undo: this.undoKeep(`Changed X's ${label}.`, () => {
        const currentIdentity = this.accounts.accountIdentity('x');
        if (!currentIdentity || currentIdentity.id !== accountId) {
          throw new AccountError('Your X account changed, so that edit can no longer be taken back here.');
        }
        this.accounts.assertIdentity('x', currentIdentity);
        this.store.atomically(() => {
          const current = this.store.xFeedState(accountId).settings;
          const nowList = current[key];
          const removeLower = new Set(added.map(word => word.toLowerCase()));
          const remaining = nowList.filter(word => !removeLower.has(word.toLowerCase()));
          const present = new Set(remaining.map(word => word.toLowerCase()));
          const restored = removed.filter(word => !present.has(word.toLowerCase()));
          if (remaining.length + restored.length > most) {
            throw new AccountError(`X keeps up to ${most} ${label}. Remove one before undoing.`);
          }
          this.store.xConfigure(accountId, { ...current, [key]: [...remaining, ...restored] }, false);
        });
      }),
    };
  }

  podcastQueueChange(change: QueueChange, token?: string) {
    const { before, queue, download } = this.podcasts.changeUpNext(change, token);
    if (download) void this.podcasts.start().catch(() => {});
    const changed = before.length !== queue.items.length || before.some((id, index) => id !== queue.items[index]?.id);
    return { total: queue.items.length, ...(changed ? { undo: this.undoKeep('Updated Up Next.', here => {
      if (!here) throw new AccountError('Up Next can only be changed on this computer.');
      this.podcasts.undoUpNext(before, queue, change.id);
    }) } : {}) };
  }

  podcastQueuePlan(plan: UpNextPlan, token?: string) {
    const { before, queue, downloads, totalDurationSeconds } = this.podcasts.applyUpNextPlan(plan, token);
    if (downloads > 0) void this.podcasts.start().catch(() => {});
    const changed = before.length !== queue.items.length || before.some((id, index) => id !== queue.items[index]?.id);
    return {
      total: queue.items.length,
      downloads,
      totalDurationSeconds,
      ...(changed ? { undo: this.undoKeep('Updated Up Next.', here => {
        if (!here) throw new AccountError('Up Next can only be changed on this computer.');
        this.podcasts.undoUpNextPlan(before, queue);
      }) } : {}),
    };
  }

  /** Keeps how to take back a change that ran with no card, and returns what names it. */
  private undoKeep(text: string, restore: (here: boolean) => void): string {
    const now = this.now();
    for (const [id, entry] of this.undoable) if (entry.until <= now) this.undoable.delete(id);
    while (this.undoable.size >= MOST_UNDOS) this.undoable.delete(this.undoable.keys().next().value!);
    const id = randomUUID();
    this.undoable.set(id, { text, until: now + UNDO_MS, restore });
    return id;
  }

  /** Takes back one change that ran with no card. Once, within the hour, and only what that change set. */
  undo(id: string, { here = true }: { here?: boolean } = {}): { undone: string } {
    const entry = this.undoable.get(z.string().uuid().parse(id));
    if (!entry || entry.until <= this.now()) { this.undoable.delete(id); throw new AccountError('That change can no longer be taken back here. Change it where it is set.'); }
    entry.restore(here);
    this.undoable.delete(id);
    return { undone: entry.text };
  }

  /** One person, for the top of their posts: their picture, handle, and page on the network. */
  person(id: string): Person {
    const source = this.store.sourceGet(z.string().min(1).max(200).parse(id));
    if (!SOCIAL_CONNECTORS.has(source.connectorId)) throw new Error('Source not found. Only people on X, Bluesky, and Mastodon have a profile here.');
    return this.store.people({ connectorIds: [source.connectorId], id: source.id, limit: 1 }).rows[0] as Person;
  }

  /** Mentions of the connected Mastodon account. Only this computer reaches these, with its token. */
  inbox(query: unknown = {}): InboxPage { return this.mentions.list(query); }
  /** Reads new mentions from the person's own server. Only a person on this computer asks for this. */
  inboxRefresh(): Promise<InboxRefresh> { return this.mentions.refresh(); }
  inboxUpdate(id: string, change: unknown): InboxEvent { return this.mentions.update(id, change); }
  async inboxImage(id: string, slot: PostImageSlot) {
    const address = this.mentions.picture(id, slot);
    return address ? this.images.get(address) : undefined;
  }

  /** Which post a conversation is read around. A Mastodon post needs its number on the server it came through; X needs a numeric post ID and connected X credentials. */
  private threadTarget(item: Item): { ref?: string } | { refusal: string } {
    if (item.connectorId === 'x') {
      if (!/^[0-9]{1,19}$/.test(item.externalId.trim())) return { refusal: 'This X post cannot be matched to a conversation.' };
      if (!this.credentials.locked() && !this.accounts.accountIdentity('x') && !this.credentials.get('x.bearerToken')) {
        return { refusal: 'Connect X in Settings to load conversations.' };
      }
      return {};
    }
    if (item.connectorId !== 'mastodon') return {};
    const ref = this.store.itemProviderRef(item.id);
    if (!ref) return { refusal: 'This post was collected before conversations could be read. Posts collected from now on have them.' };
    const account = this.channels.mastodonAccount();
    if (!account) return { refusal: 'Connect Mastodon on its page in Settings to read its conversations.' };
    let instance: unknown;
    try { instance = this.store.sourceGet(item.sourceId).config.instance; } catch { return { refusal: 'This post came from a source that was removed.' }; }
    // Its number only means something on the server it came through, and the token only goes to the server it was checked against.
    return instance === account.instance ? { ref } : { refusal: 'This post came through another Mastodon server.' };
  }

  private threadCost(item: Item): ThreadCost | null {
    if (item.connectorId !== 'x') return null;
    const hasOAuth = !this.credentials.locked() && Boolean(this.accounts.accountIdentity('x'));
    // Rounded up, so it's never less than the most it can cost.
    const cents = (micros: number) => `$${(Math.ceil(micros / 10_000) / 100).toFixed(2)}`;
    return {
      maxMicros: X_THREAD_MAX_MICROS,
      maxPosts: X_THREAD_MAX_POSTS,
      summary: `Loads up to ${X_THREAD_MAX_REPLIES} recent replies (from the last 7 days) plus this post, its parent, and any quoted post. Costs up to ${cents(X_THREAD_MAX_MICROS)} on your X API account${hasOAuth ? ' and counts against your daily X allowance' : ''}.`,
      confirmRequired: true,
    };
  }

  private async threadReserve(item: Item, cost: ThreadCost) {
    if (item.connectorId !== 'x' || this.credentials.locked()) return { settle() {} };
    const identity = this.accounts.accountIdentity('x');
    if (!identity) return { settle() {} };
    const reserved = this.store.reserveXSpend(identity.id, cost.maxMicros, this.now());
    if (!reserved) {
      const { remainingMicros } = this.store.xBudget(identity.id, this.now());
      const format = (micros: number) => `$${(micros / 1_000_000).toFixed(micros % 10_000 ? 3 : 2)}`;
      return { error: `Today's X allowance has ${format(remainingMicros)} left and loading an X conversation can cost up to ${format(cost.maxMicros)}. Raise your daily allowance in Settings → X.` };
    }
    return {
      settle: (actualMicros: number | null) => {
        if (actualMicros === null) return;
        const refund = Math.max(0, cost.maxMicros - Math.max(0, actualMicros));
        if (refund > 0) this.store.releaseXSpend(identity.id, reserved.days, refund);
      },
    };
  }

  /** Whether loading this item's conversation spends money and requires explicit confirmation and approval permission. */
  threadRequiresConfirmation(id: string): boolean {
    return this.threads.requiresConfirmation(z.string().min(1).max(200).parse(id));
  }

  /** The conversation around a post, as far as it's been read. Never makes a request. */
  threadRead(id: string): ThreadView {
    return this.threads.read(z.string().min(1).max(200).parse(id));
  }

  /** Reads the conversation around a post from its provider, within the app's limits. Nothing is written to the library. */
  threadLoad(id: string, options: { confirm?: boolean } = {}): Promise<ThreadView> {
    return this.threads.load(z.string().min(1).max(200).parse(id), options);
  }

  /** Has a conversation read again every 15 minutes for two hours. The server's schedule does the reading. */
  threadWatch(id: string): Promise<ThreadView> {
    return this.threads.watch(z.string().min(1).max(200).parse(id));
  }

  threadUnwatch(id: string): ThreadView {
    return this.threads.unwatch(z.string().min(1).max(200).parse(id));
  }

  /** Reads each watched conversation that's due, one at a time. Only the server's schedule calls this. */
  async threadWatchTick(): Promise<number> {
    const due = this.threads.due();
    for (const itemId of due) await this.threads.check(itemId);
    return due.length;
  }

  /** One of a conversation post's pictures, by its ref and slot. A client can't choose the address. */
  async threadPostImage(ref: string, slot: PostImageSlot) {
    const post = this.threads.picture(z.string().regex(/^[A-Za-z0-9_-]{16}$/).parse(ref));
    const address = post ? postImage(post, slot) : undefined;
    return address ? this.images.get(address) : undefined;
  }

  async sourceAvatar(id: string) {
    const address = this.store.sourceAvatar(id);
    return address ? this.faces.get(id, address) : undefined;
  }

  credentialStatus(): { items: CredentialStatus[]; keys: KeysStatus } { return { ...this.credentials.statuses(), keys: this.credentials.keysStatus() }; }
  /** Tells `listener` each time saved keys that were locked open, as when a person answers the system store's prompt late. */
  onKeysOpened(listener: () => void): () => void {
    this.keysOpened.add(listener);
    return () => { this.keysOpened.delete(listener); };
  }
  /** Something is showing that keys are locked, so look again, never sooner than the last refusal allows. */
  credentialsLookAgain(): void { this.credentials.lookAgain(); }
  /** Gives the system store this long to hand over the key. Anything that needs the key works once it does. */
  credentialsReady(waitMs: number): Promise<void> { return this.credentials.ready(waitMs); }
  get credentialsWaiting(): boolean { return this.credentials.waiting; }
  /** Call before anything that saves a key, because it can make this library's key, and that can't happen mid-request without blocking. */
  prepareCredentials(waitMs?: number, options?: { thisComputer?: boolean }): Promise<void> { return this.credentials.prepare(waitMs, options); }
  credentialMode() { return this.credentials.mode(); }
  /** Text from an error nobody planned for, with every saved key taken out, for the log. */
  withoutSecrets(text: string): string { return this.credentials.redact(text); }
  /** Wires OS credential-store load/unlock failures into the server failure log without leaking secrets. */
  setCredentialStoreFailureReporter(reporter: (error: unknown) => void): void { this.credentials.setStoreFailureReporter(reporter); }
  /** Moves plain key files into encrypted ones. Only a person on this computer starts this. */
  credentialMigrate(waitMs?: number) { return this.credentials.migrate(waitMs); }
  /** Finishes a move a person began, if something stopped it. */
  credentialResumeMigration(waitMs?: number) { return this.credentials.resumeMigration(waitMs); }
  /** What's on disk: encrypted, plain, or both. It opens nothing. */
  credentialStorage() { return this.credentials.storage(); }
  /** A token that has gone can't be checked against anything, so its record of which server it belongs to goes too. */
  afterForgetting(result: CredentialForget): void {
    if (result.forgotten.includes('mastodon.accessToken') || result.plainRemoved.includes('mastodon.accessToken')) this.channels.forgetMastodon();
  }
  /** A person's explicit choice, offered only on this computer. */
  async credentialUsePrivateFiles(): Promise<{ items: CredentialStatus[] }> {
    await this.credentials.choosePrivateFiles();
    return this.credentials.statuses();
  }

  /** The same choice from the app's window, once saving here has failed because there's no store. */
  async credentialUsePrivateFilesAfterFailure(): Promise<{ items: CredentialStatus[]; keys: KeysStatus }> {
    await this.credentials.usePrivateFilesAfterFailure();
    return this.credentialStatus();
  }

  /** Key-based providers with whether a key is saved, never the key. A saved key hasn't been tried. One that can't be read says so, so it can still be removed. */
  providerStatus() {
    return { items: KEY_PROVIDERS.map(provider => {
      try {
        const { configured, updatedAt } = this.credentials.status(provider.credentialId);
        return { ...provider, configured, ...(updatedAt ? { updatedAt } : {}) };
      } catch { return { ...provider, configured: false, unreadable: true }; }
    }) };
  }

  /** The saved Anthropic API key, passed only to the user's local Claude Code CLI process. */
  claudeApiKey(): string | undefined {
    return this.credentials.get('anthropic.apiKey');
  }

  /** Whether that key is saved but can't be read until the system store opens, which isn't the same as having none. */
  claudeApiKeyLocked(): boolean {
    return this.credentials.locked() && this.keySaved('anthropic.apiKey');
  }

  /** Monotonic counter bumped when the local-model server URL, credential, or connection changes. */
  localModelGeneration(): number {
    return this.localModelGen;
  }

  /** Configured OpenAI-compatible local or Tailscale model server, or null if not set up. */
  localModelSettings(): LocalModelSettings | null {
    const raw = this.store.settingGet(LOCAL_MODEL_SETTING);
    if (!raw || typeof raw !== 'object') return null;
    const record = raw as { baseUrl?: unknown; defaultModel?: unknown; searchProvider?: unknown; endpointId?: unknown; keyBoundEndpointId?: unknown };
    const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl.trim() : '';
    if (!baseUrl) return null;
    const defaultModel = typeof record.defaultModel === 'string' && record.defaultModel.trim()
      ? record.defaultModel.trim()
      : null;
    const searchProvider = typeof record.searchProvider === 'string'
      && isDelegatedSearchProvider(record.searchProvider)
      ? record.searchProvider
      : null;
    const endpointId = typeof record.endpointId === 'string' && record.endpointId.trim()
      ? record.endpointId.trim()
      : createHash('sha256').update(baseUrl).digest('hex').slice(0, 16);
    const keyBoundEndpointId = record.keyBoundEndpointId === null
      ? null
      : typeof record.keyBoundEndpointId === 'string' && record.keyBoundEndpointId.trim()
        ? record.keyBoundEndpointId.trim()
        : undefined;
    return { baseUrl, defaultModel, searchProvider, endpointId, ...(keyBoundEndpointId !== undefined ? { keyBoundEndpointId } : {}) };
  }

  /** Explicitly saved default search provider for local models (even if currently unavailable), or null if set to Ask in chat. */
  localModelPinnedSearchProvider(): DelegatedSearchProvider | null {
    return this.localModelSettings()?.searchProvider ?? null;
  }

  /** Effective default search provider for local models: null if none chosen, if that provider's API key was removed, or if that CLI is no longer ready. */
  localModelEffectiveSearchProvider(availableCliSearch: readonly CliSearchProvider[] = []): DelegatedSearchProvider | null {
    const chosen = this.localModelSettings()?.searchProvider ?? null;
    if (!chosen) return null;
    if (isCliSearchProvider(chosen)) {
      return availableCliSearch.includes(chosen) ? chosen : null;
    }
    return this.configuredSearchProviders().includes(chosen) ? chosen : null;
  }

  /** Reads the optional encrypted API key for the local or Tailscale model server without throwing if locked, unreadable, or unbound to the current endpoint. */
  localModelApiKeyStatus(): { value: string | undefined; configured: boolean; locked: boolean; unreadable: boolean; unbound?: boolean } {
    const settings = this.localModelSettings();
    const isUnbound = (configured: boolean): boolean =>
      configured && (!settings || (settings.keyBoundEndpointId !== undefined && settings.keyBoundEndpointId !== settings.endpointId));
    if (this.credentials.locked()) {
      try {
        const status = this.credentials.status('localModel.apiKey');
        const unbound = isUnbound(status.configured);
        return { value: undefined, configured: status.configured, locked: status.configured && !unbound, unreadable: false, ...(unbound ? { unbound: true } : {}) };
      } catch {
        return { value: undefined, configured: false, locked: false, unreadable: true };
      }
    }
    try {
      const status = this.credentials.status('localModel.apiKey');
      if (!status.configured) return { value: undefined, configured: false, locked: false, unreadable: false };
      if (isUnbound(true)) {
        return { value: undefined, configured: true, locked: false, unreadable: false, unbound: true };
      }
      const value = this.credentials.get('localModel.apiKey');
      return { value, configured: true, locked: false, unreadable: false };
    } catch {
      return { value: undefined, configured: false, locked: false, unreadable: true };
    }
  }

  /** Updates the local or Tailscale OpenAI-compatible model endpoint and optional encrypted API key on this computer. */
  async localModelConfigUpdate(
    input: unknown,
    options?: { cliSearchProviders?: readonly CliSearchProvider[] },
  ): Promise<void> {
    const parsed = z.object({
      baseUrl: z.string().max(512).nullable(),
      defaultModel: z.string().max(120).nullable().optional(),
      searchProvider: z.enum(DELEGATED_SEARCH_PROVIDERS).nullable().optional(),
      apiKey: z.string().max(8192).nullable().optional(),
    }).strict().parse(input);
    const availableCliSearch = options?.cliSearchProviders ?? [];
    const searchReady = (id: DelegatedSearchProvider): boolean =>
      isCliSearchProvider(id) ? availableCliSearch.includes(id) : this.configuredSearchProviders().includes(id);

    // Validate every supplied field before mutating any state so a failed update never leaves partial changes.
    let validatedDefault: string | null | undefined = undefined;
    if (parsed.defaultModel !== undefined) {
      if (parsed.defaultModel === null) {
        validatedDefault = null;
      } else {
        const trimmedModel = parsed.defaultModel.trim();
        if (!trimmedModel || !isValidModelId(trimmedModel)) {
          throw new LocalModelConfigError('Model ID contains unsupported characters.', 'defaultModel');
        }
        validatedDefault = trimmedModel;
      }
    }

    let validatedSearchProvider: DelegatedSearchProvider | null | undefined = undefined;
    if (parsed.searchProvider !== undefined) {
      if (parsed.searchProvider === null) {
        validatedSearchProvider = null;
      } else if (!searchReady(parsed.searchProvider)) {
        if (isCliSearchProvider(parsed.searchProvider)) {
          throw new LocalModelConfigError(
            `Sign in to ${CLI_SEARCH_INFO[parsed.searchProvider].name} in Settings -> Agent -> Agent CLIs before selecting it for web search.`,
            'searchProvider',
          );
        }
        throw new LocalModelConfigError(
          `Save a ${keyProvider(parsed.searchProvider).name} API key in Settings -> API Providers before selecting it for web search.`,
          'searchProvider',
        );
      } else {
        validatedSearchProvider = parsed.searchProvider;
      }
    }

    let validatedSecret: string | null | undefined = undefined;
    if (parsed.apiKey === null) {
      validatedSecret = null;
    } else if (typeof parsed.apiKey === 'string') {
      const secret = parsed.apiKey.trim();
      if (secret.length < 8 || !/^[\x21-\x7e]+$/.test(secret)) {
        throw new LocalModelConfigError('API key must be 8 to 8192 printable characters without spaces.', 'apiKey');
      }
      validatedSecret = secret;
    }

    const trimmedUrl = parsed.baseUrl === null ? '' : parsed.baseUrl.trim();
    if (!trimmedUrl && typeof validatedSecret === 'string') {
      throw new LocalModelConfigError('Enter a server URL before saving an API key.', 'baseUrl');
    }
    const normalized = trimmedUrl ? parseLocalModelUrl(trimmedUrl).href : '';
    if (typeof validatedSecret === 'string') {
      await this.prepareCredentials(undefined, { thisComputer: true });
    }
    const existing = this.localModelSettings();
    const existingKey = this.localModelApiKeyStatus();

    if (!trimmedUrl) {
      const hadConfigOrKey = Boolean(existing || existingKey.configured || existingKey.unreadable);
      // Always clear any stored bearer key when disconnecting so it cannot be re-sent to a different server later.
      if (existingKey.configured || existingKey.unreadable || validatedSecret === null) {
        this.credentials.remove('localModel.apiKey');
      }
      this.store.settingRemove(LOCAL_MODEL_SETTING);
      if (hadConfigOrKey) this.localModelGen += 1;
    } else {
      const urlChanged = Boolean(existing && existing.baseUrl !== normalized);
      const unboundKey = Boolean((!existing || existingKey.unbound) && (existingKey.configured || existingKey.unreadable));
      // Never silently reuse an existing bearer token against a different or newly configured server URL.
      if ((urlChanged || unboundKey) && (existingKey.configured || existingKey.unreadable) && validatedSecret === undefined) {
        throw new LocalModelConfigError(
          unboundKey
            ? 'A saved API key from an earlier server is still on this computer. Enter this server’s API key or remove the saved key first.'
            : 'When changing the server URL, enter the new server API key or remove the saved key first.',
          'apiKey',
        );
      }

      const nextDefault = validatedDefault !== undefined
        ? validatedDefault
        : (urlChanged ? null : (existing?.defaultModel ?? null));
      // Preserve an existing searchProvider preference when not explicitly changed so transient CLI unavailability never erases it.
      const nextSearchProvider = validatedSearchProvider !== undefined
        ? validatedSearchProvider
        : (existing?.searchProvider ?? null);
      const endpointId = !urlChanged && existing?.endpointId ? existing.endpointId : randomUUID();
      const keptBoundKey = validatedSecret === undefined && !urlChanged && !unboundKey && existingKey.configured;
      const nextSettingsBase: LocalModelSettings = {
        baseUrl: normalized,
        defaultModel: nextDefault,
        searchProvider: nextSearchProvider,
        endpointId,
        keyBoundEndpointId: keptBoundKey ? endpointId : null,
      };
      const prevSecret = existing && existingKey.configured && !existingKey.unbound ? (() => {
        try { return this.credentials.get('localModel.apiKey'); } catch { return null; }
      })() : null;
      const keyChanged = validatedSecret === null
        ? (existingKey.configured || existingKey.unreadable)
        : typeof validatedSecret === 'string'
          ? (existingKey.unreadable || unboundKey || prevSecret !== validatedSecret)
          : false;
      const endpointOrAuthChanged = !existing || urlChanged || keyChanged;

      // Never attach a replacement key to the old endpoint if the DB write fails, and never leave an old or orphaned key
      // usable on a new endpoint if credential persistence or rollback fails:
      // 1) Quarantine/remove any prior or orphaned key first when changing URLs or clearing unbound keys.
      // 2) Persist endpoint settings with keyBoundEndpointId: null.
      // 3) Persist the replacement key.
      // 4) Bind keyBoundEndpointId: endpointId only after both endpoint and key are durable.
      if (validatedSecret === null && (existingKey.configured || existingKey.unreadable)) {
        this.credentials.remove('localModel.apiKey');
        this.localModelGen += 1;
        try {
          this.store.settingSet(LOCAL_MODEL_SETTING, nextSettingsBase);
        } catch (error) {
          if (existing && prevSecret) {
            try { this.credentials.set('localModel.apiKey', prevSecret); } catch { /* Fail closed without key. */ }
          }
          throw error;
        }
      } else if (typeof validatedSecret === 'string') {
        if ((urlChanged || unboundKey) && (existingKey.configured || existingKey.unreadable)) {
          this.credentials.remove('localModel.apiKey');
          this.localModelGen += 1;
        }
        try {
          this.store.settingSet(LOCAL_MODEL_SETTING, nextSettingsBase);
        } catch (error) {
          if (urlChanged && existing && prevSecret) {
            try { this.credentials.set('localModel.apiKey', prevSecret); } catch { /* Fail closed without key. */ }
          }
          throw error;
        }
        try {
          if (keyChanged || urlChanged || unboundKey) this.credentials.set('localModel.apiKey', validatedSecret);
        } catch (error) {
          // Roll back endpoint settings explicitly UNBOUND (keyBoundEndpointId: null) so a partially written replacement
          // credential on disk can NEVER be treated as bound to `existing` unless `prevSecret` is durably restored and verified.
          let rolledBack = false;
          try {
            if (existing) this.store.settingSet(LOCAL_MODEL_SETTING, { ...existing, keyBoundEndpointId: null });
            else this.store.settingRemove(LOCAL_MODEL_SETTING);
            rolledBack = true;
          } catch { /* Fail closed: keyBoundEndpointId stays null. */ }
          if (rolledBack && existing && prevSecret) {
            let restored = false;
            try {
              this.credentials.set('localModel.apiKey', prevSecret);
              restored = this.credentials.get('localModel.apiKey') === prevSecret;
            } catch { /* Leave unbound and remove best-effort below. */ }
            if (restored) {
              try { this.store.settingSet(LOCAL_MODEL_SETTING, { ...existing, keyBoundEndpointId: existing.endpointId }); } catch { /* Fail closed unbound. */ }
            } else {
              try { this.credentials.remove('localModel.apiKey'); } catch { /* Fail closed unbound. */ }
            }
          } else {
            try { this.credentials.remove('localModel.apiKey'); } catch { /* Fail closed unbound. */ }
          }
          this.localModelGen += 1;
          throw error;
        }
        this.store.settingSet(LOCAL_MODEL_SETTING, { ...nextSettingsBase, keyBoundEndpointId: endpointId });
        if (endpointOrAuthChanged) this.localModelGen += 1;
      } else {
        this.store.settingSet(LOCAL_MODEL_SETTING, nextSettingsBase);
        if (endpointOrAuthChanged) this.localModelGen += 1;
      }
    }
  }

  /** Endpoint binding helpers so chats and automations stay isolated to the local model server they were created on. */
  localModelChatEndpointGet(chatId: string): string | null {
    const map = this.store.settingGet(LOCAL_MODEL_CHAT_ENDPOINTS);
    if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
    const value = (map as Record<string, unknown>)[chatId];
    return typeof value === 'string' && value ? value : null;
  }

  localModelChatEndpointSet(chatId: string, endpointId: string): void {
    const raw = this.store.settingGet(LOCAL_MODEL_CHAT_ENDPOINTS);
    const liveChats = new Set(this.store.chatIds());
    liveChats.add(chatId);
    const entries = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? Object.entries(raw as Record<string, unknown>).filter(([k, v]) => k !== chatId && liveChats.has(k) && typeof v === 'string' && v.length > 0)
      : [];
    entries.push([chatId, endpointId]);
    this.store.settingSet(LOCAL_MODEL_CHAT_ENDPOINTS, Object.fromEntries(entries));
  }

  localModelChatEndpointDelete(chatId: string): void {
    const raw = this.store.settingGet(LOCAL_MODEL_CHAT_ENDPOINTS);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const next = { ...(raw as Record<string, unknown>) };
    if (!(chatId in next)) return;
    delete next[chatId];
    this.store.settingSet(LOCAL_MODEL_CHAT_ENDPOINTS, next);
  }

  localModelAutomationEndpointGet(id: string): string | null {
    const map = this.store.settingGet(LOCAL_MODEL_AUTOMATION_ENDPOINTS);
    if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
    const value = (map as Record<string, unknown>)[id];
    return typeof value === 'string' && value ? value : null;
  }

  localModelAutomationEndpointSet(id: string, endpointId: string): void {
    const raw = this.store.settingGet(LOCAL_MODEL_AUTOMATION_ENDPOINTS);
    const next: Record<string, string> = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([, v]) => typeof v === 'string' && v.length > 0)) as Record<string, string>
      : {};
    next[id] = endpointId;
    this.store.settingSet(LOCAL_MODEL_AUTOMATION_ENDPOINTS, next);
  }

  localModelAutomationEndpointDelete(id: string): void {
    const raw = this.store.settingGet(LOCAL_MODEL_AUTOMATION_ENDPOINTS);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const next = { ...(raw as Record<string, unknown>) };
    if (!(id in next)) return;
    delete next[id];
    this.store.settingSet(LOCAL_MODEL_AUTOMATION_ENDPOINTS, next);
  }

  /** The saved ElevenLabs API key, used only when the user explicitly requests ElevenLabs podcast transcription. */
  private elevenLabsApiKey(): string | undefined {
    return this.credentials.get('elevenlabs.apiKey');
  }

  /** Asks the company whether the saved key works, with a read that costs nothing. Only a person on this computer asks. */
  async providerKeyTest(id: string): Promise<KeyCheckResult> {
    const provider = KEY_PROVIDERS.find(entry => entry.id === id);
    if (!provider) throw new Error('Unknown provider.');
    if (this.keyChecks.has(provider.id)) throw new KeyCheckError(`${provider.name}'s key is already being checked.`, 'busy');
    // A locked store throws here, so a key that can't be read now is never reported as missing.
    const apiKey = this.credentials.get(provider.credentialId);
    if (!apiKey) throw new KeyCheckError(`No ${provider.name} key is saved.`, 'not_set_up');
    this.keyChecks.add(provider.id);
    try {
      return await checkKey(provider, apiKey, this.keyedFetcher, () => new Date(this.now()), provider.id === 'brave' ? () => this.bravePacer.turn() : undefined);
    } finally { this.keyChecks.delete(provider.id); }
  }

  xFeed(query: { mode?: 'ranked' | 'latest'; limit?: number; offset?: number; query?: string; unread?: boolean; favorite?: boolean } = {}) {
    const parsed = z.object({ mode: z.enum(['ranked','latest']).default('ranked'), limit: z.number().int().min(1).max(100).default(20), offset: z.number().int().min(0).max(1000000).default(0), query: z.string().max(200).optional(), unread: z.boolean().optional(), favorite: z.boolean().optional() }).strict().parse(query);
    const account = this.accountStatus().items.find(item=>item.provider==='x')!;
    const accountId = account.account?.id ?? '';
    const state = this.store.xFeedState(accountId);
    const people = this.store.xSources(accountId).map(({id,name,enabled,weight,config,avatarUrl})=>({id,name,enabled,weight,username:String(config.username),...(avatarUrl?{avatarUrl}:{})}));
    const favorites = parsed.favorite === undefined ? null : new Set(this.store.favoriteIds('x'));
    const candidates = this.store.xCandidates(accountId).filter(({item})=>(!parsed.unread || !item.read) && (!favorites || favorites.has(item.sourceId) === parsed.favorite) && (!parsed.query || `${item.title} ${item.summary ?? ''} ${item.author ?? ''} ${item.post ? postWords(item.post) : ''}`.toLowerCase().includes(parsed.query.toLowerCase())));
    const ranked = rankXItems(candidates,state.settings,this.store.xSavedSources(),this.now(),parsed.mode==='latest');
    const items = ranked.slice(parsed.offset,parsed.offset+parsed.limit);
    return { items, total: ranked.length, limit: parsed.limit, offset: parsed.offset, nextOffset: parsed.offset+items.length<ranked.length ? parsed.offset+items.length : null,
      account, people, settings: state.settings, settingsRevision: xFeedSettingsRevision(accountId, state.settings), budget: this.store.xBudget(accountId,this.now()), spent: this.xSpent(accountId), lastCheckedAt:state.lastCheckedAt, lastAttemptAt:state.lastAttemptAt, lastError:state.lastError, mode:parsed.mode };
  }

  xFeedConfigure(input: XFeedSettings & { activateFollows?: boolean; expectedRevision?: string }, guard: { onThisComputer?: boolean } = {}) {
    const { activateFollows, expectedRevision, ...settings } = xFeedSettings.extend({
      activateFollows: z.boolean().default(false),
      expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    }).parse(input);
    const identity = this.accounts.accountIdentity('x');
    if (!identity) throw new AccountError('Connect your X account before starting collection.');
    this.accounts.assertIdentity('x', identity);
    const onThisComputer = guard.onThisComputer ?? true;
    this.store.atomically(() => {
      const current = this.store.xFeedState(identity.id).settings;
      if (expectedRevision !== undefined && xFeedSettingsRevision(identity.id, current) !== expectedRevision) {
        throw new StaleStateError('X settings changed in another window or device. Reload and try again.');
      }
      if (!onThisComputer && settings.dailyBudgetCents > Math.max(100, current.dailyBudgetCents)) {
        throw new ThisComputerOnlyError('A daily allowance above this can only be set on this computer.');
      }
      if (!onThisComputer && settings.enabled && this.xCollectingStartsFollowCheck()) {
        throw new ThisComputerOnlyError('This brings back X\'s weekly follow check, which is outside the daily allowance, so it can only be done on this computer.');
      }
      // Reconciliation can make a prior favorite absent; retain that preference for a future refollow.
      const ids = new Set([...this.store.xSources(identity.id).map(source => source.id), ...current.favorites]);
      if (settings.favorites.some(id => !ids.has(id))) throw new AccountError('Choose favorites from the connected account’s follows.');
      settings.favorites = [...new Set(settings.favorites)];
      settings.interests = [...new Map(settings.interests.map(term => [term.toLowerCase(), term])).values()];
      settings.mutedWords = [...new Map(settings.mutedWords.map(term => [term.toLowerCase(), term])).values()];
      this.store.xConfigure(identity.id, settings, activateFollows);
    });
    return this.xFeed();
  }

  /** Atomically updates only the supplied X settings fields so ranking edits never overwrite concurrent budget or collection changes. */
  xFeedPatch(input: XFeedSettingsPatch, guard: { onThisComputer?: boolean } = {}) {
    const parsed = xFeedSettingsPatch.parse(input);
    const identity = this.accounts.accountIdentity('x');
    if (!identity) throw new AccountError('Connect your X account before starting collection.');
    this.accounts.assertIdentity('x', identity);
    const onThisComputer = guard.onThisComputer ?? true;
    this.store.atomically(() => {
      const current = this.store.xFeedState(identity.id).settings;
      if (parsed.expectedRevision !== undefined && xFeedSettingsRevision(identity.id, current) !== parsed.expectedRevision) {
        throw new StaleStateError('X settings changed in another window or device. Reload and try again.');
      }
      if (!onThisComputer && parsed.dailyBudgetCents !== undefined && parsed.dailyBudgetCents > Math.max(100, current.dailyBudgetCents)) {
        throw new ThisComputerOnlyError('A daily allowance above this can only be set on this computer.');
      }
      if (!onThisComputer && parsed.enabled === true && this.xCollectingStartsFollowCheck()) {
        throw new ThisComputerOnlyError('This brings back X\'s weekly follow check, which is outside the daily allowance, so it can only be done on this computer.');
      }
      const ids = new Set([...this.store.xSources(identity.id).map(source => source.id), ...current.favorites]);
      let favorites = current.favorites;
      if (parsed.favorites !== undefined) {
        if (parsed.favorites.some(id => !ids.has(id))) throw new AccountError('Choose favorites from the connected account’s follows.');
        favorites = [...new Set(parsed.favorites)];
      } else if (parsed.favorite !== undefined) {
        if (parsed.favorite.value && !ids.has(parsed.favorite.id)) throw new AccountError('Choose favorites from the connected account’s follows.');
        favorites = parsed.favorite.value
          ? [...new Set([...current.favorites, parsed.favorite.id])]
          : current.favorites.filter(id => id !== parsed.favorite!.id);
        if (favorites.length > 500) throw new AccountError('X keeps up to 500 favorite people.');
      }
      const merged: XFeedSettings = {
        enabled: parsed.enabled ?? current.enabled,
        dailyBudgetCents: parsed.dailyBudgetCents ?? current.dailyBudgetCents,
        favorites,
        interests: parsed.interests !== undefined
          ? [...new Map(parsed.interests.map(term => [term.toLowerCase(), term])).values()]
          : current.interests,
        mutedWords: parsed.mutedWords !== undefined
          ? [...new Map(parsed.mutedWords.map(term => [term.toLowerCase(), term])).values()]
          : current.mutedWords,
      };
      this.store.xConfigure(identity.id, merged, Boolean(parsed.activateFollows));
    });
    return this.xFeed();
  }

  xFeedRefresh(options: { force?: boolean; limit?: number; expectedRevision?: string } = {}, by: RefreshStartedBy = 'app') {
    return this.collectX(options, collectionRun(by, 'x', this.now()), []);
  }

  private async collectX(options: { force?: boolean; limit?: number; expectedRevision?: string }, run: CollectionRun, chosen: Source[]) {
    const { force, limit, expectedRevision } = z.object({
      force: z.boolean().default(false),
      limit: z.number().int().min(5).max(50).default(50),
      expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    }).strict().parse(options);
    const identity = this.accounts.accountIdentity('x');
    const people = identity ? this.store.xSources(identity.id).filter(source => source.enabled) : [];
    const unavailable = this.credentials.locked() ? 'credentials_locked' : 'not_connected';
    const covered = new Set(people.map(source => source.id));
    const shared = { id: '', connectorId: 'x' };
    const targets = [shared, ...people];
    this.store.atomically(() => {
      const outside = chosen.filter(source => !covered.has(source.id));
      this.store.collection.plan(run, [...targets, ...outside]);
      for (const source of outside) this.store.collection.finish(run.id, source.id, !identity ? unavailable : source.enabled ? 'outside_shared_feed' : 'paused', this.now());
    });
    const finish = (reason: CollectionReason) => {
      for (const target of targets) this.store.collection.finish(run.id, target.id, reason, this.now());
    };
    if (!identity) {
      this.store.atomically(() => finish(unavailable));
      return {status:'skipped' as const,reason:'not_connected',fetched:0,inserted:0};
    }
    const token = randomUUID();
    const reserved = this.store.reserveXPosts(identity.id, token, this.now(), force, limit, expectedRevision);
    if (reserved.reason === 'stale') {
      this.store.atomically(() => finish('failed'));
      throw new StaleStateError('X account or settings changed since this refresh was approved. Ask again before collecting.');
    }
    if (reserved.reason) {
      const reason = reserved.reason;
      this.store.atomically(() => finish(reason));
      return {status:'skipped' as const,reason:reserved.reason,fetched:0,inserted:0,budget:this.store.xBudget(identity.id,this.now())};
    }
    this.store.atomically(() => {
      for (const target of targets) this.store.collection.started(run.id, target.id);
    });
    const skipOffline = () => {
      this.store.atomically(() => {
        this.store.releaseXSpend(identity.id, reserved.days, reserved.limit * X_POST_MOST_MICROS);
        this.store.xFeedPutBack(identity.id, token, reserved.previousAttemptAt);
        finish('offline');
      });
      this.cutOff.add(run);
      return { status: 'skipped' as const, reason: 'offline' as const, fetched: 0, inserted: 0, budget: this.store.xBudget(identity.id, this.now()) };
    };
    let access: string | undefined;
    try {
      access = await this.accounts.accessToken('x');
      if (!access) throw new AccountError('X no longer has a saved sign-in. Reconnect X in Settings.');
    } catch (error) {
      if (!force && neverConnected(error) && await this.looksOffline()) return skipOffline();
      // Nothing went to X, so it charged nothing, and the allowance goes back.
      const message = `X collection didn't start: ${this.accountProblem(error) ?? 'signing in to X failed.'} Nothing was sent to X, so nothing was charged.`;
      this.store.atomically(() => {
        this.store.releaseXSpend(identity.id,reserved.days,reserved.limit*X_POST_MOST_MICROS);
        this.store.xFeedError(identity.id,token,message);
        finish(error instanceof CredentialsUnavailable ? 'credentials_locked' : error instanceof AccountError ? 'credentials_required' : 'failed');
      });
      return {status:'error' as const,error:message,fetched:0,inserted:0,budget:this.store.xBudget(identity.id,this.now())};
    }
    try {
      this.accounts.assertIdentity('x',identity);
      const batch = await fetchXHome(identity.id,access,reserved.limit,reserved.cursor,this.providerApi);
      const keep = this.sectionKeep('x').effectiveKeep;
      // A post X would charge for again has to be stored or skipped here, so the cursor still moves past it.
      const filtered = new Map<string, { excluded: number; outsideRetention: number }>();
      const posts = batch.items.flatMap(post => {
        const item = usableItem(post.item);
        if (item && withinKeep(keep, item.publishedAt, this.now())) return [{ authorId: post.authorId, item }];
        const counts = filtered.get(post.authorId) ?? { excluded: 0, outsideRetention: 0 };
        if (item) counts.outsideRetention++; else counts.excluded++;
        filtered.set(post.authorId, counts);
        return [];
      });
      this.accounts.assertIdentity('x',identity);
      const inserted = this.store.commitXPosts(identity.id,token,this.now(),reserved.days,reserved.limit,batch.returned,batch.billedMedia,batch.newestId,posts, { run, people, filtered });
      await this.xQuotesFill(identity, access, new Set(batch.items.flatMap(post => post.item.post?.quotesUrl ? [post.item.externalId] : [])));
      return {status:'ok' as const,fetched:batch.returned,inserted,hasMore:batch.hasMore,budget:this.store.xBudget(identity.id,this.now())};
    } catch (error) {
      if (neverConnected(error)) {
        if (!force && await this.looksOffline()) return skipOffline();
        const message = 'X couldn\'t be reached. Nothing was sent to it, so nothing was charged, and the allowance is back.';
        this.store.atomically(() => {
          this.store.releaseXSpend(identity.id,reserved.days,reserved.limit*X_POST_MOST_MICROS);
          this.store.xFeedError(identity.id,token,message);
          finish('service_unavailable');
        });
        return {status:'error' as const,error:message,fetched:0,inserted:0,budget:this.store.xBudget(identity.id,this.now())};
      }
      const code = error instanceof Error ? /HTTP (\d{3})/.exec(error.message)?.[1] : undefined;
      const why = code === '402' ? ' X says the developer account has no credit left.' : code === '401' || code === '403' ? ' X refused the sign-in or the app\'s access.' : code === '429' ? ' X asked the app to slow down.' : '';
      // X answered with a refusal and returned nothing, so it charged nothing. Holding back a whole check's worst case, pictures
      // and all, would stop collection for the rest of a small day over a request X turned away.
      const refused = error instanceof ProviderRefusedError;
      const message = `X collection could not finish${code ? ` (provider HTTP ${code})` : ''}.${why} Check your account access and X credit balance. ${refused ? 'X refused the request, so nothing was charged, and the allowance is back.' : 'The reserved allowance is retained to prevent uncertain requests from exceeding the local limit.'}`;
      this.store.atomically(() => {
        if (refused) this.store.releaseXSpend(identity.id,reserved.days,reserved.limit*X_POST_MOST_MICROS);
        this.store.xFeedError(identity.id,token,message);
        finish(collectionFailure(error));
      });
      return {status:'error' as const,error:message,fetched:0,inserted:0,budget:this.store.xBudget(identity.id,this.now())};
    }
  }

  /**
   * Reads the posts that X posts quote, after a collection, from what the day's allowance has left, as the owner chose on
   * December 31, 2026. The posts just collected go first, then older ones in the library, newest first, but only from what
   * is left beyond one more collection's worth, so filling in the past never holds back what's new. Who wrote a quoted post
   * comes from who the account follows, and only the rest are looked up. Each read reserves the most it could cost and gives
   * back what X didn't charge. A failure here never fails the collection, and a post whose quote X won't give is marked, so
   * it's never asked for again.
   */
  private async xQuotesFill(identity: { id: string; binding: string }, access: string, fresh: ReadonlySet<string>): Promise<void> {
    if (this.xQuotesBusy) return;
    this.xQuotesBusy = true;
    try {
      const wanted = this.store.xQuotesWanted(identity.id, 500);
      if (!wanted.length) return;
      const { remainingMicros } = this.store.xBudget(identity.id, this.now());
      const freshIds = new Set(wanted.filter(row => fresh.has(row.externalId)).map(row => row.quotedId));
      const keep = POSTS_PER_CHECK * X_POST_MOST_MICROS;
      const ids: string[] = [];
      let left = remainingMicros;
      for (const row of [...wanted.filter(entry => freshIds.has(entry.quotedId)), ...wanted]) {
        if (ids.length >= QUOTES_PER_CHECK || ids.includes(row.quotedId)) continue;
        const floor = freshIds.has(row.quotedId) ? 0 : keep;
        if (left - QUOTE_MOST_MICROS < floor) continue;
        ids.push(row.quotedId);
        left -= QUOTE_MOST_MICROS;
      }
      if (!ids.length) return;
      this.accounts.assertIdentity('x', identity);
      const most = ids.length * QUOTE_MOST_MICROS;
      const reserved = this.store.reserveXSpend(identity.id, most, this.now());
      if (!reserved) return;
      let charged = 0;
      let lookup: Awaited<ReturnType<typeof fetchXQuotedPosts>>;
      try {
        lookup = await fetchXQuotedPosts(ids, access, this.providerApi);
      } catch (error) {
        // X got nothing to charge for when it refused or was never reached. Anything else may have been charged in full.
        if (neverConnected(error) || error instanceof ProviderRefusedError) this.store.releaseXSpend(identity.id, reserved.days, most);
        else this.store.releaseXSpend(identity.id, reserved.days, most - ids.length * X_POST_MOST_MICROS);
        return;
      }
      charged += lookup.billedPosts * POST_COST_MICROS + lookup.billedMedia * MEDIA_COST_MICROS;
      const people = this.store.xPeopleByRemoteId(identity.id);
      const strangers = [...new Set([...lookup.posts.values()].map(post => post.authorId))].filter(id => !people.has(id));
      const goneAuthors = new Set<string>();
      if (strangers.length) {
        try {
          const found = await fetchXUsers(strangers, access, this.providerApi);
          charged += found.billedUsers * USER_COST_MICROS;
          for (const [id, person] of found.people) people.set(id, person);
          for (const id of found.missing) goneAuthors.add(id);
        } catch (error) {
          if (!neverConnected(error) && !(error instanceof ProviderRefusedError)) charged += strangers.length * USER_COST_MICROS;
        }
      }
      if (charged < most) this.store.releaseXSpend(identity.id, reserved.days, most - charged);
      else this.store.chargeXSpend(identity.id, reserved.days, charged - most);
      // X wouldn't say who wrote one, so it's named by the handle in a link to it, from any post that quotes it.
      const handles = new Map<string, string>();
      for (const row of wanted) {
        const handle = row.post.quotesUrl ? /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status/i.exec(row.post.quotesUrl)?.[1] : undefined;
        if (handle && handle.toLowerCase() !== 'i') handles.set(row.quotedId, handle);
      }
      const updates = wanted.flatMap((row): { itemId: string; post: PostDetails }[] => {
        const missing = lookup.missing.get(row.quotedId);
        if (missing) return [{ itemId: row.itemId, post: { ...row.post, quoteUnavailable: missing } }];
        const found = lookup.posts.get(row.quotedId);
        if (!found) return [];
        const handle = handles.get(row.quotedId);
        const author = people.get(found.authorId) ?? (handle ? { name: handle, handle } : undefined);
        if (!author) return goneAuthors.has(found.authorId) ? [{ itemId: row.itemId, post: { ...row.post, quoteUnavailable: 'withheld' } }] : [];
        return [{ itemId: row.itemId, post: { ...row.post, quote: { author, ...found.quote, url: `https://x.com/${author.handle}/status/${row.quotedId}` } } }];
      });
      this.accounts.assertIdentity('x', identity);
      if (updates.length) this.store.postQuotesFill(updates);
    } catch {
      // A post without its quote still reads, and the next collection tries again.
    } finally {
      this.xQuotesBusy = false;
    }
  }

  /**
   * What went wrong signing in or reading keys, in the app's own fixed words, which never hold a provider's text or a
   * secret. Anything else is undefined, and the caller says it in general terms.
   */
  private accountProblem(error: unknown): string | undefined {
    if (!(error instanceof AccountError || error instanceof CredentialsUnavailable || error instanceof CredentialDamaged)) return undefined;
    const text = this.credentials.redact(error.message).trim().slice(0, 300);
    return text ? (/[.!?]$/.test(text) ? text : `${text}.`) : undefined;
  }

  blueskyStatus() {
    const account=this.store.blueskyIdentity();
    return {provider:'bluesky' as const,mode:'public' as const,connected:Boolean(account),...(account?{account}:{}),
      ...this.store.blueskyCounts(account?.id??''),reconciliation:this.store.reconciliationStatus('bluesky',account?.id,24)};
  }

  /**
   * Bluesky starter packs whose name or description holds the words, from Bluesky's public server with no sign-in. The
   * words are the person's. What comes back is strangers' words. Each pack found is kept for an hour, so the agent can
   * read only a pack a search found.
   */
  async blueskyStarterPacks(query: string): Promise<{ packs: BlueskyStarterPack[] }> {
    const words = z.string().trim().min(2).max(100).parse(query);
    const packs = await blueskyStarterPackSearch(words, AbortSignal.timeout(15_000), this.providerApi);
    const now = Date.now();
    this.foundPacks.prune(now);
    for (const found of packs) this.foundPacks.set(found.uri, true, now);
    return { packs };
  }

  /** Whether a search found this pack in the last hour. */
  foundPack(uri: string): boolean { return this.foundPacks.get(uri) !== undefined; }

  /**
   * A starter pack and its people, with whether each is already followed here, so a person can add them one by one or
   * all at once. Adding goes through Connections' planning, the same as typing each handle.
   */
  async blueskyStarterPack(uri: string): Promise<{ pack: BlueskyStarterPack; people: (PublicBlueskyIdentity & { added: boolean })[] }> {
    const { pack, people } = await blueskyStarterPack(blueskyPackUri.parse(uri), AbortSignal.timeout(20_000), this.providerApi);
    const followed = new Set(this.store.allSources().filter(source => source.connectorId === 'bluesky').flatMap(source => {
      const actor = (source.config as { actor?: unknown }).actor;
      return typeof actor === 'string' ? [actor.toLowerCase()] : [];
    }));
    return { pack, people: people.map(person => ({ ...person, added: followed.has(person.id.toLowerCase()) || followed.has(person.username.toLowerCase()) })) };
  }

  async blueskyConnect(actor:string){
    const parsed=blueskyActor.safeParse(blueskyActorFromInput(actor));
    if(!parsed.success)throw new AccountError('Use a Bluesky handle, such as name.bsky.social.');
    try{
      const identity=await blueskyProfile(parsed.data,AbortSignal.timeout(15000),this.providerApi);
      this.store.blueskyConnect(identity,new Date(this.now()));
      return this.blueskyStatus();
    }catch{throw new AccountError('Could not resolve this public Bluesky profile. Check the handle and try again.');}
  }

  private async reconcileFollowList(spec: {
    provider: AccountSourceProvider;
    accountId: string;
    force: boolean;
    intervalHours: number;
    adoptExisting: boolean;
    limit: number;
    tooMany?: () => Error;
    timing: () => { checkedAt: string | null; nextCheckAt: string | null };
    assertCurrent?: (signal: AbortSignal, deadline: number) => void;
    beforeLoop?: (signal: AbortSignal, assertCurrent: () => void) => Promise<void>;
    fetchPage: (cursor: string | undefined, signal: AbortSignal) => Promise<{ items: AccountSourceProposal[]; nextCursor?: string | null | undefined; reportedTotal?: number | undefined }>;
    afterLoop?: (proposals: AccountSourceProposal[], reportedTotal: number | undefined) => void;
    beforeCommit?: () => void;
    afterCommit?: () => void;
    formatError: (cause: unknown) => string;
  }): Promise<AccountReconcileResult> {
    const token = randomUUID();
    const empty = { provider: spec.provider, added: 0, existing: 0, removed: 0, restored: 0, total: 0, checkedAt: null, nextCheckAt: null } as const;
    const prevReconcile = this.store.reconciliationStatus(spec.provider, spec.accountId, spec.intervalHours);
    let fetchedAnyPage = false;
    try {
      const acquired = this.store.acquireReconciliation(spec.provider, spec.accountId, token, new Date(this.now()), spec.force);
      if (acquired !== 'acquired') return { ...empty, ...spec.timing(), status: 'skipped', reason: acquired };
      const signal = AbortSignal.timeout(120_000), deadline = this.now() + 120_000;
      const assertCurrent = () => {
        signal.throwIfAborted();
        if (this.now() >= deadline) throw new Error('Account follow check timed out.');
        spec.assertCurrent?.(signal, deadline);
      };
      await spec.beforeLoop?.(signal, assertCurrent);
      const proposals: AccountSourceProposal[] = [];
      const seen = new Set<string>();
      const cursors = new Set<string>();
      let cursor: string | undefined, reportedTotal: number | undefined, complete = false;
      const overflow = spec.tooMany ?? (() => new Error('Account list exceeds its bounded size.'));
      for (let index = 0; index < 100; index++) {
        assertCurrent();
        const page = await spec.fetchPage(cursor, signal);
        fetchedAnyPage = true;
        assertCurrent();
        if (page.reportedTotal !== undefined) {
          if (reportedTotal !== undefined && reportedTotal !== page.reportedTotal) throw new Error('Provider count changed during pagination.');
          reportedTotal = page.reportedTotal;
          if (reportedTotal > spec.limit) throw overflow();
        }
        for (const input of page.items) {
          if (seen.has(input.remoteId)) throw new Error('Repeated follow identity.');
          seen.add(input.remoteId);
          proposals.push(input);
        }
        if (proposals.length > spec.limit) throw overflow();
        if (!page.nextCursor) { complete = true; break; }
        if (cursors.has(page.nextCursor)) throw new Error('Provider pagination did not advance.');
        cursors.add(page.nextCursor);
        cursor = page.nextCursor;
      }
      if (!complete || (reportedTotal !== undefined && reportedTotal !== proposals.length)) throw new Error('Provider did not return a complete account list.');
      spec.afterLoop?.(proposals, reportedTotal);
      assertCurrent();
      // No await between this last identity check and the atomic source commit.
      spec.beforeCommit?.();
      const { addedSourceIds, ...counts } = this.store.commitReconciliation(proposals, spec.provider, spec.accountId, token, new Date(this.now()), spec.intervalHours, spec.adoptExisting);
      spec.afterCommit?.();
      return { ...empty, ...counts, ...(addedSourceIds.length ? { addedSourceIds } : {}), total: proposals.length, ...spec.timing(), status: 'ok' };
    } catch (cause) {
      if (!spec.force && !fetchedAnyPage && neverConnected(cause) && await this.looksOffline()) {
        this.store.reconciliationPutBack(spec.provider, spec.accountId, token, prevReconcile.lastAttemptAt, prevReconcile.nextCheckAt);
        return { ...empty, ...spec.timing(), status: 'skipped', reason: 'offline' };
      }
      const error = spec.formatError(cause);
      this.store.reconciliationError(spec.provider, spec.accountId, token, new Date(this.now()), error);
      return { ...empty, ...spec.timing(), status: 'error', error };
    }
  }

  private async socialRefresh(connectorId: 'bluesky' | 'mastodon', reconcile: () => Promise<AccountReconcileResult>, by: RefreshStartedBy) {
    const account = await reconcile();
    const results = await this.collect(oldestFirst(this.collectable().filter(source => source.connectorId === connectorId)), false, collectionRun(by, connectorId, this.now()));
    const errors = results.filter(result => result.status === 'error');
    return { ok: account.status !== 'error' && !errors.length, account, sources: results.length, fetched: results.reduce((sum, result) => sum + result.fetched, 0), inserted: results.reduce((sum, result) => sum + result.inserted, 0), failedSources: errors.length, errors: errors.slice(0, 10).map(({ sourceId, error }) => ({ sourceId, error })) };
  }

  async blueskyReconcile(options:{force?:boolean}={}):Promise<AccountReconcileResult>{
    const {force}=z.object({force:z.boolean().default(false)}).strict().parse(options);
    const identity=this.store.blueskyIdentity();
    if(!identity)return {provider:'bluesky',added:0,existing:0,removed:0,restored:0,total:0,checkedAt:null,nextCheckAt:null,status:'skipped',reason:'not_connected'};
    let profile: PublicBlueskyIdentity | undefined;
    let connector: Connector | undefined;
    return this.reconcileFollowList({
      provider:'bluesky',accountId:identity.id,force,intervalHours:24,adoptExisting:false,limit:5000,
      timing:()=>{const status=this.blueskyStatus().reconciliation;return {checkedAt:status.lastCheckedAt,nextCheckAt:status.nextCheckAt};},
      assertCurrent:()=>{if(this.store.blueskyIdentity()?.id!==identity.id)throw new Error('Bluesky connection changed or timed out.');},
      beforeLoop:async (signal,assertCurrent)=>{
        connector=this.connectors.get('bluesky');if(!connector)throw new Error('Bluesky connector is unavailable.');
        profile=await blueskyProfile(identity.id,signal,this.providerApi);assertCurrent();
      },
      fetchPage:async (cursor,signal)=>{
        const page=await blueskyFollows(identity.id,cursor,signal,this.providerApi);
        return {
          items:page.people.map(person=>({remoteId:person.id,connectorId:'bluesky' as const,name:person.name,config:connector!.configSchema.parse({actor:person.id}),weight:1,...(person.avatarUrl?{avatarUrl:person.avatarUrl}:{})})),
          nextCursor:page.nextCursor,
        };
      },
      afterCommit:()=>{if(profile)this.store.blueskyUpdateProfile(profile);},
      formatError:()=>'Could not check public Bluesky follows. Existing sources were preserved. Try again later.',
    });
  }

  async blueskyRefresh(by: RefreshStartedBy = 'app'){
    return this.socialRefresh('bluesky', () => this.blueskyReconcile(), by);
  }

  mastodonStatus() {
    const account=this.channels.mastodonAccount(),owner=account?mastodonOwner(account):undefined;
    return {provider:'mastodon' as const,connected:this.mastodonConnected(),...(account?{account:{id:owner!,username:account.username,name:account.username}}:{}),
      ...this.store.followCounts('mastodon',owner??''),reconciliation:this.store.reconciliationStatus('mastodon',owner,24)};
  }

  /** A key that can't even be looked at can't be used, and that's no reason to stop anything else, or to fail saying what's going on. */
  private keySaved(id:string):boolean{
    try{return this.credentials.status(id).configured;}
    catch{return false;}
  }

  private mastodonConnected(){
    return Boolean(this.channels.mastodonAccount())&&this.keySaved('mastodon.accessToken');
  }

  /** Reads who the connected account follows, through its own server. This reads the account and never changes it. */
  async mastodonReconcile(options:{force?:boolean}={}):Promise<AccountReconcileResult>{
    const {force}=z.object({force:z.boolean().default(false)}).strict().parse(options);
    const provider='mastodon',account=this.channels.mastodonAccount();
    const empty={provider,added:0,existing:0,removed:0,restored:0,total:0,checkedAt:null,nextCheckAt:null} as const;
    if(this.credentials.locked())return {...empty,status:'skipped',reason:'locked'};
    let secret:string|undefined;
    try{secret=this.credentials.get('mastodon.accessToken');}
    catch(error){return {...empty,status:'error',error:error instanceof CredentialDamaged||error instanceof CredentialsUnavailable?error.message:'Could not read the saved Mastodon token. Existing sources were preserved.'};}
    if(!account||!secret)return {...empty,status:'skipped',reason:'not_connected'};
    const owner=mastodonOwner(account);
    let connector: Connector | undefined;
    let counted = 0;
    return this.reconcileFollowList({
      provider,accountId:owner,force,intervalHours:24,adoptExisting:false,limit:5000,
      timing:()=>{const status=this.mastodonStatus().reconciliation;return {checkedAt:status.lastCheckedAt,nextCheckAt:status.nextCheckAt};},
      assertCurrent:()=>{const current=this.channels.mastodonAccount();if(!current||mastodonOwner(current)!==owner)throw new Error('Mastodon connection changed or timed out.');},
      beforeLoop:async (signal,assertCurrent)=>{
        connector=this.connectors.get('mastodon');if(!connector)throw new Error('Mastodon connector is unavailable.');
        const me=await mastodonMe(account.instance,secret!,signal,this.providerApi);assertCurrent();
        if(me.id!==account.id)throw new Error('That token belongs to a different account.');
        counted=me.following_count??0;
      },
      fetchPage:async (cursor,signal)=>{
        const page=await mastodonFollows(account.instance,secret!,account.id,cursor,signal,this.providerApi);
        return {
          items:page.people.map(person=>({remoteId:person.id,connectorId:provider,name:person.name,config:connector!.configSchema.parse({instance:account.instance,accountId:person.id}),weight:1,...(person.avatarUrl?{avatarUrl:person.avatarUrl}:{})})),
          nextCursor:page.nextMaxId,
        };
      },
      afterLoop:(proposals)=>{
        // A server can leave some of the list out while still counting it, and everyone left out would be paused. Its count can drift a little.
        if((!proposals.length&&counted)||counted-proposals.length>Math.max(5,counted*0.1))throw new Error('Mastodon left out part of the follow list.');
      },
      formatError:()=>'Could not check who you follow on Mastodon. Existing sources were preserved. Try again later.',
    });
  }

  async mastodonRefresh(by: RefreshStartedBy = 'app'){
    // A first check that failed backs off, which shouldn't stop a person trying to start again.
    return this.socialRefresh('mastodon', () => this.mastodonReconcile({force:!this.mastodonStatus().reconciliation.lastCheckedAt}), by);
  }

  credentialSet(id: string, secret: string): CredentialStatus {
    if (id === 'localModel.apiKey') {
      const current = this.localModelSettings();
      if (!current) throw new LocalModelConfigError('Configure a local or Tailscale server URL before saving its API key.', 'baseUrl');
      const status = this.credentials.set(id, secret);
      this.store.settingSet(LOCAL_MODEL_SETTING, { ...current, keyBoundEndpointId: current.endpointId });
      this.onCredentialChanged(id);
      return status;
    }
    const status = this.credentials.set(id, secret);
    if (id === 'mastodon.accessToken') this.channels.forgetMastodon();
    this.onCredentialChanged(id);
    return status;
  }
  credentialRemove(id: string): CredentialStatus {
    const status = this.credentials.remove(id);
    if (id === 'localModel.apiKey') {
      const current = this.localModelSettings();
      if (current) this.store.settingSet(LOCAL_MODEL_SETTING, { ...current, keyBoundEndpointId: null });
    }
    this.onCredentialChanged(id);
    return status;
  }

  private onCredentialChanged(id: string) {
    if (id === 'localModel.apiKey') this.localModelGen += 1;
    if (id === 'openai.apiKey') this.clearSpeechClipCache('openai');
    if (id === 'elevenlabs.apiKey') this.clearSpeechClipCache('elevenlabs');
  }

  private clearSpeechClipCache(provider: SpeechProvider) {
    for (const [digest, entry] of this.speechClipCache) {
      if (entry.provider === provider) this.speechClipCache.delete(digest);
    }
  }

  private bumpNoteAudioEpoch(id: string) {
    this.noteAudioEpoch.set(id, (this.noteAudioEpoch.get(id) ?? 0) + 1);
  }

  private reconciliationInterval(provider: AccountProvider): number { return provider === 'youtube' ? 24 : 168; }

  accountStatus(): { items: AccountStatus[] } {
    return { items: this.accounts.statuses().items.map(account => {
      const reconciliation = this.store.reconciliationStatus(account.provider, account.account?.id, this.reconciliationInterval(account.provider));
      if (account.provider !== 'x') return { ...account, reconciliation };
      return { ...account, reconciliation, followCheck: { ...this.xFollowCheckCost(account.account?.id), stopped: this.xFollowCheckStop(account.account?.id ?? '') } };
    }) };
  }

  /** What checking X follows costs now, and the most it may read, from who the account is known to follow. */
  xFollowCheckCost(accountId: string | undefined = this.accounts.accountIdentity('x')?.id) {
    const managed = this.store.reconciliationStatus('x', accountId, this.reconciliationInterval('x')).managedSources;
    return xFollowCheck(Math.max(this.accounts.followingCount('x') ?? 0, managed) || null);
  }

  /**
   * Whether resuming someone on X can start paid collection. With the shared timeline set up, it can't: everyone arrives in
   * one request whoever is paused, so a pause there only hides.
   */
  xResumeCosts(): boolean {
    return !this.store.xFeedConfigured();
  }

  /** Whether someone newly followed on X is included when a check finds them, which they are while X is collecting. */
  xNewFollowsIncluded(): boolean {
    const identity = this.accounts.accountIdentity('x');
    return identity !== undefined && identity !== null && this.store.xCollecting(identity.id);
  }

  /** Why the schedule leaves X's follows alone, if it does. Each check is billed per person, so turning X off has to stop this too. */
  private xFollowCheckStop(accountId: string): XFollowCheckStop | null {
    const collecting = this.store.xFeedConfigured() ? this.store.xFeedState(accountId).settings.enabled : this.store.enabledSources().some(source => source.connectorId === 'x');
    if (!collecting) return 'x_collection_off';
    return this.sectionSchedule('x').effectiveHours.length ? null : 'x_schedule_off';
  }

  accountConfigure(provider: AccountProvider, client: { clientId: string; clientSecret: string }) {
    this.accounts.configure(provider, client);
    return this.accountStatus().items.find(account => account.provider === provider)!;
  }

  accountUsesBuiltIn(provider: AccountProvider) { return this.accounts.usesBuiltIn(provider); }

  accountUseBuiltIn(provider: AccountProvider) {
    this.accounts.useBuiltIn(provider);
    return this.accountStatus().items.find(account => account.provider === provider)!;
  }

  accountAuthorize(provider: AccountProvider, redirectUri: string, access: 'read' | 'full' = 'read') { return this.accounts.start(provider, redirectUri, access); }

  async accountCallback(provider: AccountProvider, input: { state: string; code?: string; error?: string }, redirectUri: string) {
    await this.accounts.callback(provider, input, redirectUri);
    // Errors from before this sign-in no longer say anything true about the account.
    const identity = this.accounts.accountIdentity(provider);
    if (identity) this.store.accountErrorsClear(provider, identity.id);
    return this.accountStatus().items.find(account => account.provider === provider)!;
  }

  private accountProposals(page: FollowPage): AccountSourceProposal[] {
    return page.items.map(input => {
      const connector = this.connectors.get(input.connectorId);
      if (!connector) throw new Error('Account connector unavailable.');
      return { ...input, name: z.string().trim().min(1).max(200).parse(input.name), config: connector.configSchema.parse(input.config), weight: 1 };
    });
  }

  async accountImport(provider: AccountProvider, options: { cursor?: string } = {}) {
    this.credentials.requireUnlocked();
    const identity = this.accounts.accountIdentity(provider);
    if (!identity) throw new Error('Authorize this account in Settings before importing follows.');
    const page = await this.accounts.listFollowing(provider, { ...options, expectedAccount: identity });
    const proposals = this.accountProposals(page);
    this.accounts.assertIdentity(provider, identity);
    const counts = this.store.sourceImport(proposals, provider, identity.id);
    return { ...counts, total: proposals.length, nextCursor: page.nextCursor, paused: provider === 'x' ? counts.added : 0 };
  }

  async accountReconcile(value: AccountProvider, options: { force?: boolean; adoptExisting?: boolean } = {}): Promise<AccountReconcileResult> {
    const provider = z.enum(['x', 'youtube']).parse(value);
    const { force, adoptExisting } = z.object({ force: z.boolean().default(false), adoptExisting: z.boolean().default(false) }).strict().parse(options);
    const interval = this.reconciliationInterval(provider);
    const empty = { provider, added: 0, existing: 0, removed: 0, restored: 0, total: 0, checkedAt: null, nextCheckAt: null };
    const formatError = (cause: unknown) => {
      // Say why, in the app's own words: a sign-in that's gone, or the provider's status, never its text.
      const code = cause instanceof Error ? /HTTP (\d{3})/.exec(cause.message)?.[1] : undefined;
      const said = code ? `${provider === 'x' ? 'X' : 'YouTube'} answered with HTTP ${code}${provider === 'x' && code === '402' ? ', which means the developer account has no credit left' : ''}.` : '';
      // A read that failed is said by its status. Anything else of the app's own, such as a sign-in that's gone, is said as it is.
      const why = said || (cause instanceof AccountError && cause.reason === 'read_failed' ? '' : this.accountProblem(cause) ?? '');
      return `Could not check ${provider === 'x' ? 'X follows' : 'YouTube subscriptions'}.${why ? ` ${why}` : ''} Existing sources were preserved. Check account access and try again later.`;
    };
    let identity;
    try { identity = this.accounts.accountIdentity(provider); }
    catch (cause) { return { ...empty, status: 'error', error: formatError(cause) }; }
    if (!identity) return { ...empty, status: 'skipped', reason: this.credentials.locked() ? 'locked' : 'not_connected' };
    const accountId = identity.id;
    const timing = () => { const current = this.store.reconciliationStatus(provider, accountId, interval); return { checkedAt: current.lastCheckedAt, nextCheckAt: current.nextCheckAt }; };
    // Only a forced check gets past this, and only a person's click, command, or card asks for one.
    const stopped = provider === 'x' && !force ? this.xFollowCheckStop(accountId) : null;
    if (stopped) return { ...empty, ...timing(), status: 'skipped', reason: stopped };
    // X bills for each person a check returns, so it stops well before the hard limit when the list is far longer than expected.
    const limit = provider === 'x' ? this.xFollowCheckCost(accountId).mostPeople : 5000;
    return this.reconcileFollowList({
      provider, accountId, force, intervalHours: interval, adoptExisting, limit, timing,
      tooMany: () => provider === 'x' && limit < 5000
        ? new AccountError(`You follow more than ${limit.toLocaleString('en-US')} people on X now, which is more than this check was allowed to read. Reconnect X, so the app learns how many there are, then check again`)
        : new Error('Account list exceeds its bounded size.'),
      fetchPage: async (cursor, signal) => {
        const page = await this.accounts.listFollowing(provider, { cursor, signal, expectedAccount: identity });
        return { items: this.accountProposals(page), nextCursor: page.nextCursor, reportedTotal: page.reportedTotal };
      },
      beforeCommit: () => this.accounts.assertIdentity(provider, identity),
      formatError,
    });
  }

  async accountReconcileDue(): Promise<AccountReconcileResult[]> {
    const results: AccountReconcileResult[] = [];
    // Collection still runs after a failed check, whatever went wrong and whichever account it was.
    const check = async (provider: AccountReconcileResult['provider'], run: () => Promise<void>) => {
      try { await run(); }
      catch {
        results.push({ provider, status: 'error', added: 0, existing: 0, removed: 0, restored: 0, total: 0, checkedAt: null, nextCheckAt: null,
          error: 'Could not check this account. Existing sources were preserved.' });
      }
    };
    for (const provider of ['x', 'youtube'] as const) await check(provider, async () => { results.push(await this.accountReconcile(provider)); });
    await check('bluesky', async () => { if (this.blueskyStatus().connected) results.push(await this.blueskyReconcile()); });
    // Connecting Mastodon is also how the agent gets to use it, so collecting waits for a person to check their follows once.
    await check('mastodon', async () => {
      const mastodon = this.mastodonStatus();
      if (mastodon.connected && mastodon.reconciliation.lastCheckedAt) results.push(await this.mastodonReconcile());
    });
    return results;
  }

  async connectionPlan(input: ConnectionPlanInput) {
    const usedSecrets = new Set<string>();
    try {
      return await planConnection(input, { accountToken: async (provider: AccountProvider) => {
        const secret = await this.accounts.accessToken(provider);
        if (secret) usedSecrets.add(secret);
        return secret;
      }, credential: (id: string) => {
        const secret = this.credentials.get(id);
        if (secret) usedSecrets.add(secret);
        return secret;
      }, fetcher: this.feedFetcher });
    } catch (error) {
      // These carry their own fixed message, and the person needs to know the plan can't work yet rather than that it failed.
      if (error instanceof CredentialsUnavailable || error instanceof CredentialDamaged) throw error;
      throw new Error(this.credentials.redact(error instanceof Error ? error.message : 'Could not plan this connection.', usedSecrets).slice(0, 500));
    }
  }

  connectorList(): { id: string; name: string; description: string; configSchema: Record<string, unknown>; credentials: (CredentialDefinition & { configured: boolean })[] }[] {
    return [...this.connectors.values()].map(c => ({
      id: c.id, name: c.name, description: c.description,
      configSchema: z.toJSONSchema(c.configSchema, { io: 'input' }),
      credentials: (c.credentials ?? []).map(entry => ({ ...entry, configured: this.credentials.status(entry.id).configured })),
    }));
  }

  exportSubscriptions(kind: 'all' | SubscriptionKind) {
    return exportFeedSubscriptions(this.store, this.dataDirectory, kind);
  }

  async importSubscription(input: string, label?: string, folder?: string | null): Promise<FeedImportResult> {
    let address: string;
    try {
      const url = new URL(input);
      if (url.protocol === 'http:') url.protocol = 'https:';
      address = parseFeedUrl(url.href).href;
    } catch { return { status: 'skipped', message: 'A public HTTPS feed address is required.' }; }
    const known = this.store.knownSubscription(address);
    if (known) return known;
    const checked = await checkSubscriptionFeed(address, this.feedFetcher);
    if (checked.status === 'refused') return { status: 'skipped', message: checked.message };
    if (youtubeChannelFromFeed(address) || youtubeChannelFromFeed(checked.url)) {
      return { status: 'skipped', message: 'Add this channel through YouTube in Connections.' };
    }
    const connector = this.connectors.get(checked.connectorId);
    if (!connector || !connector.configSchema.safeParse({ url: checked.url }).success) return { status: 'skipped', message: 'This feed is unavailable for this connector.' };
    const name = (label?.trim() || checked.name).slice(0, 200);
    const cleanedFolder = typeof folder === 'string' ? folder.replace(/\s+/g, ' ').trim().slice(0, 60) || null : null;
    return this.store.importSubscription(address, checked.url, checked.connectorId, name, cleanedFolder);
  }

  /** Adds a batch of YouTube channels (from a Google Takeout subscriptions.csv), skipping any already in the library. */
  importYouTubeChannels(input: unknown): YouTubeChannelImportResult {
    const { channels } = z.strictObject({
      channels: z.array(z.strictObject({
        channelId: z.string().trim().regex(YOUTUBE_CHANNEL_ID, 'Use the 24-character YouTube channel ID beginning with UC.'),
        name: z.string().trim().min(1).max(200),
      })).min(1).max(MAX_YOUTUBE_IMPORT_BATCH),
    }).parse(input);
    if (!this.connectors.has('youtube')) throw new Error('The YouTube connector is not available here.');
    const existingByChannel = new Map<string, Source>();
    for (const source of this.store.sourceList(10_000, 0, ['youtube']).items) {
      const id = typeof source.config.channelId === 'string' ? source.config.channelId : null;
      if (id && !existingByChannel.has(id)) existingByChannel.set(id, source);
    }
    const items: YouTubeChannelImportItem[] = [];
    let added = 0;
    let existing = 0;
    for (const entry of channels) {
      const known = existingByChannel.get(entry.channelId);
      if (known) {
        existing += 1;
        items.push({ channelId: entry.channelId, name: known.name, status: 'existing', sourceId: known.id });
        continue;
      }
      const created = this.sourceAdd({ connectorId: 'youtube', name: entry.name, config: { channelId: entry.channelId } });
      existingByChannel.set(entry.channelId, created);
      added += 1;
      items.push({ channelId: entry.channelId, name: created.name, status: 'added', sourceId: created.id });
    }
    return { added, existing, items };
  }

  sourceAddTracked(input: { connectorId: string; name: string; config: Record<string, unknown>; weight?: number; folder?: string | null }): { source: Source; created: boolean } {
    const parsed = z.object({
      connectorId: z.string().min(1).max(100), name: z.string().trim().min(1).max(200),
      config: z.record(z.string(), z.unknown()), weight: z.number().min(0).max(10).default(1),
      folder: folderInput,
    }).strict().parse(input);
    const connector = this.connectors.get(parsed.connectorId);
    if (!connector) throw new Error('Unknown connector. List connectors to see supported types.');
    if (parsed.connectorId === 'mastodon') throw new AccountError('Mastodon people come from who your account follows. Follow them there, then check follows.');
    // A site's sections are added on its own page, on this computer, to a site a person already added there.
    if (parsed.connectorId === 'site') throw new AccountError('A site you sign in to is added on this computer, under Sites.');
    return this.store.sourceAddTracked({ ...parsed, config: connector.configSchema.parse(parsed.config) });
  }

  sourceAdd(input: { connectorId: string; name: string; config: Record<string, unknown>; weight?: number; folder?: string | null }): Source {
    return this.sourceAddTracked(input).source;
  }

  /** `query` keeps sources whose name has every one of its words, `connectorId` keeps one kind, and `folder` keeps one folder. */
  sourceList({ connectorIds, query, connectorId, folder, ...paging }: { limit?: number; offset?: number; connectorIds?: readonly string[]; query?: string; connectorId?: string; folder?: string } = {}): Page<Source> {
    const { limit, offset } = pagination.parse(paging);
    const kinds = connectorId === undefined ? connectorIds : (connectorIds ?? [connectorId]).filter(id => id === connectorId);
    const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 12);
    const normalizedFolder = folder === undefined ? undefined : folderFilterValue.parse(folder);
    return this.store.sourceList(limit, offset, kinds, words, normalizedFolder);
  }

  /**
   * Sources as any client may see them. Settings and cursor stay out, because a feed's address can carry a private token:
   * `where` is the site's host, a channel's ID, or a person's handle, and nothing else of the address.
   */
  sourceViews(sources: readonly Source[]): SourceView[] {
    const facts = this.store.sourceFacts(sources.map(source => source.id));
    return sources.map(({ config, cursor: _cursor, ...source }) => {
      const fact = facts.get(source.id) ?? { items: 0, unread: 0, saved: 0, favorite: false, managedBy: null, following: null };
      const text = (key: string) => typeof config[key] === 'string' ? config[key] as string : undefined;
      let where: string | null;
      if (source.connectorId === 'x') where = text('username') ? `@${text('username')}` : null;
      else if (SOCIAL_CONNECTORS.has(source.connectorId)) {
        const person = this.store.people({ connectorIds: [source.connectorId], id: source.id, limit: 1 }).rows[0] as Person | undefined;
        where = person?.handle ? `@${person.handle}` : null;
      }
      else if (source.connectorId === 'youtube') where = text('channelId') ?? text('playlistId') ?? null;
      else where = [text('url'), text('feedUrl'), text('feed')].map(address => address ? siteOf(address) : null).find(Boolean) ?? null;
      const fullText = source.connectorId === 'rss' ? this.sourceFullTextGet(source.id) : undefined;
      return { ...source, where, favorite: fact.favorite, managedBy: fact.managedBy as SourceView['managedBy'], following: fact.following, items: fact.items, unread: fact.unread, saved: fact.saved, ...(fullText ? { fullText } : {}) };
    });
  }

  sourceView(source: Source): SourceView {
    return this.sourceViews([source])[0]!;
  }

  private readSourceFullText(sourceId: string): StoredSourceFullText {
    const value = this.store.settingGet(`${RSS_FULL_TEXT_PREFIX}${sourceId}`);
    const raw = value && typeof value === 'object' ? value as Partial<StoredSourceFullText> : null;
    const mode: FullTextMode = raw?.mode === 'on' || raw?.mode === 'off' ? raw.mode : 'auto';
    const pausedReason: FullTextPauseReason | undefined = raw?.pausedReason === 'paywalled' || raw?.pausedReason === 'blocked' || raw?.pausedReason === 'no_text'
      ? raw.pausedReason
      : undefined;
    return {
      mode,
      ...(pausedReason ? { pausedReason } : {}),
      ...(typeof raw?.pausedAt === 'string' ? { pausedAt: raw.pausedAt } : {}),
      ...(typeof raw?.consecutiveMisses === 'number' && Number.isFinite(raw.consecutiveMisses) ? { consecutiveMisses: Math.max(0, Math.floor(raw.consecutiveMisses)) } : {}),
      ...(typeof raw?.lastFetched === 'number' && Number.isFinite(raw.lastFetched) ? { lastFetched: Math.max(0, Math.floor(raw.lastFetched)) } : {}),
      ...(typeof raw?.lastCheckedAt === 'string' ? { lastCheckedAt: raw.lastCheckedAt } : {}),
    };
  }

  sourceFullTextGet(sourceId: string): SourceFullTextStatus {
    const state = this.readSourceFullText(sourceId);
    return {
      mode: state.mode,
      ...(state.pausedReason ? { pausedReason: state.pausedReason } : {}),
      ...(state.pausedAt ? { pausedAt: state.pausedAt } : {}),
      ...(state.lastFetched !== undefined ? { lastFetched: state.lastFetched } : {}),
      ...(state.lastCheckedAt ? { lastCheckedAt: state.lastCheckedAt } : {}),
    };
  }

  sourceFullTextUpdate(id: string, mode: FullTextMode): Source {
    const source = this.store.sourceGet(id);
    if (source.connectorId !== 'rss') throw new AccountError('Full-article fetching only applies to website feeds.');
    const parsedMode = fullTextModeSchema.parse(mode);
    const prev = this.readSourceFullText(id);
    const next: StoredSourceFullText = {
      mode: parsedMode,
      ...(prev.lastFetched !== undefined ? { lastFetched: prev.lastFetched } : {}),
      ...(prev.lastCheckedAt ? { lastCheckedAt: prev.lastCheckedAt } : {}),
    };
    this.store.settingSet(`${RSS_FULL_TEXT_PREFIX}${id}`, next);
    return source;
  }

  sourceRead(id: string): Source {
    return this.store.sourceGet(id);
  }

  sourceUpdate(id: string, change: { enabled?: boolean; weight?: number; name?: string; folder?: string | null; fullTextMode?: FullTextMode }): Source {
    const { fullTextMode, ...rest } = change;
    const hasSourceChanges = Object.values(rest).some(value => value !== undefined);
    if (!hasSourceChanges && fullTextMode === undefined) sourceChange.parse(rest);
    let source = hasSourceChanges ? this.store.sourceUpdate(id, sourceChange.parse(rest)) : this.store.sourceGet(id);
    if (fullTextMode !== undefined) source = this.sourceFullTextUpdate(id, fullTextMode);
    return source;
  }

  /** The directory of suggested feeds, marked with what this library already follows. */
  catalog() {
    const existing = new Set<string>();
    for (let offset: number | null = 0; offset !== null;) {
      const page: Page<Source> = this.store.sourceList(100, offset);
      for (const source of page.items) existing.add(`${source.connectorId} ${JSON.stringify(source.config)}`);
      offset = page.nextOffset;
    }
    const entries = CATALOG.filter(entry => this.connectors.has(entry.connectorId)).map(({ iconUrl, config, ...entry }) => {
      const parsed = this.connectors.get(entry.connectorId)!.configSchema.parse(config);
      return { ...entry, config: parsed, hasIcon: Boolean(iconUrl), added: existing.has(`${entry.connectorId} ${JSON.stringify(parsed)}`) };
    });
    return { sections: CATALOG_SECTIONS.map(section => ({ ...section, items: entries.filter(entry => entry.section === section.id) })).filter(section => section.items.length), online: onlineDirectories(this.directoryUsable) };
  }

  /** Which online directories this library can search, which is what an add button under an answer can look in. */
  directoryKinds(): DirectoryKind[] {
    return onlineDirectories(this.directoryUsable).map(directory => directory.kind);
  }

  /** Every feed this library follows, by address. A website's feed and a podcast's are the same feed, and their items would be stored twice. */
  private feedSources(): Map<string, string> {
    const feeds = new Map<string, string>();
    for (let offset: number | null = 0; offset !== null;) {
      const page: Page<Source> = this.store.sourceList(100, offset);
      for (const source of page.items) {
        // A channel is known by YouTube's feed for it, which is the address a channel search offers.
        if (source.connectorId === 'youtube' && typeof source.config.channelId === 'string') feeds.set(youtubeChannelFeed(source.config.channelId), source.id);
        if (!['rss', 'podcast'].includes(source.connectorId) || typeof source.config.url !== 'string') continue;
        try { feeds.set(new URL(source.config.url).href, source.id); } catch { /* A stored address that doesn't parse matches nothing. */ }
      }
      offset = page.nextOffset;
    }
    return feeds;
  }

  /** Whether a directory's results could be added here, and, for YouTube, whether the person has a way in to search it. */
  private readonly directoryUsable = (connectorId: string): boolean => this.connectors.has(connectorId)
    && (connectorId !== 'youtube' || this.keySaved('youtube.apiKey') || this.accounts.statuses().items.some(account => account.provider === 'youtube' && account.connected));

  /**
   * The person's own way into YouTube's search: their connected account, as a refresh uses first, or their key.
   * Locked keys say so, rather than reading as none.
   */
  private async youtubeAuth(): Promise<YoutubeAuth | undefined> {
    if (this.credentials.locked()) throw new DirectorySearchError(400, 'Saved keys are locked. Unlock them, then search again.');
    try {
      const token = await this.accounts.accessToken('youtube');
      if (token) return { bearerToken: token, oauthProvider: 'youtube' };
    } catch { /* An expired sign-in still leaves the key. */ }
    let apiKey: string | undefined;
    try { apiKey = this.keySaved('youtube.apiKey') ? this.credentials.get('youtube.apiKey') : undefined; } catch { apiKey = undefined; }
    return apiKey ? { apiKey } : undefined;
  }

  /** Sends these words to the company the result names. It adds nothing and fetches no feed. */
  async directorySearch(input: DirectorySearchInput) {
    const { provider, kind, noun, connectorId, feeds, fallbackCountry } = await this.directory.search(input, this.directoryUsable);
    return { provider, kind, noun, items: this.foundFeeds(connectorId, feeds), ...(fallbackCountry ? { fallbackCountry } : {}) };
  }

  /**
   * The agent's podcast search. Shows go back with Apple's ID and no address, and the address is kept here for an hour, so
   * subscribing can only ever take a show a search found.
   */
  async podcastSearch(query: string): Promise<{ provider: string; shows: { id: string; name: string; author?: string; genre?: string; episodes?: number; canSubscribe: boolean; sourceId?: string }[]; fallbackCountry?: string }> {
    const { provider, items, fallbackCountry } = await this.agentSearch('podcast', query);
    const shows = items.map(item => ({ id: item.id, name: item.name, ...(item.author ? { author: item.author } : {}), ...(item.genre ? { genre: item.genre } : {}), ...(item.episodes !== undefined ? { episodes: item.episodes } : {}), canSubscribe: Boolean(item.feedUrl), ...(item.sourceId ? { sourceId: item.sourceId } : {}) }));
    return { provider, shows, ...(fallbackCountry ? { fallbackCountry } : {}) };
  }

  /** The agent's YouTube channel search, the same way: YouTube's channel IDs go back, and the channel's feed stays here. */
  async youtubeSearch(query: string): Promise<{ provider: string; channels: { id: string; name: string; description?: string; canSubscribe: boolean; sourceId?: string }[] }> {
    const { provider, items } = await this.agentSearch('youtube', query);
    const channels = items.map(item => ({ id: item.id, name: item.name, ...(item.description ? { description: item.description } : {}), canSubscribe: Boolean(item.feedUrl), ...(item.sourceId ? { sourceId: item.sourceId } : {}) }));
    return { provider, channels };
  }

  /** Up to ten results, each remembered for an hour by what it can be added from. */
  private async agentSearch(kind: DirectoryKind, query: string) {
    const found = await this.directorySearch({ query, kind });
    const items = this.rememberFound(kind, found.items.slice(0, 10));
    return { provider: found.provider, items, ...(found.fallbackCountry ? { fallbackCountry: found.fallbackCountry } : {}) };
  }

  /** Shows the agent's search or a chart found, kept for an hour so podcast_subscribe can take one by its ID or name. */
  private rememberFound<T extends { id: string; name: string; feedUrl: string | null }>(kind: DirectoryKind, items: T[]): T[] {
    const now = Date.now();
    this.foundShows.prune(now);
    for (const item of items) {
      if (!item.feedUrl) continue;
      this.foundShows.set(`${kind} ${item.id}`, { feedUrl: item.feedUrl, name: item.name }, now);
    }
    return items;
  }

  /**
   * Apple's top shows in a genre, for the agent, the way its podcast search gives them: IDs and names go back, and each
   * feed's address stays here. Charts keep their own limit, so they can't use up searching.
   */
  async podcastTop(genre: string): Promise<{ provider: string; genre: string; shows: { id: string; name: string; author?: string; canSubscribe: boolean; sourceId?: string }[]; fallbackCountry?: string }> {
    const chart = await this.directoryTop({ kind: 'podcast', genre, limit: 10 });
    const items = this.rememberFound('podcast', chart.items.slice(0, 10));
    const shows = items.map(item => ({ id: item.id, name: item.name, ...(item.author ? { author: item.author } : {}), canSubscribe: Boolean(item.feedUrl), ...(item.sourceId ? { sourceId: item.sourceId } : {}) }));
    return { provider: chart.provider, genre, shows, ...(chart.fallbackCountry ? { fallbackCountry: chart.fallbackCountry } : {}) };
  }

  /** A show or channel the agent's search found in the last hour, or null. */
  foundShow(id: string, kind: DirectoryKind = 'podcast'): { feedUrl: string; name: string } | null {
    return this.foundShows.get(`${kind} ${id}`) ?? null;
  }

  /**
   * The ID of the show a podcast search found in the last hour with this name, ignoring case, spacing, and punctuation,
   * or null. A later message in a chat no longer has the earlier search's IDs, and this lets it still take only a show
   * a search found. The newest match wins.
   */
  foundShowNamed(name: string, kind: DirectoryKind = 'podcast'): string | null {
    const wanted = nameKey(name);
    if (!wanted) return null;
    let match: string | null = null;
    for (const [key, show] of this.foundShows.entries()) {
      if (key.startsWith(`${kind} `) && nameKey(show.name) === wanted) match = key.slice(kind.length + 1);
    }
    return match;
  }

  /** Whether a search or chart in the last hour found the show or channel with this ID under this name. */
  foundShowIs(id: string, name: string, kind: DirectoryKind = 'podcast'): boolean {
    const show = this.foundShow(id, kind);
    return show !== null && nameKey(show.name) === nameKey(name);
  }

  /**
   * The ID of the only show or channel a search or chart found in the last hour with this name, or null when none or
   * several did, because then a name alone can't say which.
   */
  foundShowOnly(name: string, kind: DirectoryKind = 'podcast'): string | null {
    const wanted = nameKey(name);
    const ids = new Set<string>();
    for (const [key, show] of this.foundShows.entries()) {
      if (key.startsWith(`${kind} `) && nameKey(show.name) === wanted) ids.add(key.slice(kind.length + 1));
    }
    return wanted && ids.size === 1 ? [...ids][0]! : null;
  }

  /** Subscribes to a show a podcast search found, through the same check a person's click goes through. */
  async podcastSubscribe(id: string): Promise<{ sourceId: string; name: string; alreadySubscribed: boolean; episodesCollected?: number }> {
    const { collected, ...added } = await this.subscribeFound('podcast', id, 'Search for the show again, and use an ID from its results.');
    return { ...added, ...(collected !== null ? { episodesCollected: collected } : {}) };
  }

  /** Follows a channel a YouTube search found, through the same check a person's click goes through. */
  async youtubeSubscribe(id: string): Promise<{ sourceId: string; name: string; alreadySubscribed: boolean; videosCollected?: number }> {
    const { collected, ...added } = await this.subscribeFound('youtube', id, 'Search for the channel again, and use an ID from its results.');
    return { ...added, ...(collected !== null ? { videosCollected: collected } : {}) };
  }

  private async subscribeFound(kind: DirectoryKind, id: string, missing: string) {
    const show = this.foundShow(id, kind);
    if (!show) throw new DirectorySearchError(400, missing);
    const added = await this.directoryAdd({ kind, feedUrl: show.feedUrl });
    if (added.status === 'refused') throw new DirectorySearchError(400, added.message);
    // Collected now, so the person sees what is newest at once. Neither costs anything to collect.
    let collected: number | null = null;
    if (!added.existing) {
      const [result] = await this.sync(added.source.id, 'agent').catch(() => [] as SyncResult[]);
      collected = result?.status === 'ok' ? result.inserted : null;
    }
    return { sourceId: added.source.id, name: added.source.name, alreadySubscribed: added.existing, collected };
  }

  /** Asks the company the result names for its top shows. It adds nothing and fetches no feed. */
  async directoryTop(input: DirectoryTopInput) {
    const { provider, kind, noun, genre, connectorId, feeds, fallbackCountry } = await this.directory.top(input, this.directoryUsable);
    return { provider, kind, noun, genre, items: this.foundFeeds(connectorId, feeds), ...(fallbackCountry ? { fallbackCountry } : {}) };
  }

  private foundFeeds(connectorId: string, feeds: FoundFeed[]): FeedSearchResult[] {
    const { configSchema } = this.connectors.get(connectorId)!;
    const existing = this.feedSources();
    return feeds.map(feed => {
      const usable = feed.feedUrl !== null && (connectorId === 'youtube' ? youtubeChannelFromFeed(feed.feedUrl) !== null : configSchema.safeParse({ url: feed.feedUrl }).success);
      const sourceId = usable ? existing.get(new URL(feed.feedUrl!).href) : undefined;
      return { ...feed, feedUrl: usable ? feed.feedUrl : null, connectorId, added: sourceId !== undefined, ...(sourceId ? { sourceId } : {}) };
    });
  }

  /** A publisher suggests a feed. Only a person's click resolves it, as a podcast, against the same public-feed transport. */
  async addRelatedPodcast(id: string, input: unknown) {
    const { recommendationId } = z.strictObject({ recommendationId: z.string().regex(/^[a-f0-9]{64}$/) }).parse(input);
    const offered = () => this.podcasts.recommendation(id, recommendationId);
    const entry = offered();
    if (!entry) throw new PodcastError('This show no longer recommends that feed.');
    const result = (source: Source, existing: boolean) => ({ sourceId: source.id, name: source.name, existing });
    if (entry.sourceId) return result(this.store.sourceGet(entry.sourceId), true);
    const url = entry.url;
    const checked = await checkSubscriptionFeed(url, this.feedFetcher);
    if (checked.status === 'refused') throw new PodcastError(checked.message);
    if (checked.connectorId !== 'podcast' || youtubeChannelFromFeed(checked.url)) throw new PodcastError('This feed does not identify a podcast.');
    return this.store.atomically(() => {
      if (!offered()) throw new PodcastError('This show no longer recommends that feed.');
      const feeds = this.feedSources();
      const found = feeds.get(url) ?? feeds.get(checked.url);
      const source = found ? this.store.sourceGet(found) : this.sourceAdd({ connectorId: 'podcast', name: checked.name, config: { url: checked.url } });
      if (source.connectorId !== 'podcast') throw new PodcastError('That feed is already in Websites.');
      if (url !== checked.url) this.store.podcasts.rememberFeedAlias(source.id, url);
      return result(source, Boolean(found));
    });
  }

  /** Adds a feed a directory named, only as that directory's connector, and only once it has read as a feed. */
  async directoryAdd(input: unknown) {
    const { kind, feedUrl } = directoryAddInput.parse(input);
    const { connectorId } = ONLINE_DIRECTORIES[kind];
    if (!this.connectors.has(connectorId)) throw new DirectorySearchError(400, 'This kind of source is not available here.');
    if (kind === 'youtube') return this.youtubeChannelAdd(feedUrl);
    let address: string;
    try { address = new URL(feedUrl).href; } catch { return { status: 'refused' as const, message: 'That is not a public HTTPS address.' }; }
    const known = this.feedSources().get(address);
    if (known) return { status: 'added' as const, existing: true, source: this.store.sourceGet(known) };
    const checked = await checkFoundFeed(address, podcastReader, this.feedFetcher);
    if (checked.status === 'refused') return checked;
    const resolved = new URL(checked.url).href;
    // Check both addresses and derive ownership atomically from sourceAddTracked so concurrent additions during a redirect never report existing: false.
    return this.store.atomically(() => {
      const feeds = this.feedSources();
      const existingId = feeds.get(address) ?? feeds.get(resolved);
      if (existingId) return { status: 'added' as const, existing: true, source: this.store.sourceGet(existingId) };
      const { source, created } = this.sourceAddTracked({ connectorId, name: checked.name, config: { url: address } });
      return { status: 'added' as const, existing: !created, source };
    });
  }

  /**
   * Adds a channel a YouTube search offered, by YouTube's own feed address for it, and only as a YouTube channel.
   * Only the channel ID is read from the address, and YouTube is asked for the channel first, so a made-up one adds nothing.
   */
  private async youtubeChannelAdd(feedUrl: string) {
    const channelId = youtubeChannelFromFeed(feedUrl);
    if (!channelId) return { status: 'refused' as const, message: 'That is not a YouTube channel.' };
    const known = this.feedSources().get(youtubeChannelFeed(channelId));
    if (known) return { status: 'added' as const, existing: true, source: this.store.sourceGet(known) };
    const auth = await this.youtubeAuth();
    if (!auth) return { status: 'refused' as const, message: ONLINE_DIRECTORIES.youtube.signIn! };
    let name: string | null;
    try { name = await lookUpYoutubeChannel({ channelId, auth, signal: AbortSignal.timeout(15_000), fetcher: this.providerApi }); }
    catch { return { status: 'refused' as const, message: 'YouTube didn\'t answer. Try again.' }; }
    if (!name) return { status: 'refused' as const, message: 'YouTube has no public channel with that ID.' };
    const { source, created } = this.sourceAddTracked({ connectorId: 'youtube', name, config: { channelId } });
    return { status: 'added' as const, existing: !created, source };
  }

  catalogEntry(id: string) {
    return this.catalog().sections.flatMap(section => section.items).find(entry => entry.id === id) ?? null;
  }

  /** Finds directory entries without showing their addresses. */
  catalogSearch(query: { query?: string; section?: string; limit?: number; offset?: number } = {}): Page<{ id: string; section: string; connectorId: string; name: string; description: string; added: boolean }> {
    const { limit, offset } = pagination.parse({ limit: query.limit, offset: query.offset });
    // Every word, in any order, so "accidental podcast" finds "Accidental Tech Podcast".
    const terms = (query.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const matches = this.catalog().sections.flatMap(section => section.items)
      .filter(entry => (!query.section || entry.section === query.section) && terms.every(term => `${entry.name} ${entry.description}`.toLowerCase().includes(term)))
      .map(({ id, section, connectorId, name, description, added }) => ({ id, section, connectorId, name, description, added }));
    const items = matches.slice(offset, offset + limit);
    return { items, total: matches.length, limit, offset, nextOffset: offset + items.length < matches.length ? offset + items.length : null };
  }

  /** Adds a directory entry using only the directory's own address. */
  catalogAdd(id: string): Source {
    const entry = this.catalogEntry(id);
    if (!entry) throw new Error('That directory entry does not exist.');
    return this.sourceAdd({ connectorId: entry.connectorId, name: entry.name, config: entry.config });
  }

  /** Only the directory's own fixed artwork addresses can be fetched here. */
  async catalogIcon(id: string) {
    const url = CATALOG.find(entry => entry.id === id)?.iconUrl;
    return url ? this.images.get(url) : null;
  }

  private reachOffset = 0;

  private anyAccountReconcileDue(now: number): boolean {
    const dueAt = (nextCheckAt: string | null) => nextCheckAt === null || Date.parse(nextCheckAt) <= now;
    try {
      for (const provider of ['x', 'youtube'] as const) {
        const account = this.accounts.accountIdentity(provider);
        if (!account) continue;
        if (provider === 'x' && this.xFollowCheckStop(account.id)) continue;
        const rec = this.store.reconciliationStatus(provider, account.id, provider === 'x' ? 168 : 24);
        if (dueAt(rec.nextCheckAt)) return true;
      }
      const bsky = this.blueskyStatus();
      if (bsky.connected && dueAt(bsky.reconciliation.nextCheckAt)) return true;
      const masto = this.mastodonStatus();
      if (masto.connected && masto.reconciliation.lastCheckedAt && dueAt(masto.reconciliation.nextCheckAt)) return true;
    } catch {
      // Let accountReconcileDue() isolate and report unexpected provider status errors instead of throwing out of refresh().
      return true;
    }
    return false;
  }

  /** The scheduled sequence: check due account lists, then collect whatever is due. */
  async refresh() {
    const startedAt = this.now();
    const initialDue = this.dueSources(startedAt);
    const hasWork = initialDue.sources.length > 0 || initialDue.xFeed || this.podcasts.anyDue() || this.anyAccountReconcileDue(startedAt);
    if (!hasWork) {
      const accounts = await this.accountReconcileDue();
      const retention = await this.retentionSweepDue();
      return {
        outcome: syncOutcome([], accounts.some(account => account.status === 'error')),
        ok: accounts.every(account => account.status !== 'error'),
        accounts,
        items: [],
        ...(retention ? { retention } : {}),
      };
    }
    const collection = collectionRun('schedule', 'due', startedAt);
    // Asked before anything else, so an offline computer spends no X allowance and marks nothing as failed or tried.
    if (await this.looksOffline(initialDue.sources)) return { outcome: 'idle' as const, ok: false, accounts: [], items: [], offline: true };
    const accounts = await this.accountReconcileDue();
    const due = this.dueSources(this.now());
    const progress = this.watchRefresh('due', 'schedule', startedAt, due.sources, due.xFeed);
    let items: SyncResult[];
    try { items = await this.collect(due.sources, due.xFeed, collection, progress); }
    finally { this.endProgress(progress); }
    const run = this.refreshLog({ id: collection.id, scope: 'due', by: 'schedule', startedAt, sources: due.sources, items, accounts });
    const cutShort = this.cutOff.has(collection) || Boolean(progress?.stopping);
    if (!cutShort) this.todayAfterRefresh('due', items);
    const retention = await this.retentionSweepDue();
    if (!this.cutOff.has(collection)) await this.podcasts.scheduled();
    return { outcome: syncOutcome(items, accounts.some(account => account.status === 'error')), ok: accounts.every(account => account.status !== 'error') && items.every(item => item.status !== 'error'), accounts, items, ...(run ? { run: run.id } : {}), ...(retention ? { retention } : {}), ...(this.cutOff.has(collection) ? { offline: true } : {}) };
  }

  /**
   * Whether this computer looks offline: none of a diverse, rotating sample of places that answered last time can be
   * connected to now. Diversifying by registrable domain and rotating across retries stops a small outage from starving
   * healthy feeds indefinitely.
   */
  private async looksOffline(first: readonly Source[] = [], exclude?: ReadonlySet<string>): Promise<boolean> {
    if (!this.reach) return false;
    const freshCollectable = this.collectable();
    const freshById = new Map(freshCollectable.map(source => [source.id, source]));
    const allTargets: string[] = [];
    const seenTargets = new Set<string>();
    const addTarget = (host: string | null) => {
      if (host && !seenTargets.has(host)) { seenTargets.add(host); allTargets.push(host); }
    };
    const consider = (source: Source | undefined) => {
      if (source?.lastSyncedAt && !source.lastError) addTarget(hostOf(source));
    };
    for (const source of first) consider(freshById.get(source.id));
    for (const source of freshCollectable) consider(source);
    // Include shared X feed when it has succeeded cleanly, so an X-only library with an empty timeline still has a reach probe.
    if (this.store.xFeedConfigured()) {
      const identity = this.accounts.accountIdentity('x');
      if (identity) {
        const state = this.store.xFeedState(identity.id);
        if (state.lastCheckedAt && !state.lastError) addTarget('api.x.com');
      }
    }
    if (!allTargets.length) return false;

    // Prefer hosts that haven't just failed in this run, and distinct registrable domains so one down platform doesn't consume all 4 slots.
    const preferred = exclude?.size ? allTargets.filter(target => !exclude.has(target)) : allTargets;
    const candidates = preferred.length ? preferred : allTargets;
    const diverse: string[] = [];
    const secondary: string[] = [];
    const seenDomains = new Set<string>();
    for (const target of candidates) {
      const domain = registrableDomain(target);
      if (!seenDomains.has(domain)) { seenDomains.add(domain); diverse.push(target); }
      else secondary.push(target);
    }
    const pool = [...diverse, ...secondary];
    const start = pool.length > REACH_HOSTS ? this.reachOffset % pool.length : 0;
    const probe: string[] = [];
    for (let i = 0; i < Math.min(REACH_HOSTS, pool.length); i += 1) {
      probe.push(pool[(start + i) % pool.length]!);
    }
    const reachable = await this.reach(probe);
    if (reachable) return false;
    if (pool.length > REACH_HOSTS) this.reachOffset = (start + REACH_HOSTS) % pool.length;
    return true;
  }

  /** Refreshes now, whatever the schedule says. */
  async sync(sourceId?: string, by: RefreshStartedBy = 'app'): Promise<SyncResult[]> {
    return (await this.collectNow({ sourceId }, by)).items;
  }

  /** Collects one section now, whatever its schedule says. X isn't one, because it's a shared paid request with its own button. */
  async syncSection(input: unknown, by: RefreshStartedBy = 'app'): Promise<SyncResult[]> {
    return (await this.collectNow({ section: input }, by)).items;
  }

  /**
   * A source, a section, or everything, now. A section or everything goes in the refresh log, which `run` describes. One
   * source doesn't, because its own page already says how its last refresh went.
   */
  async collectNow(input: { sourceId?: string; section?: unknown }, by: RefreshStartedBy): Promise<{ items: SyncResult[]; run: RefreshRunDetail | null; offline?: boolean }> {
    const startedAt = this.now();
    if (input.sourceId !== undefined) {
      const source = this.store.sourceGet(input.sourceId);
      if (source.connectorId === 'site') throw new AccountError('Signed-in site collection is no longer supported.');
      const collection = collectionRun(by, 'source', startedAt);
      const items = await this.collect([source], source.connectorId === 'x', collection);
      return { items, run: null, ...(this.cutOff.has(collection) ? { offline: true } : {}) };
    }
    let scope: RefreshScope = 'all';
    let sources: Source[];
    if (input.section !== undefined) {
      const section = scheduleSection.parse(input.section);
      if (section === 'x') throw new AccountError('X costs money to collect, so use its own page.');
      scope = section;
      sources = oldestFirst(this.collectable().filter(source => source.connectorId === section));
    } else sources = oldestFirst(this.collectable());
    if (await this.looksOffline(sources)) throw new OfflineError();
    const collection = collectionRun(by, scope, startedAt);
    const progress = this.watchRefresh(scope, by, startedAt, sources, scope === 'all');
    let items: SyncResult[];
    try { items = await this.collect(sources, scope === 'all', collection, progress); }
    finally { this.endProgress(progress); }
    const run = this.refreshLog({ id: collection.id, scope, by, startedAt, sources, items });
    // Before this returns, so whoever reloads when the refresh ends sees the day's new selection — but never burn Today's re-pick on a cut-off run.
    if (!this.cutOff.has(collection) && !progress?.stopping) this.todayAfterRefresh(scope, items);
    return { items, run, ...(this.cutOff.has(collection) ? { offline: true } : {}) };
  }

  /**
   * Asks the refresh this server is running to stop. The source being fetched finishes, so nothing is left half written, and
   * everyone after it waits: they stay due, and go first next time. Returns whether there was one to stop.
   */
  refreshStop(): { stopping: boolean } {
    if (!this.progress || this.progress.finishedAt) return { stopping: false };
    this.progress.stopping = true;
    return { stopping: true };
  }

  /** The refresh this server is running, source by source, or null. A copy, so a reader can't change it. */
  refreshProgress(): RefreshProgress | null {
    return this.progress ? structuredClone(this.progress) : null;
  }

  /** The last refresh this server followed to its end, so its list of sources can still be read once it's over. */
  lastRefreshProgress(): RefreshProgress | null {
    return this.lastProgress ? structuredClone(this.lastProgress) : null;
  }

  private endProgress(progress: RefreshProgress | null): void {
    if (!progress || this.progress !== progress) return;
    progress.current = null;
    progress.finishedAt = new Date(this.now()).toISOString();
    this.lastProgress = progress;
    this.progress = null;
  }

  /**
   * Starts following a refresh of a section or everything. Only one is followed at a time, so one that starts while another
   * runs, such as the agent's, isn't. X's shared request counts as one, and comes off again if it doesn't run.
   */
  private watchRefresh(scope: RefreshScope, by: RefreshStartedBy, startedAt: number, sources: readonly Source[], includeXFeed: boolean): RefreshProgress | null {
    if (this.progress) return null;
    const shared = includeXFeed && this.store.xFeedConfigured();
    const sections: RefreshProgress['sections'] = {};
    const count = (section: string) => { (sections[section] ??= { total: 0, done: 0 }).total += 1; };
    if (shared) count('x');
    for (const source of sources) if (!(shared && source.connectorId === 'x')) count(source.connectorId);
    const total = Object.values(sections).reduce((sum, part) => sum + part.total, 0);
    this.progress = { startedAt: new Date(startedAt).toISOString(), finishedAt: null, startedBy: by, scope, total, done: 0, inserted: 0, failed: 0, sections, current: null, recent: [] };
    return this.progress;
  }

  /** Refreshes, newest first, for looking back at what happened. */
  refreshRuns(query: { limit?: number; offset?: number; startedBy?: string; after?: string } = {}): PositionedPage<RefreshRun> {
    const { startedBy, after: text, ...paging } = query;
    const { limit, offset } = pagination.parse(paging);
    const after = z.object({ after: afterField }).parse({ after: text }).after;
    return this.store.refreshRuns(limit, offset, startedBy === undefined ? undefined : z.enum(['schedule', 'app', 'device', 'agent', 'cli']).parse(startedBy), after);
  }

  collectionLog(input: unknown = {}, readable?: readonly string[]) {
    return this.store.collection.read(collectionQuery.parse(input), this.now(), readable);
  }

  collectionHistory(input: unknown) {
    const page = this.collectionLog(input);
    const names = this.store.collection.names(page.items);
    return { ...page, items: page.items.map(event => ({ ...event, sourceName: event.sourceId ? names[event.sourceId] ?? null : null })) };
  }

  refreshRun(id: string): RefreshRunDetail | null {
    return this.store.refreshRun(z.string().min(1).max(200).parse(id));
  }

  /**
   * Keeps what a refresh did, if it did anything. A source left for next time counts by section rather than by name, so a
   * service being down can't fill the log, and X's shared request waiting for its own hours isn't a source waiting at all.
   */
  private refreshLog(run: { id: string; scope: RefreshScope; by: RefreshStartedBy; startedAt: number; sources: readonly Source[]; items: readonly SyncResult[]; accounts?: readonly AccountReconcileResult[] }): RefreshRunDetail | null {
    const sections = new Map(run.sources.map(source => [source.id, source.connectorId]));
    const failures: RefreshFailure[] = [];
    const waited: Record<string, number> = {};
    let ok = 0;
    let inserted = 0;
    for (const account of run.accounts ?? []) {
      if (account.status === 'error') failures.push({ kind: 'follows', sourceId: null, name: account.provider, section: account.provider, error: account.error ?? 'The check failed.' });
    }
    for (const item of run.items) {
      const section = item.sourceId === 'x-home' ? 'x' : sections.get(item.sourceId) ?? 'rss';
      inserted += item.inserted;
      if (item.status === 'ok') ok++;
      else if (item.status === 'error') failures.push({ kind: 'source', sourceId: item.sourceId === 'x-home' ? null : item.sourceId, name: item.sourceName, section, error: item.error ?? 'The refresh failed.' });
      else if (item.sourceId !== 'x-home') waited[section] = (waited[section] ?? 0) + 1;
    }
    if (!ok && !failures.length && !Object.keys(waited).length) return null;
    const record: RefreshRun = {
      id: run.id, startedAt: new Date(run.startedAt).toISOString(), finishedAt: new Date(this.now()).toISOString(), startedBy: run.by, scope: run.scope,
      ok, failed: failures.length, inserted, waited,
    };
    this.store.refreshRecord(record, failures);
    // What was removed stays in the change sequence as long as a device can go unused, and lets go with the log.
    this.store.changesTrim(new Date(this.now() - CHANGES_GONE_DAYS * 86_400_000).toISOString());
    return this.store.refreshRun(record.id);
  }

  /** While the store is locked these wait for it, rather than each recording the same failure. A YouTube channel has public RSS to fall back on. */
  private needsKey(source: Source): boolean {
    if (source.connectorId === 'mastodon' || source.connectorId === 'x') return true;
    if (source.connectorId === 'youtube') return !source.config.channelId;
    return (this.connectors.get(source.connectorId)?.credentials ?? []).some(entry => entry.required);
  }

  /** With no Mastodon account connected, its people wait, rather than each recording the same failure. */
  private collectable(): Source[] {
    const mastodon = this.mastodonConnected();
    // A site's sections aren't on any schedule yet, and a refresh of everything leaves them out: only `siteCollect` reads them.
    return this.store.enabledSources().filter(source => source.connectorId !== 'site' && (mastodon || source.connectorId !== 'mastodon'));
  }

  private dueSources(now: number): { sources: Source[]; xFeed: boolean } {
    const shared = this.store.xFeedConfigured();
    const due = this.collectable().filter(source => !(shared && source.connectorId === 'x') && this.sourceDue(source, now));
    return { sources: oldestFirst(due), xFeed: this.xFeedDue(now, true) };
  }

  private sourceDue(source: Source, now: number): boolean {
    const since = Date.parse(source.lastAttemptAt ?? source.lastSyncedAt ?? source.createdAt);
    return isDue(this.effectiveSchedule(source).hours, since, now);
  }

  /**
   * One shared request for everyone on X. Nothing has tried it yet if it was only just turned on. Then only a run at
   * one of X's own slots starts it, so a launch, a catch-up, or another section's hour spends nothing.
   */
  private xFeedDue(now: number, mayStart: boolean): boolean {
    if (!this.store.xFeedConfigured()) return false;
    const identity = this.accounts.accountIdentity('x');
    if (!identity) return false;
    const { settings, lastAttemptAt } = this.store.xFeedState(identity.id);
    if (!settings.enabled) return false;
    const hours = this.sectionSchedule('x').effectiveHours;
    if (lastAttemptAt === null) return mayStart && atSlot(hours, now);
    return isDue(hours, Date.parse(lastAttemptAt), now);
  }

  private scheduleDefault(): number[] {
    const stored = defaultHours.safeParse(this.store.settingGet(SCHEDULE_DEFAULT));
    return stored.success ? stored.data : [...DEFAULT_REFRESH_HOURS];
  }

  private sectionSchedule(section: ScheduleSection) {
    const stored = scheduleHours.safeParse(this.store.settingGet(`${SCHEDULE_SECTION}${section}`));
    return { hours: stored.success ? stored.data : null, effectiveHours: stored.success ? stored.data : this.scheduleDefault(), from: stored.success ? 'section' as const : 'default' as const };
  }

  private effectiveSchedule(source: Source) {
    if (source.schedule !== null) return { hours: source.schedule, from: 'source' as const };
    const section = scheduleSection.safeParse(source.connectorId);
    if (!section.success) return { hours: this.scheduleDefault(), from: 'default' as const };
    const { effectiveHours, from } = this.sectionSchedule(section.data);
    return { hours: effectiveHours, from };
  }

  /** A library that has never chosen takes the hours the app or job already runs at, so an upgrade changes nothing. */
  scheduleSeed(hours: readonly number[]): void {
    if (this.store.settingGet(SCHEDULE_DEFAULT) === undefined) this.store.settingSet(SCHEDULE_DEFAULT, defaultHours.parse(hours));
  }

  scheduleStatus() {
    const now = this.now();
    const standard = this.scheduleDefault();
    const nextAt = (hours: readonly number[]) => { const next = nextRun(hours, now); return next === null ? null : new Date(next).toISOString(); };
    const own = this.store.ownRules();
    // Hours left on someone on X do nothing while everyone there is one shared request.
    const ownHours = (section: ScheduleSection) => section === 'x' && this.store.xFeedConfigured() ? 0 : own.get(section)?.hours ?? 0;
    return {
      default: { hours: standard, nextAt: nextAt(standard) },
      sections: SCHEDULE_SECTIONS.map(section => {
        const schedule = this.sectionSchedule(section);
        const paidChecks = section === 'x' && this.xExposure().mode === 'feed' ? schedule.effectiveHours.length : 0;
        return { id: section, ...schedule, nextAt: nextAt(schedule.effectiveHours), sourcesWithOwn: ownHours(section), ...(paidChecks ? { xMostPerDayMicros: paidChecks * POSTS_PER_CHECK * X_POST_MOST_MICROS, postsPerCheck: POSTS_PER_CHECK } : {}) };
      }),
    };
  }

  sourceScheduleRead(id: string) {
    const source = this.store.sourceGet(id);
    const { hours, from } = this.effectiveSchedule(source);
    const next = nextRun(hours, this.now());
    const section = scheduleSection.safeParse(source.connectorId);
    const inheritedHours = section.success ? this.sectionSchedule(section.data).effectiveHours : this.scheduleDefault();
    return { sourceId: source.id, section: source.connectorId, hours: source.schedule, effectiveHours: hours, inheritedHours, from, shared: this.sharedSchedule(source), nextAt: next === null ? null : new Date(next).toISOString() };
  }

  /** Everyone on X is one shared request, so a person there follows X's schedule. */
  private sharedSchedule(source: Source): boolean {
    return source.connectorId === 'x' && this.store.xFeedConfigured();
  }

  scheduleSetDefault(input: unknown) {
    this.store.settingSet(SCHEDULE_DEFAULT, defaultHours.parse(input));
    return this.scheduleStatus();
  }

  scheduleSetSection(section: unknown, input: unknown) {
    const id = scheduleSection.parse(section);
    const hours = scheduleHours.nullable().parse(input);
    if (hours === null) this.store.settingRemove(`${SCHEDULE_SECTION}${id}`);
    else this.store.settingSet(`${SCHEDULE_SECTION}${id}`, hours);
    return this.scheduleStatus();
  }

  sourceScheduleSet(id: string, input: unknown) {
    const hours = scheduleHours.nullable().parse(input);
    const source = this.store.sourceGet(id);
    if (this.sharedSchedule(source)) throw new AccountError('Everyone on X is one shared request, so set this on X\'s page.');
    // Hours here would say something that isn't so: nothing collects a site on a schedule yet.
    if (source.connectorId === 'site') throw new AccountError('A site you sign in to isn\'t collected on a schedule yet. Collect it from its own page.');
    this.store.sourceScheduleSet(id, hours);
    return this.sourceScheduleRead(id);
  }

  /**
   * The most X posts a day a change would have the schedule read, and the most it reads now. Zero when nothing is collected from X.
   * `allowance` says whether the daily allowance limits them, which it does for the shared feed and not for sources read one by one.
   */
  scheduleXPosts(change: { scope: 'default' | 'section' | 'source'; section?: string | undefined; sourceId?: string | undefined; hours: number[] | null }) {
    const { mode } = this.xExposure();
    if (mode === 'none') return { before: 0, after: 0, allowance: false };
    const checks = (hours: readonly number[]) => new Set(hours).size;
    const current = this.sectionSchedule('x').effectiveHours;
    const next = this.xHoursAfter(change);
    if (mode === 'feed') return { before: checks(current) * POSTS_PER_CHECK, after: checks(next) * POSTS_PER_CHECK, allowance: true };
    let before = 0;
    let after = 0;
    for (const source of this.store.enabledSources()) {
      if (source.connectorId !== 'x') continue;
      const posts = Number(source.config.limit) || 10;
      before += posts * checks(source.schedule ?? current);
      after += posts * checks((change.scope === 'source' && change.sourceId === source.id ? change.hours : source.schedule) ?? next);
    }
    return { before, after, allowance: false };
  }

  /** X's hours once a change has been made. */
  private xHoursAfter(change: { scope: 'default' | 'section' | 'source'; section?: string | undefined; hours: number[] | null }): readonly number[] {
    const { effectiveHours, from } = this.sectionSchedule('x');
    if (change.scope === 'section' && change.section === 'x') return change.hours ?? this.scheduleDefault();
    return change.scope === 'default' && from === 'default' ? change.hours ?? [] : effectiveHours;
  }

  /** Whether turning X collection on would bring its weekly follow check back. That's outside the allowance, so it stays on this computer. */
  xCollectingStartsFollowCheck(): boolean {
    const accountId = this.accounts.accountIdentity('x')?.id;
    return accountId !== undefined && this.xFollowCheckStop(accountId) === 'x_collection_off';
  }

  /** The same for adding or resuming someone. With no shared feed, the first person collected is what turns X on. */
  sourceStartsXFollowCheck(connectorId: string): boolean {
    return connectorId === 'x' && !this.store.xFeedConfigured() && this.xCollectingStartsFollowCheck();
  }

  /** Whether a change gives X hours again while it's collecting, which brings its weekly follow check back. */
  scheduleStartsXFollowCheck(change: { scope: 'default' | 'section' | 'source'; section?: string | undefined; hours: number[] | null }): boolean {
    const accountId = this.accounts.accountIdentity('x')?.id;
    return accountId !== undefined && this.xFollowCheckStop(accountId) === 'x_schedule_off' && this.xHoursAfter(change).length > 0;
  }

  /** Every hour something could be due, so the scheduler knows when to look. */
  scheduleHours(): number[] {
    // Always the default too, because account list checks run alongside whatever is due.
    const hours = new Set<number>([...this.scheduleDefault(), ...this.sectionSchedule('x').effectiveHours, ...this.podcasts.hours()]);
    for (const source of this.store.enabledSources()) for (const hour of this.effectiveSchedule(source).hours) hours.add(hour);
    return [...hours].sort((a, b) => a - b);
  }

  scheduleAnyDue(): boolean {
    const now = this.now();
    const shared = this.store.xFeedConfigured();
    return this.podcasts.anyDue() || this.xFeedDue(now, false) || this.collectable().some(source => !(shared && source.connectorId === 'x') && this.sourceDue(source, now));
  }

  /**
   * Everything the schedule does by itself apart from automations, read from where each one is set. It runs nothing and changes nothing.
   * A follow check and the daily clean up only happen inside a refresh, so each one's next time is the first refresh at or after it's due.
   * Home's designs come last: they follow the clock whenever Home is read, so they don't wait for a refresh.
   */
  scheduleOverview(): ScheduledJob[] {
    const now = this.now();
    const iso = (at: number | null) => at === null ? null : new Date(at).toISOString();
    const sorted = (hours: readonly number[]) => [...new Set(hours)].sort((a, b) => a - b);
    const refreshHours = this.scheduleHours();
    const withRefresh = (dueAt: number) => iso(nextRun(refreshHours, Math.max(now, dueAt - 1)));
    const byName = (a: Source, b: Source) => a.name.localeCompare(b.name);
    const items: ScheduledJob[] = [];

    const standard = sorted(this.scheduleDefault());
    items.push({ kind: 'refresh', hours: standard, nextAt: iso(nextRun(standard, now)) });
    const collected = this.collectable();
    const shared = this.store.xFeedConfigured();
    for (const section of SCHEDULE_SECTIONS) {
      const active = section === 'x' ? this.xExposure().mode !== 'none' : collected.some(source => source.connectorId === section);
      if (!active) continue;
      const { effectiveHours, from } = this.sectionSchedule(section);
      const hours = sorted(effectiveHours);
      items.push({ kind: 'section', section, hours, from, nextAt: iso(nextRun(hours, now)) });
    }
    for (const source of [...collected].sort(byName)) {
      if (source.schedule === null || (shared && source.connectorId === 'x')) continue;
      const hours = sorted(source.schedule);
      items.push({ kind: 'source', sourceId: source.id, name: source.name, section: source.connectorId, hours, nextAt: iso(nextRun(hours, now)) });
    }
    for (const source of this.store.enabledSources().filter(source => source.connectorId === 'podcast').sort(byName)) {
      const hours = sorted(this.podcasts.settings(source.id).hours);
      if (hours.length) items.push({ kind: 'downloads', sourceId: source.id, name: source.name, hours, nextAt: iso(nextRun(hours, now)) });
    }

    // A record that can't be read right now is left out, rather than stopping the rest.
    const known = <T>(read: () => T | undefined): T | undefined => { try { return read(); } catch { return undefined; } };
    const follows = (provider: AccountSourceProvider, accountId: string, everyHours: number, stopped: XFollowCheckStop | null) => {
      const status = this.store.reconciliationStatus(provider, accountId, everyHours);
      const dueAt = status.nextCheckAt ? Date.parse(status.nextCheckAt) : now;
      items.push({ kind: 'follows', provider, everyHours, lastAt: status.lastCheckedAt, nextAt: stopped ? null : withRefresh(dueAt), stopped });
    };
    const x = known(() => this.accounts.accountIdentity('x'));
    if (x) follows('x', x.id, this.reconciliationInterval('x'), this.xFollowCheckStop(x.id));
    const youtube = known(() => this.accounts.accountIdentity('youtube'));
    if (youtube) follows('youtube', youtube.id, this.reconciliationInterval('youtube'), null);
    const bluesky = known(() => this.store.blueskyIdentity());
    if (bluesky) follows('bluesky', bluesky.id, 24, null);
    // As in accountReconcileDue, Mastodon's follows are only checked by the schedule once a person has checked them.
    const mastodon = known(() => this.mastodonStatus());
    if (mastodon?.connected && mastodon.account && mastodon.reconciliation.lastCheckedAt) follows('mastodon', mastodon.account.id, 24, null);

    if (this.store.allSources().some(source => this.keepFor(source).keep !== 'all')) {
      const tomorrow = new Date(now);
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(0, 0, 0, 0);
      const swept = this.store.settingGet(RETENTION_SWEPT_ON) === localDate(now);
      items.push({ kind: 'cleanup', lastAt: this.lastSweep()?.at ?? null, nextAt: withRefresh(swept ? tomorrow.getTime() : now) });
    }

    const times = this.homeTimes();
    if (times.length) {
      const names = new Map(this.store.homeDesigns().map(design => [design.id, design.name]));
      const slot = homeSlot(times, now);
      const bySchedule = this.homeInForce().because === 'schedule';
      times.forEach((time, index) => items.push({
        kind: 'home', at: clockLabel(time.at), design: time.design, name: names.get(time.design) ?? '',
        showing: bySchedule && slot?.index === index, nextAt: new Date(nextClock(time.at, now)).toISOString(),
      }));
    }
    return items;
  }

  private keepDefault(): Keep {
    const stored = keepRule.safeParse(this.store.settingGet(RETENTION_DEFAULT));
    return stored.success ? stored.data : DEFAULT_KEEP;
  }

  private sectionKeep(section: ScheduleSection) {
    const stored = keepRule.safeParse(this.store.settingGet(`${RETENTION_SECTION}${section}`));
    return { keep: stored.success ? stored.data : null, effectiveKeep: stored.success ? stored.data : this.keepDefault(), from: stored.success ? 'section' as const : 'default' as const };
  }

  /** What a source keeps under the stored rules, or as if one change had been made to them. */
  private keepFor(source: Source, change?: RetentionChange): { keep: Keep; from: 'source' | 'section' | 'default' } {
    const own = change?.scope === 'source' && change.sourceId === source.id ? change.keep : source.retention;
    if (own !== null) return { keep: own, from: 'source' };
    const section = scheduleSection.safeParse(source.connectorId);
    if (section.success) {
      const chosen = change?.scope === 'section' && change.section === section.data ? change.keep : this.sectionKeep(section.data).keep;
      if (chosen !== null) return { keep: chosen, from: 'section' };
    }
    return { keep: change?.scope === 'default' ? change.keep : this.keepDefault(), from: 'default' };
  }

  /** Everyone on X is one feed, so a person there follows what X keeps. */
  private sharedKeep(source: Source): boolean {
    return source.connectorId === 'x';
  }

  /** Today's selection stays stable, whatever a rule says, and a client in another time zone can store today under its own date. */
  private todayIds(): string[] {
    const today = Date.now();
    return this.store.selectedIdsBetween(localDate(today - DAY_MS), localDate(today + DAY_MS));
  }

  /** The limit a saved item falls under once it's unsaved, which lets it be removed for good. Null if it would stay. */
  savedItemLimit(id: string): number | null {
    const item = this.store.itemGet(id);
    if (!item.saved) return null;
    // Nothing removes what a removed source left behind, because no limit applies to it any more.
    if (this.store.sourceRemoved(item.sourceId)) return null;
    const { keep } = this.keepFor(this.store.sourceGet(item.sourceId));
    return keep === 'all' ? null : keep;
  }

  private lastSweep() {
    const stored = lastSweep.safeParse(this.store.settingGet(RETENTION_LAST));
    return stored.success ? stored.data : null;
  }

  retentionStatus() {
    const backups = this.backupList().items.filter(file => file.kind === 'library');
    const { items, saved } = this.store.itemTotals();
    const own = this.store.ownRules();
    return {
      default: { keep: this.keepDefault() },
      // Everyone on X is one feed, so nobody there has a rule of their own.
      sections: SCHEDULE_SECTIONS.map(section => ({ id: section, ...this.sectionKeep(section), sourcesWithOwn: section === 'x' ? 0 : own.get(section)?.keep ?? 0, stored: this.store.itemTotals({ connectorId: section }) })),
      storage: { ...this.store.libraryBytes(), items, saved, backups: backups.length, backupBytes: backups.reduce((total, file) => total + file.bytes, 0) },
      lastSweep: this.lastSweep(),
    };
  }

  sourceRetentionRead(id: string) {
    const source = this.store.sourceGet(id);
    const section = scheduleSection.safeParse(source.connectorId);
    const { keep, from } = this.keepFor(source);
    return { sourceId: source.id, section: source.connectorId, keep: source.retention, effectiveKeep: keep, inheritedKeep: section.success ? this.sectionKeep(section.data).effectiveKeep : this.keepDefault(), from, shared: this.sharedKeep(source), stored: this.store.itemTotals({ sourceId: source.id }) };
  }

  /** What a change would remove from this library. Changes nothing. */
  retentionPreview(input: unknown) {
    const change = retentionChange.parse(input);
    const now = this.now();
    let before: Keep;
    let after: Keep;
    let own: Keep | null;
    if (change.scope === 'default') { before = this.keepDefault(); after = change.keep; own = before; }
    else if (change.scope === 'section') { ({ keep: own, effectiveKeep: before } = this.sectionKeep(change.section)); after = change.keep ?? this.keepDefault(); }
    else {
      const source = this.store.sourceGet(change.sourceId);
      if (this.sharedKeep(source)) throw new AccountError('Everyone on X is one feed, so set this on X\'s page.');
      own = source.retention;
      before = this.keepFor(source).keep;
      after = this.keepFor(source, change).keep;
    }
    // A number of its own stays in force whatever changes above it, so it counts as keeping less, even if it's longer than what it follows today.
    const less = keepsLess(before, after) || (own === null && typeof change.keep === 'number');
    let removes = 0;
    let paidPosts = false;
    if (less) {
      const today = this.todayIds();
      for (const source of this.store.allSources()) {
        const was = this.keepFor(source).keep;
        const will = this.keepFor(source, change).keep;
        if (will === 'all' || will === was) continue;
        const count = this.store.itemsRemovable(source.id, keepCutoff(will, now), new Date(now).toISOString(), today);
        removes += count;
        if (count && source.connectorId === 'x') paidPosts = true;
      }
    }
    return { before, after, keepsLess: less, removes, backupFirst: this.removalBackupDue(removes) !== null, paidPosts };
  }

  /** Makes a change, and removes what it says should go. Removing more than the caller agreed to, inheriting a different effective keep rule than previewed, or turning a non-removal approval into a tightening change is refused atomically. */
  async retentionSet(input: unknown, agreedRemovals = 0, options: { expectedAfter?: Keep; onThisComputer?: boolean; allowKeepsLess?: boolean } = {}) {
    const change = retentionChange.parse(input);
    const onThisComputer = options.onThisComputer ?? true;
    const check = () => {
      const preview = this.retentionPreview(change);
      if (!onThisComputer && preview.keepsLess) {
        throw new ThisComputerOnlyError('Keeping less removes stored items, so it can only be changed on this computer.');
      }
      if (options.allowKeepsLess === false && preview.keepsLess) {
        throw new StaleStateError('This change would now keep less than before. Review a fresh removal confirmation before saving.');
      }
      if (options.expectedAfter !== undefined && preview.after !== options.expectedAfter) {
        throw new StaleStateError('The effective keep rule changed before you saved. Review what it keeps, then save again.');
      }
      if (preview.removes > agreedRemovals) throw new AccountError(`That would remove ${preview.removes.toLocaleString('en-US')} stored ${preview.removes === 1 ? 'item' : 'items'}, so nothing changed. Check what it would remove, then agree to that number.`);
      return preview;
    };
    // Before the rule changes, so a failed backup leaves everything as it was.
    await this.removalBackup(check().removes);
    // Re-check inside the write transaction so a concurrent default-retention change can never slip through unconfirmed.
    const { removed, keepsLess: didKeepLess } = this.store.atomically(() => {
      const preview = check();
      const count = preview.keepsLess ? this.removeItems(this.store.allSources().filter(source => this.keepFor(source).keep !== this.keepFor(source, change).keep), change) : 0;
      if (change.scope === 'default') this.store.settingSet(RETENTION_DEFAULT, change.keep);
      else if (change.scope === 'source') this.store.sourceRetentionSet(change.sourceId, change.keep);
      else if (change.keep === null) this.store.settingRemove(`${RETENTION_SECTION}${change.section}`);
      else this.store.settingSet(`${RETENTION_SECTION}${change.section}`, change.keep);
      return { removed: count, keepsLess: preview.keepsLess };
    });
    if (didKeepLess) this.finishRemoval(removed);
    return { ...(change.scope === 'source' ? this.sourceRetentionRead(change.sourceId) : this.retentionStatus()), removed };
  }

  /** What removing a source would do. Changes nothing. */
  sourceRemovalPreview(id: string) {
    const source = this.store.sourceGet(id);
    const { items, saved } = this.store.itemTotals({ sourceId: source.id });
    const removes = items - saved;
    return { sourceId: source.id, removes, saved, backupFirst: this.removalBackupDue(removes) !== null, paidPosts: removes > 0 && source.connectorId === 'x', managedBy: this.store.sourceManagedBy(source.id) };
  }

  /** Takes a source out of the library, with what it collected except what was saved. Removing more than was agreed to or removing a recreated source when expectedCreatedAt mismatches is refused. */
  async sourceRemove(id: string, agreedRemovals = 0, expectedCreatedAt?: string) {
    const agreed = () => {
      const source = this.store.sourceGet(id);
      if (expectedCreatedAt !== undefined && source.createdAt !== expectedCreatedAt) {
        throw new StaleStateError('This source changed since you added it, so nothing was removed.');
      }
      const preview = this.sourceRemovalPreview(id);
      if (preview.removes > agreedRemovals) throw new AccountError(`That would remove ${preview.removes.toLocaleString('en-US')} stored ${preview.removes === 1 ? 'item' : 'items'}, so nothing changed. Check what it would remove, then agree to that number.`);
      return preview;
    };
    await this.removalBackup(agreed().removes);
    // The backup takes a moment, and more can arrive or another window can replace the source while it runs.
    const { saved, removed } = this.store.atomically(() => {
      const { saved } = agreed();
      const removed = this.store.sourceRemove(id, new Date(this.now()).toISOString());
      return { saved, removed };
    });
    this.compactIfWorthwhile(removed);
    this.podcasts.cleanFiles();
    try { this.faces.forget(id); } catch { /* Only a cached picture, which is never served for a removed source. */ }
    return { removed, saved };
  }

  /** Takes one item out of the library, and remembers it, so a refresh can't bring it back. */
  async itemRemove(id: string) {
    const item = this.store.itemGet(id);
    await this.removalBackup(1);
    this.store.itemRemove(item, new Date(this.now()).toISOString());
    this.podcasts.cleanFiles();
    return { removed: 1 };
  }

  /** What the rules as they stand would remove right now. */
  retentionSweepPreview() {
    const now = this.now();
    const today = this.todayIds();
    const sources = this.store.allSources().flatMap(source => {
      const { keep } = this.keepFor(source);
      const removes = keep === 'all' ? 0 : this.store.itemsRemovable(source.id, keepCutoff(keep, now), new Date(now).toISOString(), today);
      return removes ? [{ sourceId: source.id, removes }] : [];
    });
    return { removes: sources.reduce((total, source) => total + source.removes, 0), sources };
  }

  /** Applies the rules as they stand. It all happens or none of it does. */
  async retentionSweep() {
    // What ages out day by day under a rule someone agreed to is routine, however much it is, so it never counts as a large one.
    if (this.retentionSweepPreview().removes > 0) await this.removalBackup(1);
    const result = this.finishRemoval(this.store.atomically(() => this.removeItems(this.store.allSources())));
    this.store.settingSet(RETENTION_SWEPT_ON, localDate(this.now()));
    return result;
  }

  /** Once a day, as part of a scheduled refresh. A failure removes nothing, and tries again next time. */
  private async retentionSweepDue() {
    if (this.store.settingGet(RETENTION_SWEPT_ON) === localDate(this.now())) return null;
    try {
      return await this.retentionSweep();
    } catch {
      // If the library itself is the problem, this fails too, and the refresh still reports what it collected.
      try { this.store.settingSet(RETENTION_LAST, { at: new Date(this.now()).toISOString(), removed: 0, failed: true }); } catch { /* See above. */ }
      return { removed: 0, compacted: false, failed: true };
    }
  }

  /**
   * Whether this many going calls for a copy first. The first removal, and one after a long gap, make one that's kept.
   * A large one makes an automatic copy, unless there's one from the last day.
   */
  private removalBackupDue(removes: number): 'kept' | 'automatic' | null {
    if (removes < 1) return null;
    if (this.store.settingGet(RETENTION_BACKED_UP) === undefined) return 'kept';
    if (this.copiedWithinADay()) return null;
    const last = this.lastSweep();
    if (last !== null && this.now() - Date.parse(last.at) > BACKUP_AFTER_GAP_MS) return 'kept';
    return removes >= LARGE_REMOVAL ? 'automatic' : null;
  }

  /** A library that was set aside for a restore or an upgrade, or an empty placeholder, isn't a usable copy of this library. */
  private copiedWithinADay(): boolean {
    let files: BackupFile[];
    // Making one says what's wrong with the folder.
    try { files = listBackups(this.dataPath); } catch { return false; }
    return files.some(file => {
      const age = this.now() - Date.parse(file.createdAt);
      return file.kind === 'library'
        && !file.name.startsWith('fn-internet-before-')
        && age >= 0
        && age < DAY_MS
        && isUsableSqliteBackup(file.path);
    });
  }

  private async removalBackup(removes: number): Promise<void> {
    const due = this.removalBackupDue(removes);
    if (!due) return;
    const { name } = await this.backupCreate(undefined, due === 'automatic' ? { automatic: true } : undefined);
    if (due === 'kept') this.store.settingSet(RETENTION_BACKED_UP, name);
  }

  private removeItems(sources: Source[], change?: RetentionChange): number {
    const at = this.now();
    const now = new Date(at).toISOString();
    const today = this.todayIds();
    let removed = 0;
    for (const source of sources) {
      const { keep } = this.keepFor(source, change);
      if (keep !== 'all') removed += this.store.itemsRemove(source.id, keepCutoff(keep, at), now, today);
    }
    return removed;
  }

  private compactIfWorthwhile(removed: number): boolean {
    const { fileBytes, freeBytes } = this.store.libraryBytes();
    return removed > 0 && freeBytes >= COMPACT_MIN_BYTES && freeBytes >= fileBytes * COMPACT_MIN_SHARE && this.store.compact();
  }

  private finishRemoval(removed: number) {
    this.podcasts.cleanFiles();
    const compacted = this.compactIfWorthwhile(removed);
    this.store.settingSet(RETENTION_LAST, { at: new Date(this.now()).toISOString(), removed });
    return { removed, compacted };
  }

  private async collect(chosen: Source[], includeXFeed: boolean, run: CollectionRun, progress: RefreshProgress | null = null, alreadyPlanned = false): Promise<SyncResult[]> {
    let sources = chosen;
    const sharedX = this.store.xFeedConfigured() && includeXFeed;
    if (!alreadyPlanned) this.store.atomically(() => this.store.collection.plan(run, sharedX ? chosen.filter(source => source.connectorId !== 'x') : chosen));
    const results: SyncResult[] = [];
    // Several can be fetching at once. The progress names the one started last that's still going.
    const active: { name: string; section: string }[] = [];
    const starting = (name: string, section: string) => {
      const entry = { name, section };
      active.push(entry);
      if (progress) progress.current = entry;
      return entry;
    };
    const done = (result: SyncResult, section: string, entry?: { name: string; section: string }) => {
      results.push(result);
      if (entry) active.splice(active.indexOf(entry), 1);
      if (!progress) return;
      progress.current = active.at(-1) ?? null;
      progress.done += 1;
      progress.inserted += result.inserted;
      if (result.status === 'error') progress.failed += 1;
      const part = progress.sections[section];
      if (part) part.done += 1;
      progress.recent.unshift({ sourceId: result.sourceId === 'x-home' ? null : result.sourceId, name: result.sourceName, section, status: result.status === 'skipped' ? 'waited' : result.status, inserted: result.inserted, ...(result.error ? { error: result.error } : {}) });
      if (progress.recent.length > RECENT_STEPS) progress.recent.length = RECENT_STEPS;
    };
    if (sharedX) {
      const fetching = starting('X following feed', 'x');
      const collected = await this.collectX({}, run, chosen.filter(source => source.connectorId === 'x'));
      active.splice(active.indexOf(fetching), 1);
      const result: SyncResult = {sourceId:'x-home',sourceName:'X following feed',status:collected.status==='ok'?'ok':collected.status==='error'?'error':'skipped',fetched:collected.fetched,inserted:collected.inserted,...('error' in collected ? {error:collected.error} : {})};
      // X's shared request not running, because it's off or not due, isn't part of this refresh, so it comes off the count.
      if (result.status === 'skipped') {
        results.push(result);
        if (progress) {
          progress.current = null; progress.total -= progress.sections.x?.total ?? 0; delete progress.sections.x;
          // X is on and was left out anyway, which looks like nothing happened unless the list says why.
          const reason = 'reason' in collected ? collected.reason : undefined;
          if (reason === 'cooldown' || reason === 'budget_exhausted' || reason === 'busy') {
            const tried = reason === 'cooldown' ? this.xFeed().lastAttemptAt : null;
            progress.recent.unshift({ sourceId: null, name: 'X following feed', section: 'x', status: 'waited', inserted: 0, waiting: { reason, ...(tried ? { until: new Date(Date.parse(tried) + X_COOLDOWN_MS).toISOString() } : {}) } });
          }
        }
      } else done(result, 'x');
      sources = sources.filter(source=>source.connectorId!=='x');
    }
    let onlineAt = -Infinity;
    let offlineProbe: Promise<boolean> | null = null;
    const failedHostsSinceOnline = new Set<string>();
    // Coalesced mid-refresh reach probe with a short throttle, bypassed immediately if >=2 distinct hosts fail.
    const wentOffline = async (failedHost?: string | null) => {
      if (this.cutOff.has(run)) return true;
      if (failedHost) failedHostsSinceOnline.add(failedHost);
      if (this.now() - onlineAt < ONLINE_FOR_MS && failedHostsSinceOnline.size < 2) return false;
      if (offlineProbe) return offlineProbe;
      offlineProbe = (async () => {
        if (await this.looksOffline([], failedHostsSinceOnline)) this.cutOff.add(run);
        else {
          onlineAt = this.now();
          failedHostsSinceOnline.clear();
        }
        return this.cutOff.has(run);
      })().finally(() => { offlineProbe = null; });
      return offlineProbe;
    };
    const slowedDown = new Map<string, CollectionReason>();
    // By kind, how many sources that worked last time have failed in a row. One that was already failing says nothing about the service.
    const failing = new Map<string, number>();
    this.credentials.unlockSoon();
    const followed = new Map<string, ReadonlySet<string> | undefined>();
    const followingFor = (connectorId: string) => {
      if (!followed.has(connectorId)) {
        const mastodon = connectorId === 'mastodon' ? this.channels.mastodonAccount() : null;
        const owner = mastodon ? mastodonOwner(mastodon) : connectorId === 'bluesky' ? this.store.blueskyIdentity()?.id : undefined;
        const self = mastodon ? mastodon.id : owner;
        followed.set(connectorId, owner && self ? new Set([self, ...this.store.followingIds(connectorId as AccountSourceProvider, owner)]) : undefined);
      }
      return followed.get(connectorId);
    };
    // A few at once in each lane, and no more, so no service or publisher is asked harder than one source at a time would,
    // only sooner. Within a lane they start in order, so whoever waited longest still goes first.
    const one = async (source: Source) => {
      const result: SyncResult = { sourceId: source.id, sourceName: source.name, status: 'skipped', fetched: 0, inserted: 0 };
      const section = source.connectorId;
      const wait = (reason: CollectionReason) => {
        this.store.collection.finish(run.id, source.id, reason, this.now());
        done(result, section);
      };
      // A person stopped this refresh. Anyone left stays due, and goes first next time.
      if (progress?.stopping) return wait('stopped');
      if (this.cutOff.has(run)) return wait('offline');
      // The service is down or asked to slow down. Anyone left stays due, and goes first next time. One already being
      // asked when that was learned finishes as it would have.
      const held = slowedDown.get(source.connectorId);
      if (held) return wait(held);
      const locked = this.credentials.locked();
      if (locked && this.needsKey(source)) return wait('credentials_locked');
      const token = randomUUID();
      const usedSecrets = new Set<string>();
      if (!this.store.acquireSync(source.id, token, new Date(this.now()), (this.connectors.get(source.connectorId)?.syncDeadlineMs ?? 0) + 60_000)) {
        return wait(this.store.sourceRemoved(source.id) || !this.store.sourceGet(source.id).enabled ? 'paused' : 'busy');
      }
      this.store.collection.started(run.id, source.id);
      const fetching = starting(source.name, section);
      let failureReason: CollectionReason = 'failed';
      try {
        // Another process may have refreshed this source while we awaited an earlier one.
        const currentSource = this.store.sourceGet(source.id);
        const connector = this.connectors.get(currentSource.connectorId);
        if (!connector) throw new Error('Connector unavailable. Install the matching application version or disable this source.');
        const accessToken = locked ? undefined : ['x', 'youtube'].includes(connector.id) ? await this.accounts.accessToken(connector.id as AccountProvider) : connector.id === 'mastodon' ? this.credentials.get('mastodon.accessToken') : undefined;
        if (accessToken) usedSecrets.add(accessToken);
        const permitted = new Set((connector.credentials ?? []).map(entry => entry.id));
        const credential = (id: string) => {
          if (locked || !permitted.has(id as CredentialDefinition['id'])) return undefined;
          const secret = this.credentials.get(id);
          if (secret) usedSecrets.add(secret);
          return secret;
        };
        for (const entry of connector.credentials ?? []) {
          if (entry.required && !accessToken && !credential(entry.id)) {
            failureReason = 'credentials_required';
            throw new Error(`Set up ${entry.label} in Settings.`);
          }
        }
        const signal = AbortSignal.timeout(connector.syncDeadlineMs ?? 30_000);
        const batch = await connector.sync(currentSource, {
          signal,
          credential,
          accessToken,
          instance: connector.id === 'mastodon' ? this.channels.mastodonAccount()?.instance : undefined,
          following: followingFor(connector.id),
        });
        signal.throwIfAborted();
        const passed = batch.passed === undefined ? undefined : z.array(z.string().min(1).max(2_048)).max(MOST_BATCH).parse(batch.passed);
        if (batch.slowedDown) slowedDown.set(source.connectorId, 'rate_limit_wait');
        const keep = this.keepFor(currentSource).keep;
        const rows = z.array(z.unknown()).max(MOST_BATCH).parse(batch.items);
        // A feed's batch stands or falls together, so its cursor can't move past something it couldn't store. Social posts have no such cursor, and they come back.
        const usable = rows.flatMap(row => {
          if (!row || typeof row !== 'object' || !('post' in row)) return [incomingItem.parse(row)];
          const item = usableItem(row);
          return item ? [item] : [];
        });
        // Nothing usable from something that sent posts is the connector's problem, and shouldn't pass for an empty feed.
        if (rows.length && !usable.length) incomingItem.parse(rows[0]);
        const items = usable.map(item => ({
          ...item, publishedAt: item.publishedAt ? new Date(item.publishedAt).toISOString() : undefined,
        }));
        const kept = items.filter(item => withinKeep(keep, item.publishedAt, this.now()));
        const cursor = batch.cursor === undefined ? undefined : z.record(z.string(), z.unknown()).parse(batch.cursor);
        const artwork = batch.imageUrl === undefined ? undefined : imageUrl(batch.imageUrl);
        if (batch.imageUrl !== undefined && !artwork) throw new Error('Connector returned an invalid image URL.');
        // A picture that doesn't pass is left out, since a person's posts are still worth keeping without it.
        const avatar = batch.avatarUrl === undefined ? undefined : imageUrl(batch.avatarUrl);
        const found = batch.examined === undefined ? rows.length : z.number().int().min(rows.length).max(MOST_BATCH).parse(batch.examined);
        const counts = collectionCounts(found);
        counts.excluded = found - usable.length;
        counts.outsideRetention = items.length - kept.length;
        const insertedIds: string[] = [];
        const inserted = this.store.commitSync(currentSource, token, { items: kept, cursor, notModified: batch.notModified, incomplete: batch.incomplete, slowedDown: batch.slowedDown, imageUrl: artwork, ...(avatar ? { avatarUrl: avatar } : {}),
          ...(passed ? { passed } : {}),
          ...(source.connectorId === 'podcast' && batch.podcastDiscovery !== undefined ? { podcastDiscovery: showCredits.parse(batch.podcastDiscovery) } : {}) }, run, counts, this.now(),
          ids => this.podcasts.queueFromRefresh(source.id, ids, currentSource.lastSyncedAt), insertedIds);
        if (source.connectorId === 'rss' && insertedIds.length > 0) {
          try { await this.enrichRssFullText(currentSource, insertedIds); } catch { /* Feed items are already safely saved. */ }
        }
        failing.delete(source.connectorId);
        done({ ...result, status: 'ok', fetched: items.length, inserted }, section, fetching);
      } catch (error) {
        if (error instanceof ProviderBusyError) slowedDown.set(source.connectorId, 'rate_limit_wait');
        failureReason = collectionFailure(error, failureReason);
        // This computer's own connection went, which says nothing about the source, so it's due as if it was never tried.
        // For legacy per-source X, ONLY neverConnected may put back (a timeout or drop may have already billed X).
        const mayPutBack = source.connectorId === 'x'
          ? neverConnected(error)
          : (neverConnected(error) || failureReason === 'timeout' || isNetworkDrop(error));
        if (mayPutBack && await wentOffline(hostOf(source))) {
          this.store.atomically(() => {
            this.store.syncPutBack(source.id, token, source.lastAttemptAt);
            this.store.collection.finish(run.id, source.id, 'offline', this.now());
          });
          return done(result, section, fetching);
        }
        if (ONE_SERVICE.has(source.connectorId) && source.lastError === null) {
          const inARow = (failing.get(source.connectorId) ?? 0) + 1;
          failing.set(source.connectorId, inARow);
          // The rest stay due, and go first next time.
          if (inARow >= DOWN_AFTER && !slowedDown.has(source.connectorId)) slowedDown.set(source.connectorId, 'service_wait');
        }
        const message = this.credentials.redact(error instanceof ProviderBusyError ? 'This service asked to slow down, so the rest waits for the next refresh.' : error instanceof z.ZodError ? 'Connector returned invalid content; existing items were preserved.'
          : networkWords(error) ?? (error instanceof Error ? error.message : 'Sync failed. Retry this source.'), usedSecrets).slice(0, 500);
        this.store.atomically(() => {
          this.store.syncError(source.id, token, message);
          this.store.collection.finish(run.id, source.id, failureReason, this.now());
        });
        done({ ...result, status: 'error', error: message }, section, fetching);
      }
    };
    const lanes = new Map<string, Source[]>();
    for (const source of sources) {
      const lane = laneOf(source.connectorId);
      if (!lanes.has(lane)) lanes.set(lane, []);
      lanes.get(lane)!.push(source);
    }
    // Something that isn't a source's own failure, such as the library refusing a write, stops every lane from starting
    // another, and is thrown once the ones on their way have finished, so nothing is still writing after this returns.
    let broken: { error: unknown } | null = null;
    await Promise.all([...lanes].flatMap(([lane, queue]) => Array.from({ length: Math.min(AT_ONCE[lane] ?? 1, queue.length) }, async () => {
      for (let next = queue.shift(); next && !broken; next = queue.shift()) {
        try { await one(next); } catch (error) { broken ??= { error }; }
      }
    })));
    if (chosen.some(source => source.connectorId === 'podcast')) this.store.podcasts.finishReleases(run.id);
    if (broken) throw (broken as { error: unknown }).error;
    // Results come back in the order the sources were given, whatever order they finished in. X's shared feed is first.
    const order = new Map(sources.map((source, index) => [source.id, index]));
    return results.sort((a, b) => (order.get(a.sourceId) ?? -1) - (order.get(b.sourceId) ?? -1));
  }

  itemList(query: ItemQuery = {}, digest?: PodcastDigestWindow, options?: { summariesOnly?: boolean }): ItemPage {
    const { after, since, until, ...parsed } = pagination.extend({
      sourceId: z.string().min(1).optional(), unread: z.boolean().optional(), saved: z.boolean().optional(),
      connectorId: z.string().min(1).max(100).optional(),
      connectorIds: z.array(z.string().min(1).max(100)).max(20).optional(),
      folder: folderFilterValue.optional(),
      author: z.string().trim().min(1).max(120).optional(),
      since: isoDateValue.optional(),
      until: isoDateValue.optional(),
      query: z.string().trim().min(1).max(200).optional(),
      after: z.string().min(1).max(400).transform((text, context) => {
        const position = readItemPosition(text);
        if (!position) context.addIssue({ code: 'custom', message: 'That after value isn\'t one a list of items returned. Start again without it.' });
        return position ?? z.NEVER;
      }).optional(),
    }).strict().parse(query);
    const normalizedSince = since === undefined ? undefined : normalizeIsoBound(since, false);
    const normalizedUntil = until === undefined ? undefined : normalizeIsoBound(until, true);
    const bounds = { ...(normalizedSince !== undefined ? { since: normalizedSince } : {}), ...(normalizedUntil !== undefined ? { until: normalizedUntil } : {}) };
    const summariesOnly = options?.summariesOnly ? { summariesOnly: true } : {};
    return this.store.itemList(after ? { ...parsed, ...bounds, ...summariesOnly, after } : { ...parsed, ...bounds, ...summariesOnly }, digest);
  }

  /** A digest can open or cite only an episode its own list would return, even if the show was just removed. */
  digestIncludes(digest: PodcastDigestWindow, id: string): boolean {
    return this.store.digestIncludes(digest, id);
  }

  /** Chats and proposals for the agent, which is the only caller. */
  agentStore(): Store {
    return this.store;
  }

  get dataDirectory(): string {
    return this.dataPath;
  }

  enabledSourceCount(): number {
    return this.store.enabledSources().length;
  }

  /** Off until a person turns it on, and no tool can. */
  sendingStatus() {
    return this.channels.status();
  }

  sendingSet(input: unknown) {
    return this.channels.set(input);
  }

  sendingConnectMastodon(input: unknown) {
    const { instance } = z.object({ instance: z.string().max(253) }).strict().parse(input);
    return this.channels.connectMastodon(instance);
  }

  /** What the allowance counted over the last week and month through today, which includes a failed request's kept reservation. It's the app's own count, not X's bill. */
  private xSpent(accountId: string): { last7DaysMicros: number; last30DaysMicros: number } {
    const today = budgetDay(this.now());
    const since = (days: number) => this.store.xSpentSince(accountId, budgetDay(this.now() - (days - 1) * DAY_MS), today);
    return { last7DaysMicros: since(7), last30DaysMicros: since(30) };
  }

  /** X's state with no posts or people in it, for reading where those are not shared. */
  xAllowance() {
    const account = this.accountStatus().items.find(item => item.provider === 'x')!;
    const accountId = account.account?.id ?? '';
    const state = this.store.xFeedState(accountId);
    const people = this.store.xSources(accountId);
    const { favorites, ...settings } = state.settings;
    return { connected: account.connected, settings, favorites: favorites.length, budget: this.store.xBudget(accountId, this.now()),
      spent: this.xSpent(accountId),
      people: people.length, peopleCollected: people.filter(person => person.enabled).length, lastCheckedAt: state.lastCheckedAt, lastAttemptAt: state.lastAttemptAt, lastError: state.lastError };
  }

  /** What a refresh of these sources could read from X, which charges per post. */
  xExposure(sourceId?: string): { mode: 'none' | 'feed' | 'per_source'; posts: number } {
    const sources = sourceId ? [this.store.sourceGet(sourceId)] : this.store.enabledSources();
    if (this.store.xFeedConfigured() && (!sourceId || sources[0]?.connectorId === 'x')) {
      return this.xAllowance().settings.enabled ? { mode: 'feed', posts: POSTS_PER_CHECK } : { mode: 'none', posts: 0 };
    }
    const paid = sources.filter(source => source.connectorId === 'x');
    return paid.length ? { mode: 'per_source', posts: paid.reduce((sum, source) => sum + (Number(source.config.limit) || 10), 0) } : { mode: 'none', posts: 0 };
  }

  private withNoteAudio(note: Note): Note {
    return this.briefingAudio.meta(note.id, noteTextDigest(note.title, note.body)) ? { ...note, hasAudio: true } : note;
  }

  noteList(query: unknown = {}): PositionedPage<Note> {
    const { query: text, limit, offset, after } = z.object({ query: z.string().trim().min(1).max(200).optional(), limit: z.number().int().min(1).max(100).default(50), offset: z.number().int().min(0).max(1_000_000).default(0), after: afterField })
      .strict().refine(value => !(value.after && value.query !== undefined), { message: 'Search results page by offset only.', path: ['after'] }).parse(query);
    const terms = text === undefined ? null : searchTerms(text);
    if (terms?.length === 0) return { items: [], total: 0, limit, offset, nextOffset: null, nextAfter: null };
    const page = this.store.noteList({ terms, limit, offset, ...(after ? { after } : {}) });
    return { ...page, items: page.items.map(note => this.withNoteAudio(note)) };
  }

  searchPodcastTranscripts(input: unknown) { return searchPodcastTranscripts(this.store, input); }

  /** Searches items, transcripts, notes, and chats at once, and returns ranked passages. Only the library on this computer. */
  libraryResearch(input: unknown, options: ResearchOptions = {}): LibraryResearch {
    return researchLibrary(this.store, researchInput.parse(input), options);
  }

  noteRead(id: string): Note {
    const note = this.store.noteFind(id);
    if (!note) throw new Error('Note not found.');
    return this.withNoteAudio(note);
  }

  noteSave(input: unknown, createdBy: Note['createdBy']): Note {
    const { id, title, body } = noteInput.parse(input);
    const now = new Date(this.now()).toISOString();
    if (id === undefined) return this.store.noteAdd({ id: randomUUID(), title, body, createdBy, createdAt: now, updatedAt: now });
    if (!this.store.noteChange(id, { title, body, createdBy, now })) throw new Error('Note not found.');
    // Replacing a note's text invalidates any in-flight or saved audio briefing from the old text.
    this.bumpNoteAudioEpoch(id);
    this.briefingAudio.remove(id);
    return this.noteRead(id);
  }

  noteDelete(id: string): void {
    if (!this.store.noteRemove(id)) throw new Error('Note not found.');
    this.bumpNoteAudioEpoch(id);
    this.briefingAudio.remove(id);
  }

  /** Web search providers that have an API key saved on this computer (presence check only; never decrypts values). */
  configuredSearchProviders(): KeyedSearchProvider[] {
    if (this.credentials.locked()) return [];
    const available: KeyedSearchProvider[] = [];
    for (const id of KEYED_SEARCH_PROVIDERS) {
      try { if (this.credentials.status(keyProvider(id).credentialId).configured) available.push(id); } catch { /* Unreadable key is skipped. */ }
    }
    return available;
  }

  /** Whether explicitly requested web searches or browser opens may run immediately without a confirmation card (both off by default). */
  webSearchSettings(): WebSearchSettings {
    const raw = this.store.settingGet(WEB_SEARCH_SETTINGS_KEY) as Partial<WebSearchSettings> | undefined;
    return {
      skipConfirmation: raw?.skipConfirmation === true,
      skipBrowserConfirmation: raw?.skipBrowserConfirmation === true,
    };
  }

  /** Updates the host-only web search and browser confirmation preferences. Never offered to a model or paired device. */
  webSearchSettingsUpdate(input: unknown): WebSearchSettings {
    const parsed = webSearchSettingsInput.parse(input);
    const current = this.webSearchSettings();
    const next: WebSearchSettings = {
      skipConfirmation: parsed.skipConfirmation ?? current.skipConfirmation,
      skipBrowserConfirmation: parsed.skipBrowserConfirmation ?? current.skipBrowserConfirmation,
    };
    this.store.settingSet(WEB_SEARCH_SETTINGS_KEY, next);
    return next;
  }

  /** Speech providers that have an API key saved on this computer (presence check only; never decrypts values). */
  speechProvidersConfigured(): SpeechProvider[] {
    if (this.credentials.locked()) return [];
    const available: SpeechProvider[] = [];
    for (const [id, cred] of [['openai', 'openai.apiKey'], ['elevenlabs', 'elevenlabs.apiKey']] as const) {
      try { if (this.credentials.status(cred).configured) available.push(id); } catch { /* Unreadable key is skipped. */ }
    }
    return available;
  }

  /** Saved read-aloud preferences (provider, voices, model, and speed). System voice URI lives per-device in the window. */
  speechSettings(): SpeechSettings {
    const raw = this.store.settingGet(SPEECH_SETTINGS_KEY) as Partial<SpeechSettings> | undefined;
    const provider: ReadAloudProvider = raw?.provider === 'openai' || raw?.provider === 'elevenlabs' ? raw.provider : 'system';
    const openaiVoice = typeof raw?.openaiVoice === 'string' && (OPENAI_TTS_VOICES as readonly string[]).includes(raw.openaiVoice)
      ? raw.openaiVoice
      : OPENAI_DEFAULT_VOICE;
    const elevenlabsVoice = typeof raw?.elevenlabsVoice === 'string' && ELEVENLABS_VOICE_PATTERN.test(raw.elevenlabsVoice)
      ? raw.elevenlabsVoice
      : ELEVENLABS_DEFAULT_VOICE;
    const presetName = ELEVENLABS_PRESET_VOICES.find(entry => entry.id === elevenlabsVoice)?.name ?? null;
    const elevenlabsVoiceName = typeof raw?.elevenlabsVoiceName === 'string' && raw.elevenlabsVoiceName.trim()
      ? raw.elevenlabsVoiceName.trim().slice(0, 80)
      : presetName;
    const elevenlabsModel = typeof raw?.elevenlabsModel === 'string' && ELEVENLABS_MODEL_PATTERN.test(raw.elevenlabsModel)
      ? raw.elevenlabsModel
      : ELEVENLABS_DEFAULT_MODEL;
    const rawMult = raw?.elevenlabsModelCostMultiplier;
    const elevenlabsModelCostMultiplier = typeof rawMult === 'number' && Number.isFinite(rawMult) && rawMult >= 0.1 && rawMult <= 4
      ? Math.round(rawMult * 100) / 100
      : defaultElevenLabsCostMultiplier(elevenlabsModel);
    const speed = typeof raw?.speed === 'number' && Number.isFinite(raw.speed) && raw.speed >= 0.5 && raw.speed <= 2.5
      ? Math.round(raw.speed * 100) / 100
      : 1;
    const skipConfirmation = raw?.skipConfirmation === true;
    return { provider, openaiVoice, elevenlabsVoice, elevenlabsVoiceName, elevenlabsModel, elevenlabsModelCostMultiplier, speed, skipConfirmation };
  }

  speechSettingsView(): SpeechSettingsView {
    const current = this.speechSettings();
    const maxPerThousand = (0.30 * current.elevenlabsModelCostMultiplier).toFixed(2);
    const multLabel = `${Number(current.elevenlabsModelCostMultiplier.toFixed(2))}× credits`;
    return {
      ...current,
      providers: this.speechProvidersConfigured(),
      openaiVoices: OPENAI_TTS_VOICE_LIST,
      elevenlabsPresets: ELEVENLABS_PRESET_VOICES,
      elevenlabsModelPresets: ELEVENLABS_PRESET_MODELS,
      pricing: {
        system: 'Free, using voices on this computer',
        openai: 'OpenAI Realtime (gpt-realtime-2.1-mini): $0.60/1M text in, $20/1M audio out (at most ~$0.09 per clip) via OpenAI API key',
        elevenlabs: `Up to ~$${maxPerThousand} per 1,000 characters (${multLabel}) via ElevenLabs API key`,
      },
    };
  }

  speechSettingsSet(input: unknown): SpeechSettingsView {
    const patch = z.strictObject({
      provider: z.enum(['system', 'openai', 'elevenlabs']).optional(),
      openaiVoice: z.string().trim().min(1).max(40).optional(),
      elevenlabsVoice: z.string().trim().min(1).max(60).optional(),
      elevenlabsVoiceName: z.string().trim().max(80).nullable().optional(),
      elevenlabsModel: z.string().trim().min(2).max(64).optional(),
      elevenlabsModelCostMultiplier: z.number().min(0.1).max(4).optional(),
      speed: z.number().min(0.5).max(2.5).optional(),
      skipConfirmation: z.boolean().optional(),
    }).parse(input);
    const current = this.speechSettings();
    if (patch.openaiVoice !== undefined && !(OPENAI_TTS_VOICES as readonly string[]).includes(patch.openaiVoice)) {
      throw new AccountError(`Choose one of OpenAI's voices: ${OPENAI_TTS_VOICES.join(', ')}.`);
    }
    if (patch.elevenlabsVoice !== undefined && !ELEVENLABS_VOICE_PATTERN.test(patch.elevenlabsVoice)) {
      throw new AccountError('Provide a valid ElevenLabs voice ID (10 to 40 letters and numbers).');
    }
    if (patch.elevenlabsModel !== undefined && !ELEVENLABS_MODEL_PATTERN.test(patch.elevenlabsModel)) {
      throw new AccountError('Provide a valid ElevenLabs model ID.');
    }
    const nextElevenVoice = patch.elevenlabsVoice ?? current.elevenlabsVoice;
    let nextElevenName: string | null = current.elevenlabsVoiceName;
    if (patch.elevenlabsVoiceName !== undefined) {
      nextElevenName = patch.elevenlabsVoiceName?.trim() ? patch.elevenlabsVoiceName.trim().slice(0, 80) : null;
    } else if (patch.elevenlabsVoice !== undefined && patch.elevenlabsVoice !== current.elevenlabsVoice) {
      nextElevenName = ELEVENLABS_PRESET_VOICES.find(entry => entry.id === nextElevenVoice)?.name ?? null;
    }
    const nextElevenModel = patch.elevenlabsModel ?? current.elevenlabsModel;
    const nextMultiplier = patch.elevenlabsModelCostMultiplier !== undefined
      ? Math.round(patch.elevenlabsModelCostMultiplier * 100) / 100
      : patch.elevenlabsModel !== undefined && patch.elevenlabsModel !== current.elevenlabsModel
        ? defaultElevenLabsCostMultiplier(nextElevenModel)
        : current.elevenlabsModelCostMultiplier;
    const next: SpeechSettings = {
      provider: patch.provider ?? current.provider,
      openaiVoice: patch.openaiVoice ?? current.openaiVoice,
      elevenlabsVoice: nextElevenVoice,
      elevenlabsVoiceName: nextElevenName,
      elevenlabsModel: nextElevenModel,
      elevenlabsModelCostMultiplier: nextMultiplier,
      speed: patch.speed !== undefined ? Math.round(patch.speed * 100) / 100 : current.speed,
      skipConfirmation: patch.skipConfirmation ?? current.skipConfirmation,
    };
    this.store.settingSet(SPEECH_SETTINGS_KEY, next);
    return this.speechSettingsView();
  }

  /** Returns built-in OpenAI voices or fetches the user's ElevenLabs account voices (free GET read). */
  async speechVoices(provider: SpeechProvider, signal?: AbortSignal): Promise<SpeechVoicesResult> {
    if (provider === 'openai') {
      return { provider: 'openai', voices: [...OPENAI_TTS_VOICE_LIST], fetchedFromAccount: false };
    }
    if (this.credentials.locked()) throw new CredentialsUnavailable('Keys are locked.');
    const apiKey = this.credentials.get('elevenlabs.apiKey');
    if (!apiKey) throw new KeyCheckError('No ElevenLabs key is saved.', 'not_set_up');
    const voices = await this.speechVoicesFetcher({ apiKey, signal: signal ?? AbortSignal.timeout(30_000) });
    return { provider: 'elevenlabs', voices, fetchedFromAccount: true };
  }

  /** Returns built-in OpenAI Realtime model info or fetches the user's ElevenLabs TTS models (free GET read). */
  async speechModels(provider: SpeechProvider, signal?: AbortSignal): Promise<SpeechModelsResult> {
    if (provider === 'openai') {
      return {
        provider: 'openai',
        models: [{ id: OPENAI_REALTIME_MODEL, name: 'OpenAI Realtime 2.1 Mini', detail: '$0.60/1M text in, $20/1M audio out', costMultiplier: 1, maxChars: 4_000 }],
        fetchedFromAccount: false,
      };
    }
    if (this.credentials.locked()) throw new CredentialsUnavailable('Keys are locked.');
    const apiKey = this.credentials.get('elevenlabs.apiKey');
    if (!apiKey) throw new KeyCheckError('No ElevenLabs key is saved.', 'not_set_up');
    const models = await this.speechModelsFetcher({ apiKey, signal: signal ?? AbortSignal.timeout(30_000) });
    return { provider: 'elevenlabs', models, fetchedFromAccount: true };
  }

  private resolveSpeechVoice(provider: SpeechProvider, requested?: string, saved = this.speechSettings()): string {
    const voice = requested ?? (provider === 'openai' ? saved.openaiVoice : saved.elevenlabsVoice);
    if (provider === 'openai' && !(OPENAI_TTS_VOICES as readonly string[]).includes(voice)) {
      throw new AccountError(`Choose one of OpenAI's voices: ${OPENAI_TTS_VOICES.join(', ')}.`);
    }
    if (provider === 'elevenlabs' && !ELEVENLABS_VOICE_PATTERN.test(voice)) {
      throw new AccountError('Provide a valid ElevenLabs voice ID.');
    }
    return voice;
  }

  private resolveElevenLabsModel(requested: string | undefined, saved: SpeechSettings): { model: string; multiplier: number } {
    const model = requested ?? saved.elevenlabsModel;
    if (!ELEVENLABS_MODEL_PATTERN.test(model)) {
      throw new AccountError('Provide a valid ElevenLabs model ID.');
    }
    const multiplier = model === saved.elevenlabsModel
      ? saved.elevenlabsModelCostMultiplier
      : defaultElevenLabsCostMultiplier(model);
    return { model, multiplier };
  }

  private prepareSpeechText(input: { provider: SpeechProvider; title?: string | undefined; text: string; voice?: string | undefined; model?: string | undefined }) {
    const configured = this.speechProvidersConfigured();
    if (!configured.includes(input.provider)) {
      throw new KeyCheckError(`No ${input.provider === 'openai' ? 'OpenAI' : 'ElevenLabs'} key is saved.`, 'not_set_up');
    }
    const saved = this.speechSettings();
    const voice = this.resolveSpeechVoice(input.provider, input.voice, saved);
    const resolvedModel = input.provider === 'elevenlabs'
      ? this.resolveElevenLabsModel(input.model, saved)
      : { model: OPENAI_REALTIME_MODEL, multiplier: 1 };
    const maxChars = maxSpeechChars(input.provider, resolvedModel.model);
    const fullSpoken = noteToSpokenText(input.title ?? '', input.text, 200_000);
    const spoken = noteToSpokenText(input.title ?? '', input.text, maxChars);
    if (!spoken) throw new AccountError('There is no readable text to read aloud.');
    const digest = createHash('sha256').update(JSON.stringify(['read-aloud', input.provider, voice, resolvedModel.model, spoken])).digest('hex');
    const cost = estimateSpeechCost(input.provider, spoken.length, { modelMultiplier: resolvedModel.multiplier });
    return { provider: input.provider, voice, model: resolvedModel.model, spoken, chars: spoken.length, maxChars, truncated: fullSpoken.length > spoken.length, cost, digest };
  }

  /** Calculates character count, truncation, dollar cost ceiling, and confirmation digest without sending anything out. */
  speechPreview(input: unknown): SpeechPreviewResult {
    const parsed = z.strictObject({
      provider: z.enum(['openai', 'elevenlabs']),
      title: z.string().max(400).optional(),
      text: z.string().min(1).max(200_000),
      voice: z.string().trim().min(1).max(60).optional(),
      model: z.string().trim().min(2).max(64).optional(),
    }).parse(input);
    const prepared = this.prepareSpeechText(parsed);
    return {
      provider: prepared.provider,
      voice: prepared.voice,
      model: prepared.model,
      chars: prepared.chars,
      maxChars: prepared.maxChars,
      truncated: prepared.truncated,
      cost: prepared.cost,
      digest: prepared.digest,
    };
  }

  /** Synthesizes spoken WAV or MP3 audio for desktop read-aloud after explicit cost confirmation (bound by preview digest). */
  async speechSynthesize(input: unknown, signal?: AbortSignal): Promise<{ bytes: Buffer; mime: SpeechAudioMime; provider: SpeechProvider; voice: string; model: string; chars: number }> {
    const parsed = z.strictObject({
      provider: z.enum(['openai', 'elevenlabs']),
      title: z.string().max(400).optional(),
      text: z.string().min(1).max(200_000),
      voice: z.string().trim().min(1).max(60).optional(),
      model: z.string().trim().min(2).max(64).optional(),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
    }).parse(input);
    if (this.credentials.locked()) throw new CredentialsUnavailable('Keys are locked.');
    const prepared = this.prepareSpeechText(parsed);
    if (parsed.digest !== prepared.digest) {
      throw new AccountError('This text, voice, or model changed since its cost was calculated. Preview again before generating speech.');
    }
    const keyId = prepared.provider === 'openai' ? 'openai.apiKey' : 'elevenlabs.apiKey';
    const apiKey = this.credentials.get(keyId);
    if (!apiKey) throw new KeyCheckError(`No ${prepared.provider === 'openai' ? 'OpenAI' : 'ElevenLabs'} key is saved.`, 'not_set_up');
    const now = this.now();
    for (const [digest, entry] of this.speechClipCache) {
      if (entry.until <= now) this.speechClipCache.delete(digest);
    }
    const cached = this.speechClipCache.get(prepared.digest);
    if (cached && cached.until > now) {
      this.speechClipCache.delete(prepared.digest);
      this.speechClipCache.set(prepared.digest, cached);
      return { bytes: cached.bytes, mime: cached.mime, provider: cached.provider, voice: cached.voice, model: cached.model, chars: cached.chars };
    }
    if (this.synthesizingSpeech) throw new KeyCheckError('Another read-aloud request is already running.', 'busy');
    this.synthesizingSpeech = true;
    try {
      const result = await this.speechSynthesizer({
        provider: prepared.provider,
        apiKey,
        text: prepared.spoken,
        voice: prepared.voice,
        model: prepared.model,
        signal: signal ?? new AbortController().signal,
      });
      const entry = {
        bytes: result.bytes,
        mime: result.mime,
        provider: prepared.provider,
        voice: prepared.voice,
        model: prepared.model,
        chars: prepared.chars,
        until: this.now() + 15 * 60_000,
      };
      this.speechClipCache.set(prepared.digest, entry);
      while (this.speechClipCache.size > 8) {
        const oldest = this.speechClipCache.keys().next().value;
        if (!oldest) break;
        this.speechClipCache.delete(oldest);
      }
      return { bytes: result.bytes, mime: result.mime, provider: prepared.provider, voice: prepared.voice, model: prepared.model, chars: prepared.chars };
    } finally {
      this.synthesizingSpeech = false;
    }
  }

  /** Computes the bound speech preview for a note (provider, voice, model, cleaned text, cost, and content digest). */
  noteAudioPreview(id: string, input: { provider?: SpeechProvider; voice?: string; model?: string } = {}) {
    const note = this.noteRead(id);
    const configured = this.speechProvidersConfigured();
    const provider: SpeechProvider | undefined = input.provider ?? configured[0];
    if (!provider) throw new KeyCheckError('Add an OpenAI or ElevenLabs API key in Settings → API Providers to generate audio briefings.', 'not_set_up');
    if (!configured.includes(provider)) throw new KeyCheckError(`No ${provider === 'openai' ? 'OpenAI' : 'ElevenLabs'} key is saved.`, 'not_set_up');
    const savedSpeech = this.speechSettings();
    const voice = this.resolveSpeechVoice(provider, input.voice, savedSpeech);
    const resolvedModel = provider === 'elevenlabs'
      ? this.resolveElevenLabsModel(input.model, savedSpeech)
      : { model: OPENAI_REALTIME_MODEL, multiplier: 1 };
    const maxChars = maxSpeechChars(provider, resolvedModel.model);
    const fullSpoken = noteToSpokenText(note.title, note.body, 100_000);
    const spoken = noteToSpokenText(note.title, note.body, maxChars);
    if (!spoken) throw new AccountError('This note has no text to read aloud.');
    const digest = createHash('sha256').update(JSON.stringify([id, provider, voice, resolvedModel.model, spoken])).digest('hex');
    const cost = estimateSpeechCost(provider, spoken.length, { modelMultiplier: resolvedModel.multiplier });
    return { note, provider, voice, model: resolvedModel.model, spoken, truncated: fullSpoken.length > spoken.length, maxChars, cost, digest };
  }

  noteAudioMeta(id: string): {
    audio: NoteAudioMeta | null;
    providers: SpeechProvider[];
    previews: Partial<Record<SpeechProvider, { chars: number; maxChars: number; truncated: boolean; cost: string; digest: string; voice: string; model: string }>>;
  } {
    const note = this.noteRead(id);
    const providers = this.speechProvidersConfigured();
    const previews: Partial<Record<SpeechProvider, { chars: number; maxChars: number; truncated: boolean; cost: string; digest: string; voice: string; model: string }>> = {};
    for (const provider of providers) {
      try {
        const preview = this.noteAudioPreview(id, { provider });
        previews[provider] = {
          chars: preview.spoken.length,
          maxChars: preview.maxChars,
          truncated: preview.truncated,
          cost: preview.cost,
          digest: preview.digest,
          voice: preview.voice,
          model: preview.model,
        };
      } catch { /* Empty note or unusable provider voice simply omits preview. */ }
    }
    return { audio: this.briefingAudio.meta(id, noteTextDigest(note.title, note.body)), providers, previews };
  }

  noteAudioStream(id: string, range?: string) {
    const note = this.noteRead(id);
    return this.briefingAudio.stream(id, range, noteTextDigest(note.title, note.body));
  }

  noteAudioDelete(id: string): { deleted: boolean } {
    this.noteRead(id);
    this.bumpNoteAudioEpoch(id);
    const deleted = this.briefingAudio.remove(id);
    if (deleted) this.store.noteTouch(id, new Date(this.now()).toISOString());
    return { deleted };
  }

  async noteAudioGenerate(id: string, input: unknown = {}, signal?: AbortSignal): Promise<NoteAudioMeta> {
    const options = z.strictObject({
      provider: z.enum(['openai', 'elevenlabs']).optional(),
      voice: z.string().trim().min(1).max(60).optional(),
      model: z.string().trim().min(2).max(64).optional(),
      digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    }).parse(input ?? {});
    if (this.credentials.locked()) throw new CredentialsUnavailable('Keys are locked.');
    const preview = this.noteAudioPreview(id, {
      ...(options.provider ? { provider: options.provider } : {}),
      ...(options.voice ? { voice: options.voice } : {}),
      ...(options.model ? { model: options.model } : {}),
    });
    if (options.digest && options.digest !== preview.digest) {
      throw new AccountError('This note or speech provider changed since it was proposed. Request a new approval.');
    }
    const credentialId = preview.provider === 'openai' ? 'openai.apiKey' : 'elevenlabs.apiKey';
    const apiKey = this.credentials.get(credentialId);
    if (!apiKey) throw new KeyCheckError(`No ${preview.provider === 'openai' ? 'OpenAI' : 'ElevenLabs'} key is saved.`, 'not_set_up');
    if (this.synthesizingNoteAudio) throw new KeyCheckError('Another audio briefing is already being generated.', 'busy');
    const startEpoch = this.noteAudioEpoch.get(id) ?? 0;
    const startDigest = preview.digest;
    this.synthesizingNoteAudio = true;
    try {
      const result = await this.speechSynthesizer({
        provider: preview.provider,
        apiKey,
        text: preview.spoken,
        voice: preview.voice,
        model: preview.model,
        signal: signal ?? new AbortController().signal,
      });
      // Re-verify note was not edited, deleted, or had audio explicitly removed while synthesis ran.
      if ((this.noteAudioEpoch.get(id) ?? 0) !== startEpoch) {
        throw new AccountError('This note changed while its audio was generating. Generate again if you still want audio for the updated note.');
      }
      const after = this.noteAudioPreview(id, { provider: preview.provider, voice: preview.voice, model: preview.model });
      if (after.digest !== startDigest) {
        throw new AccountError('This note changed while its audio was generating. Generate again if you still want audio for the updated note.');
      }
      const now = new Date(this.now()).toISOString();
      const saved = this.briefingAudio.save(id, result.bytes, {
        noteId: id,
        provider: preview.provider,
        voice: preview.voice,
        model: preview.model,
        mime: result.mime,
        bytes: result.bytes.length,
        chars: preview.spoken.length,
        generatedAt: now,
      }, noteTextDigest(after.note.title, after.note.body));
      this.store.noteTouch(id, now);
      return saved;
    } finally {
      this.synthesizingNoteAudio = false;
    }
  }

  /** Read-only source health and reading analytics for library gardening. */
  sourcesAudit(options: {
    connectorIds?: readonly string[];
    connectorId?: string;
    folder?: string;
    sort?: 'unread' | 'stale' | 'low_read' | 'most_saved' | 'volume';
    staleDays?: number;
    limit?: number;
  } = {}) {
    return this.store.sourcesAudit({ ...options, nowMs: this.now() });
  }

  /** Atomically tune weights, folders, favorites (social only), or pause live sources. Never re-enables paused sources. */
  sourcesTune(changes: readonly { id: string; weight?: number; folder?: string | null; pause?: true; favorite?: boolean }[]): { updated: number; sources: Source[] } {
    const parsed = z.array(z.strictObject({
      id: z.string().min(1).max(200),
      weight: z.number().min(0).max(10).optional(),
      folder: z.union([folderName.refine(v => v === null || v.length >= 2, 'Use at least two characters for a folder name.'), z.null()]).optional(),
      pause: z.literal(true).optional(),
      favorite: z.boolean().optional(),
    }).refine(
      entry => entry.weight !== undefined || entry.folder !== undefined || entry.pause === true || entry.favorite !== undefined,
      'Specify at least one change (weight, folder, favorite, or pause).',
    )).min(1).max(25).refine(
      list => new Set(list.map(entry => entry.id)).size === list.length,
      'Source IDs must be unique.',
    ).parse(changes);

    const updated = this.store.atomically(() => {
      const addingFavByNetwork = new Map<string, number>();
      const resolved = parsed.map(entry => {
        const current = this.store.sourceGet(entry.id);
        if (current.connectorId === 'saved-page' || current.connectorId === 'site') {
          throw new AccountError(`Source ${current.name} cannot be tuned here.`);
        }
        if (entry.favorite !== undefined) {
          if (!SOCIAL_CONNECTORS.has(current.connectorId)) {
            throw new AccountError(`Only people on X, Bluesky, and Mastodon can be favorites (${current.name}).`);
          }
          if (entry.favorite) {
            const existing = this.store.favoriteIds(current.connectorId);
            if (!existing.includes(current.id)) {
              const next = (addingFavByNetwork.get(current.connectorId) ?? 0) + 1;
              if (existing.length + next > MOST_FAVORITES) {
                throw new AccountError(`You can have up to ${MOST_FAVORITES} favorites on each network.`);
              }
              addingFavByNetwork.set(current.connectorId, next);
            }
          }
        }
        return entry;
      });
      const results: Source[] = [];
      for (const entry of resolved) {
        const patch = {
          ...(entry.weight !== undefined ? { weight: entry.weight } : {}),
          ...(entry.folder !== undefined ? { folder: entry.folder } : {}),
          ...(entry.pause ? { enabled: false } : {}),
        };
        if (Object.keys(patch).length > 0) this.store.sourceUpdate(entry.id, patch);
        if (entry.favorite !== undefined) this.store.sourceFavorite(entry.id, entry.favorite);
        results.push(this.store.sourceGet(entry.id));
      }
      return results;
    });
    return { updated: updated.length, sources: updated };
  }

  /** Notes and (when authorized) agent chats that cite or focus on a specific item. */
  itemReferences(id: string, options: { includeChats: boolean }): ItemReferences {
    this.itemRead(id);
    return this.store.itemReferences(id, options);
  }

  /** Other items across websites, saved links, and social posts sharing a canonical URL with this item. */
  itemRelated(id: string, options: { connectorIds?: readonly string[]; limit?: number } = {}): { items: Item[] } {
    this.itemRead(id);
    return { items: this.store.itemRelated(id, { ...options, hiddenWords: this.xHiddenWords() }) };
  }

  /** Items across the library sharing a normalized URL. */
  itemRelatedByUrl(url: string, options: { connectorIds?: readonly string[]; limit?: number } = {}): { items: Item[] } {
    return { items: this.store.itemRelatedByUrl(url, { ...options, hiddenWords: this.xHiddenWords() }) };
  }

  /** Top unfollowed domains linked by followed sources (for blogroll discovery). */
  blogrollDiscover(options: { readable: readonly string[]; favoritesOnly?: boolean; folder?: string; limit?: number }): { items: BlogrollEntry[] } {
    return { items: this.store.blogrollDiscover({ ...options, hiddenWords: this.xHiddenWords() }) };
  }

  /** Fetches one public web page over plain HTTP, rejects paywalls/challenges/thin text, and stores it in item_texts. */
  private async fetchOnePublicArticle(item: Item, signal: AbortSignal): Promise<{ status: 'fetched' | 'paywalled' | 'blocked' | 'no_text' | 'failed'; text?: ItemText }> {
    try {
      const parsed = parsePageUrl(item.url);
      parsed.hash = '';
      if (parsed.protocol === 'http:') parsed.protocol = 'https:';
      const page = await this.pageFetcher(parsed.href, signal);
      const extracted = extractPublicArticle(page.body, page.contentType, item.summary, item.title);
      if (extracted.status !== 'ok') return { status: extracted.status };
      const saved = this.store.itemTextSave(item.id, { text: extracted.text, truncated: extracted.truncated, whole: extracted.whole }, this.changedAt());
      const stored = this.store.itemText(item.id);
      if (!saved || !stored) return { status: 'no_text' };
      return { status: 'fetched', text: stored };
    } catch (error) {
      return { status: classifyPublicFetchError(error) };
    }
  }

  /**
   * Politely fetches full article text for newly collected (or recent manual) excerpt items on a public website feed.
   * Stops immediately on repeated paywalls or bot blocks and auto-pauses in `auto` mode so sites that refuse plain HTTP
   * reads are not queried again unless the user explicitly resumes.
   */
  private async enrichRssFullText(source: Source, ids: readonly string[] | undefined, options: { manual?: boolean } = {}): Promise<{ attempted: number; fetched: number; skipped: number }> {
    const state = this.readSourceFullText(source.id);
    if (!options.manual) {
      if (!this.autoFetchArticles || state.mode === 'off' || (state.mode === 'auto' && state.pausedReason)) {
        return { attempted: 0, fetched: 0, skipped: 0 };
      }
    }
    const candidates = this.store.itemsNeedingFullText(source.id, { ...(ids !== undefined ? { ids } : {}), limit: AUTO_FETCH_PER_SYNC });
    if (!candidates.length) return { attempted: 0, fetched: 0, skipped: 0 };

    const runSignal = AbortSignal.timeout(AUTO_FETCH_RUN_TIMEOUT_MS);
    let attempted = 0;
    let fetched = 0;
    let skipped = 0;
    let runHardStops = 0;
    let misses = options.manual ? 0 : (state.consecutiveMisses ?? 0);
    let lastMissKind: FullTextPauseReason | undefined;

    for (const item of candidates) {
      if (runSignal.aborted) break;
      if (attempted > 0 && this.autoFetchPauseMs > 0) {
        await new Promise(resolve => setTimeout(resolve, this.autoFetchPauseMs));
        if (runSignal.aborted) break;
      }
      attempted += 1;
      const outcome = await this.fetchOnePublicArticle(item, AbortSignal.any([runSignal, AbortSignal.timeout(AUTO_FETCH_PAGE_TIMEOUT_MS)]));
      if (outcome.status === 'fetched') {
        fetched += 1;
        misses = 0;
        runHardStops = 0;
        lastMissKind = undefined;
      } else if (outcome.status === 'paywalled' || outcome.status === 'blocked') {
        skipped += 1;
        misses += 1;
        runHardStops += 1;
        lastMissKind = outcome.status;
        if (runHardStops >= 2) break;
      } else if (outcome.status === 'no_text') {
        skipped += 1;
        misses += 1;
        runHardStops = 0;
        lastMissKind = lastMissKind ?? 'no_text';
      } else {
        skipped += 1;
        runHardStops = 0;
      }
    }

    const nowIso = new Date(this.now()).toISOString();
    let pausedReason: FullTextPauseReason | undefined = options.manual ? undefined : state.pausedReason;
    let pausedAt: string | undefined = options.manual ? undefined : state.pausedAt;
    if (fetched > 0) {
      pausedReason = undefined;
      pausedAt = undefined;
    } else if (state.mode === 'auto' && lastMissKind) {
      const threshold = lastMissKind === 'no_text' ? AUTO_FETCH_PAUSE_AFTER_NO_TEXT : AUTO_FETCH_PAUSE_AFTER_BLOCK;
      if (misses >= threshold) {
        pausedReason = lastMissKind;
        pausedAt = nowIso;
      }
    }
    this.store.settingSet(`${RSS_FULL_TEXT_PREFIX}${source.id}`, {
      mode: state.mode,
      ...(pausedReason ? { pausedReason, pausedAt } : {}),
      consecutiveMisses: misses,
      lastFetched: fetched,
      lastCheckedAt: nowIso,
    } satisfies StoredSourceFullText);
    return { attempted, fetched, skipped };
  }

  /** Manually fetches full article text for up to 5 recent excerpt items from a public website feed. */
  async sourceFetchRecentText(id: string): Promise<SourceFetchTextResult> {
    const source = this.store.sourceGet(id);
    if (source.connectorId !== 'rss') throw new AccountError('Full-article fetching only applies to website feeds.');
    const stats = await this.enrichRssFullText(source, undefined, { manual: true });
    return { sourceId: id, ...stats, fullText: this.sourceFullTextGet(id) };
  }

  /** On-demand plain-HTTP fetch of one public article item's full text into `item_texts`. */
  async itemFetchText(id: string): Promise<ItemFetchTextResult> {
    const item = this.itemRead(id);
    if (item.kind !== 'article' || item.connectorId === 'podcast' || item.connectorId === 'site') {
      throw new AccountError('Full-article fetching is only available for public website articles.');
    }
    const existing = this.store.itemText(item.id);
    if (existing?.whole) return { status: 'already_whole', text: existing, item };
    const outcome = await this.fetchOnePublicArticle(item, AbortSignal.timeout(20_000));
    if (outcome.status === 'fetched' && outcome.text) {
      return { status: 'fetched', text: outcome.text, item: this.itemRead(id) };
    }
    if (outcome.status === 'paywalled') {
      return { status: 'paywalled', message: 'This article appears to require a subscription or sign-in. Open the article to read it on the site.' };
    }
    if (outcome.status === 'blocked') {
      return { status: 'blocked', message: 'This site did not allow plain article fetching. Open the article to read it on the site.' };
    }
    if (outcome.status === 'no_text') {
      return { status: 'no_text', message: 'No full article text beyond the summary could be extracted from this page. Open the article to read it on the site.' };
    }
    return { status: 'failed', message: 'That article page could not be reached right now.' };
  }

  /** Fetches plain-text articles for up to 5 stored library article items and saves them into item_texts without overwriting feed/site text. */
  async itemsFetchArticles(
    ids: readonly string[],
    options?: { checkFinalUrl?: (url: URL) => void; readable?: readonly string[]; blockedConnectors?: readonly string[] },
  ): Promise<{ fetched: { id: string; title: string; chars: number; truncated: boolean }[]; skipped: { id: string; title: string; reason: string }[]; failed: { id: string; title: string; reason: string }[] }> {
    const unique = [...new Set(ids)].slice(0, 5);
    const fetched: { id: string; title: string; chars: number; truncated: boolean }[] = [];
    const skipped: { id: string; title: string; reason: string }[] = [];
    const failed: { id: string; title: string; reason: string }[] = [];
    for (const id of unique) {
      let item: Item;
      try { item = this.itemRead(id); } catch { failed.push({ id, title: id, reason: 'Item not found.' }); continue; }
      if (options?.readable && !options.readable.includes(item.connectorId)) {
        failed.push({ id: item.id, title: item.title, reason: 'This item is not shared with the agent.' });
        continue;
      }
      if (options?.blockedConnectors?.includes(item.connectorId)) {
        failed.push({ id: item.id, title: item.title, reason: 'Signed-in sites and browser-only items cannot be fetched this way.' });
        continue;
      }
      if (item.kind !== 'article' || item.connectorId === 'podcast') {
        skipped.push({ id: item.id, title: item.title, reason: 'Only articles can be fetched.' });
        continue;
      }
      const existingText = this.store.itemText(item.id);
      if (existingText && (existingText.whole || existingText.origin !== 'saved')) {
        skipped.push({ id: item.id, title: item.title, reason: 'The library already holds text from this item\'s feed or site.' });
        continue;
      }
      try {
        const parsed = parsePageUrl(item.url);
        parsed.hash = '';
        if (parsed.protocol === 'http:') parsed.protocol = 'https:';
        options?.checkFinalUrl?.(parsed);
        const page = await this.pageFetcher(parsed.href, AbortSignal.timeout(20_000));
        options?.checkFinalUrl?.(new URL(page.url));
        const extracted = pageContents(page.body, page.contentType);
        const text = extracted.text.trim();
        if (!text) {
          failed.push({ id: item.id, title: item.title, reason: 'No readable article text was found on that page.' });
          continue;
        }
        const saved = this.store.itemTextSave(item.id, { text, truncated: extracted.truncated }, this.changedAt());
        if (!saved) {
          skipped.push({ id: item.id, title: item.title, reason: 'Existing feed or site text was kept.' });
          continue;
        }
        fetched.push({ id: item.id, title: item.title, chars: text.length, truncated: extracted.truncated });
      } catch (error) {
        const reason = error instanceof AccountError ? error.message : 'Could not fetch that page.';
        failed.push({ id: item.id, title: item.title, reason });
      }
    }
    if (!fetched.length && !skipped.length && failed.length) {
      throw new Error(failed.map(entry => `${entry.title}: ${entry.reason}`).join(' '));
    }
    return { fetched, skipped, failed };
  }

  /** Counts library items matching a research automation's scope within its time window. */
  automationScopeCount(scope: AutomationScope, since: string | undefined, readable: readonly string[]): number {
    return this.store.automationScopeCount(scope, since, readable, this.xHiddenWords());
  }

  /** Saves a `target: 'note'` automation's answer into a dated briefing note or appends to its living dossier note. */
  automationNoteWrite(automation: Pick<Automation, 'name' | 'destinationNoteId'>, answer: string, day: string): Note {
    const trimmed = answer.trim();
    if (!trimmed) throw new Error('The run finished with no briefing text to save.');
    const safeTrim = (text: string, maxLen: number): string => {
      if (maxLen <= 0) return '';
      if (text.length <= maxLen) return text;
      let end = maxLen;
      const code = text.charCodeAt(end - 1);
      if (code >= 0xD800 && code <= 0xDBFF) end -= 1;
      const cut = text.slice(0, end);
      // Avoid slicing mid-citation (e.g. "item:abc...") so note_citations never indexes a truncated ID.
      const partialCite = cut.match(/(?:^|[\s([{"'`])item:[A-Za-z0-9_-]*(?:@\d*)?$/);
      if (partialCite && partialCite.index !== undefined && text.length > end && /[A-Za-z0-9_@-]/.test(text[end]!)) {
        const citeStart = cut.lastIndexOf('item:');
        if (citeStart > 0) return cut.slice(0, citeStart).trimEnd();
      }
      return cut.trimEnd();
    };
    return this.store.atomically(() => {
      if (automation.destinationNoteId) {
        const existing = this.store.noteFind(automation.destinationNoteId);
        if (!existing) throw new Error('The destination note was deleted.');
        const header = `--- Briefing ${day} ---\n\n`;
        const body = existing.body.trimEnd();
        const firstMarker = body.startsWith('--- Briefing ') ? 0 : body.indexOf('\n\n--- Briefing ');
        const preamble = firstMarker === -1 ? body : firstMarker === 0 ? '' : body.slice(0, firstMarker).trimEnd();
        const existingTail = firstMarker === -1 ? '' : (firstMarker === 0 ? body : body.slice(firstMarker + 2));
        // Split cleanly into individual "--- Briefing ..." sections without relying on regex split lookahead edge cases.
        const priorBlocks: string[] = [];
        if (existingTail) {
          let cursor = 0;
          while (cursor < existingTail.length) {
            const next = existingTail.indexOf('\n\n--- Briefing ', cursor + 1);
            if (next === -1) { priorBlocks.push(existingTail.slice(cursor).trimEnd()); break; }
            priorBlocks.push(existingTail.slice(cursor, next).trimEnd());
            cursor = next + 2;
          }
        }
        const room = MAX_NOTE_BODY - (preamble ? preamble.length + 2 : 0);
        if (room < header.length + 120) {
          throw new Error('This dossier note is too full to append another briefing. Shorten it or choose a new note.');
        }
        const entry = `${header}${safeTrim(trimmed, room - header.length)}`;
        const kept: string[] = [entry];
        let used = entry.length;
        for (let i = priorBlocks.length - 1; i >= 0; i -= 1) {
          const candidate = priorBlocks[i]!;
          if (used + 2 + candidate.length <= room) {
            kept.unshift(candidate);
            used += 2 + candidate.length;
          } else {
            break;
          }
        }
        const nextBody = preamble ? `${preamble}\n\n${kept.join('\n\n')}` : kept.join('\n\n');
        return this.noteSave({ id: existing.id, title: existing.title, body: nextBody }, existing.createdBy);
      }
      const title = `${automation.name} (${day})`.slice(0, 200);
      return this.noteSave({ title, body: safeTrim(trimmed, MAX_NOTE_BODY) }, 'agent');
    });
  }

  private backupRunning = false;
  private backupQueue: Promise<unknown> = Promise.resolve();
  private backupBackoffUntil = 0;
  private backupBackoffMs = 15 * 60_000;
  private onAutoBackupError: ((error: unknown) => void) | undefined;

  /** Reports unexpected automatic backup failures to the server failure log. */
  setAutoBackupFailureReporter(reporter: (error: unknown) => void): void {
    this.onAutoBackupError = reporter;
  }

  backupSettings(): BackupSettings {
    const raw = this.store.settingGet(BACKUP_SETTINGS) as Partial<BackupSettings> | undefined;
    const schedule = raw?.schedule === 'daily' || raw?.schedule === 'weekly' ? raw.schedule : 'off';
    const keep = typeof raw?.keep === 'number' && Number.isInteger(raw.keep) && raw.keep >= 3 && raw.keep <= 30 ? raw.keep : 7;
    const copyTo = typeof raw?.copyTo === 'string' && raw.copyTo.trim() ? raw.copyTo.trim() : null;
    const lastAutoAt = typeof raw?.lastAutoAt === 'string' ? raw.lastAutoAt : null;
    const lastAutoError = typeof raw?.lastAutoError === 'string' ? raw.lastAutoError : null;
    return { schedule, keep, copyTo, lastAutoAt, lastAutoError };
  }

  backupSettingsSet(input: unknown): BackupSettings {
    const patch = z.object({
      schedule: z.enum(['off', 'daily', 'weekly']).optional(),
      keep: z.number().int().min(3).max(30).optional(),
      copyTo: z.string().max(4096).nullable().optional(),
    }).strict().parse(input);
    const current = this.backupSettings();
    const copyTo = patch.copyTo === undefined
      ? current.copyTo
      : patch.copyTo === null || !patch.copyTo.trim()
        ? null
        : checkedBackupFolder(patch.copyTo, this.dataPath);
    const next: BackupSettings = {
      schedule: patch.schedule ?? current.schedule,
      keep: patch.keep ?? current.keep,
      copyTo,
      lastAutoAt: current.lastAutoAt,
      lastAutoError: patch.copyTo !== undefined || patch.schedule !== undefined ? null : current.lastAutoError,
    };
    this.store.settingSet(BACKUP_SETTINGS, next);
    this.backupBackoffUntil = 0;
    this.backupBackoffMs = 15 * 60_000;
    return next;
  }

  /** Serializes backup creation so concurrent manual, pre-removal, and automatic backups never collide on filenames. */
  private enqueueBackup<T>(work: () => Promise<T>): Promise<T> {
    const next = this.backupQueue.then(work, work);
    this.backupQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  /** Checks available space before automatic backups so weekly copies never exhaust the boot volume. */
  private assertAutomaticBackupSpace(): void {
    try {
      const dbBytes = statSync(join(this.dataPath, LIBRARY_FILE)).size;
      const fs = statfsSync(this.dataPath);
      const freeBytes = Number(fs.bavail) * Number(fs.bsize);
      const needed = dbBytes + Math.min(512 * 1024 * 1024, Math.max(64 * 1024 * 1024, dbBytes));
      if (Number.isFinite(freeBytes) && freeBytes < needed) {
        throw Object.assign(new Error('Not enough free disk space for an automatic backup.'), { code: 'ENOSPC' });
      }
    } catch (error) {
      if (libraryFault(error) === 'full') throw error;
      // Ignore statfs quirks on virtual/unsupported filesystems; SQLite backup will still check on write.
    }
  }

  /** A consistent, private copy of the whole library, chats included. Only the CLI may choose where it goes. */
  async backupCreate(out?: string, options?: { automatic?: boolean }): Promise<LibraryBackup> {
    return this.enqueueBackup(async () => {
      const now = new Date(this.now());
      const backup = await createBackup(this.store, this.dataPath, now, out, options);
      if (!out) {
        const settings = this.backupSettings();
        if (options?.automatic) {
          pruneAutomaticBackups(join(this.dataPath, 'backups'), settings.keep, backup.name);
        }
        if (!existsSync(backup.path)) {
          throw new Error('The newly created backup file could not be verified on disk.');
        }
        let copyProblem: string | null = null;
        if (settings.copyTo) {
          try {
            copyBackupToFolder(backup.path, settings.copyTo, this.dataPath);
            if (options?.automatic) pruneAutomaticBackups(settings.copyTo, settings.keep, backup.name);
          } catch (error) { copyProblem = secondCopyProblem(error); }
        }
        // The backup itself is made and checked by now. A second folder that's away, like a drive that isn't plugged in, is
        // something to say beside it, never a reason to call it failed or to stop what it was made for.
        if (copyProblem !== settings.lastAutoError) this.store.settingSet(BACKUP_SETTINGS, { ...this.backupSettings(), lastAutoError: copyProblem });
        if (copyProblem) return { ...backup, copyProblem };
      }
      return backup;
    });
  }

  backupList(): { items: BackupFile[]; settings: BackupSettings } {
    return { items: listBackups(this.dataPath), settings: this.backupSettings() };
  }

  backupDelete(name: string): { deleted: boolean } {
    return { deleted: deleteBackup(this.dataPath, name) };
  }

  /** Runs an automatic backup when enabled and due (daily = 24h, weekly = 7d). */
  async backupAutoTick(): Promise<LibraryBackup | null> {
    if (this.backupRunning) return null;
    const now = this.now();
    if (now < this.backupBackoffUntil) return null;
    const settings = this.backupSettings();
    if (settings.schedule === 'off') return null;
    const intervalMs = settings.schedule === 'weekly' ? 7 * 86_400_000 : 86_400_000;
    if (settings.lastAutoAt === null) {
      // Only a new library has this, and it goes with the first copy or the first change to these settings.
      // Ignore implausibly distant timestamps (e.g. a future-skewed system clock on creation) so backups are never frozen.
      const { firstAt } = (this.store.settingGet(BACKUP_SETTINGS) ?? {}) as { firstAt?: unknown };
      if (typeof firstAt === 'string') {
        const wait = Date.parse(firstAt) - now;
        if (wait > 0 && wait <= DAY_MS) return null;
      }
    }
    // A last time still to come means the clock was wrong then, and mustn't hold the next copy back until it arrives.
    const since = settings.lastAutoAt ? now - Date.parse(settings.lastAutoAt) : Number.NaN;
    if (since >= 0 && since < intervalMs) return null;
    this.backupRunning = true;
    try {
      this.assertAutomaticBackupSpace();
      const created = await this.backupCreate(undefined, { automatic: true });
      const latest = this.backupSettings();
      this.store.settingSet(BACKUP_SETTINGS, { ...latest, lastAutoAt: created.createdAt });
      this.backupBackoffUntil = 0;
      this.backupBackoffMs = 15 * 60_000;
      return created;
    } catch (error) {
      this.onAutoBackupError?.(error);
      this.backupBackoffUntil = this.now() + this.backupBackoffMs;
      this.backupBackoffMs = Math.min(this.backupBackoffMs * 4, DAY_MS);
      const fault = libraryFault(error);
      const message = fault ? FAULT_WORDS[fault] : (knownReason(error) ?? 'Automatic backup failed.');
      try {
        const latest = this.backupSettings();
        this.store.settingSet(BACKUP_SETTINGS, { ...latest, lastAutoError: message });
      } catch { /* Do not throw a secondary SQLITE_FULL if the disk is full. */ }
      return null;
    } finally {
      this.backupRunning = false;
    }
  }

  /** Lets local programs reach the agent's API. It is replaced at each server start and never returned. */
  /** The owner's other devices, which may use chats over the API. */
  devices(): DeviceAccess {
    return new DeviceAccess(this.credentials, this.now);
  }

  publishAgentToken(token: string): void {
    this.credentials.setAgentToken(token);
  }

  /** A link feeds put here, which nothing in a chat can have chosen or written data into. */
  itemUrlKnown(url: string): boolean {
    return this.store.itemUrlKnown(url);
  }

  /** Whether this address is a clean homepage for a site the person already follows in their library. */
  sourceSiteKnown(address: string): boolean {
    let parsed: URL;
    try { parsed = parsePageUrl(address); } catch { return false; }
    if (parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.port || parsed.username || parsed.password) return false;
    const host = siteOf(parsed.href);
    if (!host) return false;
    let offset: number | null = 0;
    while (offset !== null) {
      const page = this.store.sourceList(500, offset);
      for (const source of page.items) {
        for (const field of ['url', 'feedUrl', 'siteUrl'] as const) {
          const value = source.config[field];
          if (typeof value === 'string' && siteOf(value) === host) return true;
        }
      }
      offset = page.nextOffset;
    }
    return this.store.itemSiteKnown(host);
  }

  /** Whether this exact address was returned by a web search in the last hour. */
  foundPageUrlKnown(address: string): boolean {
    let target: string;
    try { target = parsePageUrl(address).href; } catch { return false; }
    for (const [, page] of this.foundPages.entries()) {
      try {
        if (parsePageUrl(page.url).href === target) return true;
      } catch { /* Ignore malformed stored entries. */ }
    }
    return false;
  }

  /** The text anyone would get from a public page. It is strangers' words, and goes no further than the caller. */
  async pageRead(address: string): Promise<{ url: string } & ReturnType<typeof pageContents>> {
    const url = parsePageUrl(address);
    url.hash = '';
    try {
      const page = await this.pageFetcher(url.href, AbortSignal.timeout(20_000));
      return { url: page.url, ...pageContents(page.body, page.contentType) };
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      throw new Error(/^(?:Feed|Page) /.test(message) ? message.replace(/^Feed/, 'Page') : 'That page could not be reached.');
    }
  }

  /**
   * Saves any public web address directly to Saved without adding it as a source. If the URL is already in the library,
   * marks that existing item saved instead of duplicating it. When the page can be fetched, stores its extracted plain
   * text in item_texts (origin = 'saved'); if fetching fails, still keeps the link so Save to Read Later stays reliable.
   */
  async itemSaveUrl(
    input: { url: string; title?: string },
    options?: { checkFinalUrl?: (url: URL) => void; readable?: readonly string[] },
  ): Promise<{ item: Item; existing: boolean; fetched: boolean }> {
    const parsedInput = z.object({
      url: z.string().trim().min(1).max(2048),
      title: z.string().trim().min(1).max(300).optional(),
    }).strict().parse(input);
    const raw = parsedInput.url.includes('://') ? parsedInput.url : `https://${parsedInput.url}`;
    const parsed = parsePageUrl(raw);
    parsed.hash = '';
    options?.checkFinalUrl?.(parsed);
    const canonical = canonicalUrl(parsed.href);
    const at = this.changedAt();

    const already = this.store.itemFindByUrl([parsed.href, canonical]);
    if (already) {
      if (options?.readable && !options.readable.includes(already.connectorId)) throw new AccountError('That page belongs to a section not shared with the agent.');
      const item = already.saved ? already : this.store.itemUpdate(already.id, { saved: true }, at);
      return { item, existing: true, fetched: false };
    }

    let finalUrl = parsed.href;
    let extracted: ReturnType<typeof pageContents> | null = null;
    let fetched = false;
    try {
      const page = await this.pageFetcher(parsed.href, AbortSignal.timeout(20_000));
      finalUrl = page.url;
      options?.checkFinalUrl?.(new URL(finalUrl));
      extracted = pageContents(page.body, page.contentType);
      fetched = true;
    } catch (error) {
      if (error instanceof AccountError) throw error;
      // Save the link even when the publisher blocks non-browser requests or times out.
    }

    const finalCanonical = canonicalUrl(finalUrl);
    if (finalCanonical !== canonical) {
      const redirected = this.store.itemFindByUrl([finalUrl, finalCanonical]);
      if (redirected) {
        if (options?.readable && !options.readable.includes(redirected.connectorId)) throw new AccountError('That page belongs to a section not shared with the agent.');
        const item = redirected.saved ? redirected : this.store.itemUpdate(redirected.id, { saved: true }, at);
        return { item, existing: true, fetched };
      }
    }

    const host = new URL(finalUrl).hostname.replace(/^www\./, '');
    const title = (extracted?.title || parsedInput.title || host).slice(0, 300);
    const text = extracted?.text?.trim() || '';
    const summary = text ? text.replace(/\s+/g, ' ').slice(0, 1000) : undefined;
    const item = this.store.itemSaveUrl({
      url: finalUrl,
      externalId: finalCanonical,
      title,
      ...(summary ? { summary } : {}),
      author: host,
      ...(text ? { text: { text, truncated: Boolean(extracted?.truncated), whole: !extracted?.truncated && text.length >= 200 } } : {}),
    }, at);
    return { item, existing: false, fetched };
  }

  /** Read each time, because tests and the demo replace the fetcher. A key is only ever asked for by its own company's ID. */
  private get webHost(): WebSearchHost {
    return { fetcher: this.keyedFetcher, key: id => this.credentials.get(id), pace: async provider => { if (provider === 'brave') await this.bravePacer.turn(); } };
  }

  /**
   * Words the person wrote, to the company they named, with their own key. The results are strangers' words. Each gets an
   * ID, and its address is kept here for an hour, so the agent can add one by its ID and never by an address of its choosing.
   */
  async webSearch(provider: WebSearchProvider, query: string, native?: NativeSearcher, signal?: AbortSignal, forbidApiKey = false) {
    // Native or delegated CLI search (Claude Code / Codex) runs in an isolated session holding only these words.
    const found = (provider === 'native' || isCliSearchProvider(provider))
      ? await searchNatively(native, query, signal, forbidApiKey)
      : await searchWeb(this.webHost, provider, query, signal);
    const now = Date.now();
    this.foundPages.prune(now);
    const results = found.results.map(result => {
      const id = `web-${randomUUID().slice(0, 8)}`;
      this.foundPages.set(id, { url: result.url, title: result.title }, now);
      return { id, ...result };
    });
    return { ...found, results };
  }

  /** A page a web search found in the last hour, or null. */
  foundPage(id: string): { url: string; title: string } | null {
    return this.foundPages.get(id) ?? null;
  }

  /**
   * The ID of a page a web search found in the last hour on the same site as this address, or null: the same address if
   * a search returned it, and otherwise the newest on that site. A later message in a chat no longer has the earlier
   * search's IDs. Only the found page's own address is ever read, so the rest of this address, which a model wrote,
   * never leaves this computer.
   */
  foundPageAt(address: string): string | null {
    const site = siteOf(address);
    if (!site) return null;
    const exact = sameAddress(address);
    let match: string | null = null;
    for (const [id, page] of this.foundPages.entries()) {
      if (siteOf(page.url) !== site) continue;
      if (exact !== null && sameAddress(page.url) === exact) return id;
      match = id;
    }
    return match;
  }

  /**
   * Adds the source a found page leads to: a site's feed, a podcast, or a YouTube channel, the same way an address the
   * person typed is added, and collects it at once. X is refused, because looking someone up there costs money.
   */
  async addFoundPage(id: string, kind?: 'rss' | 'podcast' | 'youtube'): Promise<{ sourceId: string; name: string; connectorId: string; itemsCollected?: number }> {
    const page = this.foundPage(id);
    if (!page) throw new AccountError('Search again, and use an id from its results.');
    const plan = await this.connectionPlan({ input: page.url, ...(kind ? { kind } : {}) });
    if (plan.status !== 'ready' || !plan.source) throw new AccountError(plan.message);
    if (plan.source.connectorId === 'x') throw new AccountError('X lookups cost money, so add X people by importing your follows.');
    const missing = plan.requirements.find(entry => entry.required && !entry.configured);
    if (missing) throw new AccountError(`Set up ${missing.label} in Settings first.`);
    const source = this.sourceAdd(plan.source);
    // Collected now, so the person sees its newest items at once. None of these kinds costs anything to collect.
    const [result] = await this.sync(source.id, 'agent').catch(() => [] as SyncResult[]);
    return { sourceId: source.id, name: source.name, connectorId: source.connectorId, ...(result?.status === 'ok' ? { itemsCollected: result.inserted } : {}) };
  }

  /**
   * Adds an address a web search found as an RSS source, when the person clicks its add button. The agent checks the address
   * is one the answer's search returned. It's read first, and only an RSS or Atom feed is added, never a page, a podcast, or
   * another kind of source. Its newest items are collected at once.
   */
  async searchFeedAdd(address: string, by: RefreshStartedBy = 'app'): Promise<{ status: 'added'; existing: boolean; source: Source; itemsCollected?: number } | { status: 'refused'; message: string }> {
    if (!this.connectors.has('rss')) return { status: 'refused', message: 'RSS feeds are not available here.' };
    let url: string;
    try { url = new URL(address).href; } catch { return { status: 'refused', message: 'That is not a public HTTPS address.' }; }
    const known = this.feedSources().get(url);
    if (known) return { status: 'added', existing: true, source: this.store.sourceGet(known) };
    const checked = await checkFoundFeed(url, response => createRssConnector(async () => response, { maxBytes: WEBSITE_FEED_BYTES, readKind: 'check' }), this.feedFetcher, 'website');
    if (checked.status === 'refused') return { status: 'refused', message: checked.message === 'That address is not a feed.' ? 'That result is not an RSS or Atom feed, so it was not added.' : checked.message };
    const moved = this.feedSources().get(new URL(checked.url).href);
    if (moved) return { status: 'added', existing: true, source: this.store.sourceGet(moved) };
    const source = this.sourceAdd({ connectorId: 'rss', name: checked.name, config: { url } });
    const [result] = await this.sync(source.id, by).catch(() => [] as SyncResult[]);
    return { status: 'added', existing: false, source: this.store.sourceGet(source.id), ...(result?.status === 'ok' ? { itemsCollected: result.inserted } : {}) };
  }

  /** One public page, read through Firecrawl with the person's own key. Strangers' words, kept nowhere. */
  webPageRead(address: string) {
    return readWebPage(this.webHost, address);
  }

  itemRead(id: string): Item {
    return this.store.itemGet(id);
  }

  /** The kinds of source this library has, whether or not their connector is installed here. */
  connectorsInUse(): string[] {
    return this.store.sourceConnectors();
  }

  /**
   * An item's whole text, for the one item asked about. It is strangers' words in plain text. Null when the library
   * holds none for it, which is every item whose source gave no more than its summary.
   */
  itemText(id: string): ItemText | null {
    return this.store.itemText(this.store.itemGet(id).id);
  }

  itemUpdate(id: string, change: { read?: boolean; saved?: boolean; at?: string }): Item {
    const { at, ...values } = itemChange.parse(change);
    return this.store.itemUpdate(id, values, this.changedAt(at));
  }

  /** Updates an item's read/saved state and keeps a one-click Undo handle restoring its prior state. */
  itemUpdateWithUndo(id: string, change: { read?: boolean; saved?: boolean }): { item: Item; undo: string } {
    const before = this.store.itemGet(id);
    const item = this.itemUpdate(id, change);
    const title = before.title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 80);
    const parts: string[] = [];
    if (change.saved !== undefined) parts.push(change.saved ? 'Saved' : 'Removed from Saved');
    if (change.read !== undefined) parts.push(change.read ? 'Marked read' : 'Marked unread');
    const label = `${parts.join(' and ')}: “${title}”.`;
    const undo = this.undoKeep(label, () => {
      this.itemUpdate(id, { ...(change.read !== undefined ? { read: before.read } : {}), ...(change.saved !== undefined ? { saved: before.saved } : {}) });
    });
    return { item, undo };
  }

  /** Creates a brand-new note and keeps a one-click Undo handle that deletes it only if still unedited. */
  noteCreateWithUndo(input: { title: string; body: string }, by: 'person' | 'agent' = 'agent'): { note: Note; undo: string } {
    const note = this.noteSave(input, by);
    const createdAt = note.updatedAt;
    const title = note.title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 80);
    const undo = this.undoKeep(`Saved note “${title}”.`, () => {
      const current = this.noteRead(note.id);
      if (current.updatedAt !== createdAt) throw new AccountError('That note was edited since it was saved, so it was kept.');
      this.noteDelete(note.id);
    });
    return { note, undo };
  }

  /** Counts unread items matching a mark-read scope without mutating anything. */
  itemsMarkReadCount(
    input: { sourceId?: string; connectorId?: string; folder?: string; saved?: boolean; query?: string; before?: string; ids?: string[] } = {},
    options?: { connectorIds?: readonly string[]; fetchedBefore?: string; liveOnly?: boolean; summariesOnly?: boolean },
  ): number {
    const { before, ...filter } = z.object({
      sourceId: z.string().min(1).max(200).optional(),
      connectorId: z.string().min(1).max(100).optional(),
      folder: folderFilterValue.optional(),
      saved: z.boolean().optional(),
      query: z.string().trim().min(1).max(200).optional(),
      before: isoDateValue.optional(),
      ids: z.array(z.string().min(1).max(200)).min(1).max(200).optional(),
    }).strict().parse(input);
    const normalizedBefore = before === undefined ? undefined : normalizeIsoBound(before, true);
    return this.store.itemsMarkReadCount({
      ...filter,
      ...(options?.connectorIds !== undefined ? { connectorIds: options.connectorIds } : {}),
      ...(options?.fetchedBefore !== undefined ? { fetchedBefore: options.fetchedBefore } : {}),
      ...(options?.liveOnly ? { liveOnly: true } : {}),
      ...(options?.summariesOnly ? { summariesOnly: true } : {}),
      ...(normalizedBefore === undefined ? {} : { before: normalizedBefore }),
    });
  }

  /** Marks every unread item matching a source, folder, section, saved view, search query, or explicit list read in one transaction. */
  itemsMarkRead(
    input: { sourceId?: string; connectorId?: string; folder?: string; saved?: boolean; query?: string; before?: string; ids?: string[]; at?: string } = {},
    options?: { connectorIds?: readonly string[]; fetchedBefore?: string; liveOnly?: boolean; summariesOnly?: boolean },
  ): { marked: number } {
    const { at, before, ...filter } = z.object({
      sourceId: z.string().min(1).max(200).optional(),
      connectorId: z.string().min(1).max(100).optional(),
      folder: folderFilterValue.optional(),
      saved: z.boolean().optional(),
      query: z.string().trim().min(1).max(200).optional(),
      before: isoDateValue.optional(),
      ids: z.array(z.string().min(1).max(200)).min(1).max(200).optional(),
      at: z.string().max(40).refine(value => !Number.isNaN(Date.parse(value)), 'Use an ISO timestamp for at.').optional(),
    }).strict().parse(input);
    const normalizedBefore = before === undefined ? undefined : normalizeIsoBound(before, true);
    return this.store.itemsMarkRead({
      ...filter,
      ...(options?.connectorIds !== undefined ? { connectorIds: options.connectorIds } : {}),
      ...(options?.fetchedBefore !== undefined ? { fetchedBefore: options.fetchedBefore } : {}),
      ...(options?.liveOnly ? { liveOnly: true } : {}),
      ...(options?.summariesOnly ? { summariesOnly: true } : {}),
      ...(normalizedBefore === undefined ? {} : { before: normalizedBefore }),
    }, this.changedAt(at));
  }

  /**
   * When a change was made, as one format of ISO time. A device's clock can be ahead, and a time from the future would
   * win against everything after it, so nothing counts as later than now.
   */
  changedAt(at?: string): string {
    return new Date(at === undefined ? this.now() : Math.min(Date.parse(at), this.now())).toISOString();
  }

  /**
   * The audio behind a link to play an episode, while the link works and the device it was made for may still read the
   * library. A device that has gone, or lost that, ends every link it had.
   */
  linkedAudio(token: string, range?: string) {
    const link = this.podcasts.linked(token);
    if (!link) throw new AudioMissing('This link has run out. Ask for another.');
    if (link.holder !== null) {
      const device = this.devices().list().items.find(entry => entry.id === link.holder);
      if (!device || (device.scopes !== null && !device.scopes.includes('library.read'))) {
        this.podcasts.unlink(link.holder);
        throw new AudioMissing('This link has run out. Ask for another.');
      }
    }
    return this.podcasts.audio(link.itemId, range);
  }

  /**
   * A change a caller sent with an `Idempotency-Key`. `new` means it runs, then `requestKeyFinish` or `requestKeyDrop`
   * says how it went. `done` is the answer it got the first time, `running` means that one hasn't finished, and
   * `reused` means the key came with a different request. A caller is a device, or this computer.
   */
  requestKeyClaim(input: { caller: string; key: string; method: string; path: string; body: unknown }) {
    if (!REQUEST_KEY.test(input.key)) throw new RequestKeyError('Idempotency-Key has to be 1 to 255 visible ASCII characters.');
    const digest = createHash('sha256').update(JSON.stringify([input.method, input.path, settled(input.body)])).digest('hex');
    const now = this.now();
    return this.store.requestKeyClaim(input.caller, input.key, digest, new Date(now).toISOString(), new Date(now - REQUEST_KEY_HOURS * 3_600_000).toISOString());
  }

  /** Keeps a successful answer for its key, unless it's too big to keep, which lets the key go. */
  requestKeyFinish(caller: string, key: string, status: number, value: unknown): void {
    const body = JSON.stringify(value);
    if (Buffer.byteLength(body) > REQUEST_KEY_MOST_BYTES) this.store.requestKeyDrop(caller, key);
    else this.store.requestKeyFinish(caller, key, status, body);
  }

  /** Lets go of a key whose change didn't happen. */
  requestKeyDrop(caller: string, key: string): void { this.store.requestKeyDrop(caller, key); }

  /** Called as a server starts, when nothing it holds can still be running. */
  requestKeysAbandoned(): void { this.store.requestKeysAbandoned(); }

  /**
   * What changed in the library after `since`, a cursor this returned before, so a phone can stay in step without reading
   * everything again. With no `since` it only says where the sequence is now: take that before reading the lists, then
   * carry on from it.
   */
  changes(input: { since?: string; limit?: number } = {}, { chats = false }: { chats?: boolean } = {}): ChangeFeed {
    const { since, limit } = changesInput.parse(input);
    // Cards that ran out stop counting as waiting, and the chats they were in come again, before the position is read.
    if (chats) this.store.proposalExpire(new Date(this.now()).toISOString());
    const library = this.store.libraryId();
    const position = this.store.changesPosition();
    const at = (seq: number) => `c1.${library}.${seq}`;
    const empty = (reset: boolean): ChangeFeed => ({ cursor: at(position.seq), reset, more: false, items: [], sources: [], episodes: [], ...(chats ? { chats: [] } : {}), notes: [], gone: [] });
    if (since === undefined) return empty(false);
    const parsed = CHANGES_CURSOR.exec(since);
    if (!parsed) throw new ChangesError('That cursor isn\'t one this server gave. Leave out since to start from now.');
    const after = Number(parsed[2]);
    // Another library, one restored from a copy, or a place before what's still kept: the lists have to be read again.
    if (parsed[1] !== library || after > position.seq || after < position.horizon) return empty(true);
    const { changes, more } = this.store.changesAfter(after, limit, { chats });
    // With nothing more for this caller, the cursor can move to where the sequence was, past what it doesn't get.
    const last = changes.at(-1)?.seq ?? after;
    const feed: ChangeFeed = { cursor: at(more ? last : Math.max(last, position.seq)), reset: false, more, items: [], sources: [], episodes: [], ...(chats ? { chats: [] } : {}), notes: [], gone: [] };
    const sources: Source[] = [];
    for (const change of changes) {
      if (change.kind === 'item') feed.items.push(change.item);
      else if (change.kind === 'source') sources.push(change.source);
      else if (change.kind === 'episode') feed.episodes.push(change.episode);
      else if (change.kind === 'chat') feed.chats?.push(change.chat);
      else if (change.kind === 'note') feed.notes.push(this.withNoteAudio(change.note));
      else feed.gone.push(change.gone);
    }
    feed.sources = this.sourceViews(sources);
    return feed;
  }

  edition(options: { limit?: number; perSource?: number; connectorIds?: readonly string[] } = {}): Edition {
    const { limit, perSource, connectorIds } = z.object({
      limit: z.number().int().min(1).max(100).default(20),
      perSource: z.number().int().min(1).max(100).default(2),
      connectorIds: z.array(z.string().min(1).max(100)).max(20).optional(),
    }).strict().parse(options);
    const now = this.now();
    const candidates = this.store.editionCandidates().filter(({ item }) => !connectorIds || connectorIds.includes(item.connectorId));
    const items = selectEditionItems(candidates, this.store.readUrls(), { now, limit, perSource });
    return { generatedAt: new Date(now).toISOString(), items, candidateCount: candidates.length, limit, perSource };
  }

  /** The stored selection only. Unlike dailyEdition, it never saves one, so a read cannot pin today's choice. */
  todayRead(options: { date?: string } = {}): DailyEdition | null {
    const { date } = z.object({ date: z.iso.date().default(localDate()) }).strict().parse(options);
    const selection = this.store.dailySelection(date);
    return selection ? { ...this.hydrated(date, selection), kept: true } : null;
  }

  dailyEdition(options: { date?: string; rebuild?: boolean } = {}): DailyEdition {
    const { date, rebuild } = z.object({ date: z.iso.date().default(localDate()), rebuild: z.boolean().default(false) })
      .strict().parse(options);
    // Reading a day keeps what it picked only for a day someone can be reading now. A phone fetching ahead, or one
    // asking for a day nobody read, gets an answer, and the day is picked when it comes, from what the library has then.
    const keep = this.keptDays().has(date);
    if (rebuild && !keep) throw new EditionError('Only today\'s and tomorrow\'s selection can be picked again.');
    let selection = rebuild ? null : this.store.dailySelection(date);
    let kept = selection !== null;
    // A refresh that already ran, here, in another process, or under an earlier version, counts as much as one that runs now.
    if (selection && date === localDate() && this.refreshedSince(date, selection)) selection = this.todayPickedAgain(date, selection);
    // Everything in it having gone is the same as having nothing in it, so today doesn't stay blank.
    const replaceEmpty = selection?.items.length === 0 || (selection !== null && date === localDate() && this.store.selectedItems(selection.items.map(item => item.id)).size === 0);
    if (!selection || replaceEmpty) {
      const edition = this.edition({ limit: 20, perSource: 3 });
      const proposal: EditionSelection = { ...edition, afterRefresh: this.refreshedOn(date),
        items: edition.items.map(({ id, score, reasons }) => ({ id, score, reasons })) };
      // Visiting an empty library should not pin an empty edition before its first sync.
      kept = keep && (proposal.items.length > 0 || rebuild);
      selection = kept ? this.store.saveDailySelection(date, proposal, rebuild || replaceEmpty) : proposal;
    }
    return { ...this.hydrated(date, selection), kept };
  }

  /**
   * The days whose selection is kept when it's first read: today and tomorrow here, because a phone somewhere it's
   * already tomorrow reads its own today, and Home's day, which is yesterday until the morning's first design starts.
   */
  private keptDays(): Set<string> {
    const days = new Set<string>();
    for (const at of new Set([Date.now(), this.now()])) { days.add(localDate(at)); days.add(localDate(dayAfter(at))); }
    days.add(homeDay(this.homeTimes(), this.now()));
    return days;
  }

  /** Whether a refresh of everything, by a person or the schedule, has finished on this day. */
  private refreshedOn(date: string): boolean {
    return this.store.refreshRuns(100, 0).items.some(run => (run.scope === 'all' || run.scope === 'due') && localDate(Date.parse(run.finishedAt)) === date);
  }

  /**
   * Today's selection stays as it is through reads, saves, reloads, and refreshes, with one exception. Opening the app in the
   * morning picks the day's items before anything has been collected, from whatever the library held the night before, and a
   * refresh a minute later would leave the day showing old things. So the first refresh of everything that brings something
   * in picks again, once. What the person already read or saved keeps its place, and the rest is filled from the new ranking.
   */
  private todayAfterRefresh(scope: RefreshScope, items: readonly SyncResult[]): void {
    if ((scope !== 'all' && scope !== 'due') || !items.some(item => item.inserted > 0)) return;
    const date = localDate();
    const stored = this.store.dailySelection(date);
    if (!stored || stored.afterRefresh || !stored.items.length) return;
    this.todayPickedAgain(date, stored);
  }

  /** Whether a refresh of everything brought something in on this day after a selection that hasn't had its second pick was made. */
  private refreshedSince(date: string, stored: EditionSelection): boolean {
    if (stored.afterRefresh || !stored.items.length) return false;
    const made = Date.parse(stored.generatedAt);
    return this.store.refreshRuns(100, 0).items.some(run => (run.scope === 'all' || run.scope === 'due') && run.inserted > 0 && Date.parse(run.finishedAt) > made && localDate(Date.parse(run.finishedAt)) === date);
  }

  private todayPickedAgain(date: string, stored: EditionSelection): EditionSelection {
    const current = this.store.selectedItems(stored.items.map(item => item.id));
    const kept = new Set(stored.items.filter(item => { const now = current.get(item.id); return now !== undefined && (now.read || now.saved); }).map(item => item.id));
    const { items: ranked, ...edition } = this.edition({ limit: stored.limit, perSource: stored.perSource });
    const fresh = ranked.filter(item => !kept.has(item.id)).map(({ id, score, reasons }) => ({ id, score, reasons }));
    const picked: EditionSelection['items'] = [];
    for (const was of stored.items) {
      const next = kept.has(was.id) ? was : fresh.shift();
      if (next) picked.push(next);
    }
    while (picked.length < stored.limit && fresh.length) picked.push(fresh.shift()!);
    return this.store.saveDailySelection(date, { ...edition, items: picked, afterRefresh: true }, true);
  }

  private hydrated(date: string, selection: EditionSelection): Omit<DailyEdition, 'kept'> {
    const currentItems = this.store.selectedItems(selection.items.map(item => item.id));
    const items: DailyEdition['items'] = [];
    for (const selected of selection.items) {
      const item = currentItems.get(selected.id);
      if (item) items.push({ ...item, score: selected.score, reasons: selected.reasons });
    }
    return { ...selection, date, items, completed: items.filter(item => item.read).length, total: items.length };
  }

  /** Home's schedule as stored, in order, without any time whose design has gone. A damaged row is no schedule, never an error. */
  private homeTimes(): HomeTime[] {
    const stored = storedHomeTimes.safeParse(this.store.settingGet(HOME_SCHEDULE));
    if (!stored.success) return [];
    const designs = new Set(this.store.homeDesigns().map(design => design.id));
    const times = [...stored.data].sort((a, b) => a.at - b.at).filter(time => designs.has(time.design));
    return homeTimesRefusal(times) ? [] : times;
  }

  /** A design picked from the bar, while it lasts: until the schedule's next time, or for good with no schedule. */
  private homeChosen(nextAt: number | null, now: number): string | null {
    const stored = storedHomeChoice.safeParse(this.store.settingGet(HOME_CHOICE));
    if (!stored.success || !this.store.homeDesign(stored.data.design)) return null;
    const { design, until } = stored.data;
    if (until === null) return nextAt === null ? design : null;
    const ends = Date.parse(until);
    // One that would outlast the next time is from another schedule, or another clock, so it's over.
    return Number.isFinite(ends) && now < ends && (nextAt === null || ends <= nextAt) ? design : null;
  }

  /**
   * Which design Home shows, why, until when, and whose day it is. The core decides this from the clock and the library,
   * and the window only asks, so a page never chooses when it shows or keeps itself showing.
   */
  private homeInForce(): { pageId: string; date: string; because: HomeView['shownBy']; changesAt: string | null; next: string | null } {
    const now = this.now();
    const times = this.homeTimes();
    const slot = homeSlot(times, now);
    const date = homeDay(times, now);
    const changesAt = slot ? new Date(slot.nextAt).toISOString() : null;
    const next = slot ? times[(slot.index + 1) % times.length]!.design : null;
    const chosen = this.homeChosen(slot?.nextAt ?? null, now);
    if (chosen) return { pageId: chosen, date, because: 'chosen', changesAt, next };
    if (slot) return { pageId: times[slot.index]!.design, date, because: 'schedule', changesAt, next };
    return { pageId: HOME_PAGE, date, because: 'only', changesAt: null, next: null };
  }

  /** A design someone named, or the one showing. */
  private homeDesignId(design?: string): string {
    if (design === undefined) return this.homeInForce().pageId;
    const id = designId.parse(design);
    if (!this.store.homeDesign(id)) throw new HomeChoiceError('There is no design with that ID. List the designs again.');
    return id;
  }

  /** What to draw. The page comes from storage and is checked again here, because a row is never trusted. */
  homeRead(): HomeView {
    const inForce = this.homeInForce();
    const { pageId, date } = inForce;
    const page = this.store.homePage(pageId);
    const stored = page.currentVersion === null ? null : this.store.homeVersion(pageId, page.currentVersion);
    const starter = HOME_STARTERS[0]!;
    const version = stored?.id ?? 0;
    const designs = this.store.homeDesigns().map(({ id, name }) => ({ id, name }));
    const designOf = (id: string): HomeDesign => designs.find(design => design.id === id) ?? { id, name: '' };
    const view: HomeView = {
      pageId, design: designOf(pageId), designs, shownBy: inForce.because, changesAt: inForce.changesAt,
      next: inForce.next !== null && inForce.next !== pageId ? designOf(inForce.next) : null,
      date, chosen: stored !== null, version, author: stored?.author ?? 'starter', label: stored?.label ?? starter.name,
      changedAt: stored?.createdAt ?? null, afterReading: stored?.afterReading ?? false, canUndo: this.homeCanUndo(pageId, stored), tree: [], css: '', items: [], more: false,
      problem: page.refusedVersion === version ? page.refusedReason : null, unfinished: page.drawVersion === version, starters: HOME_STARTERS.map(({ id, name, description }) => ({ id, name, description })),
    };
    if (view.problem) return view;
    let checked;
    try { checked = checkPage(stored ? shownSource(stored) : starter.source); }
    catch (error) {
      if (!(error instanceof HomeRefused)) throw error;
      return { ...view, problem: error.message };
    }
    return { ...view, ...this.homeFilled(pageId, checked, date, true) };
  }

  /** The first design can go back to having nothing chosen. Any other always has a version, so its number says which design it is. */
  private homeCanUndo(pageId: string, stored: { basedOn: number | null } | null): boolean {
    return stored !== null && (pageId === HOME_PAGE || stored.basedOn !== null);
  }

  /** A theme filled with today's items, to look at before choosing it. Nothing is stored, and it doesn't change Home. */
  homePreview(input: { starter: string }): { tree: PageNode[]; css: string; items: { id: string; read: boolean; saved: boolean }[] } {
    const { starter } = z.object({ starter: z.string().min(1).max(40) }).strict().parse(input);
    const chosen = HOME_STARTERS.find(entry => entry.id === starter);
    if (!chosen) throw new HomeChoiceError('There is no theme with that name.');
    const { tree, css, items } = this.homeFilled(HOME_PAGE, checkPage(chosen.source), localDate(), false);
    return { tree, css, items };
  }

  /** Puts a day's items and note widgets in a checked page. Home keeps where it put them, so nothing moves, and a preview keeps nothing. */
  private homeFilled(pageId: string, checked: CheckedPage, date: string, keep: boolean): { tree: PageNode[]; css: string; items: { id: string; read: boolean; saved: boolean }[]; notes?: string[]; more: boolean } {
    const { assignments, pool, remember } = this.homeArranged(pageId, checked, date, keep);
    const notesMap = new Map<string, NoteForPage>();
    const citedIds: string[] = [];
    for (const scope of checked.scopes) {
      if (scope.kind !== 'note') continue;
      let note = null;
      if (scope.ref.kind === 'id') note = this.store.noteFind(scope.ref.id);
      else {
        const auto = this.store.automationFind(scope.ref.automationId);
        if (auto?.lastNoteId) note = this.store.noteFind(auto.lastNoteId);
      }
      if (!note) continue;
      notesMap.set(scope.key, note);
      for (const part of citationParts(note.body.slice(0, 2_000))) {
        if (typeof part !== 'string' && !pool.has(part.id) && citedIds.length < 40) citedIds.push(part.id);
      }
    }
    if (citedIds.length) remember([...this.store.itemsByIdsVisible(citedIds, this.xHiddenWords()).values()]);
    // Only Home keeps going as it's scrolled. A preview shows the first part.
    const { tree, shown, continues, notesShown, citedShown } = fillPage(checked, assignments, pool, new Date(), keep, notesMap);
    const allItemIds = [...new Set([...shown, ...citedShown])];
    return {
      tree,
      css: checked.css,
      items: allItemIds.map(id => { const item = pool.get(id)!; return { id, read: item.read, saved: item.saved }; }),
      ...(notesShown.length ? { notes: notesShown } : {}),
      more: continues,
    };
  }

  /** Where a day's items go on a page, kept unless it's a preview, and the items themselves. */
  private homeArranged(pageId: string, checked: CheckedPage, date: string, keep: boolean): { assignments: Assignments; pool: Map<string, ItemForPage>; edition: DailyEdition; remember: (items: readonly ItemForPage[]) => void; wanted: (from: PageSource) => (item: ItemForPage) => boolean } {
    // The same stored selection Today shows, in the page's own arrangement.
    const edition = this.dailyEdition({ date });
    const folders = this.store.sourceFoldersById();
    const hiddenWords = this.xHiddenWords();
    const withFolder = (item: ItemForPage): ItemForPage => item.folder !== undefined ? item : { ...item, folder: folders.get(item.sourceId) ?? null };
    const enrichPodcasts = (items: readonly ItemForPage[]) => {
      const ids = items.filter(item => item.connectorId === 'podcast' && item.podcastState === undefined).map(item => item.id);
      if (!ids.length) return;
      const states = this.store.podcastHomeStates(ids);
      for (const id of ids) {
        const entry = pool.get(id);
        if (entry) pool.set(id, { ...entry, podcastState: states.get(id) ?? null });
      }
    };
    const pool = new Map<string, ItemForPage>(edition.items.map(item => [item.id, withFolder(item)]));
    const remember = (items: readonly Item[]) => {
      const added: ItemForPage[] = [];
      for (const item of items) {
        if (!pool.has(item.id)) {
          const enriched = withFolder(item);
          pool.set(item.id, enriched);
          added.push(enriched);
        }
      }
      enrichPodcasts(added);
    };
    enrichPodcasts([...pool.values()]);
    const previous = keep ? cleanAssignments(this.store.homeFill(pageId, date)) : {};
    const pinned = checked.scopes.flatMap(scope => scope.kind === 'pin' ? [scope.item] : []);
    remember([...this.store.itemsByIdsVisible([...Object.values(previous).flat(), ...pinned], hiddenWords).values()]);
    // A sensitive picture is never shown on a page, so it can't be what makes an item worth placing for its picture.
    const pictured = (item: Item) => Boolean(item.imageUrl) && !item.post?.warning && !item.post?.sensitive;
    const fitsDuration = (from: PageSource, item: ItemForPage): boolean => {
      if (from.minMinutes === undefined && from.maxMinutes === undefined) return true;
      const secs = item.podcastState?.duration || item.podcast?.duration;
      if (typeof secs !== 'number' || !Number.isFinite(secs) || secs <= 0) return false;
      const mins = secs / 60;
      if (from.minMinutes !== undefined && mins < from.minMinutes) return false;
      if (from.maxMinutes !== undefined && mins > from.maxMinutes) return false;
      return true;
    };
    const fitsConnector = (connector: string | undefined, item: Item): boolean => {
      if (!connector) return true;
      if (connector === 'people') return SOCIAL_CONNECTORS.has(item.connectorId);
      return item.connectorId === connector;
    };
    const hidesX = (item: Item): boolean => {
      if (item.connectorId !== 'x' || !hiddenWords.length) return false;
      const text = `${item.title} ${item.summary ?? ''} ${item.post ? postWords(item.post) : ''}`.toLowerCase();
      return hiddenWords.some(word => word && text.includes(word.toLowerCase()));
    };
    const wantedFor = (from: PageSource) => (item: ItemForPage) => !hidesX(item) && (!from.picture || pictured(item)) && fitsDuration(from, pool.get(item.id) ?? item);
    const candidates = (from: PageSource): readonly string[] => {
      const wanted = wantedFor(from);
      if (from.list === 'today') return edition.items.filter(item => fitsConnector(from.connector, item) && wanted(pool.get(item.id) ?? item)).map(item => item.id);
      const rows = this.homeQueryFrom(from, MAX_ITEMS * 2, hiddenWords);
      remember(rows);
      return rows.map(row => pool.get(row.id) ?? row).filter(wanted).map(item => item.id);
    };
    const { assignments, changed } = assign(checked, previous, id => pool.has(id), candidates);
    if (keep && changed) this.homeKeepFill(pageId, date, storedAssignments(checked, assignments));
    return { assignments, pool, edition, remember, wanted: wantedFor };
  }

  private homeKeepFill(pageId: string, date: string, assignments: Assignments): void {
    this.store.homeSaveFill(pageId, date, assignments, localDate(this.now() - HOME_FILLS_KEPT_DAYS * DAY_MS));
  }

  /**
   * The next items for a list with data-more, as the page is scrolled. What's been added is kept for the day in the order it
   * was added, so asking again, reloading, or a refresh never moves or repeats anything. It ends: when nothing is left, or
   * MORE_LIMIT in. Asked about a version or day that isn't the one in force, it says so, and the window reloads.
   */
  homeMore(input: { version: number; date: string; after: number }): HomeMore {
    const { version, date, after } = z.object({ version: z.number().int().min(0), date: z.iso.date(), after: z.number().int().min(0).max(MORE_LIMIT) }).strict().parse(input);
    const inForce = this.homeInForce();
    const page = this.store.homePage(inForce.pageId);
    const current = page.currentVersion ?? 0;
    if (version !== current || date !== inForce.date || page.refusedVersion === current) return { stale: true };
    const stored = page.currentVersion === null ? null : this.store.homeVersion(inForce.pageId, page.currentVersion);
    let checked;
    try { checked = checkPage(stored ? shownSource(stored) : HOME_STARTERS[0]!.source); }
    catch (error) {
      if (error instanceof HomeRefused) return { stale: true };
      throw error;
    }
    const scope = continuingList(checked);
    if (!scope) return { stale: false, tree: [], items: [], next: after, last: true };
    const { assignments, pool, edition, remember, wanted } = this.homeArranged(inForce.pageId, checked, date, true);
    const key = moreKey(scope);
    const added = [...(assignments[key] ?? [])];
    // More than has been added means the window is behind a refill, and has to start again.
    if (after > added.length) return { stale: true };
    const elsewhere = new Set(Object.entries(assignments).flatMap(([name, ids]) => name === key ? [] : ids));
    let ids: string[];
    let last: boolean;
    if (after < added.length) {
      ids = added.slice(after, after + MORE_BATCH);
      last = after + ids.length >= MORE_LIMIT;
    } else {
      const room = Math.min(MORE_BATCH, MORE_LIMIT - added.length);
      const used = new Set([...elsewhere, ...added]);
      ids = [];
      for (const id of this.homeMoreCandidates(scope.from, edition, remember, wanted(scope.from))) {
        if (ids.length >= room) break;
        if (!used.has(id) && pool.has(id)) { ids.push(id); used.add(id); }
      }
      if (ids.length) this.homeKeepFill(inForce.pageId, date, { ...storedAssignments(checked, assignments), [key]: [...added, ...ids] });
      last = ids.length < room || added.length + ids.length >= MORE_LIMIT;
    }
    const { tree, shown } = fillMore(checked, ids.filter(id => !elsewhere.has(id)), pool);
    return { stale: false, tree, items: shown.map(id => { const item = pool.get(id)!; return { id, read: item.read, saved: item.saved }; }), next: after + ids.length, last };
  }

  private homeQueryFrom(from: PageSource, limit: number, hiddenWords: readonly string[]): Item[] {
    if (from.list === 'up-next') {
      const ids = this.store.podcasts.upNext().map(row => row.id);
      const byId = this.store.itemsByIdsVisible(ids, hiddenWords);
      return ids.map(id => byId.get(id)).filter((item): item is Item => Boolean(item));
    }
    if (from.list === 'folder') return this.store.itemList({ folder: from.folder, liveOnly: true, limit, offset: 0 }).items;
    if (from.list === 'source') return this.store.itemList({ sourceId: from.sourceId, liveOnly: true, limit, offset: 0 }).items;
    if (from.connector === 'people') {
      const people = { networks: [...SOCIAL_CONNECTORS] as ('x' | 'bluesky' | 'mastodon')[], hiddenWords };
      return this.store.itemList({ people, ...(from.list === 'saved' ? { saved: true } : from.list === 'unread' ? { unread: true } : {}), limit, offset: 0 }).items;
    }
    const isSavedPage = from.connector === 'saved-page';
    const connectorFilter = from.connector ? { connectorId: from.connector } : {};
    if (from.list === 'unread') return this.store.itemList({ ...connectorFilter, unread: true, ...(isSavedPage ? {} : { liveOnly: true }), limit, offset: 0 }).items;
    return this.store.itemList({ ...connectorFilter, ...(from.list === 'saved' ? { saved: true } : isSavedPage ? {} : { liveOnly: true }), limit, offset: 0 }).items;
  }

  /** Past what a page placed itself: the rest of today's selection, then the same ranking further on, or more of its list. */
  private homeMoreCandidates(from: PageSource, edition: DailyEdition, remember: (items: readonly ItemForPage[]) => void, wanted: (item: ItemForPage) => boolean): string[] {
    const fitsConnector = (item: Item) => !from.connector || (from.connector === 'people' ? SOCIAL_CONNECTORS.has(item.connectorId) : item.connectorId === from.connector);
    const fits = (item: ItemForPage) => fitsConnector(item) && wanted(item);
    if (from.list === 'today') {
      const further = this.edition({ limit: 100, perSource: HOME_MORE_PER_SOURCE }).items;
      remember(further);
      return [...edition.items, ...further].filter(fits).map(item => item.id);
    }
    const rows = this.homeQueryFrom(from, MAX_ITEMS * 2 + MORE_LIMIT, this.xHiddenWords());
    remember(rows);
    return rows.filter(fits).map(item => item.id);
  }

  homeVersions(design?: string): { items: HomeVersion[] } {
    const pageId = this.homeDesignId(design);
    const { currentVersion } = this.store.homePage(pageId);
    const all = this.store.homeVersions(pageId);
    const byId = new Map(all.map(version => [version.id, version]));
    // The theme a written page began as, found by going back through what each was based on.
    const began = (version: (typeof all)[number]): string | null => {
      let at = version.basedOn === null ? undefined : byId.get(version.basedOn);
      for (let steps = 0; at && steps < 100; steps += 1) {
        if (at.author === 'starter') return at.label;
        at = at.basedOn === null ? undefined : byId.get(at.basedOn);
      }
      return null;
    };
    const name = (version: (typeof all)[number]): string => {
      if (version.author === 'starter' || !WRITTEN_LABELS.has(version.label)) return version.label;
      const theme = began(version);
      return `${version.author === 'agent' ? 'The agent\'s' : 'Your'} ${theme ?? 'page'}`;
    };
    // Themes aren't history: each is always the same page, and the theme menu lists them. What's worth going back to is
    // a page someone wrote, and what's showing is here so a reader can tell where they are. Going back to a page copies
    // it forward, so each page is listed once, as its newest copy.
    const listed = new Set<string>();
    return { items: all.filter(version => version.author !== 'starter' ? !listed.has(version.source) && Boolean(listed.add(version.source)) : version.id === currentVersion)
      .map(version => ({ id: version.id, author: version.author, label: version.label, name: name(version), createdAt: version.createdAt, afterReading: version.afterReading, pinned: version.pinned, current: version.id === currentVersion })) };
  }

  /** Makes a page a design's newest version: the design `basedOn` belongs to, or the one named, or the one showing. Checked first, so nothing refused is ever stored. */
  homePublish(input: { source: string; basedOn?: number | null | undefined; label?: string | undefined; author?: 'person' | 'agent' | undefined; afterReading?: boolean | undefined; design?: string | undefined }): HomeView {
    const { source, basedOn, label, author, afterReading, design } = z.object({ source: z.string().min(1).max(MAX_PAGE_BYTES * 4), basedOn: z.number().int().positive().nullable().optional(), label: z.string().trim().min(1).max(80).optional(), author: z.enum(['person', 'agent']).default('person'), afterReading: z.boolean().default(false), design: designId.optional() }).strict().parse(input);
    checkPage(source);
    const pageId = (basedOn ? this.store.homeVersionDesign(basedOn) : null) ?? this.homeDesignId(design);
    const current = this.store.homePage(pageId).currentVersion;
    // Named when it's made, by whose page it is and the theme it began as, so the name stays with it wherever it's copied.
    const from = basedOn === undefined ? current : basedOn;
    const base = from === null ? null : this.store.homeVersion(pageId, from);
    // Before anything is chosen, the first design shows the first theme.
    const began = base === null ? (from === null && pageId === HOME_PAGE ? HOME_STARTERS[0]!.name : null) : base.author === 'starter' ? base.label : (found => found && found !== 'page' ? found : null)(WRITTEN_NAME.exec(base.label)?.[1]);
    const whose = author === 'agent' ? 'The agent\'s' : 'Your';
    this.store.homeAdd(pageId, { source, author, label: label ?? `${whose} ${began ?? 'page'}`, basedOn: from, afterReading, keep: HOME_VERSIONS_KEPT });
    return this.homeRead();
  }

  /** The source of a version, of a design's current one, or of the first starter page for version 0. Only ever what passed the check, or null. */
  homeSource(version?: number, design?: string): { version: number; design: string; source: string; afterReading: boolean; author: string; label: string } | null {
    // Version 0 is the first design's starter page, from before anything was chosen.
    const pageId = version === 0 ? HOME_PAGE : version ? this.store.homeVersionDesign(version) : this.homeDesignId(design);
    if (pageId === null) return null;
    const wanted = version ?? this.store.homePage(pageId).currentVersion ?? 0;
    if (wanted === 0) return pageId === HOME_PAGE ? { version: 0, design: HOME_PAGE, source: HOME_STARTERS[0]!.source, afterReading: false, author: 'starter', label: HOME_STARTERS[0]!.name } : null;
    const row = this.store.homeVersion(pageId, wanted);
    return row && { version: row.id, design: pageId, source: shownSource(row), afterReading: row.afterReading, author: row.author, label: row.label };
  }

  /** What a new source would add to the version it started from. */
  homeNewWords(source: string, basedOn: number): string[] {
    return newWords(this.homeSource(basedOn)?.source ?? null, checkPage(source));
  }

  /** A small edit: stylesheet to add, and one piece of the page to replace. What comes out goes through the same check. */
  homeEdited(basedOn: number, change: { addCss?: string | undefined; find?: string | undefined; replaceWith?: string | undefined }): string {
    const current = this.homeSource(basedOn);
    if (!current) throw new HomeChoiceError('There is no version with that number. Read the page again.');
    let source = current.source;
    if (change.find !== undefined) {
      const first = source.indexOf(change.find);
      if (first < 0) throw new HomeChoiceError('That text is not on the page. Read the page again.');
      if (source.indexOf(change.find, first + 1) >= 0) throw new HomeChoiceError('That text is on the page more than once. Include more around it.');
      source = source.slice(0, first) + (change.replaceWith ?? '') + source.slice(first + change.find.length);
    }
    if (change.addCss !== undefined) source = `${source}\n<style>${change.addCss.replace(/<\/style/gi, '')}</style>`;
    return source;
  }

  /** How much there is to lay out, with no one's words in it, so a design can't be steered by what it would show. */
  homeShapes(): { version: number; label: string; lists: Record<string, { items: number; withPictures: number; titleLength: { median: number; longest: number }; kinds: Record<string, number> }> } {
    const current = this.homeSource();
    const shape = (items: readonly Item[]) => {
      const lengths = items.map(item => (item.summary && SOCIAL_CONNECTORS.has(item.connectorId) ? item.summary : item.title).length).sort((a, b) => a - b);
      const kinds: Record<string, number> = {};
      for (const item of items) {
        const kind = item.connectorId === 'podcast' ? 'podcast' : item.kind;
        kinds[kind] = (kinds[kind] ?? 0) + 1;
      }
      return { items: items.length, withPictures: items.filter(item => item.imageUrl).length, titleLength: { median: lengths[Math.floor(lengths.length / 2)] ?? 0, longest: lengths.at(-1) ?? 0 }, kinds };
    };
    const lists: Record<string, ReturnType<typeof shape>> = { today: shape(this.todayRead()?.items ?? []) };
    lists.latest = shape(this.store.itemList({ liveOnly: true, limit: MAX_ITEMS, offset: 0 }).items);
    for (const connector of ['rss', 'podcast', 'youtube', 'x', 'bluesky', 'mastodon']) {
      lists[`latest:${connector}`] = shape(this.store.itemList({ connectorId: connector, liveOnly: true, limit: MAX_ITEMS, offset: 0 }).items);
    }
    lists.saved = shape(this.store.itemList({ saved: true, limit: MAX_ITEMS, offset: 0 }).items);
    return { version: current?.version ?? 0, label: current?.label ?? '', lists };
  }

  /** Goes to a starter page or an earlier version, as a new version, so Undo comes back here and not to whatever came before that one. */
  homeUse(input: { starter?: string | undefined; version?: number | undefined; design?: string | undefined }): HomeView {
    const { starter, version, design } = z.object({ starter: z.string().min(1).max(40).optional(), version: z.number().int().positive().optional(), design: designId.optional() }).strict().refine(value => (value.starter === undefined) !== (value.version === undefined), 'Choose a starter or a version.').parse(input);
    if (starter !== undefined) {
      const chosen = HOME_STARTERS.find(entry => entry.id === starter);
      if (!chosen) throw new HomeChoiceError('There is no theme with that name.');
      const pageId = this.homeDesignId(design);
      const { currentVersion } = this.store.homePage(pageId);
      const showing = currentVersion === null ? null : this.store.homeVersion(pageId, currentVersion);
      // Choosing the theme that's already showing changes nothing, so it adds nothing.
      if (!(showing?.author === 'starter' && showing.label === chosen.name)) {
        this.store.homeAdd(pageId, { source: chosen.source, author: 'starter', label: chosen.name, basedOn: currentVersion, afterReading: false, keep: HOME_VERSIONS_KEPT });
      }
    } else {
      // A version belongs to one design, so that's the one it goes back to.
      const pageId = this.store.homeVersionDesign(version!);
      const chosen = pageId === null ? null : this.store.homeVersion(pageId, version!);
      if (!pageId || !chosen) throw new HomeChoiceError('There is no version with that number.');
      const current = this.store.homePage(pageId).currentVersion;
      if (current !== chosen.id) this.store.homeAdd(pageId, { source: shownSource(chosen), author: chosen.author, label: chosen.label, basedOn: current, afterReading: chosen.afterReading, keep: HOME_VERSIONS_KEPT });
    }
    return this.homeRead();
  }

  /** Back one version of a design, the one showing unless another is named. Moves a pointer and deletes nothing. */
  homeUndo(input: { design?: string | undefined } = {}): HomeView {
    const { design } = z.object({ design: designId.optional() }).strict().parse(input);
    const pageId = this.homeDesignId(design);
    const { currentVersion } = this.store.homePage(pageId);
    const current = currentVersion === null ? null : this.store.homeVersion(pageId, currentVersion);
    if (!current || !this.homeCanUndo(pageId, current)) throw new HomeChoiceError(current ? 'This is the design\'s first version, so there is nothing to undo.' : 'There is nothing to undo.');
    this.store.homePoint(pageId, current.basedOn);
    return this.homeRead();
  }

  /** Picks the day's items again, for Home and Today, since Home shows Today's selection. Nothing else ever moves them. */
  homeRefill(): HomeView {
    const { date } = this.homeInForce();
    this.dailyEdition({ date, rebuild: true });
    this.store.homeClearFills(date);
    return this.homeRead();
  }

  /**
   * A client saying how a draw went, so a page that never finished, hid its sources, or froze the window opens as Today next
   * time. It's recorded on the design the version belongs to, whichever is showing now, because a page that froze the
   * window just before a switch still has to be kept from freezing it again.
   */
  homeRenderReport(input: { version: number; state: 'started' | 'finished' | 'refused'; reason?: 'hidden-source' | 'build-failed' | 'froze' | undefined }): { ok: true } {
    const { version, state, reason } = z.object({ version: z.number().int().min(0), state: z.enum(['started', 'finished', 'refused']), reason: z.enum(['hidden-source', 'build-failed', 'froze']).optional() }).strict().parse(input);
    const pageId = version === 0 ? HOME_PAGE : this.store.homeVersionDesign(version);
    if (pageId === null || version !== (this.store.homePage(pageId).currentVersion ?? 0)) return { ok: true };
    if (state === 'started') this.store.homeDrawStarted(pageId, version);
    else this.store.homeDrawFinished(pageId, state === 'refused' ? { version, reason: HOME_REFUSALS[reason ?? 'build-failed'] } : null);
    return { ok: true };
  }

  /** Every design, which one is showing, and which ones the schedule names. Names are the person's words or a theme's. */
  homeDesigns(): HomeDesignList {
    const inForce = this.homeInForce();
    const scheduled = new Set(this.homeTimes().map(time => time.design));
    return {
      items: this.store.homeDesigns().map(({ id, name, createdAt }) => {
        const { currentVersion } = this.store.homePage(id);
        const current = currentVersion === null ? null : this.store.homeVersion(id, currentVersion);
        return { id, name, createdAt, showing: id === inForce.pageId, scheduled: scheduled.has(id), version: current?.id ?? 0, label: current?.label ?? HOME_STARTERS[0]!.name };
      }),
      max: HOME_DESIGNS_MAX,
    };
  }

  private homeNameRefusal(name: string, except?: string): string | null {
    const wanted = name.trim().toLocaleLowerCase();
    return this.store.homeDesigns().some(design => design.id !== except && design.name.trim().toLocaleLowerCase() === wanted) ? `There is already a design called ${name.trim()}.` : null;
  }

  /** A new design, from a theme or as a copy of another design. It doesn't show until it's chosen or scheduled. */
  homeDesignAdd(input: { name: string; starter?: string | undefined; from?: string | undefined }): HomeDesign {
    const { name, starter, from } = z.object({ name: designName, starter: z.string().min(1).max(40).optional(), from: designId.optional() }).strict().refine(value => value.starter === undefined || value.from === undefined, 'Start from a theme or a design, not both.').parse(input);
    const refused = this.homeDesignAddRefusal({ name, starter, from });
    if (refused) throw new HomeChoiceError(refused);
    let first: { source: string; author: string; label: string; afterReading: boolean };
    if (starter !== undefined) {
      const chosen = HOME_STARTERS.find(entry => entry.id === starter);
      if (!chosen) throw new HomeChoiceError('There is no theme with that name.');
      first = { source: chosen.source, author: 'starter', label: chosen.name, afterReading: false };
    } else {
      const copied = this.homeSource(undefined, from);
      if (!copied) throw new HomeChoiceError('That design has nothing to copy.');
      // A copy says what it is, and keeps the mark if it was changed after reading.
      first = { source: copied.source, author: copied.author, label: copied.label, afterReading: copied.afterReading };
    }
    let id: string;
    do id = `d${randomUUID().replaceAll('-', '').slice(0, 10)}`; while (this.store.homeDesign(id));
    this.store.homeDesignAdd(id, name, { ...first, keep: HOME_VERSIONS_KEPT });
    return { id, name };
  }

  /** Why a design can't be made like this, or null. It changes nothing, so a card can be checked before it's shown. */
  homeDesignAddRefusal({ name, starter, from }: { name: string; starter?: string | undefined; from?: string | undefined }): string | null {
    if (!designName.safeParse(name).success) return 'A design\'s name is plain text on one line, at most 40 characters.';
    if (starter !== undefined && !HOME_STARTERS.some(entry => entry.id === starter)) return 'There is no theme with that name.';
    if (from !== undefined && !this.store.homeDesign(from)) return 'There is no design with that ID. List the designs again.';
    if (this.store.homeDesigns().length >= HOME_DESIGNS_MAX) return `Home has at most ${HOME_DESIGNS_MAX} designs. Remove one first.`;
    return this.homeNameRefusal(name);
  }

  /** Why these times can't be the schedule, or null, and the times in order. It changes nothing. */
  homeScheduleRefusal(times: readonly { at: string; design: string }[]): string | null {
    const parsed: HomeTime[] = [];
    for (const time of times) {
      try { parsed.push({ at: parseClock(time.at), design: time.design }); }
      catch (error) { return (error as Error).message; }
      if (!this.store.homeDesign(time.design)) return 'There is no design with that ID. List the designs again.';
    }
    return homeTimesRefusal(parsed.sort((a, b) => a.at - b.at));
  }

  homeDesignRename(input: { design: string; name: string }): HomeDesign {
    const { design, name } = z.object({ design: designId, name: designName }).strict().parse(input);
    const pageId = this.homeDesignId(design);
    const refused = this.homeNameRefusal(name, pageId);
    if (refused) throw new HomeChoiceError(refused);
    this.store.homeDesignRename(pageId, name);
    return { id: pageId, name };
  }

  /** Takes a design away with its versions. The first design stays, and one the schedule names has to come out of it first. */
  homeDesignRemove(input: { design: string }): HomeDesignList {
    const { design } = z.object({ design: designId }).strict().parse(input);
    const pageId = this.homeDesignId(design);
    if (pageId === HOME_PAGE) throw new HomeChoiceError('The first design stays, so Home always has one to show. Rename it or change its theme instead.');
    if (this.homeTimes().some(time => time.design === pageId)) throw new HomeChoiceError('The schedule shows this design. Take it out of the schedule first.');
    this.store.atomically(() => {
      if (storedHomeChoice.safeParse(this.store.settingGet(HOME_CHOICE)).data?.design === pageId) this.store.settingRemove(HOME_CHOICE);
      this.store.homeDesignRemove(pageId);
    });
    return this.homeDesigns();
  }

  homeSchedule(): HomeSchedule {
    const inForce = this.homeInForce();
    const names = new Map(this.store.homeDesigns().map(design => [design.id, design.name]));
    return {
      times: this.homeTimes().map(time => ({ at: clockLabel(time.at), design: time.design, name: names.get(time.design) ?? '' })),
      showing: { id: inForce.pageId, name: names.get(inForce.pageId) ?? '' }, shownBy: inForce.because, changesAt: inForce.changesAt, day: inForce.date,
      canUndo: this.store.settingGet(HOME_SCHEDULE_BEFORE) !== undefined, max: HOME_TIMES_MAX,
    };
  }

  /**
   * Which design shows from when. Each runs until the next time, so the last one of the day runs on past midnight. An empty
   * list is no schedule, and the design showing stays. A choice from the bar ends, because the schedule says what's next.
   */
  homeScheduleSet(input: { times: { at: string; design: string }[] }): HomeSchedule {
    const { times } = z.object({ times: z.array(z.object({ at: z.string().min(1).max(5), design: designId }).strict()).max(HOME_TIMES_MAX) }).strict().parse(input);
    const refused = this.homeScheduleRefusal(times);
    if (refused) throw new HomeChoiceError(refused);
    const parsed: HomeTime[] = times.map(time => ({ at: parseClock(time.at), design: time.design })).sort((a, b) => a.at - b.at);
    const showing = this.homeInForce().pageId;
    this.store.atomically(() => {
      this.store.settingSet(HOME_SCHEDULE_BEFORE, this.homeTimes());
      this.homeStoreTimes(parsed, showing);
    });
    return this.homeSchedule();
  }

  /** Puts back the schedule before the last change, which can be done again to come back. */
  homeScheduleUndo(): HomeSchedule {
    const before = storedHomeTimes.safeParse(this.store.settingGet(HOME_SCHEDULE_BEFORE));
    if (!before.success) throw new HomeChoiceError('There is no earlier schedule to go back to.');
    const showing = this.homeInForce().pageId;
    this.store.atomically(() => {
      this.store.settingSet(HOME_SCHEDULE_BEFORE, this.homeTimes());
      this.homeStoreTimes(before.data, showing);
    });
    return this.homeSchedule();
  }

  private homeStoreTimes(times: readonly HomeTime[], showing: string): void {
    this.store.settingSet(HOME_SCHEDULE, times);
    if (times.length || showing === HOME_PAGE) this.store.settingRemove(HOME_CHOICE);
    // With no schedule, what was showing stays.
    else this.store.settingSet(HOME_CHOICE, { design: showing, until: null });
  }

  /** Shows a design now, until the schedule's next time, or for good with no schedule. */
  homeChoose(input: { design: string }): HomeView {
    const { design } = z.object({ design: designId }).strict().parse(input);
    const pageId = this.homeDesignId(design);
    const now = this.now();
    const times = this.homeTimes();
    const slot = homeSlot(times, now);
    const scheduled = slot ? times[slot.index]!.design : HOME_PAGE;
    if (pageId === scheduled) this.store.settingRemove(HOME_CHOICE);
    else this.store.settingSet(HOME_CHOICE, { design: pageId, until: slot ? new Date(slot.nextAt).toISOString() : null });
    return this.homeRead();
  }
}
