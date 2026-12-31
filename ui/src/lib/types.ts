export type { CitedItem, FullTextMode, InboxEvent, InboxPage, InboxRefresh, ItemFetchTextResult, Person, PeoplePage, SearchLink, SourceFetchTextResult, ThreadNode, ThreadView, PostDetails, PostLink, PostMedia, PostPerson, Item, ItemText, ItemPage, EditionItem, DailyEdition, Page, SyncResult, RefreshFailure, RefreshProgress, RefreshRun, RefreshRunDetail, RefreshScope, RefreshStartedBy, RefreshStep, AccountReconcileResult, KeysStatus, HomeDesignList, HomePageNode, HomeSchedule, HomeMore, HomeVersion, HomeView, OnboardingKind, OnboardingState, OnboardingStepId, OnboardingView } from '../../../src/core/types.ts';
import type { AccountReconciliationStatus, AccountStatus, EditionItem, CitedItem, Item, Page, RefreshRunDetail, SearchLink, SyncResult } from '../../../src/core/types.ts';
import type { ActivityNow, AnswerTiming } from '../../../src/core/agent-activity.ts';

export type PublicSource = import('../../../src/core/types.ts').SourceView;
export type Status = import('../../../src/core/types.ts').LibraryStatus & { syncing: boolean };
export type Account = AccountStatus & { redirectUri: string; onThisComputer: boolean };

export interface ConnectionRequirement { id: string; label: string; setupUrl: string; configured: boolean; required: boolean }
export interface ConnectionPlan {
  status: 'ready' | 'needs_input';
  message: string;
  source?: { connectorId: string; name: string; config: Record<string, unknown> };
  requirements: ConnectionRequirement[];
  choices?: { label: string; input: string; kind: string }[];
}
export interface ConnectorInfo {
  id: string;
  name: string;
  description: string;
  credentials: { id: string; label: string; description: string; setupUrl: string; required: boolean; configured: boolean }[];
}
export interface BlueskyStatus {
  provider: 'bluesky';
  connected: boolean;
  account?: { id: string; username: string; name: string };
  followingCount: number;
  includedSources: number;
  reconciliation: AccountReconciliationStatus;
}
export interface MastodonStatus {
  provider: 'mastodon';
  connected: boolean;
  account?: { id: string; username: string; name: string };
  followingCount: number;
  includedSources: number;
  reconciliation: AccountReconciliationStatus;
}
export interface XSettings { enabled: boolean; dailyBudgetCents: number; favorites: string[]; interests: string[]; mutedWords: string[] }
export interface XPerson { id: string; name: string; enabled: boolean; weight: number; username: string; avatarUrl?: string }
export interface XFeedPage extends Page<EditionItem> {
  account: AccountStatus;
  people: XPerson[];
  settings: XSettings;
  settingsRevision?: string;
  budget: { usedOrReservedCents: number; limitCents: number; remainingPosts: number; accountingUnavailable?: boolean };
  lastCheckedAt: string | null;
  /** When collection was last tried, which `lastError` belongs to. */
  lastAttemptAt: string | null;
  lastError: string | null;
}
export interface XRefreshResult { status: string; reason?: string; inserted?: number; fetched?: number; error?: string }
export interface ServerInfo {
  version: string | null;
  apiVersion: string;
  contractVersion: string;
  capabilities: string[];
  tailscaleOrigin: string | null;
  tailscaleUserLocked?: boolean;
  startedAt?: string;
  schedule: { hours: number[]; running: boolean; nextRunAt: string | null; lastRunAt: string | null; lastOk: boolean | null; offlineSince?: string | null } | null;
}
export interface ServerStatus {
  state: 'starting' | 'restoring' | 'running' | 'stopped' | 'failed';
  port: number;
  url: string;
  dataDir: string | null;
  error: 'port_in_use' | 'startup_failed' | 'library_damaged' | 'disk_full' | 'library_in_use' | 'library_no_access' | 'startup_timeout' | 'missing_binary' | 'crashed' | null;
  errorDetail?: string | null;
  version: string;
}
/** The server as a background service, which the system starts and keeps running without the app. */
export interface BackgroundServer {
  state: 'unavailable' | 'off' | 'on' | 'needs_approval';
  /** Whether it's the server this window is using. It can be on without that, when it couldn't start. */
  inUse: boolean;
}
export interface UpdateState {
  status: 'idle' | 'checking' | 'up_to_date' | 'available' | 'downloading' | 'installing' | 'error';
  currentVersion: string;
  version: string | null;
  notes: string | null;
  downloaded: number;
  total: number | null;
  error: string | null;
}
export interface HostSettings {
  port: number;
  tailnetPort: number;
  tailscaleOrigin: string | null;
  tailscaleOnlySelf?: boolean;
  tailscaleUserLogin?: string | null;
  refreshEnabled: boolean;
  refreshHours: number[];
  keepRunning: boolean;
  agentCliPaths: { claude: string | null; codex: string | null; grok: string | null };
  podcastTools: { ffmpeg: string | null; ffprobe: string | null; whisper: string | null; model: string | null };
  /** The mic beside a message box: a Whisper model's file name in the models folder, and a language code. Null picks for you. */
  voiceInput?: VoiceInputChoice;
}
export interface VoiceInputChoice { model: string | null; language: string | null }
/** What the shell says about voice input. Only the app's own window gets it. */
export interface VoiceStatus {
  /** A model is there, and the processor can run Whisper. */
  available: boolean;
  processor: boolean;
  modelsFolder: string;
  models: { name: string; bytes: number }[];
  chosen: string | null;
  model: string | null;
  language: string | null;
  microphone: 'granted' | 'denied' | 'restricted' | 'undetermined' | 'unknown';
  gpu: boolean;
}
export interface VoiceText { text: string; heard: 'speech' | 'quiet' | 'silent'; seconds: number; transcribeMs: number }
export interface AgentCliStatus {
  id: 'claude' | 'codex' | 'grok';
  name: string;
  installed: boolean;
  path: string | null;
  pathSource: 'configured' | 'found' | null;
  version: string | null;
  signedIn: boolean | null;
  method: 'subscription' | 'apiKey' | 'other' | null;
  plan: string | null;
  problem: 'not_found' | 'configured_missing' | 'not_runnable' | 'timed_out' | null;
  loginCommand: string;
  installUrl: string;
  /** How it was installed, from where its program really is. Null when the app doesn't recognize it. */
  installedBy: 'npm' | 'native' | 'homebrew' | null;
  /** This version passed the app's review, which makes no model request. */
  reviewed: boolean;
  /** This version passed the owner's real-model check too. */
  checked: boolean;
  /** Set when this version is below one known not to work, with why. */
  broken: { below: string; reason: string } | null;
  /** Its releases from npm, or null before the first check. */
  releases: CliReleases | null;
}
export interface CliRelease { version: string; publishedAt: string; reviewed: boolean }
export interface CliReleases {
  checkedAt: string | null;
  problem: string | null;
  allowed: CliRelease | null;
  newest: (CliRelease & { allowedFrom: string | null }) | null;
  update: { version: string; reviewed: boolean; command: string | null; pinned: boolean } | null;
}
export interface AgentCliReport { available: boolean; checkedAt: string | null; items: AgentCliStatus[] }
/** Where transcription's programs and model are on this computer, and the models in the models folder. */
export interface TranscriptionTools { available: boolean; ffmpeg: string | null; ffprobe: string | null; whisper: string | null; model: string | null; chosenModel: string | null; modelsFolder: string; catalog?: { id: string; label: string; name: string; bytes: number }[]; models: { name: string; path: string; bytes: number }[] }
export interface TailscaleStatus {
  installed: boolean;
  connected: boolean;
  backendState: string | null;
  hostName: string | null;
  userLogin?: string | null;
  origin: string | null;
  served: boolean;
  conflict: boolean;
  conflictTarget?: string | null;
  conflictKind?: 'https' | 'http' | 'tcp' | null;
  funnel: boolean;
}
export interface CatalogEntry {
  id: string;
  section: string;
  connectorId: string;
  name: string;
  description: string;
  config: Record<string, unknown>;
  hasIcon: boolean;
  added: boolean;
}
export interface OnlineDirectory { kind: 'podcast' | 'youtube'; provider: string; noun: string; section: string; categories: string[]; charts: boolean }
export interface Catalog { sections: { id: string; title: string; items: CatalogEntry[] }[]; online: OnlineDirectory[] }

export interface AgentRuntimeStatus {
  id: string;
  name: string;
  provider: string;
  dataUrl: string;
  ready: boolean;
  version: string | null;
  method: 'subscription' | 'apiKey' | 'other' | null;
  plan: string | null;
  versionChecked: boolean;
  problem: string | null;
}

export interface KeyProvider { id: string; name: string; company: string; description: string; use: string; credentialId: string; setupUrl: string; price: string; configured: boolean; updatedAt?: string; unreadable?: boolean; planned?: boolean }
/** What a company answered about a saved key. The message comes from the core. */
export interface KeyCheck { id: string; outcome: 'works' | 'refused' | 'no_credit' | 'limited' | 'unavailable' | 'unclear'; message: string; checkedAt: string }
export interface AgentStatus { available: boolean; busy: boolean; activeChatId?: string; activeMessageId?: string; readable: string[]; runtimes: AgentRuntimeStatus[] }
export interface LocalModelProbe { reachable: boolean; models: string[]; problem: string | null; checkedAt: string | null }
export type LocalModelSearchProvider = 'brave' | 'firecrawl' | 'perplexity' | 'claude' | 'codex';
export interface LocalModelSearchProviderOption { id: LocalModelSearchProvider; name: string; price: string }
export interface LocalModelConfig { configured: boolean; baseUrl: string | null; endpointId?: string | null; defaultModel: string | null; searchProvider: LocalModelSearchProvider | null; configuredSearchProviders: LocalModelSearchProviderOption[]; apiKeyConfigured: boolean; apiKeyUnreadable?: boolean; status: LocalModelProbe }
export interface LocalModelTestResult { ok: boolean; message: string; models: string[]; checkedAt: string }

export type SectionFilter = { query?: string; unread?: boolean; favorite?: boolean; connectorId?: string };
export type AgentImageSlot = import('../../../src/core/types.ts').AgentImageSlot;
export type AgentScope = { kind: 'item'; itemId: string; wholeArticle?: true; imageSlot?: AgentImageSlot } | { kind: 'section'; section: string; filter?: SectionFilter } | { kind: 'home' };

export interface PageError { kind: 'certificate' | 'load'; title: string; detail: string }
/**
 * `reader` says whether the pane shows reading mode, and `load` changes each time a page starts loading. `canGoBack` and
 * `canGoForward` are the page's own history within this visit, which began when a page was opened from somewhere else
 * in the app. `historyKnown` says the shell can tell, so the window's arrows can move the page first. Where it can't
 * (Windows), the page keeps arrows of its own.
 */
export interface PageState { url: string | null; title: string | null; loading: boolean; notice: string | null; error: PageError | null; reader: boolean; load: number; canGoBack: boolean; canGoForward: boolean; historyKnown: boolean }
export interface OpenPageChange { address: string }
export interface DirectorySearchChange { query: string; kind: OnlineDirectory['kind'] }
/** A podcast or channel the agent named, for an add button. Nothing is looked up until it's clicked. */
export type SuggestedShow = import('../../../src/core/types.ts').SuggestedShow;
export type AnswerHelp = import('../../../src/core/types.ts').AnswerHelp;
export type StopAsking = import('../../../src/core/types.ts').StopAsking;
export interface FeedSearchResult { id: string; name: string; author?: string; genre?: string; episodes?: number; description?: string; feedUrl: string | null; connectorId: string; added: boolean; sourceId?: string }
export interface DirectorySearchResult { provider: string; kind: DirectorySearchChange['kind']; noun: string; items: FeedSearchResult[]; fallbackCountry?: string }
export interface DirectoryTopResult extends DirectorySearchResult { genre: string | null }
export type DirectoryAddResult = { status: 'added'; existing: boolean; source: PublicSource } | { status: 'refused'; message: string };
/** A web search result that looks like an RSS or Atom feed, stored with the answer. The core reads it before adding it, and adds only a real feed. */
export interface SearchFeed { title: string; url: string }
export type SearchFeedAddResult = { status: 'added'; existing: boolean; source: PublicSource; itemsCollected?: number } | { status: 'refused'; message: string };
export interface AppSettingsChange { refreshEnabled?: boolean; keepRunning?: boolean; theme?: 'system' | 'light' | 'dark'; textSize?: 80 | 90 | 100 | 110 | 125 | 150 | 175 | 200 }

export type UiNavView = 'home' | 'today' | 'everything' | 'saved' | 'podcasts' | 'youtube' | 'people' | 'agent' | 'automations' | 'connections' | 'settings' | 'source' | 'folder';
export type UiWindowAction =
  | { ui: 'open_item'; id: string; seconds?: number }
  | { ui: 'show_items'; title: string; ids: string[] }
  | { ui: 'open_note'; id: string }
  | { ui: 'open_view'; view: UiNavView; sourceId?: string; folder?: string; settingsSection?: string }
  | { ui: 'appearance'; theme?: 'system' | 'light' | 'dark'; textSize?: 80 | 90 | 100 | 110 | 125 | 150 | 175 | 200 };

export interface ConfirmationCard { markerUndo?: { id: string; batch: string }; id: string; digest: string; level: 'one_click' | 'review' | 'outbound' | 'cost' | 'send' | 'removes'; title: string; changes: string[]; windowChange: AppSettingsChange | OpenPageChange | DirectorySearchChange | UiWindowAction | null; afterReading: boolean; stopAsking?: StopAsking; expiresAt: string; status?: 'open' | 'working' | 'applied' | 'declined' | 'failed' | 'expired'; outcome?: string | null }

export interface AgentModel { id: string; name: string; description: string | null; isDefault: boolean }
export interface AgentModels { runtime: string; available: boolean; items: AgentModel[] }
export interface AutomationRun { chatId: string; automationId: string; name: string; startedAt: string; updatedAt: string; failed: boolean; waiting: number }
export type ChatOrigin = import('../../../src/core/types.ts').ChatOrigin;
export type ChatContext = import('../../../src/core/types.ts').ChatContext;
/** `origin` says where a chat began, `context` which story or section it is about, and `waiting` how many of its cards are still open. */
export interface AgentChat { id: string; title: string; named: boolean; runtime: string | null; model: string | null; archived: boolean; messageCount: number; automationId?: string; origin: ChatOrigin; context?: ChatContext; waiting: number; createdAt: string; updatedAt: string }
/** A request the person saved, and when the agent runs it. Each run is a chat. */
export type AutomationTarget = 'chat' | 'home' | 'note';
export type AutomationWindow = 'sinceLastRun' | 'today' | 'yesterday' | 'past7Days';
export type AutomationConnector = 'rss' | 'podcast' | 'youtube' | 'x' | 'bluesky' | 'mastodon' | 'saved-page';
export interface AutomationScope {
  folders?: string[];
  sourceIds?: string[];
  connectors?: AutomationConnector[];
  savedOnly?: boolean;
  unreadOnly?: boolean;
  window?: AutomationWindow;
  skipIfEmpty?: boolean;
}
export interface Automation { id: string; name: string; instruction: string; podcastShows?: string[]; target: AutomationTarget; model?: string | null; scope?: AutomationScope | null; destinationNoteId?: string | null; lastNoteId?: string | null; hours: number[]; days: number[]; enabled: boolean; runtime: string | null; lastRunAt: string | null; lastSuccessAt?: string | null; lastChatId: string | null; lastError: string | null; createdAt: string; updatedAt: string; nextRunAt: string | null; running: boolean; waiting: number; runs: number; localModelEndpointMismatch?: boolean; localModelEndpointId?: string | null }
export interface ItemReferences {
  notes: { id: string; title: string; updatedAt: string }[];
  chats: { id: string; title: string; origin: ChatOrigin; updatedAt: string }[];
}
/** `scheduled` is false where the app's own schedule is off, so nothing runs by itself. */
export interface AutomationList { items: Automation[]; scheduled: boolean }
export type ChatCitation = import('../../../src/core/types.ts').AgentCitation & { available: boolean };
export interface ChatMessage { id: string; seq: number; role: 'user' | 'assistant'; text: string; scope?: AgentScope | null; citations: ChatCitation[]; tools?: { name: string; status: string }[]; proposals: ConfirmationCard[]; feeds?: SearchFeed[]; links?: SearchLink[]; shows?: SuggestedShow[]; help?: AnswerHelp[]; complete: boolean; readUntrusted?: boolean; chosen?: boolean; hasSideEffects?: boolean; error: string | null; createdAt: string; timing?: AnswerTiming }
export interface ChatSearchHit { kind: 'title' | 'message' | 'proposal'; chatId: string; chatTitle: string; archived: boolean; messageId: string | null; proposalId: string | null; role: 'user' | 'assistant' | null; createdAt: string; snippet: string; highlights: [number, number][] }
export interface Note { id: string; title: string; body: string; createdBy: 'person' | 'agent'; createdAt: string; updatedAt: string; hasAudio?: boolean }
export interface NoteAudioMeta { noteId: string; provider: 'openai' | 'elevenlabs'; voice: string; model?: string; mime: 'audio/mpeg' | 'audio/wav'; bytes: number; chars: number; generatedAt: string }
export interface NoteAudioPreview { chars: number; maxChars: number; truncated: boolean; cost: string; digest: string; voice: string; model?: string }
export interface NoteAudioStatus { audio: NoteAudioMeta | null; providers: ('openai' | 'elevenlabs')[]; previews?: Partial<Record<'openai' | 'elevenlabs', NoteAudioPreview>> }
export type ReadAloudProvider = 'system' | 'openai' | 'elevenlabs';
export type CloudSpeechProvider = 'openai' | 'elevenlabs';
export interface SpeechVoiceOption { id: string; name: string; detail?: string; category?: string }
export interface SpeechModelOption { id: string; name: string; detail?: string; costMultiplier: number; maxChars?: number }
export interface SpeechSettingsView {
  provider: ReadAloudProvider;
  openaiVoice: string;
  elevenlabsVoice: string;
  elevenlabsVoiceName: string | null;
  elevenlabsModel: string;
  elevenlabsModelCostMultiplier: number;
  speed: number;
  skipConfirmation: boolean;
  providers: CloudSpeechProvider[];
  openaiVoices: SpeechVoiceOption[];
  elevenlabsPresets: SpeechVoiceOption[];
  elevenlabsModelPresets: SpeechModelOption[];
  pricing: { system: string; openai: string; elevenlabs: string };
}
export interface SpeechVoicesResult { provider: CloudSpeechProvider; voices: SpeechVoiceOption[]; fetchedFromAccount: boolean }
export interface SpeechModelsResult { provider: CloudSpeechProvider; models: SpeechModelOption[]; fetchedFromAccount: boolean }
export interface SpeechPreview { provider: CloudSpeechProvider; voice: string; model?: string; chars: number; maxChars: number; truncated: boolean; cost: string; digest: string }
/** A backup as the shell lists it, without opening the library. */
export interface OwnBackup { name: string; bytes: number; createdAt: string; automatic?: boolean }
export interface BackupFile { kind: 'library' | 'chats'; name: string; path: string; bytes: number; createdAt: string; automatic?: boolean }
export interface BackupSettings { schedule: 'off' | 'daily' | 'weekly'; keep: number; copyTo: string | null; lastAutoAt: string | null; lastAutoError: string | null }
export interface AgentSending {
  x: { allowed: boolean; connected: boolean; username?: string; fullAccess: boolean; allowance: { limitCents: number; usedOrReservedCents: number } | null; attemptedToday: number; dailyLimit: number };
  bluesky: { allowed: boolean; appPassword: boolean; connected: boolean; username?: string; attemptedToday: number; dailyLimit: number };
  mastodon: { allowed: boolean; accessToken: boolean; connected: boolean; username?: string; instance?: string; attemptedToday: number; dailyLimit: number };
}
export interface AgentSharing { items: { id: string; name: string; shared: boolean }[] }
export interface AgentWebSearchSettings { skipConfirmation: boolean; skipBrowserConfirmation?: boolean }

export type ConfirmationOutcome =
  | { status: 'applied'; title: string; detail?: string; continuationMessageId?: string; podcastsChanged?: true; queueChanged?: true; audioNoteId?: string; notesChanged?: true; item?: Item; removed?: { itemId?: string; sourceId?: string } }
  | { status: 'declined'; title: string }
  | { status: 'failed'; message: string; localFailure?: true }
  | { status: 'unavailable'; message: string; retryable?: true };

/** Someone offered after an @ in a message to the agent. `mention` is what the core says to write, so it can only mean them. */
export interface PersonMention { id: string; network: 'x' | 'bluesky' | 'mastodon'; name: string; handle: string | null; avatar: boolean; favorite: boolean; mention: string }

/** A change the agent made with no card, and what takes it back. The server forgets it after an hour, or when it restarts. */
export interface QuickChange { id: string; text: string; undone?: boolean; problem?: string }

export type AgentEvent =
  | { type: 'started'; chatId: string; messageId: string; runtime: string }
  | { type: 'text'; text: string }
  | { type: 'progress'; text: string }
  | { type: 'tool'; name: string; status: 'ok' | 'pending' | 'refused' | 'error'; readUntrusted?: boolean; sideEffect?: boolean }
  | { type: 'search'; search: DirectorySearchChange }
  | { type: 'page'; page: OpenPageChange }
  | { type: 'ui'; action: UiWindowAction }
  | { type: 'feeds'; feeds: SearchFeed[] }
  | { type: 'links'; links: SearchLink[] }
  | { type: 'undo'; undo: QuickChange }
  | { type: 'replies'; replies: string[] }
  | { type: 'shows'; shows: SuggestedShow[] }
  | { type: 'help'; help: AnswerHelp[] }
  | { type: 'proposal'; proposal: ConfirmationCard }
  | { type: 'citations'; items: CitedItem[]; text?: string }
  | { type: 'error'; code: string; message: string }
  | ({ type: 'activity' } & ActivityNow)
  | { type: 'timing'; timing: AnswerTiming }
  | { type: 'done'; readUntrusted?: boolean };
export interface Device { id: string; name: string; canApprove: boolean; createdAt: string; lastUsedAt: string | null; scopes: string[] | null }
/** A device asking to sign in, waiting for an answer on this computer. */
export interface SignInRequest { id: string; name: string; client: string; scopes: { id: string; words: string }[]; checkCode: string; from: string; createdAt: string; expiresAt: string }
export interface QrLoginStart { ticket: string; expiresAt: string; scopes: string[]; name: string | null }
export interface QrLoginStatus { expiresAt: string; scopes: string[]; name: string | null }
export interface Devices { items: Device[]; pairing: { expiresAt: string; canApprove: boolean } | null; qrLogin?: QrLoginStatus | null }
export interface DevicePairing { code: string; expiresAt: string; canApprove: boolean }
export interface SourceRemoval { sourceId: string; removes: number; saved: number; backupFirst: boolean; paidPosts: boolean; managedBy: string | null }
export type Keep = 'all' | number;
export interface ItemTotals { items: number; saved: number; bytes: number; oldestAt: string | null }
export interface SectionRetention { id: SectionSchedule['id']; keep: Keep | null; effectiveKeep: Keep; from: 'section' | 'default'; sourcesWithOwn?: number; stored: ItemTotals }
export interface RetentionStatus {
  default: { keep: Keep };
  sections: SectionRetention[];
  storage: { fileBytes: number; freeBytes: number; items: number; saved: number; backups: number; backupBytes: number };
  lastSweep: { at: string; removed: number; failed?: boolean } | null;
}
export interface SourceRetention { sourceId: string; section: string; keep: Keep | null; effectiveKeep: Keep; inheritedKeep: Keep; from: 'source' | 'section' | 'default'; shared: boolean; stored: ItemTotals }
export interface RetentionPreview { before: Keep; after: Keep; keepsLess: boolean; removes: number; backupFirst: boolean; paidPosts: boolean }
export interface SectionSchedule { id: 'rss' | 'podcast' | 'youtube' | 'x' | 'bluesky' | 'mastodon'; hours: number[] | null; effectiveHours: number[]; from: 'section' | 'default'; nextAt: string | null; sourcesWithOwn?: number; xMostPerDayMicros?: number; postsPerCheck?: number }
export interface Schedules { default: { hours: number[]; nextAt: string | null }; sections: SectionSchedule[]; runningCost?: string[] }
export type ScheduledJob =
  | { kind: 'refresh'; hours: number[]; nextAt: string | null }
  | { kind: 'section'; section: SectionSchedule['id']; hours: number[]; from: 'section' | 'default'; nextAt: string | null }
  | { kind: 'source'; sourceId: string; name: string; section: string; hours: number[]; nextAt: string | null }
  | { kind: 'downloads'; sourceId: string; name: string; hours: number[]; nextAt: string | null }
  | { kind: 'follows'; provider: 'x' | 'youtube' | 'bluesky' | 'mastodon'; everyHours: number; lastAt: string | null; nextAt: string | null; stopped: 'x_collection_off' | 'x_schedule_off' | null }
  | { kind: 'cleanup'; lastAt: string | null; nextAt: string | null }
  | { kind: 'home'; at: string; design: string; name: string; showing: boolean; nextAt: string };
export interface ScheduleOverview { scheduled: boolean; items: ScheduledJob[] }
/** `run` is the refresh as the log keeps it, for a section or everything. */
export interface SyncResponse { outcome?: 'idle' | 'complete' | 'partial' | 'failed'; ok: boolean; offline?: boolean; items: SyncResult[]; failures: SyncResult[]; run?: RefreshRunDetail | null }
export interface SourceSchedule { sourceId: string; section: string; hours: number[] | null; effectiveHours: number[]; inheritedHours: number[]; from: 'source' | 'section' | 'default'; shared: boolean; nextAt: string | null }
