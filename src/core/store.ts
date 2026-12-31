import { CollectionLog, collectionCounts } from './collection-log.js';
import type { CollectionCounts, CollectionRun } from './types.js';
import type { AnswerTiming } from './agent-activity.js';
import { podcastLinks } from './podcast-audio.js';
import { PodcastStore } from './podcast-store.js';
import { OLDEST_UPGRADABLE, SCHEMA, SCHEMA_VERSION, STEPS } from './schema.js';
import { CHAT_ORIGINS, MAX_ITEM_TEXT } from './types.js';
import { PODCAST_DEFAULTS, podcastDetails, type PodcastTranscript } from './podcast-types.js';
import { randomUUID } from 'node:crypto';
import type { PodcastDigestWindow } from './podcast-digest.js';
import { chmodSync, closeSync, constants, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import type { Keep } from './retention.js';
import { automationScopeSchema, type Automation, type AutomationScope } from './automations.js';
import { citationParts } from './citations.js';
import { libraryFault, RefusedError } from './failures.js';
import { BLOGROLL_EXCLUDED_HOSTS, extractItemLinks, normalizeLink } from './links.js';
import { postDetails, postWords, type PostDetails } from './posts.js';
import { xFeedSettings, xFeedSettingsRevision, budgetDay, hidesWords, MEDIA_COST_MICROS, POST_COST_MICROS, type XFeedSettings, X_COOLDOWN_MS, X_POST_MOST_MICROS } from './x-feed.js';
import { DEFAULT_REFRESH_HOURS } from './schedule.js';
import { youtubeImage } from '../connectors/images.js';
import { itemPosition, listPosition } from './item-position.js';
import { profileUrl } from './profiles.js';

/** A stored configuration, which the core wrote itself. Anything unreadable counts as empty. */
const parseConfig = (value: unknown): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(String(value));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
};
import type { AccountSourceProvider, AppSettingsChange, DirectorySearchChange, FeedImportResult, OpenPageChange, SubscriptionKind, AccountReconciliationStatus, AccountSourceProposal, AgentChat, ChatContext, ChatOrigin, AutomationRun, AgentMessage, AgentProposal, SearchFeed, SearchLink, AgentSearchHit, ChatRecordCounts, EditionSelection, Note, ItemReferences, Item, ItemPage, ItemPosition, ItemQuery, LibraryStatus, Page, RefreshFailure, RefreshRun, RefreshRunDetail, RefreshScope, RefreshStartedBy, Source, SyncBatch, IncomingItem, SuggestedShow, AnswerHelp, ChangeGone, PositionedPage, ItemText, UiNavView } from './types.js';

// The file keeps its original name, so a library made before the app was renamed still opens.
export const LIBRARY_FILE = 'fn-internet.sqlite';
/** How many earlier theme choices Undo can step back through. They hold nothing a theme menu doesn't. */
export const THEME_STEPS_KEPT = 5;
/** What the file was called when the app was Little Internet. A library that still has it is renamed as it's opened. */
const FORMER_LIBRARY_FILE = 'little-internet.sqlite';
/** The design Home had before there were several. It can't be removed, so Home always has one to show. */
export const HOME_FIRST_DESIGN = 'home';
/** First-run setup state. Seeded only when creating a brand-new database (`version === 0`). */
export const ONBOARDING_STATE = 'onboarding.state';
export const BACKUP_SETTINGS = 'backup.settings';
/** How long the refresh log keeps a refresh, the most refreshes it keeps, and the most failures it keeps for one. */
export const REFRESH_LOG_DAYS = 30;
/**
 * How long what was removed stays in the change sequence. A client that last caught up longer ago than this starts
 * again from the beginning. It's as long as a device can go unused before it has to sign in again.
 */
export const CHANGES_GONE_DAYS = 90;
const LIBRARY_ID = 'library.id';
export const REFRESH_LOG_RUNS = 500;
export const REFRESH_LOG_FAILURES = 200;

/**
 * How many items a source keeps the first time it's collected, by kind: the newest, so adding a podcast brings its latest
 * episodes and not a back catalogue of a thousand. What's passed over is kept in passed_items, so a later refresh can't
 * bring it in either. Adding the source again by hand starts this over. X isn't here, because its reads are already
 * bounded and paid for. A site's section opens each article as a page, so its connector opens only this many and names
 * the rest as passed over, and this is also the most it opens in any later run.
 */
export const FIRST_COLLECTION: Readonly<Record<string, number>> = { rss: 25, podcast: 5, youtube: 10, bluesky: 20, mastodon: 20, site: 25 };

// The proposals whose action only the window can carry out.
export const WINDOW_TOOLS: readonly string[] = ['app_settings', 'browser_open', 'directory_search_open', 'ui_open_item', 'ui_show_items', 'ui_open_note', 'ui_open_view'];

/** Normalizes a stored WINDOW_TOOLS input into the discriminated windowChange payload sent to the desktop window. */
export function windowChangeFor(tool: string, input: unknown): AgentProposal['windowChange'] {
  if (!WINDOW_TOOLS.includes(tool) || !input || typeof input !== 'object') return null;
  if (tool === 'ui_open_item') return { ui: 'open_item', ...(input as { id: string; seconds?: number }) };
  if (tool === 'ui_show_items') return { ui: 'show_items', ...(input as { title: string; ids: string[] }) };
  if (tool === 'ui_open_note') return { ui: 'open_note', ...(input as { id: string }) };
  if (tool === 'ui_open_view') return { ui: 'open_view', ...(input as { view: UiNavView; sourceId?: string; folder?: string; settingsSection?: string }) };
  return input as AppSettingsChange | OpenPageChange | DirectorySearchChange;
}

export interface HomePageRow { currentVersion: number | null; drawVersion: number | null; refusedVersion: number | null; refusedReason: string | null }
export interface HomeVersionRow { id: number; source: string; author: string; label: string; basedOn: number | null; afterReading: boolean; pinned: boolean; createdAt: string }
export interface HomeDesignRow { id: string; name: string; createdAt: string }
type HomeVersionInput = { source: string; author: string; label: string; basedOn: number | null; afterReading: boolean; keep: number };
/** Someone else changed the page after this version was started from it. */
export class HomeConflict extends Error {
  constructor() { super('Home changed while this was being made. Look at the page again, then try again.'); this.name = 'HomeConflict'; }
}

type Row = Record<string, unknown>;
const homeVersionFromRow = (r: Row): HomeVersionRow => ({
  id: Number(r.id), source: String(r.source), author: String(r.author), label: String(r.label), basedOn: r.based_on === null ? null : Number(r.based_on),
  afterReading: Boolean(r.after_reading), pinned: Boolean(r.pinned), createdAt: String(r.created_at),
});
const sourceFromRow = (r: Row): Source => ({
  id: String(r.id), connectorId: String(r.connector_id), name: String(r.name),
  config: JSON.parse(String(r.config)) as Record<string, unknown>,
  enabled: Boolean(r.enabled), weight: Number(r.weight), createdAt: String(r.created_at),
  lastSyncedAt: r.last_synced_at === null ? null : String(r.last_synced_at),
  lastError: r.last_error === null ? null : String(r.last_error),
  cursor: r.cursor === null ? null : JSON.parse(String(r.cursor)) as Record<string, unknown>,
  ...(typeof r.image_url === 'string' ? { imageUrl: r.image_url } : {}),
  ...(typeof r.avatar_url === 'string' ? { avatarUrl: r.avatar_url } : {}),
  schedule: typeof r.schedule === 'string' ? JSON.parse(r.schedule) as number[] : null,
  lastAttemptAt: typeof r.last_attempt_at === 'string' ? r.last_attempt_at : null,
  retention: typeof r.retention === 'string' ? JSON.parse(r.retention) as Keep : null,
  folder: typeof r.folder === 'string' && r.folder.trim() ? r.folder : null,
});
const inboxFromRow = (r: Row) => {
  let actor: unknown, post: unknown;
  try { actor = JSON.parse(String(r.actor)); post = JSON.parse(String(r.post)); } catch { /* checked below */ }
  const person = postDetails.safeParse({ text: '', links: [], media: [], author: actor });
  const details = postDetails.safeParse(post);
  return {
    id: String(r.id), kind: String(r.kind) as 'mention' | 'reply', externalId: String(r.external_id), ref: String(r.ref), url: String(r.url),
    at: String(r.event_at), collectedAt: String(r.collected_at), read: Boolean(r.is_read), done: Boolean(r.is_done), revision: Number(r.revision),
    ...(person.success && person.data.author ? { actor: person.data.author } : {}), ...(details.success ? { post: details.data } : {}),
  };
};
const storedPost = (value: unknown) => {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = postDetails.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch { return undefined; }
};
/**
 * What every read of an item selects. Whether the library holds text for it, and whether that's surely the whole
 * article or the first part of a long one, is all a list says of it, never the text: `has_text` is null with none, 1
 * with what a source carried, 2 when it's whole, and 3 when it was cut.
 */
/** Which posts People shows: from these networks, from people who aren't quieted, without what X's hidden words leave out. */
export interface PeopleFilter { networks: readonly string[]; favorite?: boolean | undefined; hiddenWords: readonly string[] }

function pushHiddenWords(clauses: string[], params: (string | number)[], hiddenWords?: readonly string[]): void {
  if (!hiddenWords?.length) return;
  clauses.push(`NOT (s.connector_id = 'x' AND hides_words(i.title || ' ' || COALESCE(i.summary, '') || ' ' || COALESCE(i.post_words, ''), ?))`);
  params.push(JSON.stringify(hiddenWords));
}

const ITEM_COLUMNS = 'i.*, s.name AS source_name, s.connector_id, s.image_url AS source_image_url, (SELECT CASE WHEN t.truncated = 1 THEN 3 WHEN t.whole = 1 THEN 2 ELSE 1 END FROM item_texts t WHERE t.item_id = i.id) AS has_text';
const itemFromRow = (r: Row): Item => {
  const post = storedPost(r.post);
  let podcast;
  try { const parsed = podcastDetails.safeParse(JSON.parse(String(r.podcast))); if (parsed.success) podcast = parsed.data; } catch { /* Older items have no podcast fields. */ }
  const videoId = r.connector_id === 'youtube' ? /^yt:video:([A-Za-z0-9_-]{11})$/.exec(String(r.external_id))?.[1] : undefined;
  // An episode without a picture has its show's, which is drawn to be one. A website's is its logo, often about 100 pixels
  // wide, which says nothing about the story and blurs when drawn as its picture.
  const artwork = r.image_url ?? (videoId ? youtubeImage(videoId) : undefined) ?? (r.connector_id === 'podcast' ? r.source_image_url : undefined);
  return ({
  id: String(r.id), sourceId: String(r.source_id), sourceName: String(r.source_name),
  connectorId: String(r.connector_id),
  externalId: String(r.external_id), url: String(r.url),
  ...(typeof r.comments_url === 'string' ? { commentsUrl: r.comments_url } : {}),
  title: String(r.title),
  kind: r.kind as Item['kind'], summary: r.summary === null ? undefined : String(r.summary),
  author: r.author === null ? undefined : String(r.author),
  publishedAt: r.published_at === null ? undefined : String(r.published_at),
  fetchedAt: String(r.fetched_at), read: Boolean(r.is_read), saved: Boolean(r.is_saved),
  ...(typeof artwork === 'string' ? { imageUrl: artwork } : {}),
  ...(post ? { post } : {}),
  ...(podcast ? { podcast } : {}),
  ...(r.has_text ? { hasText: true as const } : {}),
  ...(Number(r.has_text) === 2 ? { textWhole: true as const } : {}),
  ...(Number(r.has_text) === 3 ? { textTruncated: true as const } : {}),
  });
};

function page<T>(items: T[], total: number, limit: number, offset: number): Page<T> {
  return { items, total, limit, offset, nextOffset: offset + items.length < total ? offset + items.length : null };
}

const chatOrigin = (value: unknown): ChatOrigin => CHAT_ORIGINS.find(origin => origin === value) ?? 'chat';
/** What a chat is about, with the story's title as the library has it now. A story that's gone has none. */
function chatContext(row: Row): { context?: ChatContext } {
  if (row.origin === 'item' && typeof row.context === 'string') {
    return { context: { kind: 'item', itemId: row.context, title: typeof row.context_title === 'string' ? row.context_title : null, connectorId: typeof row.context_connector === 'string' ? row.context_connector : null, removed: typeof row.context_title !== 'string' } };
  }
  if (row.origin === 'section' && typeof row.context === 'string' && typeof row.context_day === 'string') return { context: { kind: 'section', section: row.context, day: row.context_day } };
  return {};
}
function chatFromRow(row: Row): AgentChat {
  return { id: String(row.id), title: String(row.title), named: Boolean(row.named), runtime: row.runtime === null ? null : String(row.runtime), model: typeof row.model === 'string' ? row.model : null, archived: Boolean(row.archived), messageCount: Number(row.message_count), ...(typeof row.automation_id === 'string' ? { automationId: row.automation_id } : {}), origin: chatOrigin(row.origin), ...chatContext(row), waiting: Number(row.waiting), createdAt: String(row.created_at), updatedAt: String(row.updated_at) };
}

function refreshRunFromRow(row: Row): RefreshRun {
  const waited = JSON.parse(String(row.waited)) as Record<string, number>;
  return { id: String(row.id), startedAt: String(row.started_at), finishedAt: String(row.finished_at), startedBy: String(row.started_by) as RefreshStartedBy, scope: String(row.scope) as RefreshScope,
    ok: Number(row.ok), failed: Number(row.failed), inserted: Number(row.inserted), waited };
}

function automationFromRow(row: Row): Automation {
  const text = (value: unknown) => typeof value === 'string' ? value : null;
  let scope: AutomationScope | null = null;
  if (typeof row.scope === 'string') {
    try {
      const parsed = automationScopeSchema.safeParse(JSON.parse(row.scope));
      if (parsed.success) scope = parsed.data;
    } catch { scope = null; }
  }
  return {
    id: String(row.id), name: String(row.name), instruction: String(row.instruction),
    target: row.target === 'home' ? 'home' : row.target === 'note' ? 'note' : 'chat',
    ...(typeof row.podcast_shows === 'string' ? { podcastShows: JSON.parse(row.podcast_shows) as string[] } : {}),
    model: text(row.model),
    scope,
    destinationNoteId: text(row.destination_note_id),
    lastNoteId: text(row.last_note_id),
    hours: JSON.parse(String(row.hours)), days: JSON.parse(String(row.days)), enabled: Boolean(row.enabled), runtime: text(row.runtime),
    armedAt: String(row.armed_at), lastRunAt: text(row.last_run_at), lastSuccessAt: text(row.last_success_at), lastChatId: text(row.last_chat_id), lastError: text(row.last_error),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

/** A stored timing, or nothing for an answer from before it was kept or one whose timing can't be read. */
function timingFrom(value: unknown): { timing?: AnswerTiming } {
  if (typeof value !== 'string') return {};
  try {
    const timing = JSON.parse(value) as AnswerTiming;
    return timing && typeof timing === 'object' && Number.isFinite(timing.ms) && Array.isArray(timing.steps) ? { timing } : {};
  } catch { return {}; }
}

function messageFromRow(row: Row): AgentMessage {
  return { id: String(row.id), chatId: String(row.chat_id), seq: Number(row.seq), role: row.role as AgentMessage['role'], text: String(row.text), scope: row.scope === null ? null : JSON.parse(String(row.scope)), citations: JSON.parse(String(row.citations)), tools: JSON.parse(String(row.tools)), runtime: row.runtime === null ? null : String(row.runtime), model: typeof row.model === 'string' ? row.model : null, complete: Boolean(row.complete), readUntrusted: Boolean(row.read_untrusted), ...(row.chosen ? { chosen: true } : {}), ...(typeof row.feeds === 'string' && row.feeds !== '[]' ? { feeds: JSON.parse(row.feeds) } : {}), ...(typeof row.links === 'string' && row.links !== '[]' ? { links: JSON.parse(row.links) } : {}), ...(typeof row.shows === 'string' && row.shows !== '[]' ? { shows: JSON.parse(row.shows) } : {}), ...(typeof row.help === 'string' && row.help !== '[]' ? { help: JSON.parse(row.help) } : {}), ...timingFrom(row.timing), error: row.error === null ? null : String(row.error), createdAt: String(row.created_at) };
}

/**
 * A page of a list that's newest first, then by ID. `total` counts the whole list. After a position, `nextOffset` means
 * nothing, so it's null, and `nextAfter` is where to carry on from, which holds still as the list changes.
 */
function positioned<T>(items: T[], total: number, limit: number, offset: number, after: ItemPosition | undefined, more: boolean, position: (item: T) => string): PositionedPage<T> {
  const offsets = page(items, total, limit, offset);
  return { ...offsets, nextOffset: after ? null : offsets.nextOffset, nextAfter: more && items.length ? position(items.at(-1)!) : null };
}

function noteFromRow(row: Row): Note {
  return { id: String(row.id), title: String(row.title), body: String(row.body), createdBy: row.created_by as Note['createdBy'], createdAt: String(row.created_at), updatedAt: String(row.updated_at) };
}

function proposalFromRow(row: Row, podcasts: PodcastStore): AgentProposal {
  const marker = row.tool === 'podcast_mark' ? JSON.parse(String(row.input)) as { id: string; token: string } : null;
  const canUndo = marker && (row.status === 'open' || (row.status === 'applied' && podcasts.markerState(marker.id).batches.some(b => b.batch === marker.token)));
  return { ...(canUndo ? { markerUndo: { id: marker.id, batch: marker.token } } : {}), id: String(row.id), chatId: String(row.chat_id), messageId: String(row.message_id), digest: String(row.digest), level: row.level as AgentProposal['level'], title: String(row.title), changes: JSON.parse(String(row.changes)), windowChange: windowChangeFor(String(row.tool), JSON.parse(String(row.input))), afterReading: Boolean(row.after_reading), ...(row.status === 'open' && (row.stop_asking === 'web-search-confirmations' || row.stop_asking === 'browser-confirmations') ? { stopAsking: row.stop_asking } : {}), status: row.status as AgentProposal['status'], outcome: row.outcome === null ? null : String(row.outcome), createdAt: String(row.created_at), expiresAt: String(row.expires_at), decidedAt: row.decided_at === null ? null : String(row.decided_at) };
}

const CHAT_COLUMNS = `*, (SELECT COUNT(*) FROM agent_messages m WHERE m.chat_id = agent_chats.id) AS message_count,
  (SELECT COUNT(*) FROM agent_proposals p WHERE p.chat_id = agent_chats.id AND p.status = 'open') AS waiting,
  (SELECT i.title FROM items i WHERE agent_chats.origin = 'item' AND i.id = agent_chats.context) AS context_title,
  (SELECT s.connector_id FROM items i JOIN sources s ON s.id = i.source_id WHERE agent_chats.origin = 'item' AND i.id = agent_chats.context) AS context_connector`;
/** Where a new chat came from, and the story, or the section and local day, it's about. */
export interface ChatPlace { origin: ChatOrigin; context?: string | null; day?: string | null }
const MAX_SEARCH_TERMS = 16;
const MATCH_START = '\uE000';
const MATCH_END = '\uE001';

export interface SearchTerm { value: string; quoted: boolean }

/** What research limits items and transcripts to. `connectorIds` is what's shared with a model, when one is asking. */
export interface ResearchFilter {
  connectorIds?: readonly string[] | undefined;
  connectorId?: string | undefined;
  sourceId?: string | undefined;
  folder?: string | undefined;
  author?: string | undefined;
  saved?: boolean | undefined;
  unread?: boolean | undefined;
  since?: string | undefined;
  until?: string | undefined;
}
export interface ResearchChatRow { messageId: string; chatId: string; chatTitle: string; role: 'user' | 'assistant'; text: string; createdAt: string; cited: string[] }

function researchWhere(filter: ResearchFilter, date: string): { where: string; params: string[] } {
  const clauses: string[] = [];
  const params: string[] = [];
  if (filter.connectorIds !== undefined) { clauses.push(filter.connectorIds.length ? `s.connector_id IN (${filter.connectorIds.map(() => '?').join(', ')})` : '0'); params.push(...filter.connectorIds); }
  if (filter.connectorId !== undefined) { clauses.push('s.connector_id = ?'); params.push(filter.connectorId); }
  if (filter.sourceId !== undefined) { clauses.push('i.source_id = ?'); params.push(filter.sourceId); }
  if (filter.folder !== undefined) { clauses.push('lower_u(s.folder) = lower_u(?)'); params.push(filter.folder); }
  if (filter.author !== undefined) { clauses.push("lower_u(COALESCE(i.author, '')) LIKE ? ESCAPE '\\'"); params.push(`%${filter.author.toLocaleLowerCase().replace(/[\\%_]/g, '\\$&')}%`); }
  if (filter.saved !== undefined) clauses.push(filter.saved ? 'i.is_saved = 1' : 'i.is_saved = 0');
  if (filter.unread !== undefined) clauses.push(filter.unread ? 'i.is_read = 0' : 'i.is_read = 1');
  if (filter.since !== undefined) { clauses.push(`${date} >= ?`); params.push(filter.since); }
  if (filter.until !== undefined) { clauses.push(`${date} <= ?`); params.push(filter.until); }
  return { where: clauses.map(clause => ` AND ${clause}`).join(''), params };
}

/** Words and "quoted phrases". Search syntax never comes from the person's text, so any text is a safe query. */
export function searchTerms(text: string): SearchTerm[] {
  const terms: SearchTerm[] = [];
  for (const [, quoted, word] of text.matchAll(/"([^"]*)"|(\S+)/g)) {
    const value = (quoted ?? word ?? '').replace(/["\p{Cc}]/gu, ' ').trim();
    if (/[\p{L}\p{N}]/u.test(value)) terms.push({ value, quoted: quoted !== undefined });
  }
  return terms.slice(0, MAX_SEARCH_TERMS);
}

function indexQuery(terms: SearchTerm[]): string {
  return terms.map(({ value, quoted }, index) => `"${value}"${!quoted && index === terms.length - 1 ? ' *' : ''}`).join(' ');
}

/** Prefix-match only a trailing word of 3+ letters so short numbers like "5" or "24" don't match "500" or "240". */
function itemIndexQuery(terms: SearchTerm[]): string {
  return terms.map(({ value, quoted }, index) => `"${value}"${!quoted && index === terms.length - 1 && /^[\p{L}]{3,}$/u.test(value) ? ' *' : ''}`).join(' ');
}

function markedSnippet(marked: string): Pick<AgentSearchHit, 'snippet' | 'highlights'> {
  const highlights: [number, number][] = [];
  let snippet = '';
  let start = -1;
  for (const character of marked) {
    if (character === MATCH_START) start = snippet.length;
    else if (character === MATCH_END) { if (start >= 0) highlights.push([start, snippet.length]); start = -1; }
    else snippet += character;
  }
  return { snippet, highlights };
}

function plainSnippet(text: string, terms: SearchTerm[]): Pick<AgentSearchHit, 'snippet' | 'highlights'> {
  const found = (body: string, value: string, from = 0) => body.toLowerCase().indexOf(value.toLowerCase(), from);
  const first = Math.min(...terms.map(({ value }) => { const at = found(text, value); return at < 0 ? text.length : at; }));
  const from = Math.max(0, first - 60);
  const snippet = `${from > 0 ? '…' : ''}${text.slice(from, from + 200)}${text.length > from + 200 ? '…' : ''}`;
  const highlights: [number, number][] = [];
  for (const { value } of terms) {
    for (let at = found(snippet, value); at >= 0; at = found(snippet, value, at + value.length)) highlights.push([at, at + value.length]);
  }
  return { snippet, highlights: highlights.sort((a, b) => a[0] - b[0]) };
}

/** Requests for podcast jobs. A restored library has no jobs, so what was asked of them goes too. */
const PODCAST_JOB_KEYS = "(key LIKE 'podcast.request.%' OR key LIKE 'podcast.provider.%' OR key LIKE 'podcast.elevenlabsDispatched.%')";
/** Which local model server a chat or an automation belongs to. Without it, one would carry on with whichever server is set up now. */
const LOCAL_MODEL_BINDINGS = ['agent.localModel.chatEndpoints', 'agent.localModel.automationEndpoints'] as const;

/**
 * Automatic podcast downloads reach publishers and fill a disk, so they start off, with no other podcast choice made, where
 * a copy opens somewhere else or the library it replaces can't say what they are now. A transcript someone removed stays removed.
 */
export function forgetPodcastChoices(path: string): void {
  const db = new DatabaseSync(path);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'library_settings'").get()) return;
    db.exec("DELETE FROM library_settings WHERE key LIKE 'podcast.%' AND key NOT LIKE 'podcast.noTranscript.%'");
    // A copy from an older version may not have these yet.
    const columns = new Set(db.prepare('PRAGMA table_info(sources)').all().map(column => String(column.name)));
    if (columns.has('podcast_playback')) db.exec("UPDATE sources SET podcast_playback = NULL WHERE connector_id = 'podcast'");
    if (columns.has('podcast_notify')) db.exec("UPDATE sources SET podcast_notify = 0 WHERE connector_id = 'podcast'");
  } finally { db.close(); }
}

interface LiveShow { id: string; url: string | null; playback: string | null; notify: number; removed: boolean }
const SHOW_URL = "CASE WHEN json_valid(config) THEN json_extract(config, '$.url') ELSE NULL END";
const SHOW_CHOICES = ['podcast.settings.', 'podcast.last.', 'podcast.checked.'] as const;

/**
 * Podcast choices stay as they are in the library in use, an unset one included, so a restore never brings back downloads or
 * clean up someone has turned off since. A show it never had keeps what the backup says, and so does everything it leaves
 * unset when it has no shows at all, such as a new library in a lost one's place. `shows` is null when they couldn't be
 * read, and then nothing comes from the backup. A transcript someone removed stays removed either way.
 */
function carryPodcastChoices(db: DatabaseSync, shows: readonly LiveShow[] | null, choices: readonly { key: string; value: string }[]): void {
  const live = new Map(choices.map(row => [row.key, row.value]));
  const set = db.prepare('INSERT OR REPLACE INTO library_settings(key, value) VALUES (?, ?)');
  if (shows?.length === 0) {
    for (const [key, value] of live) set.run(key, value);
    return;
  }
  const byId = new Map((shows ?? []).map(show => [show.id, show]));
  const byUrl = new Map((shows ?? []).flatMap(show => show.url ? [[show.url, show] as const] : []));
  const fromBackup = new Set<string>();
  const update = db.prepare('UPDATE sources SET podcast_playback = ?, podcast_notify = ? WHERE id = ?');
  for (const row of db.prepare(`SELECT id, ${SHOW_URL} AS url, podcast_notify FROM sources WHERE connector_id = 'podcast'`).all()) {
    const id = String(row.id);
    const same = byId.get(id) ?? (typeof row.url === 'string' ? byUrl.get(row.url) : undefined);
    if (shows && !same) {
      for (const choice of SHOW_CHOICES) fromBackup.add(choice + id);
      continue;
    }
    // Removing a show turns its alerts off by itself, so that says nothing about what someone wants when it's back.
    update.run(same?.playback ?? null, same?.removed ? Number(row.podcast_notify) : same?.notify ?? 0, id);
    if (same && same.id !== id) for (const choice of SHOW_CHOICES) {
      const value = live.get(choice + same.id);
      if (value !== undefined) live.set(choice + id, value);
    }
  }
  const forget = db.prepare('DELETE FROM library_settings WHERE key = ?');
  for (const { key } of db.prepare("SELECT key FROM library_settings WHERE key LIKE 'podcast.%' AND key NOT LIKE 'podcast.noTranscript.%'").all()) {
    if (!fromBackup.has(String(key))) forget.run(String(key));
  }
  for (const [key, value] of live) set.run(key, value);
}

const X_BUDGET_LOCKED = 'x.budgetLocked';

interface XBudgetLock {
  all: boolean;
  accounts: string[];
  days: string[];
}

const EDGE_WHITESPACE_OR_CONTROL = /^[\p{White_Space}\p{Cc}\p{Cf}]+|[\p{White_Space}\p{Cc}\p{Cf}]+$/gu;
/** Strips leading/trailing Unicode whitespace and control/format characters (including U+0085 NEL, tabs, NBSP). */
function trimAccountId(value: unknown): string {
  return typeof value === 'string' ? value.replace(EDGE_WHITESPACE_OR_CONTROL, '') : '';
}
/** Canonical account ID: non-empty string with no leading or trailing Unicode whitespace or control/format characters. */
function isCanonicalAccountId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && trimAccountId(value) === value;
}

/** True when a JSON object string declares any top-level key more than once (catching duplicates JSON.parse silently collapses). */
function hasDuplicateTopLevelJsonKey(raw: string): boolean {
  const seen = new Set<string>();
  let i = 0;
  const n = raw.length;
  const skipWs = () => { while (i < n && /\s/.test(raw[i]!)) i += 1; };
  const readString = (): string | null => {
    if (raw[i] !== '"') return null;
    const start = i;
    i += 1;
    while (i < n) {
      const ch = raw[i]!;
      if (ch === '\\') { i += 2; continue; }
      if (ch === '"') {
        i += 1;
        try { return JSON.parse(raw.slice(start, i)) as string; } catch { return null; }
      }
      i += 1;
    }
    return null;
  };
  skipWs();
  if (raw[i] !== '{') return false;
  let depth = 1;
  i += 1;
  let expectKey = true;
  while (i < n && depth > 0) {
    skipWs();
    const ch = raw[i];
    if (ch === undefined) break;
    if (ch === '"') {
      const str = readString();
      if (str === null) return true;
      if (depth === 1 && expectKey) {
        if (seen.has(str)) return true;
        seen.add(str);
        expectKey = false;
      }
      continue;
    }
    if (ch === '{' || ch === '[') { depth += 1; i += 1; continue; }
    if (ch === '}' || ch === ']') { depth -= 1; i += 1; continue; }
    if (depth === 1 && ch === ',') { expectKey = true; i += 1; continue; }
    i += 1;
  }
  return false;
}

const failClosedBudgetLock = (): XBudgetLock => ({ all: true, accounts: [], days: exhaustionDays() });

function parseBudgetLock(raw: unknown): XBudgetLock | null {
  if (raw === undefined || raw === null) return null;
  try {
    if (typeof raw === 'string' && hasDuplicateTopLevelJsonKey(raw)) return failClosedBudgetLock();
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return failClosedBudgetLock();
    }
    const record = parsed as Record<string, unknown>;
    if (!Object.keys(record).every(key => key === 'all' || key === 'accounts' || key === 'days')) {
      return failClosedBudgetLock();
    }
    if (typeof record.all !== 'boolean' || !Array.isArray(record.accounts) || !Array.isArray(record.days)) {
      return failClosedBudgetLock();
    }
    if (!record.accounts.every(isCanonicalAccountId)) {
      return failClosedBudgetLock();
    }
    if (record.days.length === 0 || !record.days.every(validCalendarDay)) {
      return failClosedBudgetLock();
    }
    const all = record.all;
    const accounts = [...new Set(record.accounts)];
    const days = [...new Set(record.days)];
    if (!all && accounts.length === 0) return failClosedBudgetLock();
    return { all, accounts, days };
  } catch {
    return failClosedBudgetLock();
  }
}

/** Records a fail-closed X budget lock in a library when live spending could not be verified (for example after a damaged live DB restore). */
export function lockXBudget(path: string): void {
  const db = new DatabaseSync(path);
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'library_settings'").get()) return;
    const existing = db.prepare('SELECT value FROM library_settings WHERE key = ?').get(X_BUDGET_LOCKED) as { value?: unknown } | undefined;
    const merged = mergeBudgetLocks(
      existing !== undefined ? parseBudgetLock(existing.value) : null,
      { all: true, accounts: [], days: exhaustionDays() },
    );
    if (merged) db.prepare('INSERT OR REPLACE INTO library_settings(key, value) VALUES (?, ?)').run(X_BUDGET_LOCKED, JSON.stringify(merged));
  } finally {
    db.close();
  }
}

function mergeBudgetLocks(a: XBudgetLock | null, b: XBudgetLock | null): XBudgetLock | null {
  if (!a) return b;
  if (!b) return a;
  return {
    all: a.all || b.all,
    accounts: [...new Set([...a.accounts, ...b.accounts])],
    days: [...new Set([...a.days, ...b.days])],
  };
}

/** Strictly validates a YYYY-MM-DD calendar date (rejecting impossible dates like 2026-02-30). */
function validCalendarDay(day: unknown): day is string {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const mday = Number(day.slice(8, 10));
  const date = new Date(Date.UTC(year, month - 1, mday));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === mday;
}

/** Upper bound for any plausible single-day X ledger entry ($1,000,000/day = 10,000x the $100 max daily cap), preventing multi-day aggregate safe-integer overflow. */
const MAX_DAILY_MICROS = 1_000_000_000_000n;

/** Validates SQLite `typeof(used_micros)` + `CAST(used_micros AS TEXT)` without throwing on oversized 64-bit ints or accepting reals/negatives/implausible totals. */
function parseSafeNonNegativeMicros(type: unknown, text: unknown): number | null {
  if (type !== 'integer' || typeof text !== 'string' || !/^\d+$/.test(text)) return null;
  try {
    const big = BigInt(text);
    if (big < 0n || big > MAX_DAILY_MICROS) return null;
    return Number(big);
  } catch {
    return null;
  }
}

/** Denver budget days spanning yesterday, today, and tomorrow so unverified ledgers block paid spend across timezone boundaries. */
function exhaustionDays(now = Date.now()): string[] {
  return [...new Set([budgetDay(now - 86_400_000), budgetDay(now), budgetDay(now + 86_400_000)])];
}

/** Normalizes stored schedule hours identically to `InternetService` (deduplicated sorted integers 0..23, max 24). Rejects non-strings. */
function normalizeStoredScheduleHours(raw: unknown, allowEmpty: boolean): number[] | null {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > 24) return null;
    if (!allowEmpty && parsed.length === 0) return null;
    if (!parsed.every(v => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23)) return null;
    return [...new Set(parsed as number[])].sort((a, b) => a - b);
  } catch {
    return null;
  }
}

/** Parses and canonicalizes stored X feed JSON in JS (preventing SQLite duplicate-key divergence), failing closed to disabled defaults if malformed. */
function canonicalXSettings(raw: unknown, forceDisabled: boolean): { json: string; valid: boolean } {
  const safeDisabled = JSON.stringify({ ...xFeedSettings.parse({}), enabled: false });
  if (typeof raw !== 'string') return { json: safeDisabled, valid: false };
  try {
    const parsed = xFeedSettings.safeParse(JSON.parse(raw));
    if (!parsed.success) return { json: safeDisabled, valid: false };
    return { json: JSON.stringify(forceDisabled ? { ...parsed.data, enabled: false } : parsed.data), valid: true };
  } catch {
    return { json: safeDisabled, valid: false };
  }
}

/**
 * A restored library goes back to keeping everything, fails closed on host permissions/endpoints/mirrors, and expires open
 * cards. It keeps making automatic backups if it did, but only in its own folder: a second one may be another library's now.
 * Every setting has to be decided here or in `carryHostState`, and test/restore.test.mjs lists them all.
 */
export function keepEverything(path: string): void {
  const db = new DatabaseSync(path);
  try {
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => String(row.name)));
    let existingBudgetLock: XBudgetLock | null = null;
    if (tables.has('library_settings')) {
      const existingLockRow = db.prepare('SELECT value FROM library_settings WHERE key = ?').get(X_BUDGET_LOCKED) as { value?: unknown } | undefined;
      if (existingLockRow !== undefined) existingBudgetLock = parseBudgetLock(existingLockRow.value);
      db.prepare("DELETE FROM library_settings WHERE key LIKE 'retention.%' OR key LIKE 'channel.%' OR key IN (?, ?, ?, ?, ?)").run(
        LIBRARY_ID,
        ONBOARDING_STATE,
        'agent.localModel',
        'agent.webSearch',
        'speech.settings',
      );
      db.exec(`DELETE FROM library_settings WHERE ${PODCAST_JOB_KEYS}`);
      db.prepare("UPDATE library_settings SET value = json_remove(json_set(value, '$.copyTo', NULL, '$.lastAutoAt', NULL, '$.lastAutoError', NULL), '$.firstAt') WHERE key = ? AND json_valid(value)").run(BACKUP_SETTINGS);
      // Fail closed on agent sharing and X scheduled collection unless live host settings are carried forward on in-app restore.
      db.prepare("INSERT OR REPLACE INTO library_settings(key, value) VALUES ('agent.readable', '[]')").run();
      db.prepare("INSERT OR REPLACE INTO library_settings(key, value) VALUES ('schedule.section.x', '[]')").run();
    }
    if (tables.has('podcast_release_alerts')) db.exec('DELETE FROM podcast_release_alerts');
    if (tables.has('podcast_jobs')) db.exec('DELETE FROM podcast_jobs');
    if (tables.has('podcast_episodes')) db.exec('UPDATE podcast_episodes SET file = NULL, bytes = 0, mime = NULL, downloaded_at = NULL');
    if (tables.has('podcast_garbage')) db.exec('DELETE FROM podcast_garbage');
    const sourceColumns = tables.has('sources') ? new Set(db.prepare('PRAGMA table_info(sources)').all().map(column => String(column.name))) : new Set<string>();
    if (sourceColumns.has('retention')) db.exec('UPDATE sources SET retention = NULL');
    let derivedBudgetLock: XBudgetLock | null = null;
    if (tables.has('x_post_budget')) {
      // Read rowid and used_micros as TEXT so oversized 64-bit SQLite integers never throw ERR_OUT_OF_RANGE.
      const budgetRows = db.prepare('SELECT CAST(rowid AS TEXT) AS rid, account_id, day, typeof(used_micros) AS t, CAST(used_micros AS TEXT) AS v FROM x_post_budget').all() as Record<string, unknown>[];
      const delRow = db.prepare('DELETE FROM x_post_budget WHERE CAST(rowid AS TEXT) = ?');
      const badAccounts = new Set<string>();
      let lockAll = false;
      for (const row of budgetRows) {
        const canonical = isCanonicalAccountId(row.account_id);
        const trimmed = trimAccountId(row.account_id);
        const day = row.day;
        const micros = parseSafeNonNegativeMicros(row.t, row.v);
        if (!canonical || !validCalendarDay(day) || micros === null) {
          delRow.run(String(row.rid));
          if (trimmed) badAccounts.add(trimmed);
          else lockAll = true;
        }
      }
      if (lockAll || badAccounts.size > 0) {
        // Represent unverifiable accounting separately from verified expenditure so valid spending history stays intact.
        derivedBudgetLock = { all: lockAll, accounts: [...badAccounts], days: exhaustionDays() };
      }
    }
    const mergedBackupLock = mergeBudgetLocks(existingBudgetLock, derivedBudgetLock);
    if (mergedBackupLock && tables.has('library_settings')) {
      db.prepare('INSERT OR REPLACE INTO library_settings(key, value) VALUES (?, ?)').run(X_BUDGET_LOCKED, JSON.stringify(mergedBackupLock));
    }
    // Always canonicalize and stop shared X paid collection on restore (retaining an explicit disabled row even if JSON was malformed so legacy per-source X never wakes up).
    let xFeedCount = 0;
    if (tables.has('x_feed_state')) {
      const rows = db.prepare('SELECT account_id, settings FROM x_feed_state').all() as { account_id: unknown; settings: unknown }[];
      const update = db.prepare('UPDATE x_feed_state SET settings = ? WHERE account_id = ?');
      for (const row of rows) {
        update.run(canonicalXSettings(row.settings, true).json, String(row.account_id));
      }
      xFeedCount = rows.length;
    }
    // Pause individual per-source X sources by default when no shared X feed state is present so an old backup can't trigger unbudgeted paid reads.
    if (tables.has('sources') && xFeedCount === 0) {
      db.exec("UPDATE sources SET enabled = 0 WHERE connector_id = 'x'");
    }
    // A restored copy makes no model requests by itself until a person turns its automations back on.
    if (tables.has('automations')) db.exec('UPDATE automations SET enabled = 0');
    // What a device sent before is another library's answer now.
    if (tables.has('request_keys')) db.exec('DELETE FROM request_keys');
    // The sign-ins were in the app's Chrome profile, which no backup holds. Every site needs signing in to again, and
    // none is shared with the agent until a person says so here.
    if (tables.has('sites')) db.exec("UPDATE sites SET state = 'needs_sign_in', share_text = 0, checked_at = NULL");
    // Clear any in-flight leases and working states so the restored library starts completely idle.
    const cols = (table: string) => tables.has(table) ? new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(column => String(column.name))) : new Set<string>();
    const sourceCols = cols('sources');
    if (sourceCols.has('sync_token') && sourceCols.has('sync_lease_until')) db.exec('UPDATE sources SET sync_token = NULL, sync_lease_until = NULL');
    if (tables.has('account_reconcile_leases')) db.exec('DELETE FROM account_reconcile_leases');
    const xFeedCols = cols('x_feed_state');
    if (xFeedCols.has('lease_token') && xFeedCols.has('lease_until')) db.exec('UPDATE x_feed_state SET lease_token = NULL, lease_until = NULL');
    const chatCols = cols('agent_chats');
    if (chatCols.has('turn_token') && chatCols.has('turn_until')) db.exec('UPDATE agent_chats SET turn_token = NULL, turn_until = NULL');
    // Expire both open and working proposals so a previously backed-up confirmation card can never be applied a second time after restore.
    if (tables.has('agent_proposals')) db.exec("UPDATE agent_proposals SET status = 'failed', outcome = 'Expired when library was restored.' WHERE status IN ('open', 'working')");
  } finally {
    db.close();
  }
}

/** Leaves a copy as one self-contained file and proves it is a whole library. Throws if it is not. */
export function sealLibraryFile(path: string): ChatRecordCounts {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path);
    const schemaVersion = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (schemaVersion > SCHEMA_VERSION) throw new Error('This backup needs a newer version of fn internet.');
    if (schemaVersion > 0 && schemaVersion < OLDEST_UPGRADABLE) throw new Error('This backup is from before fn internet\'s first release, and this version can\'t restore it.');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')").all().map(row => String(row.name)));
    if (!tables.has('sources') || !tables.has('items')) throw new Error('This file is not an fn internet library.');
    db.exec('PRAGMA journal_mode = DELETE');
    const check = db.prepare('PRAGMA integrity_check').all();
    if (check.length !== 1 || check[0]?.integrity_check !== 'ok') throw new Error('This library file is damaged.');
    if (tables.has('agent_search')) db.exec("INSERT INTO agent_search(agent_search) VALUES('integrity-check')");
    if (tables.has('item_search')) db.exec("INSERT INTO item_search(item_search) VALUES('integrity-check')");
    const count = (table: string) => tables.has(table) ? Number(db!.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()!.count) : 0;
    return { schemaVersion, counts: { sources: count('sources'), items: count('items'), chats: count('agent_chats'), messages: count('agent_messages'), proposals: count('agent_proposals'), notes: count('notes'), texts: count('item_texts') } };
  } catch (error) {
    // A full disk or an unplugged drive says nothing about the file, so it isn't blamed for them.
    if (error instanceof Error && (/fn internet|damaged/.test(error.message) || !['damaged', null].includes(libraryFault(error)))) throw error;
    throw new Error('This file is not a usable fn internet library.');
  } finally {
    db?.close();
  }
}

// Old enough to go, by the date it gives, or when it arrived if it gives none or one still to come, so a date in the future can't dodge a limit.
const REMOVABLE = `source_id = ? AND is_saved = 0 AND CASE WHEN COALESCE(published_at, fetched_at) > ? THEN fetched_at ELSE COALESCE(published_at, fetched_at) END < ? AND id NOT IN (SELECT value FROM json_each(?))`;
// Dates are compared as text, and a year past 9999 is written with a sign that sorts before every digit.
const storedDate = (value: string | undefined) => value !== undefined && /^\d{4}-/.test(value) ? value : null;

export interface ItemTotals { items: number; saved: number; bytes: number; oldestAt: string | null }

/** SQLite is the only persistence implementation; adapters never access it directly. */
/** Something else has this library open. */
export class LibraryInUse extends Error {}

const RESTORE_LOCK_FILE = '.restore.lock';
const STALE_RESTORE_LOCK_MS = 2 * 60 * 60_000;

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error instanceof Error && 'code' in error && error.code === 'EPERM'; }
}

/** Checks whether another live process currently holds the cross-process restore lock. */
function assertNotRestoring(dataDir: string): void {
  const lockPath = join(dataDir, RESTORE_LOCK_FILE);
  if (!existsSync(lockPath)) return;
  try {
    const raw = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: unknown };
    const age = Date.now() - statSync(lockPath).mtimeMs;
    // One from before this computer last started was left by a restore that lost power. Its process number may be anyone's now.
    if (typeof raw.pid === 'number' && raw.pid !== process.pid && pidAlive(raw.pid) && age < Math.min(STALE_RESTORE_LOCK_MS, uptime() * 1000)) {
      throw new LibraryInUse('A backup restore is currently in progress on this library. Wait for it to finish, then try again.');
    }
    try { unlinkSync(lockPath); } catch { /* Cleaned up by owner or another opener. */ }
  } catch (error) {
    if (error instanceof LibraryInUse) throw error;
    try {
      if (Date.now() - statSync(lockPath).mtimeMs >= STALE_RESTORE_LOCK_MS) unlinkSync(lockPath);
    } catch { /* Missing or unreadable. */ }
  }
}

/** Acquires an exclusive cross-process restore lockfile honored by every Store opener and restore call. */
export function acquireRestoreLock(dataDir: string): () => void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const lockPath = join(dataDir, RESTORE_LOCK_FILE);
  const payload = JSON.stringify({ pid: process.pid, at: new Date().toISOString() });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try { writeFileSync(fd, payload, 'utf8'); } finally { closeSync(fd); }
      return () => { try { unlinkSync(lockPath); } catch { /* Best effort. */ } };
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      assertNotRestoring(dataDir);
      // If the stale lock was removed, loop once more to acquire it.
    }
  }
  throw new LibraryInUse('A backup restore is currently in progress on this library. Wait for it to finish, then try again.');
}

/**
 * Keeps every other process out of a library while something changes how its keys are kept, and refuses if one is
 * already in it. Every server, scheduled job, CLI command, and MCP client has this database open in WAL mode for as long
 * as it runs, which holds a shared lock whatever version it is, so this needs nothing from them, and the system lets go
 * if this process dies. A library with no database has nothing to hold, and this doesn't make one.
 */
export function holdLibrary(dataDir: string, options: { checkpoint?: boolean; onHeld?: (db: DatabaseSync) => void } = {}): () => void {
  const path = join(dataDir, LIBRARY_FILE);
  if (!existsSync(path)) return () => undefined;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path);
    db.exec('PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;');
    if (options.checkpoint) {
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* Best effort on healthy WAL. */ }
    }
    options.onHeld?.(db);
  } catch (error) {
    db?.close();
    const code = error instanceof Error && 'errcode' in error && typeof error.errcode === 'number' ? (error.errcode & 0xff) : null;
    if (code === 5 || code === 6) throw new LibraryInUse('Something else is using this library: the app, a server, a scheduled job, a CLI command, or an MCP client. Quit it first, then run this again.');
    throw new Error("Could not check whether something else is using this library, so nothing was changed.", { cause: error });
  }
  const held = db;
  return () => held.close();
}

/** Where a restore gets ready, inside the library's own folder so that putting it in place is only a rename. */
export const RESTORING = 'restoring';
/** Written last, once the restored copy is whole, checked, and opens. It names where the library it replaces goes. */
export const RESTORE_READY = 'ready.json';
const SET_ASIDE = /^fn-internet-before-restore-\d{8}-\d{6}-\d{3}\.sqlite$/;
const DB_PARTS = ['', '-wal', '-shm', '-journal'] as const;

/**
 * Puts a restored copy that's ready in the place of the library, which goes whole into the backups folder first. Each
 * step is a rename and says by itself whether it's done, so a restore that was cut short is finished the next time the
 * library is opened, and there's never a moment when neither copy exists. Without a copy that's ready it does nothing.
 */
export function finishRestore(dataDir: string, options: { quarantineIfLibraryIntact?: boolean } = {}): void {
  const staging = join(dataDir, RESTORING);
  const ready = join(staging, RESTORE_READY);
  if (!existsSync(ready)) return;
  const path = join(dataDir, LIBRARY_FILE);
  let setAside: unknown;
  try {
    const parsed = JSON.parse(readFileSync(ready, 'utf8')) as { setAside?: unknown } | null;
    setAside = parsed && typeof parsed === 'object' ? parsed.setAside : undefined;
  } catch {
    setAside = undefined;
  }
  if (typeof setAside !== 'string' || !SET_ASIDE.test(setAside)) {
    if (options.quarantineIfLibraryIntact && existsSync(path)) {
      try { rmSync(staging, { recursive: true, force: true, maxRetries: 3 }); } catch { /* Best effort. */ }
      return;
    }
    throw new RefusedError('A restore stopped part way, and what it left can\'t be read. Nothing was changed.');
  }
  const restored = join(staging, LIBRARY_FILE);
  if (existsSync(restored)) {
    const aside = join(dataDir, 'backups', setAside);
    mkdirSync(join(dataDir, 'backups'), { recursive: true, mode: 0o700 });
    if (existsSync(path) || existsSync(aside)) {
      // The file goes first and every SQLite sidecar (-wal, -shm, -journal) follows under the set-aside name, also when
      // this was cut short after the file had gone. An empty log holds nothing, and would make a whole copy look like half of one.
      for (const part of DB_PARTS) {
        if (!existsSync(path + part) || existsSync(aside + part)) continue;
        if (part && statSync(path + part).size === 0) rmSync(path + part, { force: true });
        else renameSync(path + part, aside + part);
      }
    }
    // Remove any leftover sidecars (-wal, -shm, -journal) that could corrupt the newly placed database.
    for (const part of DB_PARTS.slice(1)) {
      if (existsSync(path + part)) rmSync(path + part, { force: true });
    }
    if (existsSync(path)) {
      throw new RefusedError('Could not move the existing library aside before placing the restored backup.');
    }
    renameSync(restored, path);
  }
  try { rmSync(staging, { recursive: true, force: true, maxRetries: 3 }); } catch { /* The library is in place, and the next opening tidies this. */ }
}

const HOST_SETTING_KEYS = [
  'agent.localModel',
  'channel.mastodon.account',
  'channel.x',
  'channel.bluesky',
  'channel.mastodon',
  'agent.readable',
  'agent.webSearch',
  'speech.settings',
  BACKUP_SETTINGS,
] as const;

/**
 * Carries forward current host authorization, endpoint bindings, backup mirror configuration, X spending/controls,
 * and reconciliation timestamps from the live library into a staged restore so rolling back content never leaks
 * credentials to old endpoints, re-enables revoked permissions, or bypasses X spending controls. Podcast choices stay as
 * they are now too, and `carryPodcastChoices` says when the backup fills in.
 * Fails closed on SQLITE_BUSY/SQLITE_LOCKED; skips cleanly, and returns false, only when `from` is damaged.
 */
export function carryHostState(fromDb: DatabaseSync, to: string): boolean {
  let spent: { accountId: string; day: string; usedMicros: number }[] = [];
  const badBudgetAccounts = new Set<string>();
  let lockAllBudget = false;
  let liveBudgetLock: XBudgetLock | null = null;
  let xFeedRows: Record<string, unknown>[] = [];
  let hasXFeedTable = false;
  let reconcileRows: Record<string, unknown>[] = [];
  const hostSettings = new Map<string, string | null>();
  let hasLibrarySettings = false;
  let liveScheduleX: { present: boolean; value: unknown } = { present: false, value: undefined };
  let liveScheduleDefault: { present: boolean; value: unknown } = { present: false, value: undefined };
  let channelAttempts: { key: string; value: string }[] = [];
  let podcastChoices: { key: string; value: string }[] = [];
  let shows: LiveShow[] | null = null;
  let disabledXSources = false;
  const readSection = (fn: () => void): boolean => {
    try { fn(); return true; }
    catch (error) {
      if (libraryFault(error) === 'busy') throw error;
      return false;
    }
  };

  let tables = new Set<string>();
  if (!readSection(() => {
    tables = new Set(fromDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => String(row.name)));
  })) {
    lockXBudget(to);
    return false;
  }

  // Read X spending controls and account state independently so a malformed row in another table or missing library_settings never drops spending limits.
  // Always preserve every verified spending row untouched; represent unverifiable ledgers via `x.budgetLocked` rather than
  // overwriting valid spending history with synthetic expenditure, and retain affected account IDs regardless of date validity or x_feed_state presence.
  let budgetReadable = false;
  if (tables.has('x_post_budget')) {
    let allValid = true;
    const readOk = readSection(() => {
      const rawRows = fromDb.prepare('SELECT account_id, day, typeof(used_micros) AS t, CAST(used_micros AS TEXT) AS v FROM x_post_budget').all() as Record<string, unknown>[];
      for (const row of rawRows) {
        const canonical = isCanonicalAccountId(row.account_id);
        const trimmed = trimAccountId(row.account_id);
        const day = row.day;
        const micros = parseSafeNonNegativeMicros(row.t, row.v);
        if (canonical && validCalendarDay(day) && micros !== null) {
          spent.push({ accountId: row.account_id as string, day, usedMicros: micros });
        } else {
          allValid = false;
          if (trimmed) badBudgetAccounts.add(trimmed);
          else lockAllBudget = true;
        }
      }
    });
    if (!readOk) lockAllBudget = true;
    budgetReadable = readOk && allValid;
  } else {
    lockAllBudget = true;
  }
  if (tables.has('x_feed_state')) {
    readSection(() => {
      xFeedRows = fromDb.prepare('SELECT account_id, settings, cursor, last_checked_at, last_attempt_at, last_error FROM x_feed_state').all();
      hasXFeedTable = true;
    });
  }
  if (tables.has('account_reconciliation')) {
    readSection(() => {
      reconcileRows = fromDb.prepare('SELECT provider, account_id, last_checked_at, last_attempt_at, next_check_at, last_error FROM account_reconciliation').all();
    });
  }
  if (tables.has('sources')) {
    readSection(() => {
      const enabledX = Number(fromDb.prepare("SELECT COUNT(*) AS c FROM sources WHERE connector_id = 'x' AND enabled = 1 AND removed_at IS NULL").get()?.c ?? 0);
      disabledXSources = enabledX === 0;
    });
    readSection(() => {
      const fromSourceCols = new Set(fromDb.prepare('PRAGMA table_info(sources)').all().map(column => String(column.name)));
      if (fromSourceCols.has('podcast_playback') && fromSourceCols.has('podcast_notify')) {
        shows = (fromDb.prepare(`SELECT id, ${SHOW_URL} AS url, podcast_playback, podcast_notify, removed_at FROM sources WHERE connector_id = 'podcast'`).all() as Record<string, unknown>[])
          .map(row => ({
            id: String(row.id),
            url: typeof row.url === 'string' ? row.url : null,
            playback: typeof row.podcast_playback === 'string' ? row.podcast_playback : null,
            notify: Number(row.podcast_notify) ? 1 : 0,
            removed: row.removed_at !== null,
          }));
      }
    });
  }
  if (tables.has('library_settings')) {
    hasLibrarySettings = readSection(() => {
      const readSetting = fromDb.prepare('SELECT value FROM library_settings WHERE key = ?');
      for (const key of HOST_SETTING_KEYS) {
        const row = readSetting.get(key) as { value?: unknown } | undefined;
        hostSettings.set(key, typeof row?.value === 'string' ? row.value : null);
      }
      const xSchedRow = readSetting.get('schedule.section.x') as { value?: unknown } | undefined;
      liveScheduleX = { present: xSchedRow !== undefined, value: xSchedRow?.value };
      const defaultSchedRow = readSetting.get('schedule.default') as { value?: unknown } | undefined;
      liveScheduleDefault = { present: defaultSchedRow !== undefined, value: defaultSchedRow?.value };
      const lockedRow = readSetting.get(X_BUDGET_LOCKED) as { value?: unknown } | undefined;
      if (lockedRow !== undefined) liveBudgetLock = parseBudgetLock(lockedRow.value);
      const rows = (where: string) => (fromDb.prepare(`SELECT key, value FROM library_settings WHERE ${where}`).all() as { key: unknown; value: unknown }[])
        .map(row => ({ key: String(row.key), value: String(row.value) }));
      channelAttempts = rows("key LIKE 'channel.%.attempts.%'");
      podcastChoices = rows(`key LIKE 'podcast.%' AND NOT ${PODCAST_JOB_KEYS}`);
    });
  }

  const parseBindingMap = (raw: unknown): Record<string, string> => {
    if (typeof raw !== 'string') return {};
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      return Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === 'string' && v.length > 0),
      ) as Record<string, string>;
    } catch { return {}; }
  };

  const db = new DatabaseSync(to);
  try {
    const targetTables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => String(row.name)));
    if (targetTables.has('x_post_budget') && spent.length) {
      const add = db.prepare('INSERT INTO x_post_budget(account_id, day, used_micros) VALUES (?, ?, ?) ON CONFLICT(account_id, day) DO UPDATE SET used_micros = MAX(used_micros, excluded.used_micros)');
      // Always preserve every verified spending row untouched without writing synthetic expenditure.
      for (const row of spent) add.run(row.accountId, row.day, row.usedMicros);
    }
    let sawMalformedLiveX = false;
    if (targetTables.has('x_feed_state') && hasXFeedTable) {
      if (xFeedRows.length) {
        const upsertFeed = db.prepare('INSERT OR REPLACE INTO x_feed_state(account_id, settings, cursor, last_checked_at, last_attempt_at, last_error, lease_token, lease_until) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)');
        for (const row of xFeedRows) {
          const accountId = String(row.account_id);
          const normalized = canonicalXSettings(row.settings, !budgetReadable);
          if (!normalized.valid) sawMalformedLiveX = true;
          upsertFeed.run(
            accountId,
            normalized.json,
            row.cursor === null ? null : String(row.cursor),
            row.last_checked_at === null ? null : String(row.last_checked_at),
            row.last_attempt_at === null ? null : String(row.last_attempt_at),
            row.last_error === null ? null : String(row.last_error),
          );
        }
      }
      if ((disabledXSources || sawMalformedLiveX || !budgetReadable) && targetTables.has('sources')) {
        db.exec("UPDATE sources SET enabled = 0 WHERE connector_id = 'x'");
      }
    }
    if (targetTables.has('library_settings')) {
      const targetLockedRow = db.prepare('SELECT value FROM library_settings WHERE key = ?').get(X_BUDGET_LOCKED) as { value?: unknown } | undefined;
      const targetLock = targetLockedRow !== undefined ? parseBudgetLock(targetLockedRow.value) : null;
      const derivedLock: XBudgetLock | null = (!budgetReadable || lockAllBudget || badBudgetAccounts.size > 0)
        ? { all: lockAllBudget, accounts: [...badBudgetAccounts], days: exhaustionDays() }
        : null;
      const mergedLock = mergeBudgetLocks(mergeBudgetLocks(targetLock, liveBudgetLock), derivedLock);
      if (mergedLock) {
        db.prepare('INSERT OR REPLACE INTO library_settings(key, value) VALUES (?, ?)').run(X_BUDGET_LOCKED, JSON.stringify(mergedLock));
      }
    }
    if (targetTables.has('account_reconciliation') && reconcileRows.length) {
      const upsertRec = db.prepare('INSERT OR REPLACE INTO account_reconciliation(provider, account_id, last_checked_at, last_attempt_at, next_check_at, last_error) VALUES (?, ?, ?, ?, ?, ?)');
      for (const row of reconcileRows) {
        upsertRec.run(
          String(row.provider),
          String(row.account_id),
          row.last_checked_at === null ? null : String(row.last_checked_at),
          row.last_attempt_at === null ? null : String(row.last_attempt_at),
          row.next_check_at === null ? null : String(row.next_check_at),
          row.last_error === null ? null : String(row.last_error),
        );
      }
    }
    if (targetTables.has('library_settings') && hasLibrarySettings) {
      const set = db.prepare('INSERT OR REPLACE INTO library_settings(key, value) VALUES (?, ?)');
      const del = db.prepare('DELETE FROM library_settings WHERE key = ?');
      for (const [key, value] of hostSettings) {
        // Removing unset keys clears closed restore defaults (including `agent.readable` when the live library used default sharing).
        if (value !== null) set.run(key, value);
        else del.run(key);
      }
      // Preserve live effective X schedule using the scheduler's authoritative DEFAULT_REFRESH_HOURS ([7, 12, 19]) and exact
      // normalization rules (dedup + sort). Pin schedule.section.x explicitly whenever the target backup lacks an explicit
      // matching schedule.default (preventing subsequent startup scheduleSeed() from widening paid X refreshes).
      // Any malformed or non-string live X or default schedule fails closed to [].
      if (liveScheduleX.present) {
        const liveXHours = normalizeStoredScheduleHours(liveScheduleX.value, true);
        set.run('schedule.section.x', JSON.stringify(liveXHours ?? []));
      } else if (liveScheduleDefault.present && normalizeStoredScheduleHours(liveScheduleDefault.value, false) === null) {
        set.run('schedule.section.x', '[]');
      } else {
        const liveDefaultHours = liveScheduleDefault.present ? normalizeStoredScheduleHours(liveScheduleDefault.value, false) : null;
        const effectiveLive = liveDefaultHours ?? [...DEFAULT_REFRESH_HOURS];
        const targetDefaultRow = db.prepare("SELECT value FROM library_settings WHERE key = 'schedule.default'").get() as { value?: unknown } | undefined;
        const targetDefaultHours = targetDefaultRow !== undefined ? normalizeStoredScheduleHours(targetDefaultRow.value, false) : null;
        if (targetDefaultHours !== null && JSON.stringify(effectiveLive) === JSON.stringify(targetDefaultHours)) {
          del.run('schedule.section.x');
        } else {
          set.run('schedule.section.x', JSON.stringify(effectiveLive));
        }
      }
      for (const row of channelAttempts) {
        const existing = db.prepare('SELECT value FROM library_settings WHERE key = ?').get(row.key) as { value?: unknown } | undefined;
        const maxCount = Math.max(Number(existing?.value ?? 0) || 0, Number(row.value) || 0);
        set.run(row.key, JSON.stringify(maxCount));
      }
      carryPodcastChoices(db, shows, podcastChoices);
      const survivingIds: Record<typeof LOCAL_MODEL_BINDINGS[number], Set<string>> = {
        'agent.localModel.chatEndpoints': targetTables.has('agent_chats')
          ? new Set(db.prepare('SELECT id FROM agent_chats').all().map(row => String(row.id)))
          : new Set<string>(),
        'agent.localModel.automationEndpoints': targetTables.has('automations')
          ? new Set(db.prepare('SELECT id FROM automations').all().map(row => String(row.id)))
          : new Set<string>(),
      };
      for (const key of LOCAL_MODEL_BINDINGS) {
        const allowed = survivingIds[key];
        const existingRow = db.prepare('SELECT value FROM library_settings WHERE key = ?').get(key) as { value?: unknown } | undefined;
        const backupMap = parseBindingMap(existingRow?.value);
        // Keep only the backup's own bindings for surviving restored chats/automations.
        // Never import live bindings into restored rows that lacked a historical binding, so restored prompts/messages fail closed.
        const filtered: Record<string, string> = {};
        for (const [id, endpointId] of Object.entries(backupMap)) {
          if (allowed.has(id)) filtered[id] = endpointId;
        }
        if (Object.keys(filtered).length > 0) set.run(key, JSON.stringify(filtered));
        else del.run(key);
      }
    }
    // Final post-carry safeguard: ensure no individual paid X fallback can wake up if shared X state is absent or unverifiable.
    const finalXFeedCount = targetTables.has('x_feed_state')
      ? Number(db.prepare('SELECT COUNT(*) AS c FROM x_feed_state').get()?.c ?? 0)
      : 0;
    if (targetTables.has('sources') && (finalXFeedCount === 0 || !budgetReadable || sawMalformedLiveX || disabledXSources)) {
      db.exec("UPDATE sources SET enabled = 0 WHERE connector_id = 'x'");
    }
    if (targetTables.has('x_feed_state') && !budgetReadable) {
      const rows = db.prepare('SELECT account_id, settings FROM x_feed_state').all() as { account_id: unknown; settings: unknown }[];
      const update = db.prepare('UPDATE x_feed_state SET settings = ? WHERE account_id = ?');
      for (const row of rows) update.run(canonicalXSettings(row.settings, true).json, String(row.account_id));
    }
  } finally {
    db.close();
  }
  return hasLibrarySettings;
}

/** How many copies made before an upgrade are kept. Each is a whole library, so older ones go as new ones arrive. */
export const UPGRADE_BACKUPS_KEPT = 3;
const UPGRADE_BACKUP = /^fn-internet-before-upgrade-\d{1,4}-\d{8}-\d{6}-\d{3}\.sqlite$/;

/**
 * A copy of the library as it is, before an upgrade changes how it's stored. An upgrade can't be undone, and an older
 * version of the app can't open what a newer one has upgraded, so this copy is the way back. It's taken through SQLite, so
 * it's whole even if another process was writing a moment ago, and checked before anything changes. If it can't be made,
 * the library is left exactly as it was and the app doesn't open it.
 */
function backupBeforeUpgrade(db: DatabaseSync, dataDir: string, from: number): string {
  const folder = join(dataDir, 'backups');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\.(\d{3})Z$/, '-$1');
  const path = join(folder, `fn-internet-before-upgrade-${from}-${stamp}.sqlite`);
  const partial = `${path}.${randomUUID()}.partial`;
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    db.exec(`VACUUM INTO '${partial.replaceAll("'", "''")}'`);
    chmodSync(partial, 0o600);
    sealLibraryFile(partial);
    if (existsSync(path)) throw new Error('A backup with that name already exists.');
    renameSync(partial, path);
  } catch (error) {
    try { rmSync(partial, { force: true }); } catch { /* Nothing was written there. */ }
    const damaged = libraryFault(error) === 'damaged' || (error instanceof Error && /damaged/.test(error.message));
    const why = damaged ? 'Its file is damaged.' : libraryFault(error) === 'full' ? 'The disk is full. Make some room, then open the app again.'
      : "Check that the library's folder can be written to and has room, then open the app again.";
    throw new Error(`This library needs upgrading, and a backup of it couldn't be made first, so nothing was changed. ${why}`, { cause: error });
  }
  // Only the app's own upgrade copies, never a backup a person made.
  try {
    const older = readdirSync(folder).filter(name => UPGRADE_BACKUP.test(name)).sort().reverse().slice(UPGRADE_BACKUPS_KEPT);
    for (const name of older) rmSync(join(folder, name), { force: true });
  } catch { /* A copy that couldn't be tidied is no reason to stop an upgrade that's now safe. */ }
  return path;
}

// Both listing and opening a digest episode use the same show membership and publication window.
const IN_PODCAST_DIGEST = "s.connector_id = 'podcast' AND s.removed_at IS NULL AND i.source_id IN (SELECT value FROM json_each(?)) AND i.published_at >= ? AND i.published_at < ?";
const digestParams = (digest: PodcastDigestWindow) => [JSON.stringify(digest.shows), digest.from, digest.until];

export class Store {
  private readonly db: DatabaseSync;
  readonly podcasts: PodcastStore;
  readonly collection: CollectionLog;
  /** Set when opening this library upgraded it: the version it was at, and where the copy from before is. */
  readonly upgradedFrom: { version: number; backup: string } | null = null;

  constructor(dataDir: string, options: { now?: () => number; skipUpgradeBackup?: boolean } = {}) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    assertNotRestoring(dataDir);
    finishRestore(dataDir, { quarantineIfLibraryIntact: true });
    const now = options.now ?? Date.now;
    const path = join(dataDir, LIBRARY_FILE);
    const former = join(dataDir, FORMER_LIBRARY_FILE);
    // The file itself goes last, so stopping part way leaves a library this still finds and finishes renaming.
    if (!existsSync(path) && existsSync(former)) for (const part of ['-wal', '-shm', '']) if (existsSync(former + part)) renameSync(former + part, path + part);
    this.db = new DatabaseSync(path);
    try {
      chmodSync(path, 0o600);
    } catch (error) {
      try { this.db.close(); } catch { /* Best effort. */ }
      throw error;
    }
    this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    // X's hidden words, asked in SQL so a list's total, its pages, and what it marks read all agree. The words come as JSON.
    let hiding: { words: string; test(text: string): boolean } | null = null;
    this.db.function('hides_words', { deterministic: true }, (text, words) => {
      if (typeof text !== 'string' || typeof words !== 'string') return 0;
      if (hiding?.words !== words) hiding = { words, test: hidesWords(JSON.parse(words) as string[]) };
      return Number(hiding.test(text));
    });
    // Unicode-aware lowercasing for folder and author matching (SQLite's built-in lower() folds ASCII only).
    this.db.function('lower_u', { deterministic: true }, value => typeof value === 'string' ? value.toLocaleLowerCase() : null);
    // Check and initialize or upgrade inside BEGIN IMMEDIATE so two processes opening the same library at once never race.
    const readVersion = () => Number(this.db.prepare('PRAGMA user_version').get()?.user_version);
    let version = readVersion();
    if (version > SCHEMA_VERSION) {
      this.db.close();
      throw new Error('This database needs a newer version of fn internet.');
    }
    if (version > 0 && version < OLDEST_UPGRADABLE) {
      this.db.close();
      throw new Error('This library is from before fn internet\'s first release, and this version can\'t upgrade it. Nothing was changed. Open it with the version of the app that made it.');
    }
    this.db.exec('PRAGMA journal_mode = WAL;');
    // A new library has nothing to lose. One that exists is copied before any step changes it.
    if (version > 0 && version < SCHEMA_VERSION && !options.skipUpgradeBackup) {
      try { this.upgradedFrom = { version, backup: backupBeforeUpgrade(this.db, dataDir, version) }; }
      catch (error) { this.db.close(); throw error; }
    }
    if (version === 0) {
      // A new library is made whole, as the schema says, with the one design Home starts with.
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const current = readVersion();
        if (current === 0) {
          this.db.exec(SCHEMA);
          this.db.prepare('INSERT INTO home_designs(page_id, name, created_at) VALUES (?, ?, ?)').run(HOME_FIRST_DESIGN, 'Home page', new Date(now()).toISOString());
          // Only newly created libraries opt in when local transcription is set up, and start onboarding pending.
          this.settingSet(PODCAST_DEFAULTS, { transcripts: 'prefer-local' });
          this.settingSet(ONBOARDING_STATE, { status: 'pending', step: null, selectedKinds: [], selectedSocial: [], completedAt: null });
          // Weekly copies from the start. The first is a day in, when there's something to keep. A library that already exists stays as it was set.
          this.settingSet(BACKUP_SETTINGS, { schedule: 'weekly', keep: 7, copyTo: null, lastAutoAt: null, lastAutoError: null, firstAt: new Date(now() + 86_400_000).toISOString() });
          this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}; COMMIT;`);
          version = SCHEMA_VERSION;
        } else {
          this.db.exec('COMMIT;');
          version = current;
        }
      } catch (error) {
        try { this.db.exec('ROLLBACK'); } catch { /* SQLite may have already rolled back on SQLITE_FULL/CORRUPT/IOERR. */ }
        try { this.db.close(); } catch { /* Best effort. */ }
        throw error;
      }
    }
    // One step for each version an existing library is behind, each whole or not at all, so stopping part way leaves a
    // library at a version this can pick up from. Recheck PRAGMA user_version under the write lock in case another process
    // already finished this step while we waited.
    for (let next = Math.max(version, OLDEST_UPGRADABLE) + 1; version > 0 && next <= SCHEMA_VERSION; next += 1) {
      const step = STEPS[next];
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const current = readVersion();
        if (current > SCHEMA_VERSION) throw new Error('This database needs a newer version of fn internet.');
        if (current >= next) {
          this.db.exec('COMMIT;');
          continue;
        }
        if (!step) throw new Error(`There is no step to version ${next}.`);
        step(this.db);
        this.db.exec(`PRAGMA user_version = ${next}; COMMIT;`);
      } catch (error) {
        try { this.db.exec('ROLLBACK'); } catch { /* SQLite may have already rolled back on SQLITE_FULL/CORRUPT/IOERR. */ }
        try { this.db.close(); } catch { /* Best effort. */ }
        throw error;
      }
    }
    // The change sequence's one row, and the library's ID, which a restored copy is given anew so a client that kept up
    // with the original starts again. Read first, so opening a library that has both writes nothing.
    if (!this.db.prepare('SELECT 1 FROM library_changes').get()) this.db.prepare('INSERT OR IGNORE INTO library_changes(id, seq, horizon) VALUES (1, 0, 0)').run();
    if (!this.db.prepare('SELECT 1 FROM library_settings WHERE key = ?').get(LIBRARY_ID)) this.db.prepare('INSERT OR IGNORE INTO library_settings(key, value) VALUES (?, ?)').run(LIBRARY_ID, JSON.stringify(randomUUID()));
    this.podcasts = new PodcastStore(this.db);
    this.collection = new CollectionLog(this.db);
  }

  close(): void { this.db.close(); }

  /** The library's own ID, which changes when it's restored from a backup. */
  libraryId(): string {
    return String(JSON.parse(String(this.db.prepare('SELECT value FROM library_settings WHERE key = ?').get(LIBRARY_ID)!.value)));
  }

  /** Where the change sequence is, and the oldest place a client can carry on from. */
  changesPosition(): { seq: number; horizon: number } {
    const row = this.db.prepare('SELECT seq, horizon FROM library_changes').get()!;
    return { seq: Number(row.seq), horizon: Number(row.horizon) };
  }

  /**
   * What changed after `after`, oldest first, at most `limit`, and whether there's more. Each kind is read in order and
   * the first `limit` of all of them kept, so nothing is skipped. A removed source is gone, though its row stays. Chats,
   * and their removals, come only when `chats` is set, because they belong to whoever may use the agent.
   */
  changesAfter(after: number, limit: number, { chats: withChats = false }: { chats?: boolean } = {}) {
    const items = this.db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i
      JOIN sources s ON s.id = i.source_id WHERE i.seq > ? ORDER BY i.seq LIMIT ?`).all(after, limit + 1)
      .map(row => ({ seq: Number(row.seq), kind: 'item' as const, item: itemFromRow(row) }));
    const sources = this.db.prepare('SELECT * FROM sources WHERE seq > ? ORDER BY seq LIMIT ?').all(after, limit + 1)
      .map(row => row.removed_at === null ? { seq: Number(row.seq), kind: 'source' as const, source: sourceFromRow(row) } : { seq: Number(row.seq), kind: 'gone' as const, gone: { kind: 'source' as const, id: String(row.id) } });
    const episodes = this.db.prepare('SELECT * FROM podcast_episodes WHERE seq > ? ORDER BY seq LIMIT ?').all(after, limit + 1)
      .map(row => ({ seq: Number(row.seq), kind: 'episode' as const, episode: { itemId: String(row.item_id), position: Number(row.position), duration: Number(row.duration), completed: Boolean(row.completed), pinned: Boolean(row.pinned), downloaded: row.file !== null, queuePosition: row.queue_position === null ? null : Number(row.queue_position) } }));
    const chats = withChats ? this.db.prepare(`SELECT ${CHAT_COLUMNS} FROM agent_chats WHERE seq > ? ORDER BY seq LIMIT ?`).all(after, limit + 1)
      .map(row => ({ seq: Number(row.seq), kind: 'chat' as const, chat: chatFromRow(row) })) : [];
    const notes = this.db.prepare('SELECT * FROM notes WHERE seq > ? ORDER BY seq LIMIT ?').all(after, limit + 1)
      .map(row => ({ seq: Number(row.seq), kind: 'note' as const, note: noteFromRow(row) }));
    const gone = this.db.prepare(`SELECT seq, kind, id FROM changes_gone WHERE seq > ?${withChats ? '' : " AND kind <> 'chat'"} ORDER BY seq LIMIT ?`).all(after, limit + 1)
      .map(row => ({ seq: Number(row.seq), kind: 'gone' as const, gone: { kind: String(row.kind) as ChangeGone['kind'], id: String(row.id) } }));
    const all = [...items, ...sources, ...episodes, ...chats, ...notes, ...gone].sort((a, b) => a.seq - b.seq);
    return { changes: all.slice(0, limit), more: all.length > limit };
  }

  /** Lets go of removals older than `before`, and moves the horizon past them, so a client that missed them starts again. */
  changesTrim(before: string): void {
    this.atomically(() => {
      this.db.prepare('UPDATE library_changes SET horizon = MAX(horizon, COALESCE((SELECT MAX(seq) FROM changes_gone WHERE at < ?), 0))').run(before);
      this.db.prepare('DELETE FROM changes_gone WHERE at < ?').run(before);
    });
  }

  /**
   * A change one caller asked for with a key. The first time, it's held as running and `new` comes back. After that,
   * the same request gets the stored answer, or `running` while the first hasn't finished, and a different request
   * with the same key gets `reused`. Keys from before `since` are let go of first.
   */
  requestKeyClaim(caller: string, key: string, digest: string, now: string, since: string):
    { state: 'new' | 'running' | 'reused' } | { state: 'done'; status: number; body: string } {
    return this.atomically(() => {
      this.db.prepare('DELETE FROM request_keys WHERE created_at < ?').run(since);
      const row = this.db.prepare('SELECT digest, status, body FROM request_keys WHERE caller = ? AND key = ?').get(caller, key);
      if (!row) {
        this.db.prepare('INSERT INTO request_keys(caller, key, digest, status, body, created_at) VALUES (?, ?, ?, NULL, NULL, ?)').run(caller, key, digest, now);
        return { state: 'new' as const };
      }
      if (row.digest !== digest) return { state: 'reused' as const };
      if (row.status === null) return { state: 'running' as const };
      return { state: 'done' as const, status: Number(row.status), body: String(row.body) };
    });
  }

  /** Keeps the answer a claimed key's change got. */
  requestKeyFinish(caller: string, key: string, status: number, body: string): void {
    this.db.prepare('UPDATE request_keys SET status = ?, body = ? WHERE caller = ? AND key = ? AND status IS NULL').run(status, body, caller, key);
  }

  /** Lets go of a claimed key whose change didn't happen, so the same request can be tried again. */
  requestKeyDrop(caller: string, key: string): void {
    this.db.prepare('DELETE FROM request_keys WHERE caller = ? AND key = ? AND status IS NULL').run(caller, key);
  }

  /** Lets go of every key still marked running. Nothing is, when a server starts, so these were left by one that stopped. */
  requestKeysAbandoned(): void {
    this.db.exec('DELETE FROM request_keys WHERE status IS NULL');
  }

  /** A consistent copy that includes what is still in the write-ahead log, while others keep writing. */
  async backupTo(path: string): Promise<void> {
    await backup(this.db, path);
  }

  private txDepth = 0;

  /** Everything in `work` happens, or none of it does. Nested calls use SQLite savepoints. */
  atomically<T>(work: () => T): T {
    const nested = this.txDepth > 0;
    const sp = nested ? `sp_${this.txDepth}` : '';
    this.db.exec(nested ? `SAVEPOINT ${sp}` : 'BEGIN IMMEDIATE');
    this.txDepth += 1;
    try {
      const result = work();
      this.txDepth -= 1;
      this.db.exec(nested ? `RELEASE SAVEPOINT ${sp}` : 'COMMIT');
      return result;
    } catch (error) {
      this.txDepth -= 1;
      try {
        this.db.exec(nested ? `ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}` : 'ROLLBACK');
      } catch { /* Keep the original error if rollback itself fails. */ }
      throw error;
    }
  }

  settingGet(key: string): unknown {
    const row = this.db.prepare('SELECT value FROM library_settings WHERE key = ?').get(key);
    return row ? JSON.parse(String(row.value)) : undefined;
  }

  settingSet(key: string, value: unknown): void {
    this.db.prepare('INSERT INTO library_settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }

  settingRemove(key: string): void {
    this.db.prepare('DELETE FROM library_settings WHERE key = ?').run(key);
  }

  /** Counts an attempt before it happens, so a failure can't make room for another one. */
  settingCount(key: string, limit: number): boolean {
    return this.atomically(() => {
      const used = Number(this.settingGet(key) ?? 0);
      if (used >= limit) return false;
      this.settingSet(key, used + 1);
      return true;
    });
  }

  private syncNoteCitations(noteId: string, body: string): void {
    this.db.prepare('DELETE FROM note_citations WHERE note_id = ?').run(noteId);
    const seen = new Set<string>();
    const add = this.db.prepare('INSERT OR IGNORE INTO note_citations(note_id, item_id) VALUES (?, ?)');
    for (const part of citationParts(body)) {
      if (typeof part === 'string' || seen.has(part.id)) continue;
      seen.add(part.id);
      add.run(noteId, part.id);
    }
  }

  noteAdd(note: Note): Note {
    this.atomically(() => {
      this.db.prepare('INSERT INTO notes(id, title, body, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(note.id, note.title, note.body, note.createdBy, note.createdAt, note.updatedAt);
      this.syncNoteCitations(note.id, note.body);
    });
    return note;
  }

  noteFind(id: string): Note | null {
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id);
    return row ? noteFromRow(row) : null;
  }

  /** Whoever last wrote a note is who it says wrote it. */
  noteChange(id: string, change: { title: string; body: string; createdBy: Note['createdBy']; now: string }): boolean {
    return this.atomically(() => {
      const changed = Number(this.db.prepare('UPDATE notes SET title = ?, body = ?, created_by = ?, updated_at = ? WHERE id = ?').run(change.title, change.body, change.createdBy, change.now, id).changes) === 1;
      if (changed) this.syncNoteCitations(id, change.body);
      return changed;
    });
  }

  /** Bumps a note's updated_at (and sync sequence) when derived audio briefing state changes. */
  noteTouch(id: string, now: string): boolean {
    return this.atomically(() => {
      const existing = this.noteFind(id);
      if (!existing) return false;
      let next = now;
      if (next === existing.updatedAt) {
        const ms = Date.parse(existing.updatedAt);
        next = new Date((Number.isFinite(ms) ? ms : Date.now()) + 1).toISOString();
      }
      return Number(this.db.prepare('UPDATE notes SET updated_at = ? WHERE id = ?').run(next, id).changes) === 1;
    });
  }

  /** Notes and chats that cite or focus on a specific library item, newest first. */
  itemReferences(itemId: string, options: { includeChats: boolean }): ItemReferences {
    const notes = this.db.prepare(`SELECT n.id, n.title, n.updated_at
      FROM note_citations nc JOIN notes n ON n.id = nc.note_id
      WHERE nc.item_id = ?
      ORDER BY n.updated_at DESC, n.id LIMIT 20`).all(itemId).map(row => ({
      id: String(row.id), title: String(row.title), updatedAt: String(row.updated_at),
    }));
    const chats = options.includeChats
      ? this.db.prepare(`SELECT c.id, c.title, c.origin, c.updated_at
          FROM agent_chats c
          WHERE c.archived = 0 AND (
            (c.origin = 'item' AND c.context = ? AND EXISTS (SELECT 1 FROM agent_messages m WHERE m.chat_id = c.id))
            OR EXISTS (SELECT 1 FROM chat_citations cc WHERE cc.chat_id = c.id AND cc.item_id = ?)
          )
          ORDER BY c.updated_at DESC, c.id LIMIT 20`).all(itemId, itemId).map(row => ({
          id: String(row.id), title: String(row.title), origin: chatOrigin(row.origin), updatedAt: String(row.updated_at),
        }))
      : [];
    return { notes, chats };
  }

  /** Counts library items matching a research automation's scope within its time window, so empty scheduled runs can skip the model. */
  automationScopeCount(scope: AutomationScope, since: string | undefined, readable: readonly string[], hiddenWords: readonly string[] = []): number {
    const allowedConnectors = scope.connectors?.length
      ? scope.connectors.filter(connector => readable.includes(connector))
      : [...readable];
    if (!allowedConnectors.length) return 0;
    const clauses: string[] = [
      `s.connector_id IN (${allowedConnectors.map(() => '?').join(', ')})`,
      scope.savedOnly
        ? "(i.is_saved = 1 AND ((s.enabled = 1 AND s.removed_at IS NULL) OR s.connector_id = 'saved-page' OR i.is_saved = 1))"
        : "((s.enabled = 1 AND s.removed_at IS NULL) OR s.connector_id = 'saved-page')",
    ];
    const params: (string | number)[] = [...allowedConnectors];
    pushHiddenWords(clauses, params, hiddenWords);
    if (scope.folders?.length) {
      clauses.push(`(${scope.folders.map(() => 'lower_u(s.folder) = lower_u(?)').join(' OR ')})`);
      params.push(...scope.folders);
    }
    if (scope.sourceIds?.length) {
      clauses.push(`i.source_id IN (${scope.sourceIds.map(() => '?').join(', ')})`);
      params.push(...scope.sourceIds);
    }
    if (scope.unreadOnly) clauses.push('i.is_read = 0');
    if (since !== undefined) {
      clauses.push(scope.window === 'sinceLastRun' ? 'i.fetched_at >= ?' : 'COALESCE(i.published_at, i.fetched_at) >= ?');
      params.push(since);
    }
    const row = this.db.prepare(`SELECT COUNT(*) AS count FROM items i JOIN sources s ON s.id = i.source_id WHERE ${clauses.join(' AND ')}`).get(...params);
    return Number(row?.count ?? 0);
  }

  noteRemove(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM notes WHERE id = ?').run(id).changes) === 1;
  }

  noteList(query: { terms: SearchTerm[] | null; limit: number; offset: number; after?: ItemPosition }): PositionedPage<Note> {
    if (!query.terms) {
      const total = Number(this.db.prepare('SELECT COUNT(*) AS count FROM notes').get()!.count);
      const rows = this.db.prepare(`SELECT * FROM notes${query.after ? ' WHERE (updated_at < ? OR (updated_at = ? AND id > ?))' : ''} ORDER BY updated_at DESC, id LIMIT ? OFFSET ?`)
        .all(...(query.after ? [query.after.at, query.after.at, query.after.id] : []), query.limit + 1, query.offset);
      const notes = rows.slice(0, query.limit).map(noteFromRow);
      return positioned(notes, total, query.limit, query.offset, query.after, rows.length > query.limit, note => listPosition(note.updatedAt, note.id));
    }
    const match = indexQuery(query.terms);
    const total = Number(this.db.prepare('SELECT COUNT(*) AS count FROM notes_search WHERE notes_search MATCH ?').get(match)!.count);
    const rows = this.db.prepare('SELECT notes.* FROM notes_search CROSS JOIN notes ON notes.pk = notes_search.rowid WHERE notes_search MATCH ? ORDER BY bm25(notes_search), notes.updated_at DESC LIMIT ? OFFSET ?').all(match, query.limit, query.offset);
    // Search results go by how well they match, so they page by offset only.
    return { ...page(rows.map(noteFromRow), total, query.limit, query.offset), nextAfter: null };
  }

  chatCreate(chat: { id: string; title: string; named: boolean; runtime: string | null; now: string; automationId?: string; place?: ChatPlace }): AgentChat {
    const place = chat.place ?? { origin: chat.automationId ? 'automation' : 'chat' };
    this.db.prepare('INSERT INTO agent_chats(id, title, named, runtime, automation_id, origin, context, context_day, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(chat.id, chat.title, Number(chat.named), chat.runtime, chat.automationId ?? null, place.origin, place.context ?? null, place.day ?? null, chat.now, chat.now);
    return this.chatFind(chat.id)!;
  }

  /** The chat a story or a section's day already has: the one used last, and not one that was put away. */
  chatAt(place: ChatPlace): AgentChat | null {
    if (!place.context) return null;
    const row = this.db.prepare(`SELECT ${CHAT_COLUMNS} FROM agent_chats WHERE origin = ? AND context = ? AND context_day IS ? AND archived = 0 AND imported = 0 AND automation_id IS NULL ORDER BY updated_at DESC, id LIMIT 1`)
      .get(place.origin, place.context, place.day ?? null);
    return row ? chatFromRow(row) : null;
  }

  /** A chat made empty takes its place from the first message sent in it. One that has a message keeps the place it has. */
  chatPlace(id: string, place: ChatPlace): void {
    this.db.prepare("UPDATE agent_chats SET origin = ?, context = ?, context_day = ? WHERE id = ? AND origin = 'chat' AND automation_id IS NULL AND NOT EXISTS (SELECT 1 FROM agent_messages m WHERE m.chat_id = agent_chats.id)")
      .run(place.origin, place.context ?? null, place.day ?? null, id);
  }

  chatFind(id: string): AgentChat | null {
    const row = this.db.prepare(`SELECT ${CHAT_COLUMNS} FROM agent_chats WHERE id = ?`).get(id);
    return row ? chatFromRow(row) : null;
  }

  /** Conversations. An automation's runs are listed with it instead, so a daily one doesn't bury them. */
  chatList(limit: number, offset: number, archived = false, after?: ItemPosition, origins?: readonly ChatOrigin[], waitingOnly = false): PositionedPage<AgentChat> {
    // With no origins asked for it's every chat but a run, as it was before a chat had one, so an older client sees no change.
    const from = (origins?.length ? ` AND origin IN (${origins.map(() => '?').join(', ')})` : '')
      + (waitingOnly ? " AND EXISTS (SELECT 1 FROM agent_proposals p WHERE p.chat_id = agent_chats.id AND p.status = 'open')" : '');
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS count FROM agent_chats WHERE archived = ? AND automation_id IS NULL${from}`).get(Number(archived), ...(origins ?? []))!.count);
    const rows = this.db.prepare(`SELECT ${CHAT_COLUMNS} FROM agent_chats WHERE archived = ? AND automation_id IS NULL${from}${after ? ' AND (updated_at < ? OR (updated_at = ? AND id > ?))' : ''} ORDER BY updated_at DESC, id LIMIT ? OFFSET ?`)
      .all(Number(archived), ...(origins ?? []), ...(after ? [after.at, after.at, after.id] : []), limit + 1, offset);
    const chats = rows.slice(0, limit).map(chatFromRow);
    return positioned(chats, total, limit, offset, after, rows.length > limit, chat => listPosition(chat.updatedAt, chat.id));
  }

  /** An automation's runs, newest first, archived or not. */
  automationRuns(automationId: string, limit: number, offset: number, after?: ItemPosition): PositionedPage<AgentChat> {
    const total = Number(this.db.prepare('SELECT COUNT(*) AS count FROM agent_chats WHERE automation_id = ?').get(automationId)!.count);
    const rows = this.db.prepare(`SELECT ${CHAT_COLUMNS} FROM agent_chats WHERE automation_id = ?${after ? ' AND (created_at < ? OR (created_at = ? AND id > ?))' : ''} ORDER BY created_at DESC, id LIMIT ? OFFSET ?`)
      .all(automationId, ...(after ? [after.at, after.at, after.id] : []), limit + 1, offset);
    const chats = rows.slice(0, limit).map(chatFromRow);
    return positioned(chats, total, limit, offset, after, rows.length > limit, chat => listPosition(chat.createdAt, chat.id));
  }

  /** Every automation's runs, newest first, with whether each failed and what it left waiting. */
  automationRunsAll(limit: number, offset: number, now: string, after?: ItemPosition): PositionedPage<AutomationRun> {
    const total = Number(this.db.prepare('SELECT COUNT(*) AS count FROM agent_chats WHERE automation_id IS NOT NULL').get()!.count);
    const rows = this.db.prepare(`SELECT c.id, c.automation_id, c.title, c.created_at, c.updated_at,
        EXISTS(SELECT 1 FROM agent_messages m WHERE m.chat_id = c.id AND m.role = 'assistant' AND m.error IS NOT NULL
          AND m.seq = (SELECT MAX(seq) FROM agent_messages WHERE chat_id = c.id)) AS failed,
        (SELECT COUNT(*) FROM agent_proposals p WHERE p.chat_id = c.id AND p.status = 'open' AND p.expires_at > ?) AS waiting
      FROM agent_chats c WHERE c.automation_id IS NOT NULL${after ? ' AND (c.created_at < ? OR (c.created_at = ? AND c.id > ?))' : ''} ORDER BY c.created_at DESC, c.id LIMIT ? OFFSET ?`)
      .all(now, ...(after ? [after.at, after.at, after.id] : []), limit + 1, offset);
    const runs = rows.slice(0, limit).map(row => ({
      chatId: String(row.id), automationId: String(row.automation_id), name: String(row.title), startedAt: String(row.created_at),
      updatedAt: String(row.updated_at), failed: Boolean(row.failed), waiting: Number(row.waiting),
    }));
    return positioned(runs, total, limit, offset, after, rows.length > limit, run => listPosition(run.startedAt, run.chatId));
  }

  /** Cards an automation's runs made that are still waiting, and how many runs it has. */
  automationCounts(automationId: string, now: string): { waiting: number; runs: number } {
    const waiting = Number(this.db.prepare("SELECT COUNT(*) AS count FROM agent_proposals p JOIN agent_chats c ON c.id = p.chat_id WHERE c.automation_id = ? AND p.status = 'open' AND p.expires_at > ?").get(automationId, now)!.count);
    const runs = Number(this.db.prepare('SELECT COUNT(*) AS count FROM agent_chats WHERE automation_id = ?').get(automationId)!.count);
    return { waiting, runs };
  }

  automationList(): Automation[] {
    return this.db.prepare('SELECT * FROM automations ORDER BY created_at, id').all().map(automationFromRow);
  }

  automationFind(id: string): Automation | null {
    const row = this.db.prepare('SELECT * FROM automations WHERE id = ?').get(id);
    return row ? automationFromRow(row) : null;
  }

  automationAdd(automation: Automation): void {
    this.db.prepare('INSERT INTO automations(id, name, instruction, target, hours, days, enabled, runtime, armed_at, last_run_at, last_success_at, last_chat_id, last_error, created_at, updated_at, podcast_shows, model, scope, destination_note_id, last_note_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(automation.id, automation.name, automation.instruction, automation.target, JSON.stringify(automation.hours), JSON.stringify(automation.days), Number(automation.enabled), automation.runtime, automation.armedAt, automation.lastRunAt, automation.lastSuccessAt ?? null, automation.lastChatId, automation.lastError, automation.createdAt, automation.updatedAt, automation.podcastShows ? JSON.stringify(automation.podcastShows) : null, automation.model ?? null, automation.scope ? JSON.stringify(automation.scope) : null, automation.destinationNoteId ?? null, automation.lastNoteId ?? null);
  }

  /** What a person changed. Its runs stay as they are. */
  automationUpdate(automation: Automation): void {
    this.db.prepare('UPDATE automations SET name = ?, instruction = ?, target = ?, hours = ?, days = ?, enabled = ?, runtime = ?, armed_at = ?, updated_at = ?, podcast_shows = ?, model = ?, scope = ?, destination_note_id = ? WHERE id = ?')
      .run(automation.name, automation.instruction, automation.target, JSON.stringify(automation.hours), JSON.stringify(automation.days), Number(automation.enabled), automation.runtime, automation.armedAt, automation.updatedAt, automation.podcastShows ? JSON.stringify(automation.podcastShows) : null, automation.model ?? null, automation.scope ? JSON.stringify(automation.scope) : null, automation.destinationNoteId ?? null, automation.id);
  }

  /** A run started, or finished. Kept apart from a person's changes, so a run ending can't undo one made while it ran. */
  automationRan(id: string, run: { at: string; chatId: string | null; error: string | null; noteId?: string | null; succeeded?: boolean }): void {
    this.db.prepare('UPDATE automations SET last_run_at = ?, last_success_at = CASE WHEN ? THEN ? ELSE last_success_at END, last_chat_id = COALESCE(?, last_chat_id), last_error = ?, last_note_id = COALESCE(?, last_note_id) WHERE id = ?')
      .run(run.at, Number(Boolean(run.succeeded)), run.at, run.chatId, run.error, run.noteId ?? null, id);
  }

  /** Says why an automation hasn't run yet, without counting as a run. */
  automationWaits(id: string, reason: string): void {
    this.db.prepare('UPDATE automations SET last_error = ? WHERE id = ?').run(reason, id);
  }

  automationDelete(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM automations WHERE id = ?').run(id).changes) === 1;
  }

  /** Keeps one refresh and what failed in it, then lets go of refreshes past the log's age and count, all in one transaction. */
  refreshRecord(run: RefreshRun, failures: readonly RefreshFailure[]): void {
    this.atomically(() => {
      this.db.prepare('INSERT INTO refresh_runs(id, started_at, finished_at, started_by, scope, ok, failed, inserted, waited) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(run.id, run.startedAt, run.finishedAt, run.startedBy, run.scope, run.ok, run.failed, run.inserted, JSON.stringify(run.waited));
      const insert = this.db.prepare('INSERT INTO refresh_failures(run_id, position, kind, source_id, name, section, error) VALUES (?, ?, ?, ?, ?, ?, ?)');
      failures.slice(0, REFRESH_LOG_FAILURES).forEach((failure, position) => insert.run(run.id, position, failure.kind, failure.sourceId, failure.name, failure.section, failure.error));
      const oldest = new Date(Date.parse(run.finishedAt) - REFRESH_LOG_DAYS * 86_400_000).toISOString();
      this.db.prepare('DELETE FROM refresh_runs WHERE started_at < ? OR id IN (SELECT id FROM refresh_runs ORDER BY started_at DESC, id LIMIT -1 OFFSET ?)').run(oldest, REFRESH_LOG_RUNS);
    });
  }

  /** Refreshes, newest first, or only those one kind of caller started. */
  refreshRuns(limit: number, offset: number, startedBy?: RefreshStartedBy, after?: ItemPosition): PositionedPage<RefreshRun> {
    const where = startedBy ? 'WHERE started_by = ?' : '';
    const by = startedBy ? [startedBy] : [];
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS count FROM refresh_runs ${where}`).get(...by)!.count);
    const held = after ? `${where ? `${where} AND` : 'WHERE'} (started_at < ? OR (started_at = ? AND id > ?))` : where;
    const rows = this.db.prepare(`SELECT * FROM refresh_runs ${held} ORDER BY started_at DESC, id LIMIT ? OFFSET ?`)
      .all(...by, ...(after ? [after.at, after.at, after.id] : []), limit + 1, offset);
    const runs = rows.slice(0, limit).map(refreshRunFromRow);
    return positioned(runs, total, limit, offset, after, rows.length > limit, run => listPosition(run.startedAt, run.id));
  }

  refreshRun(id: string): RefreshRunDetail | null {
    const row = this.db.prepare('SELECT * FROM refresh_runs WHERE id = ?').get(id);
    if (!row) return null;
    const run = refreshRunFromRow(row);
    const failures = this.db.prepare('SELECT kind, source_id, name, section, error FROM refresh_failures WHERE run_id = ? ORDER BY position').all(id).map(failure => ({
      kind: failure.kind === 'follows' ? 'follows' as const : 'source' as const, sourceId: failure.source_id === null ? null : String(failure.source_id),
      name: String(failure.name), section: String(failure.section), error: String(failure.error),
    }));
    return { ...run, failures, unlisted: Math.max(0, run.failed - failures.length) };
  }

  chatIds(): string[] {
    return this.db.prepare('SELECT id FROM agent_chats ORDER BY created_at, id').all().map(row => String(row.id));
  }

  /** Renaming or archiving does not move a chat up the list, because nothing was said in it. */
  chatUpdate(id: string, change: { title?: string | undefined; archived?: boolean | undefined }): void {
    if (change.title !== undefined) this.db.prepare('UPDATE agent_chats SET title = ?, named = 1 WHERE id = ?').run(change.title, id);
    if (change.archived !== undefined) this.db.prepare('UPDATE agent_chats SET archived = ? WHERE id = ?').run(Number(change.archived), id);
  }

  /** Refuses while a turn holds the chat. Messages and proposals go with it. */
  chatDelete(id: string, now: string): boolean {
    return Number(this.db.prepare('DELETE FROM agent_chats WHERE id = ? AND (turn_until IS NULL OR turn_until <= ?)').run(id, now).changes) === 1;
  }

  chatPrepare(id: string, change: { runtime: string; model: string | null; title: string | undefined; now: string }): void {
    this.db.prepare('UPDATE agent_chats SET runtime = ?, model = ?, title = COALESCE(?, title), archived = 0, updated_at = ? WHERE id = ?')
      .run(change.runtime, change.model, change.title ?? null, change.now, id);
  }

  /** Only one process can answer in a chat at a time, whichever way the question arrived. */
  chatTurnBegin(id: string, token: string, now: string, until: string): boolean {
    return Number(this.db.prepare('UPDATE agent_chats SET turn_token = ?, turn_until = ? WHERE id = ? AND (turn_until IS NULL OR turn_until <= ?)').run(token, until, id, now).changes) === 1;
  }

  /** A turn that turned out to need longer, such as writing a page. Only the turn holding the chat can do this. */
  chatTurnExtend(id: string, token: string, until: string): boolean {
    return Number(this.db.prepare('UPDATE agent_chats SET turn_until = ? WHERE id = ? AND turn_token = ?').run(until, id, token).changes) === 1;
  }

  /** Checks whether `token` still owns the active turn lease on `id`. */
  chatTurnOwned(id: string, token: string): boolean {
    return this.db.prepare('SELECT 1 FROM agent_chats WHERE id = ? AND turn_token = ?').get(id, token) !== undefined;
  }

  chatTurnEnd(id: string, token: string): void {
    this.db.prepare('UPDATE agent_chats SET turn_token = NULL, turn_until = NULL WHERE id = ? AND turn_token = ?').run(id, token);
  }

  messageAdd(message: Omit<AgentMessage, 'seq'>): void {
    this.db.prepare(`INSERT INTO agent_messages(id, chat_id, seq, role, text, scope, citations, tools, runtime, model, complete, read_untrusted, chosen, feeds, links, shows, error, created_at)
      VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM agent_messages WHERE chat_id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(message.id, message.chatId, message.chatId, message.role, message.text, message.scope ? JSON.stringify(message.scope) : null, JSON.stringify(message.citations), JSON.stringify(message.tools), message.runtime, message.model, Number(message.complete), Number(message.readUntrusted), Number(message.chosen === true), JSON.stringify(message.feeds ?? []), JSON.stringify(message.links ?? []), JSON.stringify(message.shows ?? []), message.error, message.createdAt);
    this.db.prepare('UPDATE agent_chats SET updated_at = ? WHERE id = ?').run(message.createdAt, message.chatId);
  }

  /** Stored before the text reaches the model, so even a crash leaves the chat marked. */
  messageMarkUntrusted(id: string): void {
    this.db.prepare('UPDATE agent_messages SET read_untrusted = 1 WHERE id = ?').run(id);
  }

  /** A chat replays its history into every prompt, so once anything in it came from outside, all of it stays marked. */
  chatReadUntrusted(chatId: string): boolean {
    return this.db.prepare('SELECT 1 FROM agent_chats WHERE id = ? AND imported = 1 UNION ALL SELECT 1 FROM agent_messages WHERE chat_id = ? AND read_untrusted = 1 LIMIT 1').get(chatId, chatId) !== undefined;
  }

  /** Keeps an answer as it is written, so a crash loses at most the last moment of it. */
  messageProgress(id: string, text: string, tools: AgentMessage['tools'], feeds: SearchFeed[] = [], shows: SuggestedShow[] = [], links: SearchLink[] = [], timing?: AnswerTiming, help: AnswerHelp[] = []): void {
    this.db.prepare('UPDATE agent_messages SET text = ?, tools = ?, feeds = ?, links = ?, shows = ?, help = ?, timing = COALESCE(?, timing) WHERE id = ? AND complete = 0').run(text, JSON.stringify(tools), JSON.stringify(feeds), JSON.stringify(links), JSON.stringify(shows), JSON.stringify(help), timing ? JSON.stringify(timing) : null, id);
  }

  messageFinish(id: string, chatId: string, result: Pick<AgentMessage, 'text' | 'citations' | 'tools' | 'error'> & { feeds?: SearchFeed[]; links?: SearchLink[]; shows?: SuggestedShow[]; help?: AnswerHelp[]; timing?: AnswerTiming }, now: string): boolean {
    let updated = false;
    this.atomically(() => {
      // A finished answer's timing has no step it's on, and one finished without a timing keeps none from while it was written.
      const changed = Number(this.db.prepare('UPDATE agent_messages SET text = ?, citations = ?, tools = ?, feeds = ?, links = ?, shows = ?, help = ?, timing = ?, error = ?, complete = 1 WHERE id = ? AND chat_id = ?')
        .run(result.text, JSON.stringify(result.citations), JSON.stringify(result.tools), JSON.stringify(result.feeds ?? []), JSON.stringify(result.links ?? []), JSON.stringify(result.shows ?? []), JSON.stringify(result.help ?? []), result.timing ? JSON.stringify({ ...result.timing, now: undefined }) : null, result.error, id, chatId).changes);
      if (changed !== 1) return;
      updated = true;
      if (result.citations.length) {
        const addCite = this.db.prepare('INSERT OR IGNORE INTO chat_citations(chat_id, item_id) VALUES (?, ?)');
        for (const cited of result.citations) addCite.run(chatId, cited.id);
      }
      this.db.prepare('UPDATE agent_chats SET updated_at = ? WHERE id = ?').run(now, chatId);
    });
    return updated;
  }

  /** An unfinished answer in a chat nobody holds was left by a process that died. */
  messageSettle(chatId: string, now: string, error: string): void {
    this.db.prepare(`UPDATE agent_messages SET complete = 1, error = COALESCE(error, ?), timing = CASE WHEN json_valid(timing) THEN json_remove(timing, '$.now') ELSE NULL END WHERE chat_id = ? AND complete = 0
      AND EXISTS (SELECT 1 FROM agent_chats c WHERE c.id = ? AND (c.turn_until IS NULL OR c.turn_until <= ?))`).run(error, chatId, chatId, now);
  }

  messageGet(chatId: string, id: string): AgentMessage | null {
    const row = this.db.prepare('SELECT * FROM agent_messages WHERE chat_id = ? AND id = ?').get(chatId, id);
    return row ? messageFromRow(row) : null;
  }

  messageAll(chatId: string): AgentMessage[] {
    return this.db.prepare('SELECT * FROM agent_messages WHERE chat_id = ? ORDER BY seq').all(chatId).map(messageFromRow);
  }

  messageList(chatId: string, limit: number, offset: number): Page<AgentMessage> {
    const total = Number(this.db.prepare('SELECT COUNT(*) AS count FROM agent_messages WHERE chat_id = ?').get(chatId)!.count);
    const rows = this.db.prepare('SELECT * FROM agent_messages WHERE chat_id = ? ORDER BY seq LIMIT ? OFFSET ?').all(chatId, limit, offset);
    return page(rows.map(messageFromRow), total, limit, offset);
  }

  messageRecent(chatId: string, limit: number): AgentMessage[] {
    return this.db.prepare('SELECT * FROM agent_messages WHERE chat_id = ? ORDER BY seq DESC LIMIT ?').all(chatId, limit).map(messageFromRow).reverse();
  }

  proposalAdd(proposal: AgentProposal, tool: string, input: unknown): AgentProposal {
    this.db.prepare(`INSERT INTO agent_proposals(id, chat_id, message_id, tool, input, digest, level, title, changes, after_reading, stop_asking, status, outcome, created_at, expires_at, decided_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(proposal.id, proposal.chatId, proposal.messageId, tool, JSON.stringify(input), proposal.digest, proposal.level, proposal.title, JSON.stringify(proposal.changes), Number(proposal.afterReading), proposal.stopAsking ?? null, proposal.status, proposal.outcome, proposal.createdAt, proposal.expiresAt, proposal.decidedAt);
    return tool === 'podcast_mark' ? this.proposalFind(proposal.id)! : proposal;
  }

  proposalFind(id: string): AgentProposal | null {
    const row = this.db.prepare('SELECT * FROM agent_proposals WHERE id = ?').get(id);
    return row ? proposalFromRow(row, this.podcasts) : null;
  }

  proposalAction(id: string): { tool: string; input: unknown } | null {
    const row = this.db.prepare('SELECT tool, input FROM agent_proposals WHERE id = ?').get(id);
    return row ? { tool: String(row.tool), input: JSON.parse(String(row.input)) } : null;
  }

  proposalList(query: { chatId?: string | undefined; status?: string | undefined; limit: number; offset: number }): Page<AgentProposal> {
    const clauses: string[] = [];
    const params: string[] = [];
    if (query.chatId !== undefined) { clauses.push('chat_id = ?'); params.push(query.chatId); }
    if (query.status !== undefined) { clauses.push('status = ?'); params.push(query.status); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS count FROM agent_proposals ${where}`).get(...params)!.count);
    const rows = this.db.prepare(`SELECT * FROM agent_proposals ${where} ORDER BY created_at, id LIMIT ? OFFSET ?`).all(...params, query.limit, query.offset);
    return page(rows.map(row => proposalFromRow(row, this.podcasts)), total, query.limit, query.offset);
  }

  /** What became of a chat's proposals, in our own words: a card's title can quote a stranger. */
  proposalOutcomes(chatId: string, limit: number): { tool: string; status: string }[] {
    const rows = this.db.prepare("SELECT tool, status FROM agent_proposals WHERE chat_id = ? AND tool <> '' AND status NOT IN ('open', 'working') ORDER BY created_at DESC, id DESC LIMIT ?").all(chatId, limit);
    return rows.map(row => ({ tool: String(row.tool), status: String(row.status) })).reverse();
  }

  proposalAll(chatId: string): AgentProposal[] {
    return this.db.prepare('SELECT * FROM agent_proposals WHERE chat_id = ? ORDER BY created_at, id').all(chatId).map(row => proposalFromRow(row, this.podcasts));
  }

  /** Fetches all proposals attached to a specific set of messages so long histories with >500 proposals never hide recent cards. */
  proposalListForMessages(chatId: string, messageIds: readonly string[]): AgentProposal[] {
    if (!messageIds.length) return [];
    const placeholders = messageIds.map(() => '?').join(', ');
    return this.db.prepare(`SELECT * FROM agent_proposals WHERE chat_id = ? AND message_id IN (${placeholders}) ORDER BY created_at, id`).all(chatId, ...messageIds).map(row => proposalFromRow(row, this.podcasts));
  }

  /** Searches titles people chose, messages with what they cite, and proposals. Pieces of words count when no whole word matches. */
  chatSearch(query: { terms: SearchTerm[]; chatId?: string | undefined; kind?: string | undefined; role?: string | undefined; since?: string | undefined; until?: string | undefined; archived?: boolean | undefined; sort: 'relevance' | 'newest'; limit: number; offset: number }): Page<AgentSearchHit> {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    const filter = (clause: string, value: string | number | undefined) => { if (value !== undefined) { clauses.push(` AND ${clause}`); params.push(value); } };
    filter('d.chat_id = ?', query.chatId);
    filter('d.kind = ?', query.kind);
    filter('d.role = ?', query.role);
    filter('d.created_at >= ?', query.since);
    filter('d.created_at <= ?', query.until);
    filter('c.archived = ?', query.archived === undefined ? undefined : Number(query.archived));
    const filters = clauses.join('');
    // The search table has to lead the join, or SQLite cannot rank or quote its matches.
    const from = `FROM agent_search CROSS JOIN agent_search_docs d ON d.doc = agent_search.rowid CROSS JOIN agent_chats c ON c.id = d.chat_id
      LEFT JOIN agent_proposals p ON d.kind = 'proposal' AND p.id = d.ref_id`;
    const columns = 'd.kind, d.ref_id, d.chat_id, d.role, d.created_at, c.title AS chat_title, c.archived AS chat_archived, p.message_id AS proposal_message';
    const newest = 'd.created_at DESC, d.doc DESC';
    const hit = (row: Row, shown: Pick<AgentSearchHit, 'snippet' | 'highlights'>): AgentSearchHit => ({
      kind: row.kind as AgentSearchHit['kind'], chatId: String(row.chat_id), chatTitle: String(row.chat_title), archived: Boolean(row.chat_archived),
      messageId: row.kind === 'message' ? String(row.ref_id) : row.kind === 'proposal' ? String(row.proposal_message) : null,
      proposalId: row.kind === 'proposal' ? String(row.ref_id) : null,
      role: row.role === null ? null : row.role as AgentSearchHit['role'], createdAt: String(row.created_at), ...shown,
    });
    const match = indexQuery(query.terms);
    const whole = Number(this.db.prepare(`SELECT COUNT(*) AS count ${from} WHERE agent_search MATCH ?${filters}`).get(match, ...params)!.count);
    if (whole > 0) {
      const rows = this.db.prepare(`SELECT ${columns}, snippet(agent_search, 0, char(57344), char(57345), '…', 32) AS marked ${from}
        WHERE agent_search MATCH ?${filters} ORDER BY ${query.sort === 'newest' ? newest : `bm25(agent_search), ${newest}`} LIMIT ? OFFSET ?`).all(match, ...params, query.limit, query.offset);
      return page(rows.map(row => hit(row, markedSnippet(String(row.marked)))), whole, query.limit, query.offset);
    }
    const pieces = query.terms.map(() => " AND agent_search.text LIKE ? ESCAPE '\\'").join('');
    const patterns = query.terms.map(({ value }) => `%${value.replace(/[\\%_]/g, '\\$&')}%`);
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS count ${from} WHERE 1 = 1${pieces}${filters}`).get(...patterns, ...params)!.count);
    const rows = this.db.prepare(`SELECT ${columns}, agent_search.text AS body ${from} WHERE 1 = 1${pieces}${filters} ORDER BY ${newest} LIMIT ? OFFSET ?`).all(...patterns, ...params, query.limit, query.offset);
    return page(rows.map(row => hit(row, plainSnippet(String(row.body), query.terms))), total, query.limit, query.offset);
  }

  /** Items whose words match, best first by the index's own ranking, with a title counting four times its text. */
  researchItems(match: string, filter: ResearchFilter, limit: number): { matched: number; rows: Item[] } {
    const { where, params } = researchWhere(filter, 'COALESCE(i.published_at, i.fetched_at)');
    const from = `FROM item_search CROSS JOIN item_search_docs d ON d.doc = item_search.rowid CROSS JOIN items i ON i.id = d.item_id JOIN sources s ON s.id = i.source_id
      WHERE item_search MATCH ?${where}`;
    const matched = Number(this.db.prepare(`SELECT COUNT(*) AS count ${from}`).get(match, ...params)!.count);
    const rows = this.db.prepare(`SELECT ${ITEM_COLUMNS} ${from}
      ORDER BY bm25(item_search, 4.0, 1.0), COALESCE(i.published_at, i.fetched_at) DESC, i.id LIMIT ?`).all(match, ...params, limit);
    return { matched, rows: rows.map(itemFromRow) };
  }

  /** Podcast episodes whose stored transcript matches, best first, with the transcript. */
  researchTranscripts(match: string, filter: ResearchFilter, limit: number, offset = 0): { matched: number; rows: { item: Item; transcript: PodcastTranscript }[] } {
    const { where, params } = researchWhere(filter, 'COALESCE(i.published_at, i.fetched_at)');
    const from = `FROM podcast_search CROSS JOIN items i ON i.id = podcast_search.item_id JOIN sources s ON s.id = i.source_id WHERE podcast_search MATCH ?${where}`;
    const matched = Number(this.db.prepare(`SELECT COUNT(*) AS count ${from}`).get(match, ...params)!.count);
    const rows = this.db.prepare(`SELECT ${ITEM_COLUMNS} ${from}
      ORDER BY bm25(podcast_search), COALESCE(i.published_at, i.fetched_at) DESC, i.id LIMIT ? OFFSET ?`).all(match, ...params, limit, offset);
    return { matched, rows: rows.flatMap(row => { const transcript = this.podcasts.transcript(String(row.id)); return transcript ? [{ item: itemFromRow(row), transcript }] : []; }) };
  }

  /**
   * Podcast episodes whose stored transcript matches, for a reader to page through: newest first, then by ID, as items
   * are. A rank moves whenever any transcript arrives, so a position in it wouldn't hold, and one in this order does.
   * `last` is the last episode the page covered, which a page carries on after even if its transcript just went.
   */
  transcriptMatches(match: string, limit: number, offset: number, after?: ItemPosition): { matched: number; rows: { item: Item; transcript: PodcastTranscript }[]; last: Item | null; more: boolean } {
    const from = "FROM podcast_search CROSS JOIN items i ON i.id = podcast_search.item_id JOIN sources s ON s.id = i.source_id WHERE podcast_search MATCH ? AND s.connector_id = 'podcast'";
    const matched = Number(this.db.prepare(`SELECT COUNT(*) AS count ${from}`).get(match)!.count);
    const position = after ? ' AND (COALESCE(i.published_at, i.fetched_at) < ? OR (COALESCE(i.published_at, i.fetched_at) = ? AND i.id > ?))' : '';
    const params = after ? [match, after.at, after.at, after.id] : [match];
    const found = this.db.prepare(`SELECT ${ITEM_COLUMNS} ${from}${position}
      ORDER BY COALESCE(i.published_at, i.fetched_at) DESC, i.id LIMIT ? OFFSET ?`).all(...params, limit + 1, offset);
    const covered = found.slice(0, limit).map(row => itemFromRow(row));
    const rows = covered.flatMap(item => { const transcript = this.podcasts.transcript(item.id); return transcript ? [{ item, transcript }] : []; });
    return { matched, rows, last: covered.at(-1) ?? null, more: found.length > limit };
  }

  /** Notes whose words match, best first, with a title counting three times its body. */
  researchNotes(match: string, since: string | undefined, limit: number, until?: string | undefined): { matched: number; rows: Note[] } {
    const clauses: string[] = [];
    const params: string[] = [match];
    if (since !== undefined) { clauses.push(' AND notes.updated_at >= ?'); params.push(since); }
    if (until !== undefined) { clauses.push(' AND notes.updated_at <= ?'); params.push(until); }
    const from = `FROM notes_search CROSS JOIN notes ON notes.pk = notes_search.rowid WHERE notes_search MATCH ?${clauses.join('')}`;
    const matched = Number(this.db.prepare(`SELECT COUNT(*) AS count ${from}`).get(...params)!.count);
    const rows = this.db.prepare(`SELECT notes.* ${from} ORDER BY bm25(notes_search, 3.0, 1.0), notes.updated_at DESC, notes.pk DESC LIMIT ?`).all(...params, limit);
    return { matched, rows: rows.map(noteFromRow) };
  }

  /** Finished messages in chats whose words match, best first, leaving out one chat, such as the one asking. */
  researchChats(match: string, filter: { since?: string | undefined; until?: string | undefined; excludeChat?: string | undefined }, limit: number): { matched: number; rows: ResearchChatRow[] } {
    const clauses: string[] = [];
    const params: string[] = [match];
    if (filter.since !== undefined) { clauses.push(' AND d.created_at >= ?'); params.push(filter.since); }
    if (filter.until !== undefined) { clauses.push(' AND d.created_at <= ?'); params.push(filter.until); }
    if (filter.excludeChat !== undefined) { clauses.push(' AND d.chat_id != ?'); params.push(filter.excludeChat); }
    const from = `FROM agent_search CROSS JOIN agent_search_docs d ON d.doc = agent_search.rowid CROSS JOIN agent_messages m ON m.id = d.ref_id CROSS JOIN agent_chats c ON c.id = d.chat_id
      WHERE agent_search MATCH ? AND d.kind = 'message' AND m.complete = 1 AND m.text != ''${clauses.join('')}`;
    const matched = Number(this.db.prepare(`SELECT COUNT(*) AS count ${from}`).get(...params)!.count);
    const rows = this.db.prepare(`SELECT m.id, m.chat_id, m.role, m.text, m.citations, m.created_at, c.title AS chat_title ${from}
      ORDER BY bm25(agent_search), d.created_at DESC, d.doc DESC LIMIT ?`).all(...params, limit);
    return { matched, rows: rows.map(row => ({
      messageId: String(row.id), chatId: String(row.chat_id), chatTitle: String(row.chat_title), role: row.role as ResearchChatRow['role'],
      text: String(row.text), createdAt: String(row.created_at), cited: (JSON.parse(String(row.citations)) as { id: string }[]).map(entry => String(entry.id)),
    })) };
  }

  /** Adds a whole chat or nothing. What arrives is never able to run: only the record of it is kept. */
  chatImport(record: { chat: Omit<AgentChat, 'messageCount' | 'origin' | 'context' | 'waiting'> & { place: ChatPlace }; messages: Omit<AgentMessage, 'chatId'>[]; proposals: Omit<AgentProposal, 'chatId' | 'windowChange'>[] }): void {
    const { chat, messages, proposals } = record;
    this.atomically(() => {
      this.db.prepare('INSERT INTO agent_chats(id, title, named, runtime, model, archived, imported, origin, context, context_day, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)')
        .run(chat.id, chat.title, Number(chat.named), chat.runtime, chat.model ?? null, Number(chat.archived), chat.place.origin, chat.place.context ?? null, chat.place.day ?? null, chat.createdAt, chat.updatedAt);
      const addMessage = this.db.prepare('INSERT INTO agent_messages(id, chat_id, seq, role, text, scope, citations, tools, runtime, model, complete, read_untrusted, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)');
      const addCite = this.db.prepare('INSERT OR IGNORE INTO chat_citations(chat_id, item_id) VALUES (?, ?)');
      for (const message of messages) {
        addMessage.run(message.id, chat.id, message.seq, message.role, message.text, message.scope ? JSON.stringify(message.scope) : null, JSON.stringify(message.citations), JSON.stringify(message.tools), message.runtime, message.model ?? null, Number(message.complete), message.error, message.createdAt);
        for (const cited of message.citations) addCite.run(chat.id, cited.id);
      }
      const addProposal = this.db.prepare(`INSERT INTO agent_proposals(id, chat_id, message_id, tool, input, digest, level, title, changes, after_reading, status, outcome, created_at, expires_at, decided_at) VALUES (?, ?, ?, '', 'null', ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`);
      for (const proposal of proposals) {
        addProposal.run(proposal.id, chat.id, proposal.messageId, proposal.digest, proposal.level, proposal.title, JSON.stringify(proposal.changes), proposal.status, proposal.outcome, proposal.createdAt, proposal.expiresAt, proposal.decidedAt);
      }
    });
  }

  /** Takes a proposal once, across every process sharing this library. */
  proposalClaim(id: string, now: string): boolean {
    return Number(this.db.prepare("UPDATE agent_proposals SET status = 'working' WHERE id = ? AND status = 'open' AND expires_at > ?").run(id, now).changes) === 1;
  }

  proposalFinish(id: string, status: 'applied' | 'declined' | 'failed', outcome: string | null, now: string): void {
    this.db.prepare('UPDATE agent_proposals SET status = ?, outcome = ?, decided_at = ? WHERE id = ?').run(status, outcome, now, id);
  }

  proposalExpire(now: string): void {
    this.db.prepare("UPDATE agent_proposals SET status = 'expired', decided_at = ? WHERE status = 'open' AND expires_at <= ?").run(now, now);
  }

  /**
   * Atomically marks a `working` proposal as `applied` and inserts its continuation assistant message,
   * verifying that `token` still owns the chat's active lease so an expired owner can never overwrite recovery
   * or append into another turn, and a failed message write never leaves the proposal marked applied.
   */
  proposalApplyWithMessage(params: {
    proposalId: string;
    detail: string | null;
    chatId: string;
    token: string;
    extendUntil?: string;
    message: Omit<AgentMessage, 'seq'>;
    now: string;
  }): boolean {
    const { proposalId, detail, chatId, token, extendUntil, message, now } = params;
    let applied = false;
    this.atomically(() => {
      if (!this.chatTurnOwned(chatId, token)) return;
      const changed = Number(
        this.db.prepare("UPDATE agent_proposals SET status = 'applied', outcome = ?, decided_at = ? WHERE id = ? AND chat_id = ? AND status = 'working'")
          .run(detail, now, proposalId, chatId).changes,
      );
      if (changed !== 1) return;
      if (extendUntil) {
        this.chatTurnExtend(chatId, token, extendUntil);
      }
      this.messageAdd(message);
      applied = true;
    });
    return applied;
  }

  /** Marks a `working` proposal as `failed` only while it is still `working` and `token` still owns the chat lease. */
  proposalFailIfOwned(id: string, chatId: string, token: string, outcome: string, now: string): boolean {
    return Number(
      this.db.prepare(`UPDATE agent_proposals SET status = 'failed', outcome = ?, decided_at = ?
        WHERE id = ? AND chat_id = ? AND status = 'working'
        AND EXISTS (SELECT 1 FROM agent_chats c WHERE c.id = ? AND c.turn_token = ?)`).run(outcome, now, id, chatId, chatId, token).changes,
    ) === 1;
  }

  /**
   * Marks proposals left in `working` after a process crash/quit (where the chat no longer holds an active lease)
   * as interrupted so cards never hang forever in a spinner state, and bumps chat updated_at for sync clients.
   */
  proposalRecoverAbandoned(now: string, tool: string): void {
    this.atomically(() => {
      const rows = this.db.prepare(`UPDATE agent_proposals SET status = 'failed', outcome = COALESCE(outcome, 'Interrupted when fn internet closed.'), decided_at = ?
        WHERE status = 'working' AND tool = ?
        AND NOT EXISTS (SELECT 1 FROM agent_chats c WHERE c.id = agent_proposals.chat_id AND c.turn_until IS NOT NULL AND c.turn_until > ?)
        RETURNING chat_id`).all(now, tool, now) as { chat_id: string }[];
      if (!rows.length) return;
      const touch = this.db.prepare('UPDATE agent_chats SET updated_at = ? WHERE id = ?');
      for (const chatId of new Set(rows.map(row => row.chat_id))) touch.run(now, chatId);
    });
  }

  blueskyIdentity(): {id:string;username:string;name:string}|undefined {
    const row=this.db.prepare("SELECT * FROM public_connections WHERE provider='bluesky'").get();
    return row?{id:String(row.account_id),username:String(row.username),name:String(row.name)}:undefined;
  }

  blueskyConnect(identity:{id:string;username:string;name:string},now:Date){
    this.atomically(()=>{
      const previous=this.blueskyIdentity();
      if(previous?.id!==identity.id){
        this.accountSourcesRelease('bluesky',identity.id);
        if(previous)this.db.prepare("DELETE FROM account_reconcile_leases WHERE provider='bluesky'").run();
      }
      this.db.prepare(`INSERT INTO public_connections(provider,account_id,username,name,connected_at) VALUES ('bluesky',?,?,?,?)
        ON CONFLICT(provider) DO UPDATE SET account_id=excluded.account_id,username=excluded.username,name=excluded.name,connected_at=excluded.connected_at`).run(identity.id,identity.username,identity.name,now.toISOString());
    });
  }

  blueskyCounts(accountId:string){
    return this.followCounts('bluesky',accountId);
  }

  followCounts(provider:AccountSourceProvider,accountId:string){
    const row=this.db.prepare(`SELECT COUNT(*) AS following,SUM(s.enabled) AS included FROM sources s JOIN account_sources a ON a.source_id=s.id WHERE a.provider=? AND a.account_id=? AND a.present=1`).get(provider,accountId)!;
    return {followingCount:Number(row.following),includedSources:Number(row.included??0)};
  }

  /** Who this account follows, by the provider's stable IDs. */
  followingIds(provider:AccountSourceProvider,accountId:string):string[]{
    return this.db.prepare('SELECT remote_id FROM account_sources WHERE provider=? AND account_id=? AND present=1').all(provider,accountId).map(row=>String(row.remote_id));
  }

  sourceAvatar(id:string):string|undefined{
    const value=this.db.prepare('SELECT avatar_url FROM sources WHERE id=? AND removed_at IS NULL').get(id)?.avatar_url;
    return typeof value==='string'?value:undefined;
  }

  /** People followed from any other account stop collecting and keep their posts. Runs inside `atomically`. */
  accountSourcesRelease(provider:AccountSourceProvider,accountId:string){
    const owned=this.db.prepare('SELECT source_id FROM account_sources WHERE provider=? AND account_id<>? AND present=1').all(provider,accountId);
    for(const row of owned){
      this.db.prepare('UPDATE account_sources SET present=0,restore_enabled=(SELECT enabled FROM sources WHERE id=?) WHERE source_id=?').run(String(row.source_id),String(row.source_id));
      this.db.prepare('UPDATE sources SET enabled=0 WHERE id=?').run(String(row.source_id));
    }
    if(owned.length)this.db.prepare('DELETE FROM account_reconcile_leases WHERE provider=?').run(provider);
    // This account's own people may be waiting to come back.
    this.db.prepare('UPDATE account_reconciliation SET next_check_at=NULL WHERE provider=? AND account_id=?').run(provider,accountId);
  }

  blueskyUpdateProfile(identity:{id:string;username:string;name:string}){
    this.db.prepare("UPDATE public_connections SET username=?,name=? WHERE provider='bluesky' AND account_id=?").run(identity.username,identity.name,identity.id);
  }

  xFeedState(accountId: string) {
    const row = this.db.prepare('SELECT * FROM x_feed_state WHERE account_id = ?').get(accountId);
    return { settings: { ...xFeedSettings.parse(row ? JSON.parse(String(row.settings)) : {}), favorites: this.favoriteIds('x') },
      cursor: row?.cursor == null ? null : String(row.cursor),
      lastCheckedAt: row?.last_checked_at == null ? null : String(row.last_checked_at),
      lastAttemptAt: row?.last_attempt_at == null ? null : String(row.last_attempt_at),
      lastError: row?.last_error == null ? null : String(row.last_error),
      leaseUntil: row?.lease_until == null ? null : String(row.lease_until) };
  }

  xFeedConfigured() { return Boolean(this.db.prepare('SELECT 1 FROM x_feed_state LIMIT 1').get()); }
  /** Whether this account's shared timeline is being collected now. */
  xCollecting(accountId: string): boolean { return this.xFeedConfigured() && this.xFeedState(accountId).settings.enabled; }

  private xUsedMicros(accountId: string, day: string): number | null {
    if (!validCalendarDay(day)) return null;
    const row = this.db.prepare('SELECT typeof(used_micros) AS t, CAST(used_micros AS TEXT) AS v FROM x_post_budget WHERE account_id = ? AND day = ?').get(accountId, day) as { t?: unknown; v?: unknown } | undefined;
    if (!row) return 0;
    return parseSafeNonNegativeMicros(row.t, row.v);
  }

  /** True when this account's spending ledger is unverifiable (restore lock, invalid date/amount anywhere for this account, or noncanonical/padded account row). */
  private xLedgerUnverifiable(accountId: string, day: string): boolean {
    if (!validCalendarDay(day) || !isCanonicalAccountId(accountId)) return true;
    const lockRow = this.db.prepare('SELECT value FROM library_settings WHERE key = ?').get(X_BUDGET_LOCKED) as { value?: unknown } | undefined;
    if (lockRow !== undefined) {
      const lock = parseBudgetLock(lockRow.value);
      if (lock && (lock.all || lock.accounts.includes(accountId)) && lock.days.includes(day)) return true;
    }
    // Validate account IDs in JS so all Unicode whitespace/controls (U+0085 NEL, tabs, NBSP, etc.) and padded IDs are caught consistently.
    const rows = this.db.prepare('SELECT account_id, day, typeof(used_micros) AS t, CAST(used_micros AS TEXT) AS v FROM x_post_budget').all() as { account_id?: unknown; day?: unknown; t?: unknown; v?: unknown }[];
    for (const row of rows) {
      if (!isCanonicalAccountId(row.account_id)) {
        const trimmed = trimAccountId(row.account_id);
        if (!trimmed || trimmed === accountId) return true;
        continue;
      }
      if (row.account_id === accountId && (!validCalendarDay(row.day) || parseSafeNonNegativeMicros(row.t, row.v) === null)) {
        return true;
      }
    }
    return false;
  }

  xBudget(accountId: string, now: number) {
    const day = budgetDay(now), settings = this.xFeedState(accountId).settings;
    const limitMicros = settings.dailyBudgetCents * 10000;
    const rawUsed = this.xUsedMicros(accountId, day);
    const unverifiable = rawUsed === null || this.xLedgerUnverifiable(accountId, day);
    // Preserve accurate verified spending in usedOrReservedCents while failing remaining allowance closed to 0 if unverifiable.
    // Never fabricate a synthetic charge when today's own ledger row is unreadable.
    const used = rawUsed === null ? 0 : rawUsed;
    const remainingMicros = unverifiable ? 0 : Math.max(0, limitMicros - used);
    return { day, timezone: 'America/Denver', limitCents: settings.dailyBudgetCents, usedOrReservedCents: used / 10000,
      remainingPosts: Math.max(0, Math.floor(remainingMicros / POST_COST_MICROS)), remainingMicros, postCostMicros: POST_COST_MICROS,
      ...(unverifiable ? { accountingUnavailable: true } : {}) };
  }

  /** Verified recorded spending from `day` through `through` (inclusive). Excludes corrupt/future rows rather than exposing a sentinel as money. */
  xSpentSince(accountId: string, day: string, through?: string): number {
    if (!validCalendarDay(day) || !isCanonicalAccountId(accountId)) return 0;
    if (through !== undefined && !validCalendarDay(through)) return 0;
    const rows = (through !== undefined
      ? this.db.prepare('SELECT day, typeof(used_micros) AS t, CAST(used_micros AS TEXT) AS v FROM x_post_budget WHERE account_id = ? AND day >= ? AND day <= ?').all(accountId, day, through)
      : this.db.prepare('SELECT day, typeof(used_micros) AS t, CAST(used_micros AS TEXT) AS v FROM x_post_budget WHERE account_id = ? AND day >= ?').all(accountId, day)) as { day?: unknown; t?: unknown; v?: unknown }[];
    let total = 0n;
    const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
    for (const row of rows) {
      if (!validCalendarDay(row.day)) continue;
      const micros = parseSafeNonNegativeMicros(row.t, row.v);
      if (micros === null) continue;
      const next = total + BigInt(micros);
      if (next > maxSafe) return 0;
      total = next;
    }
    return Number(total);
  }

  /** Takes what the agent is about to spend from the same allowance as collecting posts. Near midnight it counts against both days, as collecting does. */
  reserveXSpend(accountId: string, micros: number, now: number): { days: string[] } | null {
    if (!Number.isSafeInteger(micros) || micros < 0) return null;
    return this.atomically(() => {
      const limit = this.xFeedState(accountId).settings.dailyBudgetCents * 10000;
      const days = [...new Set([budgetDay(now), budgetDay(now + 120000)])];
      for (const day of days) {
        if (this.xLedgerUnverifiable(accountId, day)) return null;
        const used = this.xUsedMicros(accountId, day);
        if (used === null || used > limit || micros > limit - used) return null;
      }
      for (const day of days) this.db.prepare('INSERT INTO x_post_budget(account_id,day,used_micros) VALUES (?,?,?) ON CONFLICT(account_id,day) DO UPDATE SET used_micros=used_micros+excluded.used_micros').run(accountId, day, micros);
      return { days };
    });
  }

  /** Records what X charged beyond a reservation. It's already spent, so it's counted whatever the allowance has left. */
  chargeXSpend(accountId: string, days: string[], micros: number): void {
    if (!Number.isSafeInteger(micros) || micros <= 0) return;
    for (const day of days) this.db.prepare('INSERT INTO x_post_budget(account_id,day,used_micros) VALUES (?,?,?) ON CONFLICT(account_id,day) DO UPDATE SET used_micros=used_micros+excluded.used_micros').run(accountId, day, micros);
  }

  /** Gives back what a read turned out not to need. A failure gives back nothing, because X may still have charged. */
  releaseXSpend(accountId: string, days: string[], micros: number): void {
    for (const day of days) this.db.prepare('UPDATE x_post_budget SET used_micros=MAX(0,used_micros-?) WHERE account_id=? AND day=?').run(micros, accountId, day);
  }

  xConfigure(accountId: string, settings: XFeedSettings, activateFollows: boolean) {
    this.atomically(() => {
      // Favorites are kept on each person, so the settings never hold a second list of them.
      this.db.prepare(`INSERT INTO x_feed_state(account_id, settings) VALUES (?,?) ON CONFLICT(account_id) DO UPDATE SET settings=excluded.settings`).run(accountId, JSON.stringify({ ...settings, favorites: [] }));
      const chosen = new Set(settings.favorites);
      for (const id of this.favoriteIds('x')) if (!chosen.has(id)) this.db.prepare('UPDATE sources SET favorite = 0 WHERE id = ?').run(id);
      for (const id of chosen) this.db.prepare("UPDATE sources SET favorite = 1 WHERE id = ? AND connector_id = 'x'").run(id);
      if (activateFollows) this.db.prepare(`UPDATE sources SET enabled=1 WHERE removed_at IS NULL AND id IN (SELECT source_id FROM account_sources WHERE provider='x' AND account_id=? AND present=1)`).run(accountId);
    });
  }

  reserveXPosts(accountId: string, token: string, now: number, force: boolean, requested: number, expectedRevision?: string) {
    return this.atomically(() => {
      const state = this.xFeedState(accountId), budget = this.xBudget(accountId, now);
      const days = [...new Set([budget.day,budgetDay(now+120000)])];
      if (expectedRevision !== undefined && xFeedSettingsRevision(accountId, state.settings) !== expectedRevision) {
        return { reason: 'stale' as const, limit: 0, cursor: state.cursor, days, previousAttemptAt: state.lastAttemptAt };
      }
      const available = Math.min(...days.map(day => {
        if (this.xLedgerUnverifiable(accountId, day)) return 0;
        const used = this.xUsedMicros(accountId, day);
        if (used === null) return 0;
        // Room for each post's pictures too, because X bills them and how many there are isn't known until it answers.
        return Math.max(0, Math.floor((state.settings.dailyBudgetCents * 10000 - used) / X_POST_MOST_MICROS));
      }));
      const reason: 'paused' | 'no_people' | 'busy' | 'cooldown' | 'budget_exhausted' | 'stale' | null = !state.settings.enabled ? 'paused' : !this.xSources(accountId).some(source=>source.enabled) ? 'no_people' : state.leaseUntil && Date.parse(state.leaseUntil) > now ? 'busy'
        : !force && state.lastAttemptAt && now - Date.parse(state.lastAttemptAt) < X_COOLDOWN_MS ? 'cooldown' : available < 5 ? 'budget_exhausted' : null;
      const limit = Math.min(requested, 50, available);
      if (reason) return { reason, limit: 0, cursor: state.cursor, days, previousAttemptAt: state.lastAttemptAt };
      for(const day of days)this.db.prepare(`INSERT INTO x_post_budget(account_id,day,used_micros) VALUES (?,?,?) ON CONFLICT(account_id,day) DO UPDATE SET used_micros=used_micros+excluded.used_micros`).run(accountId,day,limit*X_POST_MOST_MICROS);
      this.db.prepare(`UPDATE x_feed_state SET lease_token=?,lease_until=?,last_attempt_at=? WHERE account_id=?`).run(token,new Date(now+120000).toISOString(),new Date(now).toISOString(),accountId);
      return { reason: null, limit, cursor: state.cursor, days, previousAttemptAt: state.lastAttemptAt };
    });
  }

  /** `pictures` is how many X included with the posts, which it bills each, so the reservation settles on what it charged. */
  commitXPosts(accountId: string, token: string, now: number, days: string[], reserved: number, returned: number, pictures: number, cursor: string | null, posts: { authorId: string; item: IncomingItem }[],
      log: { run: CollectionRun; people: Source[]; filtered: ReadonlyMap<string, { excluded: number; outsideRetention: number }> }) {
    return this.atomically(() => {
      const lock = this.db.prepare('SELECT * FROM x_feed_state WHERE account_id=?').get(accountId);
      if (lock?.lease_token !== token || Date.parse(String(lock.lease_until)) <= now) throw new Error('X collection lease expired.');
      if (returned > reserved || returned < 0) throw new Error('X exceeded its reserved post allowance.');
      if (!Number.isSafeInteger(pictures) || pictures < 0) throw new Error('X returned an invalid picture count.');
      const enabled = this.xFeedState(accountId).settings.enabled;
      const sources = this.db.prepare(`SELECT s.*, a.remote_id FROM sources s JOIN account_sources a ON a.source_id=s.id WHERE a.provider='x' AND a.account_id=? AND a.present=1 AND s.enabled=1`).all(accountId);
      const authors = new Map(sources.map(row=>[String(row.remote_id),sourceFromRow(row)]));
      const groups = new Map<string,IncomingItem[]>();
      if (enabled) for (const post of posts) {
        const source = authors.get(post.authorId); if (!source) continue;
        const handle = String(source.config.username);
        // One shared request can't say who wrote what without being charged for it, so this comes from who you follow.
        const item = { ...post.item, author: `@${handle}`, url: `https://x.com/${handle}/status/${post.item.externalId}`,
          ...(post.item.post ? { post: { ...post.item.post, author: { name: source.name.slice(0, 200), handle, ...(source.avatarUrl ? { avatar: source.avatarUrl } : {}) } } } : {}) };
        const group = groups.get(source.id) ?? []; group.push(item); groups.set(source.id,group);
      }
      // A follow can be enabled in flight. Record any items actually written for it as well.
      const planned = new Set(log.people.map(source => source.id));
      const added = [...authors].filter(([author, source]) => !planned.has(source.id) && (groups.has(source.id) || log.filtered.has(author)));
      if (added.length) this.collection.plan(log.run, added.map(([, source]) => source));
      const total = collectionCounts(returned);
      let accounted = 0;
      const current = new Set<string>();
      for (const [author, source] of authors) {
        current.add(source.id);
        const items = groups.get(source.id) ?? [];
        const filtered = log.filtered.get(author);
        const counts = collectionCounts(items.length + (filtered?.excluded ?? 0) + (filtered?.outsideRetention ?? 0));
        counts.excluded = filtered?.excluded ?? 0;
        counts.outsideRetention = filtered?.outsideRetention ?? 0;
        if (items.length) {
          counts.inserted = this.writeItems(source.id, items, new Date(now).toISOString(), counts);
          this.db.prepare('UPDATE sources SET last_synced_at=?, last_error=NULL WHERE id=?').run(new Date(now).toISOString(),source.id);
        }
        accounted += counts.found;
        total.inserted += counts.inserted;
        total.existing += counts.existing;
        total.passed += counts.passed;
        total.removed += counts.removed;
        total.excluded += counts.excluded;
        total.outsideRetention += counts.outsideRetention;
        this.collection.finish(log.run.id, source.id, !enabled ? 'paused' : counts.found ? 'checked' : 'shared_empty', now, counts);
      }
      for (const source of log.people) {
        if (!current.has(source.id)) this.collection.finish(log.run.id, source.id, 'outside_shared_feed', now);
      }
      total.excluded += returned - accounted;
      this.collection.finish(log.run.id, '', returned ? 'checked' : 'empty', now, total);
      // More pictures than four a post would be past the reservation. They're charged anyway, so they're counted anyway.
      const charged = returned * POST_COST_MICROS + pictures * MEDIA_COST_MICROS;
      for(const day of days)this.db.prepare('UPDATE x_post_budget SET used_micros=MAX(0,used_micros-?) WHERE account_id=? AND day=?').run(reserved*X_POST_MOST_MICROS-charged,accountId,day);
      this.db.prepare('UPDATE x_feed_state SET cursor=?,last_checked_at=?,last_error=NULL,lease_token=NULL,lease_until=NULL WHERE account_id=?').run(cursor,new Date(now).toISOString(),accountId);
      return total.inserted;
    });
  }

  xFeedError(accountId: string, token: string, error: string) {
    this.db.prepare('UPDATE x_feed_state SET last_error=?,lease_token=NULL,lease_until=NULL WHERE account_id=? AND lease_token=?').run(error,accountId,token);
  }

  /** Restores `last_attempt_at` and releases the lease when a scheduled shared X fetch could not connect because the computer was offline. */
  xFeedPutBack(accountId: string, token: string, previousAttemptAt: string | null) {
    this.db.prepare('UPDATE x_feed_state SET last_attempt_at=?,lease_token=NULL,lease_until=NULL WHERE account_id=? AND lease_token=?').run(previousAttemptAt, accountId, token);
  }

  /**
   * A new sign-in makes what failed under the old one history, so its errors go. When things last ran and what the allowance
   * holds stay as they are, because a sign-in changes neither.
   */
  accountErrorsClear(provider: AccountSourceProvider, accountId: string): void {
    this.db.prepare('UPDATE account_reconciliation SET last_error = NULL WHERE provider = ? AND account_id = ?').run(provider, accountId);
    if (provider === 'x') this.db.prepare('UPDATE x_feed_state SET last_error = NULL WHERE account_id = ?').run(accountId);
  }

  /**
   * X posts in the library that quote a post nobody has read yet, newest first, with the quoted post's ID. Posts whose
   * quote X said it can't give are left out, so they're never asked for again.
   */
  xQuotesWanted(accountId: string, limit: number): { itemId: string; externalId: string; post: PostDetails; quotedId: string }[] {
    const rows = this.db.prepare(`SELECT i.id, i.external_id, i.post FROM items i JOIN sources s ON s.id = i.source_id
      WHERE s.connector_id = 'x' AND s.removed_at IS NULL AND s.id IN (SELECT source_id FROM account_sources WHERE provider = 'x' AND account_id = ?)
        AND i.post IS NOT NULL AND json_valid(i.post) AND json_extract(i.post, '$.quotesUrl') IS NOT NULL
        AND json_extract(i.post, '$.quote') IS NULL AND json_extract(i.post, '$.quoteUnavailable') IS NULL
      ORDER BY COALESCE(i.published_at, i.fetched_at) DESC, i.id LIMIT ?`).all(accountId, Math.max(0, Math.min(limit, 1000)));
    return rows.flatMap(row => {
      const post = storedPost(row.post);
      const quotedId = post?.quotesUrl ? /\/status(?:es)?\/([0-9]{1,19})(?:[/?#]|$)/.exec(post.quotesUrl)?.[1] : undefined;
      return post && quotedId ? [{ itemId: String(row.id), externalId: String(row.external_id), post, quotedId }] : [];
    });
  }

  /** Who the account follows on X, by X's ID, as People shows them, followed now or not. */
  xPeopleByRemoteId(accountId: string): Map<string, { name: string; handle: string; avatar?: string }> {
    const rows = this.db.prepare(`SELECT a.remote_id, s.* FROM account_sources a JOIN sources s ON s.id = a.source_id
      WHERE a.provider = 'x' AND a.account_id = ? AND s.connector_id = 'x' AND s.removed_at IS NULL`).all(accountId);
    const people = new Map<string, { name: string; handle: string; avatar?: string }>();
    for (const row of rows) {
      const source = sourceFromRow(row);
      const handle = source.config.username;
      if (typeof handle !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(handle)) continue;
      people.set(String(row.remote_id), { name: source.name.slice(0, 200) || handle, handle, ...(source.avatarUrl ? { avatar: source.avatarUrl } : {}) });
    }
    return people;
  }

  /**
   * Puts what was read about posts' quotes into those posts, for every client, through the same check as anything a
   * connector stores. A post that has its quote by now, or was removed, is left as it is.
   */
  postQuotesFill(updates: { itemId: string; post: PostDetails }[]): number {
    return this.atomically(() => {
      const current = this.db.prepare('SELECT url, comments_url, post FROM items WHERE id = ?');
      const write = this.db.prepare('UPDATE items SET post = ?, post_words = ? WHERE id = ?');
      const clearLinks = this.db.prepare('DELETE FROM item_links WHERE item_id = ?');
      const addLink = this.db.prepare('INSERT OR IGNORE INTO item_links(item_id, canonical_url, host) VALUES (?, ?, ?)');
      let written = 0;
      for (const update of updates) {
        const row = current.get(update.itemId);
        const before = row ? storedPost(row.post) : undefined;
        if (!row || !before || before.quote || before.quoteUnavailable) continue;
        const parsed = postDetails.safeParse(update.post);
        if (!parsed.success) continue;
        write.run(JSON.stringify(parsed.data), postWords(parsed.data), update.itemId);
        clearLinks.run(update.itemId);
        for (const link of extractItemLinks({ url: String(row.url), commentsUrl: typeof row.comments_url === 'string' ? row.comments_url : null, post: parsed.data })) addLink.run(update.itemId, link.canonical, link.host);
        written++;
      }
      return written;
    });
  }

  xSources(accountId: string) { return this.db.prepare("SELECT * FROM sources WHERE connector_id='x' AND removed_at IS NULL AND id IN (SELECT source_id FROM account_sources WHERE provider='x' AND account_id=? AND present=1) ORDER BY name COLLATE NOCASE,id").all(accountId).map(sourceFromRow); }

  xCandidates(accountId: string) {
    return this.db.prepare(`SELECT ${ITEM_COLUMNS}, s.weight FROM items i JOIN sources s ON s.id=i.source_id WHERE s.connector_id='x' AND s.enabled=1 AND s.id IN (SELECT source_id FROM account_sources WHERE provider='x' AND account_id=? AND present=1) ORDER BY COALESCE(i.published_at,i.fetched_at) DESC LIMIT 5000`).all(accountId).map(row=>({item:itemFromRow(row),weight:Number(row.weight)}));
  }

  xSavedSources() { return new Set(this.db.prepare("SELECT DISTINCT i.source_id FROM items i JOIN sources s ON s.id=i.source_id WHERE s.connector_id='x' AND i.is_saved=1").all().map(row=>String(row.source_id))); }

  *subscriptionOutlines(kind: SubscriptionKind): Generator<{ name: string; url: string; folder: string | null }> {
    const rows = this.db.prepare(`SELECT name, json_extract(config, '$.url') AS url, folder FROM sources
      WHERE connector_id = ? AND removed_at IS NULL ORDER BY name COLLATE NOCASE, id`).iterate(kind);
    for (const row of rows) {
      if (typeof row.url === 'string') {
        const folder = typeof row.folder === 'string' && row.folder.trim() ? row.folder : null;
        yield { name: String(row.name), url: row.url, folder };
      }
    }
  }

  knownSubscription(address: string): FeedImportResult | undefined {
    const row = this.db.prepare(`SELECT name, connector_id, removed_at FROM sources WHERE connector_id IN ('rss', 'podcast')
      AND config = ? ORDER BY removed_at IS NULL DESC, id LIMIT 1`).get(JSON.stringify({ url: address }));
    if (!row) return undefined;
    if (row.removed_at !== null) return { status: 'skipped', message: 'Previously removed. Add this feed individually to restore it.' };
    return { status: 'existing', name: String(row.name), connectorId: row.connector_id as SubscriptionKind };
  }

  /** Recheck both addresses under the write lock. A repeated import never revives a removal or changes a paused source. */
  importSubscription(original: string, resolved: string, connectorId: SubscriptionKind, name: string, folder?: string | null): FeedImportResult {
    return this.atomically(() => {
      const known = this.knownSubscription(original) ?? this.knownSubscription(resolved);
      if (known) return known;
      const created = this.sourceAdd({ name, connectorId, config: { url: resolved }, weight: 1, folder });
      return { status: 'added', name, connectorId, sourceId: created.id };
    });
  }

  sourceAddTracked(input: { connectorId: string; name: string; config: Record<string, unknown>; weight: number; folder?: string | null }): { source: Source; created: boolean } {
    return this.atomically(() => {
      const id = randomUUID();
      // JSON fields come from a connector schema, whose parsed property order is stable.
      const config = JSON.stringify(input.config);
      const folder = input.folder ?? null;
      const inserted = this.db.prepare(`INSERT INTO sources(id, connector_id, name, config, weight, created_at, folder)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(connector_id, config) DO NOTHING`)
        .run(id, input.connectorId, input.name, config, input.weight, new Date().toISOString(), folder);
      const existing = sourceFromRow(this.db.prepare('SELECT * FROM sources WHERE connector_id = ? AND config = ?')
        .get(input.connectorId, config)!);
      if (Number(inserted.changes) === 1) return { source: existing, created: true };
      if (!this.sourceRemoved(existing.id)) return { source: existing, created: false };
      // Adding a previously removed source again is a person changing their mind, so it starts fresh under the name they gave
      // with a strictly newer created_at timestamp so stale undo handles from an earlier creation event cannot remove it.
      const prevCreatedMs = Date.parse(existing.createdAt);
      const restoredAt = new Date(Number.isFinite(prevCreatedMs) ? Math.max(Date.now(), prevCreatedMs + 1) : Date.now()).toISOString();
      this.db.prepare('UPDATE sources SET removed_at = NULL, enabled = 1, name = ?, weight = ?, folder = ?, created_at = ?, last_error = NULL, last_synced_at = NULL WHERE id = ?').run(input.name, input.weight, folder, restoredAt, existing.id);
      this.db.prepare('DELETE FROM removed_items WHERE source_id = ?').run(existing.id);
      this.db.prepare('DELETE FROM passed_items WHERE source_id = ?').run(existing.id);
      // Adding it by hand is the latest word, so an old follow can't pause it again later.
      this.db.prepare('UPDATE account_sources SET restore_enabled = NULL WHERE source_id = ?').run(existing.id);
      return { source: this.sourceGet(existing.id), created: true };
    });
  }

  sourceAdd(input: { connectorId: string; name: string; config: Record<string, unknown>; weight: number; folder?: string | null }): Source {
    return this.sourceAddTracked(input).source;
  }

  sourceRemoved(id: string): boolean {
    return typeof this.db.prepare('SELECT removed_at FROM sources WHERE id = ?').get(id)?.removed_at === 'string';
  }

  /** Who's keeping this source in the library, if an account's follows or subscriptions are. */
  sourceManagedBy(id: string): string | null {
    const row = this.db.prepare('SELECT provider FROM account_sources WHERE source_id = ? AND present = 1').get(id);
    return row ? String(row.provider) : null;
  }

  /** Takes it out of the library, with everything it collected except what was saved. Adding it again starts fresh. */
  sourceRemove(id: string, now: string): number {
    return this.atomically(() => {
      const removed = Number(this.db.prepare('DELETE FROM items WHERE source_id = ? AND is_saved = 0').run(id).changes);
      this.db.prepare('DELETE FROM removed_items WHERE source_id = ?').run(id);
      this.db.prepare('DELETE FROM passed_items WHERE source_id = ?').run(id);
      this.db.prepare('DELETE FROM library_settings WHERE key = ?').run(`rss.fullText.${id}`);
      this.db.prepare('UPDATE sources SET removed_at = ?, enabled = 0, podcast_discovery = NULL, podcast_notify = 0, cursor = NULL, last_error = NULL, sync_token = NULL, sync_lease_until = NULL, schedule = NULL, retention = NULL, folder = NULL WHERE id = ?').run(now, id);
      return removed;
    });
  }

  /** Remembers it, so a refresh can't bring it back as new and unread. */
  itemRemove(item: { id: string; sourceId: string; externalId: string }, now: string): void {
    this.atomically(() => {
      this.db.prepare('INSERT OR IGNORE INTO removed_items(source_id, external_id, removed_at) VALUES (?, ?, ?)').run(item.sourceId, item.externalId, now);
      this.db.prepare('DELETE FROM items WHERE id = ?').run(item.id);
    });
  }

  sourceGet(id: string): Source {
    const row = this.db.prepare('SELECT * FROM sources WHERE id = ? AND removed_at IS NULL').get(id);
    if (!row) throw new Error('Source not found. List sources to find an existing ID.');
    return sourceFromRow(row);
  }

  reconciliationStatus(provider: AccountSourceProvider, accountId: string | undefined, intervalHours: number): AccountReconciliationStatus {
    const row = accountId ? this.db.prepare('SELECT * FROM account_reconciliation WHERE provider = ? AND account_id = ?').get(provider, accountId) : undefined;
    const nullable = (key: string) => row?.[key] == null ? null : String(row[key]);
    const managed = accountId ? this.db.prepare('SELECT COUNT(*) AS count FROM account_sources WHERE provider = ? AND account_id = ?').get(provider, accountId) : undefined;
    return { intervalHours, lastCheckedAt: nullable('last_checked_at'), lastAttemptAt: nullable('last_attempt_at'), nextCheckAt: nullable('next_check_at'), lastError: nullable('last_error'), managedSources: Number(managed?.count ?? 0) };
  }

  /** A database lease serializes web, CLI and scheduled reconciliation before any paid reads. */
  acquireReconciliation(provider: AccountSourceProvider, accountId: string, token: string, now: Date, force: boolean): 'acquired' | 'not_due' | 'in_progress' {
    return this.atomically(() => {
      const lock = this.db.prepare('SELECT * FROM account_reconcile_leases WHERE provider = ?').get(provider);
      let result: 'acquired' | 'not_due' | 'in_progress' = 'acquired';
      if (lock && String(lock.lease_until) > now.toISOString()) result = 'in_progress';
      const state = this.db.prepare('SELECT * FROM account_reconciliation WHERE provider = ? AND account_id = ?').get(provider, accountId);
      if (result === 'acquired' && !force && state?.next_check_at && String(state.next_check_at) > now.toISOString()) result = 'not_due';
      if (result === 'acquired') {
        this.db.prepare(`INSERT INTO account_reconcile_leases(provider, account_id, token, lease_until) VALUES (?, ?, ?, ?)
          ON CONFLICT(provider) DO UPDATE SET account_id = excluded.account_id, token = excluded.token, lease_until = excluded.lease_until`)
          .run(provider, accountId, token, new Date(now.getTime() + 180_000).toISOString());
        // A crash still backs off for an hour, instead of immediately repeating paid requests.
        this.db.prepare(`INSERT INTO account_reconciliation(provider, account_id, last_attempt_at, next_check_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(provider, account_id) DO UPDATE SET last_attempt_at = excluded.last_attempt_at, next_check_at = excluded.next_check_at`)
          .run(provider, accountId, now.toISOString(), new Date(now.getTime() + 3_600_000).toISOString());
      }
      return result;
    });
  }

  reconciliationError(provider: AccountSourceProvider, accountId: string, token: string, now: Date, error: string): void {
    this.atomically(() => {
      if (this.db.prepare('SELECT token FROM account_reconcile_leases WHERE provider = ?').get(provider)?.token === token) {
        this.db.prepare(`UPDATE account_reconciliation SET last_error = ?, next_check_at = ? WHERE provider = ? AND account_id = ?`)
          .run(error, new Date(now.getTime() + 3_600_000).toISOString(), provider, accountId);
        this.db.prepare('DELETE FROM account_reconcile_leases WHERE provider = ? AND token = ?').run(provider, token);
      }
    });
  }

  /** Releases a reconciliation lease without recording an error or backing off when the host was offline before any page succeeded. */
  reconciliationPutBack(provider: AccountSourceProvider, accountId: string, token: string, previousAttemptAt: string | null, previousNextCheckAt: string | null): void {
    this.atomically(() => {
      if (this.db.prepare('SELECT token FROM account_reconcile_leases WHERE provider = ?').get(provider)?.token === token) {
        this.db.prepare('UPDATE account_reconciliation SET last_attempt_at = ?, next_check_at = ? WHERE provider = ? AND account_id = ?')
          .run(previousAttemptAt, previousNextCheckAt, provider, accountId);
        this.db.prepare('DELETE FROM account_reconcile_leases WHERE provider = ? AND token = ?').run(provider, token);
      }
    });
  }

  /** A page import registers only newly created sources; it never removes follows. */
  sourceImport(inputs: AccountSourceProposal[], provider: AccountSourceProvider, accountId: string): { added: number; existing: number } {
    return this.atomically(() => {
      const result = this.applyAccountSources(inputs, provider, accountId, false, false);
      return { added: result.added, existing: result.existing };
    });
  }

  commitReconciliation(inputs: AccountSourceProposal[], provider: AccountSourceProvider, accountId: string, token: string, now: Date, intervalHours: number, adoptExisting: boolean): { added: number; existing: number; removed: number; restored: number; addedSourceIds: string[] } {
    return this.atomically(() => {
      const lease = this.db.prepare('SELECT * FROM account_reconcile_leases WHERE provider = ?').get(provider);
      if (lease?.token !== token || lease.account_id !== accountId || String(lease.lease_until) <= now.toISOString()) throw new Error('Reconciliation lease expired.');
      const result = this.applyAccountSources(inputs, provider, accountId, true, adoptExisting);
      this.db.prepare(`UPDATE account_reconciliation SET last_checked_at = ?, next_check_at = ?, last_error = NULL
        WHERE provider = ? AND account_id = ?`).run(now.toISOString(), new Date(now.getTime() + intervalHours * 3_600_000).toISOString(), provider, accountId);
      this.db.prepare('DELETE FROM account_reconcile_leases WHERE provider = ? AND token = ?').run(provider, token);
      return result;
    });
  }

  private applyAccountSources(inputs: AccountSourceProposal[], provider: AccountSourceProvider, accountId: string, fullList: boolean, adoptExisting: boolean) {
    const sources = this.db.prepare('SELECT * FROM sources WHERE connector_id = ?').all(provider).map(sourceFromRow);
    const key = (config: Record<string, unknown>) => provider === 'x' ? String(config.username).toLowerCase() : provider === 'bluesky' ? String(config.actor) : provider === 'mastodon' ? `${String(config.accountId)}@${String(config.instance)}` : typeof config.channelId === 'string' ? config.channelId : undefined;
    const byKey = new Map(sources.map(source => [key(source.config), source]));
    const managed = this.db.prepare('SELECT * FROM account_sources WHERE provider = ? AND account_id = ?').all(provider, accountId);
    const byRemote = new Map(managed.map(row => [String(row.remote_id), row]));
    const bySource = new Map(this.db.prepare('SELECT * FROM account_sources').all().map(row => [String(row.source_id), row]));
    const inputByKey = new Map(inputs.map(input => [key(input.config), input]));
    const attach = (source: Source, remoteId: string) => {
      this.db.prepare('INSERT INTO account_sources(source_id, provider, account_id, remote_id) VALUES (?, ?, ?, ?)').run(source.id, provider, accountId, remoteId);
      const row = { source_id: source.id, provider, account_id: accountId, remote_id: remoteId, present: 1, restore_enabled: null };
      byRemote.set(remoteId, row); bySource.set(source.id, row);
    };
    if (adoptExisting) {
      for (const source of sources) {
        if (bySource.has(source.id)) continue;
        const cachedXId = provider === 'x' && typeof source.cursor?.userId === 'string' && /^[0-9]{1,19}$/.test(source.cursor.userId) && source.cursor.username === source.config.username ? source.cursor.userId : undefined;
        const remoteId = cachedXId ?? inputByKey.get(key(source.config))?.remoteId ?? (provider === 'youtube' && typeof source.config.channelId === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(source.config.channelId) ? source.config.channelId : undefined);
        // A missing legacy X username alone cannot establish its stable remote identity.
        if (remoteId && !byRemote.has(remoteId)) attach(source, remoteId);
      }
    }
    let added = 0, existing = 0, removed = 0, restored = 0;
    const addedSourceIds: string[] = [];
    const seen = new Set<string>();
    for (const input of inputs) {
      if (input.connectorId !== provider || seen.has(input.remoteId)) throw new Error('Invalid account source identities.');
      seen.add(input.remoteId);
      let ownership = byRemote.get(input.remoteId);
      // A source someone removed keeps its identity here, so it counts as existing, and doesn't come back.
      const owned = ownership ? this.db.prepare('SELECT * FROM sources WHERE id = ?').get(String(ownership.source_id)) : undefined;
      let source = owned ? sourceFromRow(owned) : byKey.get(key(input.config));
      if (!source) {
        source = this.sourceAdd(input);
        const xEnabled = provider === 'x' ? this.xCollecting(accountId) : true;
        if (provider === 'x') {
          // While the shared timeline is being collected, someone new is already in it and already paid for, so they're
          // included. Otherwise they wait, paused, because turning one person on could start paid collection by itself.
          this.db.prepare('UPDATE sources SET enabled = ?, cursor = ? WHERE id = ?')
            .run(Number(xEnabled), JSON.stringify({ username: input.config.username, userId: input.remoteId }), source.id);
        }
        attach(source, input.remoteId); ownership = byRemote.get(input.remoteId);
        byKey.set(key(input.config), source); added++;
        addedSourceIds.push(source.id);
        if (input.avatarUrl) this.db.prepare('UPDATE sources SET avatar_url = ? WHERE id = ?').run(input.avatarUrl, source.id);
      } else {
        if (input.avatarUrl) this.db.prepare('UPDATE sources SET avatar_url = ? WHERE id = ?').run(input.avatarUrl, source.id);
        existing++;
        if (!ownership) {
          const other = bySource.get(source.id);
          // Never transfer an old account's ownership or confuse a recycled username with its former user.
          if (other && String(other.remote_id) !== input.remoteId) throw new Error('A remote identity conflicts with an existing source.');
          // Another account on this server followed this same person. A Mastodon number is stable on its server, which the key includes, so it can't be someone else.
          if (provider === 'mastodon' && other && !other.present && fullList) {
            if (other.restore_enabled !== null) this.db.prepare('UPDATE sources SET enabled = ? WHERE id = ? AND removed_at IS NULL').run(Number(other.restore_enabled), source.id);
            this.db.prepare('UPDATE account_sources SET account_id = ?, present = 1, restore_enabled = NULL WHERE source_id = ?').run(accountId, source.id);
            restored++;
            continue;
          }
        }
      }
      if (!ownership) continue; // A manually added matching source stays manually managed.
      if (provider === 'x' && source.config.username !== input.config.username) {
        const conflict = byKey.get(key(input.config));
        if (conflict && conflict.id !== source.id) throw new Error('An account rename conflicts with an existing source.');
        const config = { ...source.config, username: input.config.username };
        const cursor = source.cursor?.userId === input.remoteId ? { ...source.cursor, username: input.config.username } : { username: input.config.username, userId: input.remoteId };
        this.db.prepare('UPDATE sources SET config = ?, cursor = ? WHERE id = ?').run(JSON.stringify(config), JSON.stringify(cursor), source.id);
        byKey.delete(key(source.config)); byKey.set(key(config), { ...source, config, cursor });
      }
      if (fullList && !ownership.present) {
        if (ownership.restore_enabled !== null) this.db.prepare('UPDATE sources SET enabled = ? WHERE id = ? AND removed_at IS NULL').run(Number(ownership.restore_enabled), source.id);
        this.db.prepare('UPDATE account_sources SET present = 1, restore_enabled = NULL WHERE source_id = ?').run(source.id);
        restored++;
      }
    }
    if (fullList) {
      for (const ownership of byRemote.values()) {
        if (seen.has(String(ownership.remote_id)) || !ownership.present) continue;
        this.db.prepare(`UPDATE account_sources SET present = 0, restore_enabled = (SELECT enabled FROM sources WHERE id = ?) WHERE source_id = ?`).run(String(ownership.source_id), String(ownership.source_id));
        this.db.prepare('UPDATE sources SET enabled = 0 WHERE id = ?').run(String(ownership.source_id));
        removed++;
      }
    }
    return { added, existing, removed, restored, addedSourceIds };
  }

  sourceList(limit: number, offset: number, connectorIds?: readonly string[], nameWords: readonly string[] = [], folder?: string): Page<Source> {
    // Each word is matched as written, so % and _ in it are only themselves.
    const like = (word: string) => `%${word.replace(/[\\%_]/g, character => `\\${character}`)}%`;
    const clauses = ['removed_at IS NULL'];
    const params: string[] = [];
    if (connectorIds) {
      clauses.push(connectorIds.length ? `connector_id IN (${connectorIds.map(() => '?').join(', ')})` : '0');
      params.push(...connectorIds);
    }
    if (folder !== undefined) {
      clauses.push('lower_u(folder) = lower_u(?)');
      params.push(folder);
    }
    for (const word of nameWords) {
      clauses.push("lower(name) LIKE ? ESCAPE '\\'");
      params.push(like(word));
    }
    const where = `WHERE ${clauses.join(' AND ')}`;
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS count FROM sources ${where}`).get(...params)!.count);
    const rows = this.db.prepare(`SELECT * FROM sources ${where} ORDER BY created_at, id LIMIT ? OFFSET ?`).all(...params, limit, offset);
    return page(rows.map(sourceFromRow), total, limit, offset);
  }

  /** How many sources of each kind have hours, or a keep rule, of their own. */
  ownRules(): Map<string, { hours: number; keep: number }> {
    const rows = this.db.prepare('SELECT connector_id, COUNT(schedule) AS hours, COUNT(retention) AS keep FROM sources WHERE removed_at IS NULL GROUP BY connector_id').all();
    return new Map(rows.map(row => [String(row.connector_id), { hours: Number(row.hours), keep: Number(row.keep) }]));
  }

  allSources(): Source[] {
    return this.db.prepare('SELECT * FROM sources WHERE removed_at IS NULL ORDER BY created_at, id').all().map(sourceFromRow);
  }

  enabledSources(): Source[] {
    return this.db.prepare('SELECT * FROM sources WHERE enabled = 1 AND removed_at IS NULL ORDER BY created_at, id').all().map(sourceFromRow);
  }

  inboxState(account: string) {
    const row = this.db.prepare('SELECT * FROM inbox_state WHERE account = ?').get(account);
    return { newestId: typeof row?.newest_id === 'string' ? row.newest_id : null, lastCheckedAt: typeof row?.last_checked_at === 'string' ? row.last_checked_at : null,
      lastAttemptAt: typeof row?.last_attempt_at === 'string' ? row.last_attempt_at : null, lastError: typeof row?.last_error === 'string' ? row.last_error : null, moreWaiting: Boolean(row?.more_waiting) };
  }

  inboxAttempt(account: string, at: string, error: string | null): void {
    this.db.prepare(`INSERT INTO inbox_state(account, last_attempt_at, last_error) VALUES (?, ?, ?) ON CONFLICT(account) DO UPDATE SET last_attempt_at = excluded.last_attempt_at, last_error = excluded.last_error`).run(account, at, error);
  }

  /**
   * Keeps one page of mentions and where the next starts, together, so a failure partway can't move past what wasn't kept.
   * An event already here keeps its read and done state, and the position only moves forward.
   */
  inboxAdd(account: string, events: { id: string; kind: string; actor: unknown; externalId: string; ref: string; url: string; post: unknown; at: string }[], newestId: string | null, moreWaiting: boolean, at: string): number {
    return this.atomically(() => {
      let added = 0;
      const insert = this.db.prepare(`INSERT OR IGNORE INTO inbox_events(account, id, kind, actor, external_id, ref, url, post, event_at, collected_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const event of events) added += Number(insert.run(account, event.id, event.kind, JSON.stringify(event.actor), event.externalId, event.ref, event.url, JSON.stringify(event.post), event.at, at).changes);
      const stored = this.inboxState(account).newestId;
      const newest = newestId && (!stored || BigInt(newestId) > BigInt(stored)) ? newestId : stored;
      this.db.prepare(`INSERT INTO inbox_state(account, newest_id, last_checked_at, last_attempt_at, last_error, more_waiting) VALUES (?, ?, ?, ?, NULL, ?)
        ON CONFLICT(account) DO UPDATE SET newest_id = excluded.newest_id, last_checked_at = excluded.last_checked_at, last_attempt_at = excluded.last_attempt_at, last_error = NULL, more_waiting = excluded.more_waiting`)
        .run(account, newest, at, at, Number(moreWaiting));
      return added;
    });
  }

  /** One account's mentions, newest first, continuing after a position so that marking one read while paging skips nothing. */
  inboxList(account: string, show: 'open' | 'unread' | 'done', after: { at: string; id: string } | undefined, limit: number) {
    const where = ['account = ?', show === 'done' ? 'is_done = 1' : 'is_done = 0', ...(show === 'unread' ? ['is_read = 0'] : [])];
    const total = Number(this.db.prepare(`SELECT count(*) AS n FROM inbox_events WHERE ${where.join(' AND ')}`).get(account)?.n ?? 0);
    const unread = Number(this.db.prepare('SELECT count(*) AS n FROM inbox_events WHERE account = ? AND is_done = 0 AND is_read = 0').get(account)?.n ?? 0);
    const rows = this.db.prepare(`SELECT * FROM inbox_events WHERE ${where.join(' AND ')}${after ? ' AND (event_at < ? OR (event_at = ? AND id < ?))' : ''} ORDER BY event_at DESC, id DESC LIMIT ?`)
      .all(account, ...(after ? [after.at, after.at, after.id] : []), limit);
    return { total, unread, rows: rows.map(inboxFromRow) };
  }

  inboxGet(account: string, id: string) {
    const row = this.db.prepare('SELECT * FROM inbox_events WHERE account = ? AND id = ?').get(account, id);
    return row ? inboxFromRow(row) : null;
  }

  /** Sets read and done. A stale revision changes nothing, so two windows can't undo each other's choice by accident. */
  inboxUpdate(account: string, id: string, change: { read?: boolean | undefined; done?: boolean | undefined }, revision: number | undefined): 'changed' | 'stale' | 'missing' {
    const current = this.inboxGet(account, id);
    if (!current) return 'missing';
    if (revision !== undefined && revision !== current.revision) return 'stale';
    const read = change.read ?? current.read, done = change.done ?? current.done;
    if (read === current.read && done === current.done) return 'changed';
    this.db.prepare('UPDATE inbox_events SET is_read = ?, is_done = ?, revision = revision + 1 WHERE account = ? AND id = ?').run(Number(read), Number(done), account, id);
    return 'changed';
  }

  /** The people someone made a favorite on one network, from live sources only. */
  favoriteIds(connectorId: string): string[] {
    return this.db.prepare('SELECT id FROM sources WHERE connector_id = ? AND favorite = 1 AND removed_at IS NULL ORDER BY id').all(connectorId).map(row => String(row.id));
  }

  sourceFavorite(id: string, favorite: boolean): void {
    if (!this.db.prepare('UPDATE sources SET favorite = ? WHERE id = ? AND removed_at IS NULL').run(Number(favorite), id).changes) throw new Error('Source not found.');
  }

  /**
   * Everyone followed or added on the social networks, continuing after a position so that changing a favorite or a pause
   * while paging can't skip anyone. By name, or with whoever posted most recently first. A handle comes from their newest
   * post of their own, so a rename follows. Each comes with their newest post here and how many of theirs are unread.
   */
  people(query: { connectorIds: readonly string[]; id?: string | undefined; collecting?: boolean | undefined; favorite?: boolean | undefined; words?: string | undefined; after?: { name: string; id: string } | undefined; recentAfter?: { at: string | null; id: string } | undefined; sort?: 'name' | 'recent' | undefined; limit: number }) {
    const handle = `(SELECT substr(i.author, 2) FROM items i WHERE i.source_id = s.id AND i.author LIKE '@%' AND (i.post IS NULL OR json_extract(i.post, '$.repostedBy') IS NULL) ORDER BY i.published_at DESC, i.id DESC LIMIT 1)`;
    const where = [`s.removed_at IS NULL`, `s.connector_id IN (${query.connectorIds.map(() => '?').join(', ')})`];
    const values: (string | number)[] = [...query.connectorIds];
    if (query.id !== undefined) { where.push('s.id = ?'); values.push(query.id); }
    if (query.collecting !== undefined) { where.push('s.enabled = ?'); values.push(Number(query.collecting)); }
    if (query.favorite !== undefined) { where.push('s.favorite = ?'); values.push(Number(query.favorite)); }
    if (query.words) {
      const like = `%${query.words.toLowerCase().replace(/[\\%_]/g, character => `\\${character}`)}%`;
      where.push(`(lower(s.name) LIKE ? ESCAPE '\\' OR lower(COALESCE(json_extract(s.config, '$.username'), ${handle}, '')) LIKE ? ESCAPE '\\')`);
      values.push(like, like);
    }
    const total = Number(this.db.prepare(`SELECT count(*) AS n FROM sources s WHERE ${where.join(' AND ')}`).get(...values)?.n ?? 0);
    const recent = query.sort === 'recent';
    // By name, the page is cut before anyone's posts are looked at. Newest first has to look at everyone's to put them in order.
    const byName = recent ? '' : `${query.after ? ' AND (lower(s.name) > ? OR (lower(s.name) = ? AND s.id > ?))' : ''} ORDER BY lower(s.name), s.id LIMIT ?`;
    const latestAt = 'COALESCE(l.published_at, l.fetched_at)';
    const position = !recent || !query.recentAfter ? '' : query.recentAfter.at === null
      ? ` WHERE ${latestAt} IS NULL AND p.id > ?`
      : ` WHERE (${latestAt} IS NULL OR ${latestAt} < ? OR (${latestAt} = ? AND p.id > ?))`;
    const rows = this.db.prepare(`SELECT p.*, ${latestAt} AS latest_at,
      substr(COALESCE(NULLIF(json_extract(l.post, '$.text'), ''), NULLIF(l.summary, ''), l.title), 1, 280) AS latest_text
      FROM (SELECT s.id, s.connector_id, s.name, s.config, s.enabled, s.favorite, s.avatar_url, s.last_synced_at, s.last_error,
        COALESCE(json_extract(s.config, '$.username'), ${handle}) AS handle, (SELECT a.present FROM account_sources a WHERE a.source_id = s.id) AS present,
        (SELECT i.id FROM items i WHERE i.source_id = s.id ORDER BY COALESCE(i.published_at, i.fetched_at) DESC, i.id LIMIT 1) AS latest_id,
        (SELECT count(*) FROM items i WHERE i.source_id = s.id AND i.is_read = 0) AS unread
        FROM sources s WHERE ${where.join(' AND ')}${byName}) p
      LEFT JOIN items l ON l.id = p.latest_id${position}
      ORDER BY ${recent ? `${latestAt} IS NULL, ${latestAt} DESC, p.id LIMIT ?` : 'lower(p.name), p.id'}`)
      .all(...values,
        ...(!recent && query.after ? [query.after.name.toLowerCase(), query.after.name.toLowerCase(), query.after.id] : []),
        ...(!recent ? [query.limit] : []),
        ...(recent && query.recentAfter ? (query.recentAfter.at === null ? [query.recentAfter.id] : [query.recentAfter.at, query.recentAfter.at, query.recentAfter.id]) : []),
        ...(recent ? [query.limit] : []));
    return { total, rows: rows.map(row => {
      const handle = typeof row.handle === 'string' && row.handle ? row.handle : null;
      const words = typeof row.latest_text === 'string' ? row.latest_text.replace(/\s+/g, ' ').trim() : '';
      return {
      id: String(row.id), network: String(row.connector_id), name: String(row.name), handle,
      avatar: typeof row.avatar_url === 'string', profileUrl: profileUrl(String(row.connector_id), parseConfig(row.config), handle),
      favorite: Boolean(row.favorite), collecting: Boolean(row.enabled),
      following: row.present === null || row.present === undefined ? null : Boolean(row.present),
      lastCollectedAt: typeof row.last_synced_at === 'string' ? row.last_synced_at : null, lastError: typeof row.last_error === 'string' ? row.last_error : null,
      latest: typeof row.latest_at === 'string' ? { at: row.latest_at, text: words } : null, unread: Number(row.unread),
      };
    }) };
  }

  sourceUpdate(id: string, change: { enabled?: boolean; weight?: number; name?: string; folder?: string | null }): Source {
    return this.atomically(() => {
      this.sourceGet(id);
      const hasFolder = change.folder !== undefined;
      this.db.prepare(`UPDATE sources SET enabled = COALESCE(?, enabled), weight = COALESCE(?, weight),
        name = COALESCE(?, name), folder = CASE WHEN ? THEN ? ELSE folder END WHERE id = ?`)
        .run(
          change.enabled === undefined ? null : Number(change.enabled),
          change.weight ?? null,
          change.name ?? null,
          Number(hasFolder),
          change.folder ?? null,
          id,
        );
      if (change.enabled !== undefined) this.db.prepare('UPDATE account_sources SET restore_enabled = NULL WHERE source_id = ?').run(id);
      return this.sourceGet(id);
    });
  }

  /** `leaseMs` is for a source whose refresh can legitimately run longer than the usual two minutes. */
  acquireSync(id: string, token: string, now: Date, leaseMs = 120_000): boolean {
    return Number(this.db.prepare(`UPDATE sources SET sync_token = ?, sync_lease_until = ?, last_attempt_at = ?
      WHERE id = ? AND enabled = 1 AND (sync_token IS NULL OR sync_lease_until < ?)`)
      .run(token, new Date(now.getTime() + Math.max(leaseMs, 120_000)).toISOString(), now.toISOString(), id, now.toISOString()).changes) === 1;
  }

  /**
   * What a source says went wrong, for one whose refresh kept what it had read and then had to stop, so its lease is
   * already gone. Only the app's own fixed words go here.
   */
  sourceStopped(id: string, message: string): void {
    this.db.prepare('UPDATE sources SET last_error = ? WHERE id = ?').run(message, id);
  }

  sourceScheduleSet(id: string, hours: number[] | null): Source {
    this.sourceGet(id);
    this.db.prepare('UPDATE sources SET schedule = ? WHERE id = ?').run(hours === null ? null : JSON.stringify(hours), id);
    return this.sourceGet(id);
  }

  sourceRetentionSet(id: string, keep: Keep | null): Source {
    this.sourceGet(id);
    this.db.prepare('UPDATE sources SET retention = ? WHERE id = ?').run(keep === null ? null : JSON.stringify(keep), id);
    return this.sourceGet(id);
  }

  syncError(id: string, token: string, error: string): void {
    this.db.prepare(`UPDATE sources SET last_error = ?, sync_token = NULL, sync_lease_until = NULL
      WHERE id = ? AND sync_token = ?`).run(error, id, token);
  }

  /** Ends a sync that never reached its source, leaving it as due as it was and what it last said as it was. */
  syncPutBack(id: string, token: string, lastAttemptAt: string | null): void {
    this.db.prepare(`UPDATE sources SET last_attempt_at = ?, sync_token = NULL, sync_lease_until = NULL
      WHERE id = ? AND sync_token = ?`).run(lastAttemptAt, id, token);
  }

  /** Store the feed and its automatic podcast jobs under the same sync lease. */
  commitSync(source: Source, token: string, batch: SyncBatch & { remembered?: string[]; failed?: boolean }, run: CollectionRun, counts: CollectionCounts, at: number, queueEpisodes: (ids: string[]) => void, insertedIds?: string[]): number {
    return this.atomically(() => {
      const lock = this.db.prepare('SELECT sync_token FROM sources WHERE id = ?').get(source.id);
      if (lock?.sync_token !== token) throw new Error('Sync lease expired; retry this source.');
      const now = new Date().toISOString();
      const episodes: string[] | undefined = source.connectorId === 'podcast' ? [] : undefined;
      if (batch.passed?.length) {
        // What the connector looked at and chose not to keep. Remembered here, so no later refresh opens it again.
        const pass = this.db.prepare('INSERT OR IGNORE INTO passed_items(source_id, external_id, passed_at) VALUES (?, ?, ?)');
        for (const externalId of batch.passed) counts.passed += Number(pass.run(source.id, externalId, now).changes);
      }
      if (batch.remembered?.length) {
        // Read and not kept, for a reason the counts already give. Remembered the same way, without being counted twice.
        const remember = this.db.prepare('INSERT OR IGNORE INTO passed_items(source_id, external_id, passed_at) VALUES (?, ?, ?)');
        for (const externalId of batch.remembered) remember.run(source.id, externalId, now);
      }
      const inserted = this.writeItems(source.id, this.firstCollection(source.id, batch.items, now, counts), now, counts, episodes, source.lastSyncedAt === null, insertedIds);
      if (episodes) {
        if (batch.podcastDiscovery) this.podcasts.saveDiscovery(source.id, batch.podcastDiscovery);
        if (episodes.length) {
          if (source.lastSyncedAt) this.podcasts.recordRelease(run.id, source.id, episodes, source.lastSyncedAt, Date.parse(now));
          // Media jobs can fail independently of a successful feed read. Keep the feed and discard any partial queue changes.
          try { this.atomically(() => queueEpisodes(episodes)); } catch { /* Savepoint rolled back by atomically(). */ }
        }
      }
      this.db.prepare(`UPDATE sources SET cursor = ?, last_synced_at = ?, image_url = COALESCE(?, image_url), avatar_url = COALESCE(?, avatar_url),
        last_error = NULL, sync_token = NULL, sync_lease_until = NULL WHERE id = ? AND sync_token = ?`)
        .run(JSON.stringify(batch.cursor ?? source.cursor), now, batch.imageUrl ?? null, batch.avatarUrl ?? null, source.id, token);
      counts.inserted = inserted;
      const reason = batch.stopped ?? (batch.failed ? 'failed' : batch.slowedDown ? 'partial_rate_limit' : batch.incomplete ? 'partial_read'
        : batch.notModified ? 'unchanged' : counts.found ? 'checked' : 'empty');
      this.collection.finish(run.id, source.id, reason, at, counts);
      return inserted;
    });
  }

  /**
   * On a source's first collection, only its newest items, as many as FIRST_COLLECTION says for its kind. The rest are
   * recorded as passed over. Undated items count as older than dated ones, in the order the feed gave them.
   */
  private firstCollection(sourceId: string, items: IncomingItem[], now: string, counts: CollectionCounts): IncomingItem[] {
    const row = this.db.prepare('SELECT connector_id, last_synced_at FROM sources WHERE id = ?').get(sourceId);
    const limit = row ? FIRST_COLLECTION[String(row.connector_id)] : undefined;
    if (!row || row.last_synced_at !== null || limit === undefined || items.length <= limit) return items;
    const when = (item: IncomingItem) => { const time = item.publishedAt ? Date.parse(item.publishedAt) : NaN; return Number.isFinite(time) ? time : -Infinity; };
    const newest = items.map((item, index) => ({ item, index })).sort((a, b) => when(b.item) - when(a.item) || a.index - b.index);
    const pass = this.db.prepare('INSERT OR IGNORE INTO passed_items(source_id, external_id, passed_at) VALUES (?, ?, ?)');
    counts.passed += newest.length - limit;
    for (const { item } of newest.slice(limit)) pass.run(sourceId, item.externalId, now);
    const kept = new Set(newest.slice(0, limit).map(({ item }) => item));
    return items.filter(item => kept.has(item));
  }

  private writeItems(sourceId: string, items: IncomingItem[], now: string, counts: CollectionCounts, episodes?: string[], firstCollection = false, insertedIds?: string[]): number {
    let inserted = 0;
    // A saved episode can already exist on resubscription and still be the newest in this feed.
    const existing = episodes && firstCollection ? this.db.prepare('SELECT id FROM items WHERE source_id = ? AND external_id = ?') : undefined;
    const insert = this.db.prepare(`INSERT INTO items
      (id, source_id, external_id, url, title, summary, author, published_at, fetched_at, kind)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source_id, external_id) DO NOTHING`);
    const update = this.db.prepare(`UPDATE items SET url = ?, title = ?, summary = ?, author = ?,
      published_at = ?, kind = ?, image_url = COALESCE(?, image_url), comments_url = COALESCE(?, comments_url), post = COALESCE(?, post), post_words = COALESCE(?, post_words), podcast = COALESCE(?, podcast), provider_ref = COALESCE(?, provider_ref) WHERE source_id = ? AND external_id = ?`);
    const removed = this.db.prepare("SELECT 'removed' AS reason FROM removed_items WHERE source_id = ? AND external_id = ? UNION ALL SELECT 'passed' FROM passed_items WHERE source_id = ? AND external_id = ? LIMIT 1");
    const source = this.db.prepare('SELECT connector_id, config FROM sources WHERE id = ?').get(sourceId);
    const service = source?.connector_id ?? '';
    const podcastFeed = service === 'podcast' ? parseConfig(source?.config).url : null;
    const heldElsewhere = this.db.prepare('SELECT 1 FROM items i JOIN sources s ON s.id = i.source_id WHERE i.external_id = ? AND i.source_id <> ? AND s.connector_id = ? LIMIT 1');
    const goneElsewhere = this.db.prepare('SELECT 1 FROM removed_items r JOIN sources s ON s.id = r.source_id WHERE r.external_id = ? AND s.connector_id = ? LIMIT 1');
    // Whole text is written beside its item, in the transaction every caller of this holds. A feed only ever replaces
    // text a feed gave, and one that stops carrying an article takes nothing away. Nothing is written when it's the same.
    // Whether it's surely the whole article is the connector's word, and is written again whenever that changes.
    // A site's own collector is the other writer, and it too only replaces what it wrote.
    const origin = service === 'site' ? 'site' : 'feed';
    const keepText = this.db.prepare(`INSERT INTO item_texts(item_id, text, truncated, whole, origin, kept_at)
      SELECT id, ?, ?, ?, '${origin}', ? FROM items WHERE source_id = ? AND external_id = ?
      ON CONFLICT(item_id) DO UPDATE SET text = excluded.text, truncated = excluded.truncated, whole = excluded.whole, kept_at = excluded.kept_at
      WHERE item_texts.origin = '${origin}' AND (item_texts.text IS NOT excluded.text OR item_texts.truncated IS NOT excluded.truncated OR item_texts.whole IS NOT excluded.whole)`);
    const findItemRow = this.db.prepare('SELECT id, url, comments_url, post FROM items WHERE source_id = ? AND external_id = ?');
    const clearLinks = this.db.prepare('DELETE FROM item_links WHERE item_id = ?');
    const addLink = this.db.prepare('INSERT OR IGNORE INTO item_links(item_id, canonical_url, host) VALUES (?, ?, ?)');
    for (const incoming of items) {
      const excluded = removed.get(sourceId, incoming.externalId, sourceId, incoming.externalId);
      if (excluded) {
        if (excluded.reason === 'removed') counts.removed++; else counts.passed++;
        continue;
      }
      const item = typeof podcastFeed === 'string' ? podcastLinks(incoming) : incoming;
      // A boost is someone else's post. If it's already here it keeps its one read state, and if someone removed it, it stays gone.
      if (item.post?.repostedBy) {
        if (heldElsewhere.get(item.externalId, sourceId, service)) { counts.existing++; continue; }
        if (goneElsewhere.get(item.externalId, service)) { counts.removed++; continue; }
      }
      const id = randomUUID();
      const stored = Number(insert.run(id, sourceId, item.externalId, item.url, item.title,
        item.summary ?? null, item.author ?? null, storedDate(item.publishedAt), now, item.kind).changes);
      inserted += stored;
      if (!stored) counts.existing++;
      update.run(item.url, item.title, item.summary ?? null, item.author ?? null,
        storedDate(item.publishedAt), item.kind, item.imageUrl ?? null, item.commentsUrl ?? null, item.post ? JSON.stringify(item.post) : null, item.post ? postWords(item.post) : null, item.podcast ? JSON.stringify(item.podcast) : null, item.ref ?? null, sourceId, item.externalId);
      // Read back the merged row so COALESCE-preserved comments_url and post links are never wiped on partial re-sync.
      const savedRow = findItemRow.get(sourceId, item.externalId)!;
      const storedId = String(savedRow.id);
      if (stored && insertedIds) insertedIds.push(storedId);
      if (episodes && (stored || existing)) episodes.push(storedId);
      let storedPost: PostDetails | null = null;
      if (typeof savedRow.post === 'string') { try { storedPost = JSON.parse(savedRow.post) as PostDetails; } catch { storedPost = null; } }
      const links = extractItemLinks({
        url: String(savedRow.url),
        commentsUrl: typeof savedRow.comments_url === 'string' ? savedRow.comments_url : null,
        post: storedPost,
      });
      clearLinks.run(storedId);
      for (const link of links) addLink.run(storedId, link.canonical, link.host);
      const whole = typeof item.text === 'string' ? item.text.trim() : '';
      if (whole) {
        const cut = Boolean(item.textTruncated) || whole.length > MAX_ITEM_TEXT;
        keepText.run(whole.slice(0, MAX_ITEM_TEXT), Number(cut), Number(item.textWhole === true && !cut), now, sourceId, item.externalId);
      }
    }
    return inserted;
  }

  sourceConnectors(): string[] {
    return this.db.prepare('SELECT DISTINCT connector_id FROM sources ORDER BY connector_id').all().map(row => String(row.connector_id));
  }

  /** An item's whole text, or null when the library has none for it. Only this and research read it, so no list carries it. */
  itemText(id: string): ItemText | null {
    const row = this.db.prepare('SELECT text, truncated, whole, origin, kept_at FROM item_texts WHERE item_id = ?').get(id);
    return row ? { itemId: id, text: String(row.text), truncated: Boolean(row.truncated), whole: Boolean(row.whole) && !row.truncated, origin: String(row.origin) as ItemText['origin'], keptAt: String(row.kept_at) } : null;
  }

  digestIncludes(digest: PodcastDigestWindow, id: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM items i JOIN sources s ON s.id = i.source_id WHERE i.id = ? AND ${IN_PODCAST_DIGEST}`).get(id, ...digestParams(digest)));
  }

  private itemWhere(query: Omit<ItemQuery, 'after'> & { liveOnly?: boolean; summariesOnly?: boolean; before?: string; fetchedBefore?: string; ids?: readonly string[]; people?: PeopleFilter | undefined }, digest?: PodcastDigestWindow): { clauses: string[]; params: (string | number)[] } {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (digest) {
      clauses.push(IN_PODCAST_DIGEST);
      params.push(...digestParams(digest));
    }
    if (query.sourceId !== undefined) { clauses.push('i.source_id = ?'); params.push(query.sourceId); }
    if (query.connectorId !== undefined) { clauses.push('s.connector_id = ?'); params.push(query.connectorId); }
    if (query.connectorIds !== undefined) { clauses.push(query.connectorIds.length ? `s.connector_id IN (${query.connectorIds.map(() => '?').join(', ')})` : '0'); params.push(...query.connectorIds); }
    if (query.folder !== undefined) { clauses.push('lower_u(s.folder) = lower_u(?)'); params.push(query.folder); }
    if (query.author !== undefined) { clauses.push("lower_u(COALESCE(i.author, '')) LIKE ? ESCAPE '\\'"); params.push(`%${query.author.toLocaleLowerCase().replace(/[\\%_]/g, '\\$&')}%`); }
    if (query.since !== undefined) { clauses.push('COALESCE(i.published_at, i.fetched_at) >= ?'); params.push(query.since); }
    if (query.until !== undefined) { clauses.push('COALESCE(i.published_at, i.fetched_at) <= ?'); params.push(query.until); }
    if (query.unread !== undefined) { clauses.push('i.is_read = ?'); params.push(Number(!query.unread)); }
    if (query.saved !== undefined) { clauses.push('i.is_saved = ?'); params.push(Number(query.saved)); }
    if (query.liveOnly) clauses.push('s.enabled = 1');
    if (query.people) {
      // Posts from people who aren't quieted, the way each network's own list shows them, without what X's hidden words leave out.
      clauses.push(`s.connector_id IN (${query.people.networks.map(() => '?').join(', ')})`, 's.enabled = 1', 's.removed_at IS NULL');
      params.push(...query.people.networks);
      if (query.people.favorite !== undefined) { clauses.push('s.favorite = ?'); params.push(Number(query.people.favorite)); }
      pushHiddenWords(clauses, params, query.people.hiddenWords);
    }
    if (query.before !== undefined) { clauses.push('COALESCE(i.published_at, i.fetched_at) <= ?'); params.push(query.before); }
    if (query.fetchedBefore !== undefined) { clauses.push('i.fetched_at <= ?'); params.push(query.fetchedBefore); }
    if (query.ids !== undefined) {
      if (!query.ids.length) clauses.push('0 = 1');
      else { clauses.push(`i.id IN (${query.ids.map(() => '?').join(', ')})`); params.push(...query.ids); }
    }
    if (query.query !== undefined) {
      const terms = searchTerms(query.query);
      if (terms.length > 0) {
        const match = itemIndexQuery(terms);
        if (query.summariesOnly) {
          // A program never learns words that appear only in an item's stored whole text.
          const summaryMatches = terms.map(() => "(i.title LIKE ? ESCAPE '\\' OR i.summary LIKE ? ESCAPE '\\' OR i.post_words LIKE ? ESCAPE '\\')").join(' AND ');
          clauses.push(`((i.id IN (SELECT d.item_id FROM item_search JOIN item_search_docs d ON d.doc = item_search.rowid WHERE item_search MATCH ?) AND (NOT EXISTS (SELECT 1 FROM item_texts t WHERE t.item_id = i.id) OR (${summaryMatches}))) OR i.id IN (SELECT item_id FROM podcast_search WHERE podcast_search MATCH ?))`);
          params.push(match);
          for (const { value } of terms) {
            const like = `%${value.replace(/[\\%_]/g, '\\$&')}%`;
            params.push(like, like, like);
          }
          params.push(match);
        } else {
          clauses.push('(i.id IN (SELECT d.item_id FROM item_search JOIN item_search_docs d ON d.doc = item_search.rowid WHERE item_search MATCH ?) OR i.id IN (SELECT item_id FROM podcast_search WHERE podcast_search MATCH ?))');
          params.push(match, match);
        }
      } else {
        clauses.push("(i.title LIKE ? ESCAPE '\\' OR i.summary LIKE ? ESCAPE '\\' OR i.post_words LIKE ? ESCAPE '\\')");
        const term = `%${query.query.replace(/[\\%_]/g, '\\$&')}%`;
        params.push(term, term, term);
      }
    }
    return { clauses, params };
  }

  itemList(query: Omit<ItemQuery, 'after'> & { limit: number; offset: number; liveOnly?: boolean; summariesOnly?: boolean; after?: ItemPosition; people?: PeopleFilter | undefined }, digest?: PodcastDigestWindow): ItemPage {
    const { clauses, params } = this.itemWhere(query, digest);
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    // The total counts every match, so a list's size doesn't shrink as it's read further.
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS count FROM items i JOIN sources s ON s.id = i.source_id ${where}`).get(...params)!.count);
    // A position in the order, rather than a count, so marking items read along the way can't skip any.
    if (query.after) {
      clauses.push('(COALESCE(i.published_at, i.fetched_at) < ? OR (COALESCE(i.published_at, i.fetched_at) = ? AND i.id > ?))');
      params.push(query.after.at, query.after.at, query.after.id);
    }
    const after = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i JOIN sources s ON s.id = i.source_id
      ${after} ORDER BY COALESCE(i.published_at, i.fetched_at) DESC, i.id LIMIT ? OFFSET ?`)
      .all(...params, query.limit + 1, query.offset);
    const items = rows.slice(0, query.limit).map(itemFromRow);
    const more = rows.length > query.limit;
    const offsets = page(items, total, query.limit, query.offset);
    return { ...offsets, nextOffset: query.after ? null : offsets.nextOffset, nextAfter: more && items.length ? itemPosition(items.at(-1)!) : null };
  }

  /** Counts how many unread items match a mark-read filter right now. */
  itemsMarkReadCount(filter: { sourceId?: string; connectorId?: string; connectorIds?: readonly string[]; folder?: string; saved?: boolean; query?: string; before?: string; fetchedBefore?: string; liveOnly?: boolean; summariesOnly?: boolean; ids?: readonly string[]; people?: PeopleFilter | undefined }): number {
    const { clauses, params } = this.itemWhere({ ...filter, unread: true });
    const where = `WHERE ${clauses.join(' AND ')}`;
    return Number(this.db.prepare(`SELECT COUNT(*) AS count FROM items i JOIN sources s ON s.id = i.source_id ${where}`).get(...params)!.count);
  }

  /**
   * Marks every matching unread item read at `at`, respecting newer per-item read changes and advancing the change
   * sequence via the table's trigger for each updated row.
   */
  itemsMarkRead(filter: { sourceId?: string; connectorId?: string; connectorIds?: readonly string[]; folder?: string; saved?: boolean; query?: string; before?: string; fetchedBefore?: string; liveOnly?: boolean; summariesOnly?: boolean; ids?: readonly string[]; people?: PeopleFilter | undefined }, at: string): { marked: number } {
    return this.atomically(() => {
      const { clauses, params } = this.itemWhere({ ...filter, unread: true });
      clauses.push('(i.read_at IS NULL OR i.read_at <= ?)');
      params.push(at);
      const where = `WHERE ${clauses.join(' AND ')}`;
      const ids = this.db.prepare(`SELECT i.id FROM items i JOIN sources s ON s.id = i.source_id ${where}`).all(...params).map(row => String(row.id));
      for (let offset = 0; offset < ids.length; offset += 500) {
        const chunk = ids.slice(offset, offset + 500);
        this.db.prepare(`UPDATE items SET is_read = 1, read_at = ? WHERE id IN (${chunk.map(() => '?').join(', ')})`).run(at, ...chunk);
      }
      return { marked: ids.length };
    });
  }

  itemUrlKnown(url: string): boolean {
    return this.db.prepare('SELECT 1 FROM items WHERE url = ? LIMIT 1').get(url) !== undefined;
  }

  /** Whether any stored item comes from this bare host (with or without www), for allowing clean subscribed homepages. */
  itemSiteKnown(host: string): boolean {
    const bare = host.trim().toLowerCase().replace(/^www\./, '');
    if (!bare || /[%_\\/\s]/.test(bare)) return false;
    const patterns = [
      `https://${bare}/%`,
      `https://www.${bare}/%`,
      `http://${bare}/%`,
      `http://www.${bare}/%`,
    ];
    return this.db.prepare(
      'SELECT 1 FROM items WHERE url LIKE ? OR url LIKE ? OR url LIKE ? OR url LIKE ? OR url IN (?, ?, ?, ?) LIMIT 1',
    ).get(
      patterns[0]!, patterns[1]!, patterns[2]!, patterns[3]!,
      `https://${bare}`, `https://www.${bare}`, `http://${bare}`, `http://www.${bare}`,
    ) !== undefined;
  }

  /** Finds an existing stored item matching any of these URLs (preferring live sources). */
  itemFindByUrl(urls: readonly string[]): Item | null {
    const unique = [...new Set(urls.filter(Boolean))];
    if (!unique.length) return null;
    const row = this.db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i JOIN sources s ON s.id = i.source_id
      WHERE i.url IN (${unique.map(() => '?').join(', ')}) OR (s.id = '__saved_links__' AND i.external_id IN (${unique.map(() => '?').join(', ')}))
      ORDER BY s.removed_at IS NOT NULL, i.fetched_at DESC, i.id LIMIT 1`).get(...unique, ...unique);
    return row ? itemFromRow(row) : null;
  }

  /**
   * Saves a one-off web address into Saved without creating a visible source. Uses an internal removed sentinel row so
   * sourceList, refresh, Today, and sourceCount ignore it while Saved, Everything, FTS5 search, and /changes carry it.
   */
  itemSaveUrl(input: { url: string; externalId: string; title: string; summary?: string; author?: string; text?: { text: string; truncated: boolean; whole: boolean } }, at: string): Item {
    const SAVED_SOURCE_ID = '__saved_links__';
    return this.atomically(() => {
      this.db.prepare(`INSERT OR IGNORE INTO sources(id, connector_id, name, config, enabled, weight, created_at, removed_at)
        VALUES (?, 'saved-page', 'Saved links', '{}', 0, 1, ?, '1970-01-01T00:00:00.000Z')`).run(SAVED_SOURCE_ID, at);
      const existing = this.db.prepare('SELECT id FROM items WHERE source_id = ? AND external_id = ?').get(SAVED_SOURCE_ID, input.externalId);
      const id = existing ? String(existing.id) : randomUUID();
      if (existing) {
        this.db.prepare(`UPDATE items SET url = ?, title = ?, summary = COALESCE(?, summary), author = COALESCE(?, author),
          is_saved = 1, saved_at = ? WHERE id = ?`).run(input.url, input.title, input.summary ?? null, input.author ?? null, at, id);
      } else {
        this.db.prepare(`INSERT INTO items(id, source_id, external_id, url, title, summary, author, published_at, fetched_at, kind, is_read, is_saved, saved_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'article', 0, 1, ?)`).run(
          id, SAVED_SOURCE_ID, input.externalId, input.url, input.title, input.summary ?? null, input.author ?? null, at, at, at,
        );
      }
      if (input.text) {
        this.db.prepare(`INSERT INTO item_texts(item_id, text, truncated, whole, origin, kept_at)
          VALUES (?, ?, ?, ?, 'saved', ?)
          ON CONFLICT(item_id) DO UPDATE SET text = excluded.text, truncated = excluded.truncated, whole = excluded.whole, kept_at = excluded.kept_at
          WHERE item_texts.origin = 'saved' AND (item_texts.text IS NOT excluded.text OR item_texts.truncated IS NOT excluded.truncated OR item_texts.whole IS NOT excluded.whole)`)
          .run(id, input.text.text, Number(input.text.truncated), Number(input.text.whole), at);
      }
      const savedLink = normalizeLink(input.url);
      this.db.prepare('DELETE FROM item_links WHERE item_id = ?').run(id);
      if (savedLink) {
        this.db.prepare('INSERT OR IGNORE INTO item_links(item_id, canonical_url, host) VALUES (?, ?, ?)').run(id, savedLink.canonical, savedLink.host);
      }
      return this.itemGet(id);
    });
  }

  /** Stores fetched article plain text beside an existing library item without ever overwriting feed/site whole text or claiming whole: true. */
  itemTextSave(id: string, input: { text: string; truncated: boolean; whole?: boolean }, at: string): boolean {
    const raw = input.text.trim();
    if (!raw) return false;
    const truncated = input.truncated || raw.length > MAX_ITEM_TEXT;
    const whole = Boolean(input.whole) && !truncated;
    const trimmed = raw.slice(0, MAX_ITEM_TEXT);
    const changes = Number(this.db.prepare(`INSERT INTO item_texts(item_id, text, truncated, whole, origin, kept_at)
      VALUES (?, ?, ?, ?, 'saved', ?)
      ON CONFLICT(item_id) DO UPDATE SET text = excluded.text, truncated = excluded.truncated, whole = excluded.whole, origin = 'saved', kept_at = excluded.kept_at
      WHERE item_texts.origin = 'saved' OR (item_texts.whole = 0 AND item_texts.origin <> 'site')`).run(id, trimmed, Number(truncated), Number(whole), at).changes);
    return changes > 0;
  }

  /** Newest article items from a public website source that do not already hold whole text in `item_texts`. */
  itemsNeedingFullText(sourceId: string, options: { ids?: readonly string[]; limit: number }): Item[] {
    const limit = Math.max(1, Math.min(20, Math.floor(options.limit)));
    if (options.ids !== undefined) {
      if (!options.ids.length) return [];
      const placeholders = options.ids.map(() => '?').join(', ');
      const rows = this.db.prepare(`SELECT ${ITEM_COLUMNS}
        FROM items i JOIN sources s ON s.id = i.source_id
        WHERE i.source_id = ? AND i.kind = 'article' AND i.id IN (${placeholders})
          AND NOT EXISTS (SELECT 1 FROM item_texts t WHERE t.item_id = i.id AND t.whole = 1)
        ORDER BY COALESCE(i.published_at, i.fetched_at) DESC, i.fetched_at DESC
        LIMIT ?`).all(sourceId, ...options.ids, limit);
      return rows.map(itemFromRow);
    }
    const rows = this.db.prepare(`SELECT ${ITEM_COLUMNS}
      FROM items i JOIN sources s ON s.id = i.source_id
      WHERE i.source_id = ? AND i.kind = 'article'
        AND NOT EXISTS (SELECT 1 FROM item_texts t WHERE t.item_id = i.id AND t.whole = 1)
      ORDER BY COALESCE(i.published_at, i.fetched_at) DESC, i.fetched_at DESC
      LIMIT ?`).all(sourceId, limit);
    return rows.map(itemFromRow);
  }

  /** Looks up items by ID including Saved links and saved items from disabled sources, excluding X hidden words. */
  itemsByIdsVisible(ids: readonly string[], hiddenWords: readonly string[] = []): Map<string, Item> {
    const unique = [...new Set(ids)].slice(0, 100);
    if (!unique.length) return new Map();
    const clauses = [
      `i.id IN (${unique.map(() => '?').join(', ')})`,
      "((s.enabled = 1 AND s.removed_at IS NULL) OR s.connector_id = 'saved-page' OR i.is_saved = 1)",
    ];
    const params: (string | number)[] = [...unique];
    pushHiddenWords(clauses, params, hiddenWords);
    const rows = this.db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i JOIN sources s ON s.id = i.source_id WHERE ${clauses.join(' AND ')}`).all(...params);
    return new Map(rows.map(row => { const item = itemFromRow(row); return [item.id, item]; }));
  }

  /** Map of source ID -> folder name for enriching Home templates. */
  sourceFoldersById(): Map<string, string> {
    const rows = this.db.prepare('SELECT id, folder FROM sources WHERE folder IS NOT NULL').all();
    return new Map(rows.map(row => [String(row.id), String(row.folder)]));
  }

  /** Compact playback + transcript presence for podcast items rendered on Home. */
  podcastHomeStates(itemIds: readonly string[]): Map<string, { position: number; duration: number; completed: boolean; hasTranscript: boolean }> {
    const result = new Map<string, { position: number; duration: number; completed: boolean; hasTranscript: boolean }>();
    if (!itemIds.length) return result;
    const rows = this.db.prepare(`SELECT e.item_id, e.position, e.duration, e.completed,
      EXISTS(SELECT 1 FROM podcast_transcripts t WHERE t.item_id = e.item_id) AS has_transcript
      FROM podcast_episodes e WHERE e.item_id IN (${itemIds.map(() => '?').join(', ')})`).all(...itemIds);
    for (const row of rows) {
      result.set(String(row.item_id), {
        position: Number(row.position),
        duration: Number(row.duration),
        completed: Boolean(row.completed),
        hasTranscript: Boolean(row.has_transcript),
      });
    }
    return result;
  }

  /** Finds other items across websites, saved links, and social posts that share a canonical URL with `itemId`, excluding items from the same source. */
  itemRelated(itemId: string, options: { connectorIds?: readonly string[]; limit?: number; hiddenWords?: readonly string[] } = {}): Item[] {
    const selfRow = this.db.prepare('SELECT source_id FROM items WHERE id = ?').get(itemId);
    const urls = this.db.prepare('SELECT canonical_url FROM item_links WHERE item_id = ?').all(itemId).map(row => String(row.canonical_url));
    if (!urls.length) return [];
    return this.itemsByCanonicalUrls(urls, { ...options, excludeItemId: itemId, excludeSourceId: selfRow ? String(selfRow.source_id) : undefined });
  }

  /** Finds items sharing a normalized URL across the library. */
  itemRelatedByUrl(rawUrl: string, options: { connectorIds?: readonly string[]; limit?: number; hiddenWords?: readonly string[] } = {}): Item[] {
    const parsed = normalizeLink(rawUrl);
    if (!parsed) return [];
    return this.itemsByCanonicalUrls([parsed.canonical], options);
  }

  private itemsByCanonicalUrls(urls: readonly string[], options: { connectorIds?: readonly string[]; excludeItemId?: string; excludeSourceId?: string; limit?: number; hiddenWords?: readonly string[] }): Item[] {
    if (!urls.length) return [];
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 50);
    const clauses: string[] = [
      `il.canonical_url IN (${urls.map(() => '?').join(', ')})`,
      "((s.enabled = 1 AND s.removed_at IS NULL) OR s.connector_id = 'saved-page' OR i.is_saved = 1)",
    ];
    const params: (string | number)[] = [...urls];
    if (options.excludeItemId) { clauses.push('i.id <> ?'); params.push(options.excludeItemId); }
    if (options.excludeSourceId) { clauses.push('i.source_id <> ?'); params.push(options.excludeSourceId); }
    if (options.connectorIds !== undefined) {
      if (!options.connectorIds.length) return [];
      clauses.push(`s.connector_id IN (${options.connectorIds.map(() => '?').join(', ')})`);
      params.push(...options.connectorIds);
    }
    pushHiddenWords(clauses, params, options.hiddenWords);
    const rows = this.db.prepare(`SELECT DISTINCT ${ITEM_COLUMNS}
      FROM item_links il
      JOIN items i ON i.id = il.item_id
      JOIN sources s ON s.id = i.source_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY COALESCE(i.published_at, i.fetched_at) DESC, i.id
      LIMIT ?`).all(...params, limit);
    return rows.map(itemFromRow);
  }

  /** Aggregates top outbound hosts linked by followed sources that the user is not already subscribed to (scoped strictly to readable connectors). */
  blogrollDiscover(options: { readable: readonly string[]; favoritesOnly?: boolean; folder?: string; limit?: number; hiddenWords?: readonly string[] }): { host: string; links: number; sources: number; sampleSources: string[]; sampleUrls: string[] }[] {
    if (!options.readable.length) return [];
    const limit = Math.min(Math.max(options.limit ?? 15, 1), 25);
    // Only exclude hosts from readable sources + built-in platform hosts so unshared sources are never leaked by omission.
    const excludedHosts = new Set<string>(BLOGROLL_EXCLUDED_HOSTS);
    const liveSources = this.db.prepare(`SELECT connector_id, config FROM sources WHERE removed_at IS NULL AND connector_id IN (${options.readable.map(() => '?').join(', ')})`).all(...options.readable);
    for (const row of liveSources) {
      const cfg = parseConfig(row.config);
      for (const field of ['url', 'feedUrl', 'siteUrl', 'instance']) {
        const raw = typeof cfg[field] === 'string' ? cfg[field] : null;
        if (!raw) continue;
        const parsed = normalizeLink(raw.includes('://') ? raw : `https://${raw}`);
        if (parsed) excludedHosts.add(parsed.host);
      }
    }
    // Also exclude own publication hosts from readable RSS, podcast, and Mastodon items by normalizing i.url directly.
    const ownUrls = this.db.prepare(`SELECT DISTINCT i.url FROM items i
      JOIN sources s ON s.id = i.source_id
      WHERE s.removed_at IS NULL AND s.connector_id IN (${options.readable.map(() => '?').join(', ')})
        AND s.connector_id IN ('rss', 'podcast', 'mastodon')
      ORDER BY COALESCE(i.published_at, i.fetched_at) DESC
      LIMIT 4000`).all(...options.readable);
    for (const row of ownUrls) {
      const parsed = normalizeLink(String(row.url));
      if (parsed) excludedHosts.add(parsed.host);
    }

    const excludedList = [...excludedHosts];
    const clauses: string[] = [
      `s.connector_id IN (${options.readable.map(() => '?').join(', ')})`,
      's.enabled = 1',
      's.removed_at IS NULL',
    ];
    const params: (string | number)[] = [...options.readable];
    if (excludedList.length && excludedList.length <= 500) {
      clauses.push(`il.host NOT IN (${excludedList.map(() => '?').join(', ')})`);
      params.push(...excludedList);
    }
    if (options.favoritesOnly) clauses.push('s.favorite = 1');
    if (options.folder) { clauses.push('lower_u(s.folder) = lower_u(?)'); params.push(options.folder); }
    pushHiddenWords(clauses, params, options.hiddenWords);
    const rows = this.db.prepare(`SELECT il.host, il.canonical_url, s.name AS source_name, s.id AS source_id
      FROM item_links il
      JOIN items i ON i.id = il.item_id
      JOIN sources s ON s.id = i.source_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY COALESCE(i.published_at, i.fetched_at) DESC
      LIMIT 4000`).all(...params);
    const byHost = new Map<string, { links: Set<string>; sources: Map<string, string> }>();
    for (const row of rows) {
      const host = String(row.host);
      if (excludedHosts.has(host)) continue;
      let entry = byHost.get(host);
      if (!entry) { entry = { links: new Set(), sources: new Map() }; byHost.set(host, entry); }
      entry.links.add(String(row.canonical_url));
      entry.sources.set(String(row.source_id), String(row.source_name));
    }
    return [...byHost.entries()]
      .map(([host, data]) => ({
        host,
        links: data.links.size,
        sources: data.sources.size,
        sampleSources: [...data.sources.values()].slice(0, 5),
        sampleUrls: [...data.links].slice(0, 3).map(u => u.slice(0, 300)),
      }))
      .sort((a, b) => b.sources - a.sources || b.links - a.links || a.host.localeCompare(b.host))
      .slice(0, limit);
  }

  /** Read-only source health & reading stats across live non-virtual sources, for library gardening. */
  sourcesAudit(options: {
    connectorIds?: readonly string[];
    connectorId?: string;
    folder?: string;
    sort?: 'unread' | 'stale' | 'low_read' | 'most_saved' | 'volume';
    staleDays?: number;
    limit?: number;
    nowMs: number;
  }) {
    const readable = (options.connectorIds ?? ['rss', 'podcast', 'youtube', 'bluesky', 'mastodon', 'x'])
      .filter(id => id !== 'saved-page' && id !== 'site');
    if (!readable.length) return { total: 0, summary: { totalSources: 0, enabledSources: 0, staleSources: 0, totalUnread: 0 }, items: [] };
    if (options.connectorId && !readable.includes(options.connectorId)) {
      return { total: 0, summary: { totalSources: 0, enabledSources: 0, staleSources: 0, totalUnread: 0 }, items: [] };
    }
    const clauses: string[] = ['s.removed_at IS NULL'];
    const params: (string | number)[] = [];
    if (options.connectorId) {
      clauses.push('s.connector_id = ?');
      params.push(options.connectorId);
    } else {
      clauses.push(`s.connector_id IN (${readable.map(() => '?').join(', ')})`);
      params.push(...readable);
    }
    if (options.folder) {
      clauses.push('lower_u(s.folder) = lower_u(?)');
      params.push(options.folder);
    }
    const rows = this.db.prepare(`
      SELECT
        s.id, s.name, s.connector_id, s.enabled, s.favorite, s.weight, s.folder,
        s.last_synced_at, (s.last_error IS NOT NULL AND s.last_error != '') AS has_error,
        COUNT(i.id) AS total_items,
        SUM(CASE WHEN i.id IS NOT NULL AND i.is_read = 0 THEN 1 ELSE 0 END) AS unread_items,
        SUM(CASE WHEN i.id IS NOT NULL AND i.is_read = 1 THEN 1 ELSE 0 END) AS read_items,
        SUM(CASE WHEN i.id IS NOT NULL AND i.is_saved = 1 THEN 1 ELSE 0 END) AS saved_items,
        MAX(COALESCE(i.published_at, i.fetched_at)) AS last_published_at
      FROM sources s
      LEFT JOIN items i ON i.source_id = s.id
      WHERE ${clauses.join(' AND ')}
      GROUP BY s.id
    `).all(...params);

    const staleDays = options.staleDays ?? 60;
    const dayMs = 86_400_000;
    const mapped = rows.map(row => {
      const totalItems = Number(row.total_items) || 0;
      const unreadItems = Number(row.unread_items) || 0;
      const readItems = Number(row.read_items) || 0;
      const savedItems = Number(row.saved_items) || 0;
      const lastPublishedAt = typeof row.last_published_at === 'string' ? row.last_published_at : null;
      const pubMs = lastPublishedAt ? Date.parse(lastPublishedAt) : NaN;
      const daysSincePublished = Number.isFinite(pubMs) ? Math.max(0, Math.floor((options.nowMs - pubMs) / dayMs)) : null;
      const readRate = totalItems > 0 ? Math.round((readItems / totalItems) * 100) : null;
      return {
        id: String(row.id),
        name: String(row.name),
        connectorId: String(row.connector_id),
        enabled: Boolean(row.enabled),
        favorite: Boolean(row.favorite),
        weight: Number(row.weight),
        folder: typeof row.folder === 'string' ? row.folder : null,
        totalItems,
        unreadItems,
        readItems,
        savedItems,
        readRate,
        lastPublishedAt,
        daysSincePublished,
        lastSyncedAt: typeof row.last_synced_at === 'string' ? row.last_synced_at : null,
        hasError: Boolean(row.has_error),
      };
    });

    const summary = {
      totalSources: mapped.length,
      enabledSources: mapped.filter(r => r.enabled).length,
      staleSources: mapped.filter(r => r.daysSincePublished === null || r.daysSincePublished >= staleDays).length,
      totalUnread: mapped.reduce((sum, r) => sum + r.unreadItems, 0),
    };

    const sort = options.sort ?? 'unread';
    const sorted = [...mapped].sort((a, b) => {
      if (sort === 'stale') {
        const aDays = a.daysSincePublished ?? Number.MAX_SAFE_INTEGER;
        const bDays = b.daysSincePublished ?? Number.MAX_SAFE_INTEGER;
        return bDays - aDays || a.name.localeCompare(b.name);
      }
      if (sort === 'low_read') {
        // Put high-volume sources with lowest read rate first; empty sources last.
        const aRate = a.readRate ?? 101;
        const bRate = b.readRate ?? 101;
        return aRate - bRate || b.totalItems - a.totalItems || a.name.localeCompare(b.name);
      }
      if (sort === 'most_saved') {
        return b.savedItems - a.savedItems || b.readItems - a.readItems || a.name.localeCompare(b.name);
      }
      if (sort === 'volume') {
        return b.totalItems - a.totalItems || b.unreadItems - a.unreadItems || a.name.localeCompare(b.name);
      }
      return b.unreadItems - a.unreadItems || b.totalItems - a.totalItems || a.name.localeCompare(b.name);
    });

    const limit = Math.min(Math.max(options.limit ?? 25, 1), 50);
    return { total: sorted.length, summary, items: sorted.slice(0, limit) };
  }

  /** The library's copies of these posts, from live sources of one connector. A conversation shows their read and saved state. */
  itemsHeld(connectorId: string, externalIds: string[]): Map<string, { id: string; read: boolean; saved: boolean }> {
    const found = new Map<string, { id: string; read: boolean; saved: boolean }>();
    for (let at = 0; at < externalIds.length; at += 100) {
      const part = externalIds.slice(at, at + 100);
      const rows = this.db.prepare(`SELECT i.id, i.external_id, i.is_read, i.is_saved FROM items i JOIN sources s ON s.id = i.source_id
        WHERE s.connector_id = ? AND s.removed_at IS NULL AND i.external_id IN (${part.map(() => '?').join(', ')}) ORDER BY i.fetched_at, i.id`).all(connectorId, ...part);
      for (const row of rows) if (!found.has(String(row.external_id))) found.set(String(row.external_id), { id: String(row.id), read: Boolean(row.is_read), saved: Boolean(row.is_saved) });
    }
    return found;
  }

  /** The provider's own number for an item, where its conversation route needs one. */
  itemProviderRef(id: string): string | null {
    const value = this.db.prepare('SELECT provider_ref FROM items WHERE id = ?').get(id)?.provider_ref;
    return typeof value === 'string' ? value : null;
  }

  /** Which of these posts were removed from the library, by a person or a rule they agreed to. */
  itemsRemoved(connectorId: string, externalIds: string[]): Set<string> {
    const found = new Set<string>();
    for (let at = 0; at < externalIds.length; at += 100) {
      const part = externalIds.slice(at, at + 100);
      const rows = this.db.prepare(`SELECT r.external_id FROM removed_items r JOIN sources s ON s.id = r.source_id
        WHERE s.connector_id = ? AND r.external_id IN (${part.map(() => '?').join(', ')})`).all(connectorId, ...part);
      for (const row of rows) found.add(String(row.external_id));
    }
    return found;
  }

  /** One stored item by its connector and provider ID, so a channel can check what the library already read. */
  itemByExternalId(connectorId: string, externalId: string): { title: string; summary: string | null; author: string | null; post: PostDetails | null } | null {
    const row = this.db.prepare(
      'SELECT i.title, i.summary, i.author, i.post FROM items i JOIN sources s ON s.id = i.source_id WHERE s.connector_id = ? AND s.removed_at IS NULL AND i.external_id = ? LIMIT 1',
    ).get(connectorId, externalId) as Row | undefined;
    if (!row) return null;
    return { title: String(row.title), summary: row.summary === null ? null : String(row.summary), author: row.author === null ? null : String(row.author), post: storedPost(row.post) ?? null };
  }

  itemGet(id: string): Item {
    const row = this.db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i
      JOIN sources s ON s.id = i.source_id WHERE i.id = ?`).get(id);
    if (!row) throw new Error('Item not found. List items to find an existing ID.');
    return itemFromRow(row);
  }

  /**
   * Sets read and saved as they were at `at`, each only if nothing changed it later, so a phone that comes back online
   * can't undo something newer. `at` is an ISO time in one format, which is what makes comparing the text work.
   */
  itemUpdate(id: string, change: { read?: boolean; saved?: boolean }, at: string): Item {
    this.itemGet(id);
    const read = change.read === undefined ? null : Number(change.read);
    const saved = change.saved === undefined ? null : Number(change.saved);
    this.db.prepare(`UPDATE items SET
      is_read = CASE WHEN ? IS NOT NULL AND (read_at IS NULL OR read_at <= ?) THEN ? ELSE is_read END,
      read_at = CASE WHEN ? IS NOT NULL AND (read_at IS NULL OR read_at <= ?) THEN ? ELSE read_at END,
      is_saved = CASE WHEN ? IS NOT NULL AND (saved_at IS NULL OR saved_at <= ?) THEN ? ELSE is_saved END,
      saved_at = CASE WHEN ? IS NOT NULL AND (saved_at IS NULL OR saved_at <= ?) THEN ? ELSE saved_at END
      WHERE id = ?`).run(read, at, read, read, at, at, saved, at, saved, saved, at, at, id);
    return this.itemGet(id);
  }

  editionCandidates(): { item: Item; weight: number }[] {
    // Up to 500 newest unread enabled items per section so busy social follows cannot crowd out weekly podcasts or sites.
    return this.db.prepare(`SELECT ${ITEM_COLUMNS}, ranked.weight FROM (
        SELECT i.id, s.weight, ROW_NUMBER() OVER (PARTITION BY s.connector_id ORDER BY COALESCE(i.published_at, i.fetched_at) DESC, i.id) AS rank
        FROM items i JOIN sources s ON s.id = i.source_id
        WHERE i.is_read = 0 AND s.enabled = 1
      ) ranked
      JOIN items i ON i.id = ranked.id JOIN sources s ON s.id = i.source_id
      WHERE ranked.rank <= 500
      ORDER BY COALESCE(i.published_at, i.fetched_at) DESC, i.id`).all()
      .map(row => ({ item: itemFromRow(row), weight: Number(row.weight) }));
  }

  readUrls(): string[] {
    return this.db.prepare('SELECT DISTINCT url FROM items WHERE is_read = 1').all().map(row => String(row.url));
  }

  status(): Omit<LibraryStatus, 'collecting'> {
    const items = this.db.prepare(`SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) AS unread,
      COALESCE(SUM(is_saved), 0) AS saved FROM items`).get()!;
    const sources = this.db.prepare(`SELECT COUNT(*) AS count,
      COALESCE(SUM(enabled), 0) AS enabled, MAX(last_synced_at) AS last FROM sources WHERE removed_at IS NULL`).get()!;
    const sections: LibraryStatus['sections'] = {};
    for (const row of this.db.prepare('SELECT connector_id, COUNT(*) AS sources, COALESCE(SUM(enabled), 0) AS collecting FROM sources WHERE removed_at IS NULL GROUP BY connector_id').all()) {
      sections[String(row.connector_id)] = { sources: Number(row.sources), collecting: Number(row.collecting), items: 0, unread: 0, saved: 0 };
    }
    for (const row of this.db.prepare(`SELECT s.connector_id, COUNT(*) AS items, COALESCE(SUM(CASE WHEN i.is_read = 0 THEN 1 ELSE 0 END), 0) AS unread, COALESCE(SUM(i.is_saved), 0) AS saved
      FROM items i JOIN sources s ON s.id = i.source_id GROUP BY s.connector_id`).all()) {
      // A removed source's saved items still count, under the section they came from.
      const section = sections[String(row.connector_id)] ??= { sources: 0, collecting: 0, items: 0, unread: 0, saved: 0 };
      section.items = Number(row.items); section.unread = Number(row.unread); section.saved = Number(row.saved);
    }
    return { total: Number(items.total), unread: Number(items.unread), saved: Number(items.saved),
      sourceCount: Number(sources.count), enabledSources: Number(sources.enabled),
      lastSyncedAt: sources.last === null ? null : String(sources.last), sections };
  }

  /** What each of these sources holds, whether it's a favorite, and the account that brought it in, in two reads however many there are. */
  sourceFacts(ids: readonly string[]): Map<string, { items: number; unread: number; saved: number; favorite: boolean; managedBy: string | null; following: boolean | null }> {
    const facts = new Map<string, { items: number; unread: number; saved: number; favorite: boolean; managedBy: string | null; following: boolean | null }>();
    if (!ids.length) return facts;
    const marks = ids.map(() => '?').join(', ');
    for (const row of this.db.prepare(`SELECT s.id, s.favorite, a.provider, a.present FROM sources s LEFT JOIN account_sources a ON a.source_id = s.id WHERE s.id IN (${marks})`).all(...ids)) {
      facts.set(String(row.id), { items: 0, unread: 0, saved: 0, favorite: Boolean(row.favorite), managedBy: typeof row.provider === 'string' ? row.provider : null, following: row.present === null || row.present === undefined ? null : Boolean(row.present) });
    }
    for (const row of this.db.prepare(`SELECT source_id, COUNT(*) AS items, COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) AS unread, COALESCE(SUM(is_saved), 0) AS saved FROM items WHERE source_id IN (${marks}) GROUP BY source_id`).all(...ids)) {
      const fact = facts.get(String(row.source_id));
      if (fact) { fact.items = Number(row.items); fact.unread = Number(row.unread); fact.saved = Number(row.saved); }
    }
    return facts;
  }

  itemsRemovable(sourceId: string, before: string, now: string, keep: readonly string[]): number {
    return Number(this.db.prepare(`SELECT COUNT(*) AS count FROM items WHERE ${REMOVABLE}`).get(sourceId, now, before, JSON.stringify(keep))!.count);
  }

  /** Remembers what it removes, so a refresh can't bring it back as new and unread. Runs inside `atomically`, so the two can't come apart. */
  itemsRemove(sourceId: string, before: string, now: string, keep: readonly string[]): number {
    const params = [sourceId, now, before, JSON.stringify(keep)];
    this.db.prepare(`INSERT OR IGNORE INTO removed_items(source_id, external_id, removed_at) SELECT source_id, external_id, ? FROM items WHERE ${REMOVABLE}`).run(now, ...params);
    return Number(this.db.prepare(`DELETE FROM items WHERE ${REMOVABLE}`).run(...params).changes);
  }

  /** How much is stored, for one source, one connector, or the whole library. `bytes` counts the text, not the file's own overhead. */
  itemTotals(filter: { sourceId?: string; connectorId?: string } = {}): ItemTotals {
    const [where, params] = filter.sourceId !== undefined ? ['WHERE i.source_id = ?', [filter.sourceId]] : filter.connectorId !== undefined ? ['WHERE s.connector_id = ?', [filter.connectorId]] : ['', []];
    const row = this.db.prepare(`SELECT COUNT(*) AS items, COALESCE(SUM(i.is_saved), 0) AS saved,
      COALESCE(SUM(LENGTH(CAST(i.url AS BLOB)) + LENGTH(CAST(i.title AS BLOB)) + COALESCE(LENGTH(CAST(i.summary AS BLOB)), 0) + COALESCE(LENGTH(CAST(i.author AS BLOB)), 0) + COALESCE(LENGTH(CAST(i.post AS BLOB)), 0)
      + COALESCE((SELECT LENGTH(CAST(t.text AS BLOB)) FROM item_texts t WHERE t.item_id = i.id), 0)), 0) AS bytes,
      MIN(MIN(COALESCE(i.published_at, i.fetched_at), i.fetched_at)) AS oldest
      FROM items i JOIN sources s ON s.id = i.source_id ${where}`).get(...params)!;
    const oldest = typeof row.oldest === 'string' ? Date.parse(row.oldest) : NaN;
    return { items: Number(row.items), saved: Number(row.saved), bytes: Number(row.bytes), oldestAt: Number.isFinite(oldest) ? new Date(oldest).toISOString() : null };
  }

  /** The size of the library file, and how much of it is empty space left by what was removed. */
  libraryBytes(): { fileBytes: number; freeBytes: number } {
    const read = (pragma: string) => Number(Object.values(this.db.prepare(`PRAGMA ${pragma}`).get()!)[0]);
    const pageSize = read('page_size');
    return { fileBytes: read('page_count') * pageSize, freeBytes: read('freelist_count') * pageSize };
  }

  /** Gives empty space back to the disk. If another program is writing, it waits for the next removal. */
  compact(): boolean {
    try {
      this.db.exec('VACUUM');
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      return true;
    } catch {
      return false;
    }
  }

  /** Where Home stands, which is nothing until someone has chosen a page. */
  homePage(pageId: string): HomePageRow {
    const row = this.db.prepare('SELECT * FROM home_pages WHERE page_id = ?').get(pageId);
    return { currentVersion: row?.current_version == null ? null : Number(row.current_version), drawVersion: row?.draw_version == null ? null : Number(row.draw_version), refusedVersion: row?.refused_version == null ? null : Number(row.refused_version), refusedReason: row?.refused_reason == null ? null : String(row.refused_reason) };
  }

  homeVersion(pageId: string, id: number): HomeVersionRow | null {
    const row = this.db.prepare('SELECT * FROM home_versions WHERE page_id = ? AND id = ?').get(pageId, id);
    return row ? homeVersionFromRow(row) : null;
  }

  homeVersions(pageId: string): HomeVersionRow[] {
    return this.db.prepare('SELECT * FROM home_versions WHERE page_id = ? ORDER BY id DESC').all(pageId).map(homeVersionFromRow);
  }

  /** The design a version belongs to. Version numbers are never reused, across designs too. */
  homeVersionDesign(id: number): string | null {
    const row = this.db.prepare('SELECT page_id FROM home_versions WHERE id = ?').get(id);
    return row ? String(row.page_id) : null;
  }

  /** A new version becomes the page at once. Fails if someone else changed the page since `basedOn`. */
  homeAdd(pageId: string, version: HomeVersionInput): HomeVersionRow {
    return this.atomically(() => {
      if (!this.homeDesign(pageId)) throw new Error('There is no design with that ID.');
      return this.homeAddVersion(pageId, version);
    });
  }

  private homeAddVersion(pageId: string, version: HomeVersionInput): HomeVersionRow {
    if (this.homePage(pageId).currentVersion !== version.basedOn) throw new HomeConflict();
    const added = this.db.prepare('INSERT INTO home_versions(page_id, source, author, label, based_on, after_reading, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(pageId, version.source, version.author, version.label, version.basedOn, Number(version.afterReading), new Date().toISOString());
    const id = Number(added.lastInsertRowid);
    this.homePoint(pageId, id);
    // Pages someone wrote are capped by count. A pinned one stays, as does what's showing and what Undo would go back to.
    // Choosing a theme is only kept for Undo, a few steps back, and never counts against the pages someone wrote, so
    // switching themes can't push one of those out.
    const beyond = (which: string, keep: number) => this.db.prepare(`SELECT id FROM home_versions WHERE page_id = ? AND pinned = 0 AND ${which} AND id NOT IN (?, ?) ORDER BY id DESC LIMIT -1 OFFSET ?`).all(pageId, id, version.basedOn ?? id, keep).map(row => Number(row.id));
    const old = [...beyond("author != 'starter'", version.keep), ...beyond("author = 'starter'", THEME_STEPS_KEPT)];
    for (const gone of old) {
      this.db.prepare('UPDATE home_versions SET based_on = NULL WHERE page_id = ? AND based_on = ?').run(pageId, gone);
      this.db.prepare('DELETE FROM home_versions WHERE page_id = ? AND id = ?').run(pageId, gone);
    }
    return this.homeVersion(pageId, id)!;
  }

  homeDesigns(): HomeDesignRow[] {
    return this.db.prepare('SELECT * FROM home_designs ORDER BY created_at, page_id').all().map(row => ({ id: String(row.page_id), name: String(row.name), createdAt: String(row.created_at) }));
  }

  homeDesign(pageId: string): HomeDesignRow | null {
    const row = this.db.prepare('SELECT * FROM home_designs WHERE page_id = ?').get(pageId);
    return row ? { id: String(row.page_id), name: String(row.name), createdAt: String(row.created_at) } : null;
  }

  /** A new design starts with a stored version, so a version number always says which design it is. */
  homeDesignAdd(pageId: string, name: string, first: Omit<HomeVersionInput, 'basedOn'>): HomeVersionRow {
    return this.atomically(() => {
      this.db.prepare('INSERT INTO home_designs(page_id, name, created_at) VALUES (?, ?, ?)').run(pageId, name, new Date().toISOString());
      return this.homeAddVersion(pageId, { ...first, basedOn: null });
    });
  }

  homeDesignRename(pageId: string, name: string): void {
    this.db.prepare('UPDATE home_designs SET name = ? WHERE page_id = ?').run(name, pageId);
  }

  /** Everything a design had: its versions, how it last drew, and where it put each day's items. Library items aren't touched. Run it inside `atomically`. */
  homeDesignRemove(pageId: string): void {
    for (const table of ['home_versions', 'home_pages', 'home_fills', 'home_designs']) this.db.prepare(`DELETE FROM ${table} WHERE page_id = ?`).run(pageId);
  }

  /** Moving this deletes nothing, which is what makes Undo safe. It also forgets how the last draw went. */
  homePoint(pageId: string, version: number | null): void {
    this.db.prepare(`INSERT INTO home_pages(page_id, current_version) VALUES (?, ?)
      ON CONFLICT(page_id) DO UPDATE SET current_version = excluded.current_version, draw_version = NULL, draw_started_at = NULL, refused_version = NULL, refused_reason = NULL`).run(pageId, version);
  }

  homeDrawStarted(pageId: string, version: number | null): void {
    this.db.prepare(`INSERT INTO home_pages(page_id, draw_version, draw_started_at) VALUES (?, ?, ?)
      ON CONFLICT(page_id) DO UPDATE SET draw_version = excluded.draw_version, draw_started_at = excluded.draw_started_at`).run(pageId, version ?? 0, new Date().toISOString());
  }

  homeDrawFinished(pageId: string, refused: { version: number; reason: string } | null): void {
    this.db.prepare(`INSERT INTO home_pages(page_id, refused_version, refused_reason) VALUES (?, ?, ?)
      ON CONFLICT(page_id) DO UPDATE SET draw_version = NULL, draw_started_at = NULL, refused_version = excluded.refused_version, refused_reason = excluded.refused_reason`).run(pageId, refused?.version ?? null, refused?.reason ?? null);
  }

  /** Whatever the row holds, which the core cleans, because a row is never trusted. */
  homeFill(pageId: string, date: string): unknown {
    const row = this.db.prepare('SELECT assignments FROM home_fills WHERE page_id = ? AND date = ?').get(pageId, date);
    if (!row) return null;
    try { return JSON.parse(String(row.assignments)); } catch { return null; }
  }

  homeSaveFill(pageId: string, date: string, assignments: Record<string, string[]>, keepAfter: string): void {
    this.db.prepare('INSERT INTO home_fills(page_id, date, assignments) VALUES (?, ?, ?) ON CONFLICT(page_id, date) DO UPDATE SET assignments = excluded.assignments').run(pageId, date, JSON.stringify(assignments));
    this.db.prepare('DELETE FROM home_fills WHERE page_id = ? AND date < ?').run(pageId, keepAfter);
  }

  /** Every design's, because they all place the same day's selection. */
  homeClearFills(date: string): void {
    this.db.prepare('DELETE FROM home_fills WHERE date = ?').run(date);
  }

  /** The items in every selection stored for these dates. */
  selectedIdsBetween(from: string, to: string): string[] {
    return this.db.prepare('SELECT selection FROM daily_editions WHERE date BETWEEN ? AND ?').all(from, to)
      .flatMap(row => (JSON.parse(String(row.selection)) as EditionSelection).items.map(item => item.id));
  }

  dailySelection(date: string): EditionSelection | null {
    const row = this.db.prepare('SELECT selection FROM daily_editions WHERE date = ?').get(date);
    return row ? JSON.parse(String(row.selection)) as EditionSelection : null;
  }

  saveDailySelection(date: string, selection: EditionSelection, rebuild: boolean): EditionSelection {
    const conflict = rebuild ? 'DO UPDATE SET selection = excluded.selection' : 'DO NOTHING';
    this.db.prepare(`INSERT INTO daily_editions(date, selection) VALUES (?, ?) ON CONFLICT(date) ${conflict}`)
      .run(date, JSON.stringify(selection));
    // Concurrent first readers share whichever selection was committed first.
    return this.dailySelection(date)!;
  }

  selectedItems(ids: string[]): Map<string, Item> {
    const statement = this.db.prepare(`SELECT ${ITEM_COLUMNS} FROM items i
      JOIN sources s ON s.id = i.source_id WHERE i.id = ? AND s.enabled = 1`);
    const items = new Map<string, Item>();
    for (const id of ids) {
      const row = statement.get(id);
      if (row) items.set(id, itemFromRow(row));
    }
    return items;
  }
}
