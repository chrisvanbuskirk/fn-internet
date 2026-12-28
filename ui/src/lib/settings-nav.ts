/**
 * Navigation, deep-links, and instant search index for the unified Settings modal.
 * Kept pure (no React or DOM imports) so unit tests can exercise every route and search query directly.
 */

export type SettingsSection =
  | 'general'
  | 'home'
  | 'podcasts'
  | 'library'
  | 'agent'
  | 'providers'
  | 'account-x'
  | 'account-youtube'
  | 'account-bluesky'
  | 'account-mastodon'
  | 'devices'
  | 'server';

export type SettingsGroupId = 'app' | 'agent-accounts' | 'system';

export interface SettingsNavGroup {
  id: SettingsGroupId;
  label: string;
}

export interface SettingsNavItem {
  id: SettingsSection;
  group: SettingsGroupId;
  label: string;
  subtitle: string;
  keywords: readonly string[];
}

export interface SettingsSearchEntry {
  section: SettingsSection;
  label: string;
  description: string;
  keywords: readonly string[];
  anchor?: string;
}

export interface SettingsSearchHit {
  section: SettingsSection;
  sectionLabel: string;
  groupLabel: string;
  label: string;
  description: string;
  anchor?: string;
}

export interface SearchableSource {
  id: string;
  name: string;
  connectorId: string;
  enabled: boolean;
  folder?: string | null;
  lastError?: string | null;
}

export interface SourceSearchHit {
  sourceId: string;
  label: string;
  kindLabel: string;
  description: string;
}

export const SETTINGS_GROUPS: readonly SettingsNavGroup[] = [
  { id: 'app', label: 'App' },
  { id: 'agent-accounts', label: 'Agent & Accounts' },
  { id: 'system', label: 'System' },
];

export const SETTINGS_ITEMS: readonly SettingsNavItem[] = [
  {
    id: 'general',
    group: 'app',
    label: 'General',
    subtitle: 'Appearance, color themes, font, text size, read aloud, and startup',
    keywords: ['appearance', 'theme', 'dark', 'light', 'system', 'auto', 'color', 'palette', 'accent', 'serif', 'typeface', 'font', 'text size', 'zoom', 'read aloud', 'speech', 'voice', 'voices', 'tts', 'listen', 'login', 'autostart', 'background', 'tray', 'menu bar'],
  },
  {
    id: 'home',
    group: 'app',
    label: 'Home',
    subtitle: 'Themes and daily design schedule',
    keywords: ['home', 'themes', 'starter', 'design', 'schedule', 'newspaper', 'digest', 'morning', 'evening', 'layout'],
  },
  {
    id: 'podcasts',
    group: 'app',
    label: 'Podcasts',
    subtitle: 'Downloads, playback, Whisper, and FFmpeg',
    keywords: ['podcasts', 'audio', 'downloads', 'storage', 'playback', 'speed', 'silence', 'voice boost', 'chapters', 'sponsor', 'transcripts', 'whisper', 'ffmpeg', 'ffprobe', 'model', 'huggingface'],
  },
  {
    id: 'library',
    group: 'app',
    label: 'Refresh & Storage',
    subtitle: 'Refresh hours, retention, folder, and backups',
    keywords: ['refresh', 'schedule', 'hours', 'sync', 'storage', 'keep', 'retention', 'cleanup', 'library', 'folder', 'database', 'sqlite', 'backup', 'export', 'restore'],
  },
  {
    id: 'agent',
    group: 'agent-accounts',
    label: 'Agent',
    subtitle: 'Agent CLIs, local models, web search, and sharing',
    keywords: ['agent', 'ai', 'cli', 'claude', 'codex', 'grok', 'local', 'local model', 'tailscale', 'lm studio', 'ollama', 'qwen', 'gemma', 'web search', 'search', 'brave', 'perplexity', 'firecrawl', 'shared', 'sharing', 'permissions', 'program', 'path', 'binary', 'sign in', 'update'],
  },
  {
    id: 'providers',
    group: 'agent-accounts',
    label: 'API Providers',
    subtitle: 'Keys for search, reading, speech, and models',
    keywords: ['providers', 'api', 'key', 'keys', 'anthropic', 'openai', 'brave', 'firecrawl', 'perplexity', 'elevenlabs', 'web search', 'speech', 'test key'],
  },
  {
    id: 'account-x',
    group: 'agent-accounts',
    label: 'X',
    subtitle: 'Following feed, ranking, allowance, and agent',
    keywords: ['x', 'twitter', 'account', 'follows', 'allowance', 'spend', 'budget', 'favorites', 'ranking', 'topics', 'oauth'],
  },
  {
    id: 'account-youtube',
    group: 'agent-accounts',
    label: 'YouTube',
    subtitle: 'Account sync, Takeout import, and channels',
    keywords: ['youtube', 'video', 'channels', 'subscriptions', 'takeout', 'google', 'csv', 'api key', 'oauth'],
  },
  {
    id: 'account-bluesky',
    group: 'agent-accounts',
    label: 'Bluesky',
    subtitle: 'Profile follows, starter packs, and posting',
    keywords: ['bluesky', 'atproto', 'bsky', 'handle', 'follows', 'starter packs', 'app password', 'posting'],
  },
  {
    id: 'account-mastodon',
    group: 'agent-accounts',
    label: 'Mastodon',
    subtitle: 'Server, access token, follows, and posting',
    keywords: ['mastodon', 'fediverse', 'instance', 'server', 'access token', 'follows', 'mentions', 'posting'],
  },
  {
    id: 'devices',
    group: 'system',
    label: 'Remote Access & Devices',
    subtitle: 'Tailscale Serve, QR pairing, and phones',
    keywords: ['remote', 'tailscale', 'tailnet', 'serve', 'https', 'devices', 'iphone', 'ipad', 'mac', 'qr', 'pair', 'pairing', 'approve', 'revoke', 'token'],
  },
  {
    id: 'server',
    group: 'system',
    label: 'Server & About',
    subtitle: 'Saved keys, port, log, version, and updates',
    keywords: ['server', 'port', 'api', 'openapi', 'restart', 'logs', 'diagnostics', 'saved keys', 'keychain', 'credentials', 'plain files', 'security', 'about', 'version', 'updates', 'check for updates', 'install', 'release', 'privacy', 'terms', 'license'],
  },
];

export const SETTINGS_ENTRIES: readonly SettingsSearchEntry[] = [
  // General
  { section: 'general', label: 'Appearance', description: 'Auto, Light, or Dark theme', keywords: ['appearance', 'dark mode', 'light mode', 'theme', 'system', 'auto'], anchor: 'settings-appearance' },
  { section: 'general', label: 'Color theme', description: 'Backgrounds and accent color, one for each mode', keywords: ['color', 'colour', 'palette', 'accent', 'slate', 'paper', 'sepia', 'forest', 'plum'], anchor: 'settings-colors' },
  { section: 'general', label: 'Font', description: 'System, Serif, Rounded, or Mono', keywords: ['font', 'typeface', 'serif', 'rounded', 'mono', 'monospace'], anchor: 'settings-text' },
  { section: 'general', label: 'Text size', description: 'Zoom everything in the window (⌘+ / ⌘−)', keywords: ['font size', 'text size', 'scale', 'zoom', 'bigger', 'smaller', 'readability'], anchor: 'settings-text' },
  { section: 'general', label: 'Read aloud & voices', description: 'Free OS voices, OpenAI Realtime and ElevenLabs models and voices, speed, and confirmation toggle', keywords: ['read aloud', 'listen', 'audio', 'speech', 'tts', 'narration', 'voice', 'voices', 'elevenlabs', 'openai', 'realtime', 'gpt-realtime', 'system voice', 'preview', 'custom voice', 'voice id', 'model', 'models', 'flash', 'turbo', 'speed', 'cost', 'skip', 'confirm', 'confirmation', 'confirmations'], anchor: 'settings-read-aloud' },
  { section: 'general', label: 'Open at login & Keep running', description: 'Background startup and menu bar / tray behavior', keywords: ['autostart', 'startup', 'launch', 'login', 'close window', 'background', 'tray', 'menu bar'], anchor: 'settings-general' },
  { section: 'general', label: 'Setup guide', description: 'Run the guided setup for agent CLIs, OPML, YouTube, social accounts, and Home', keywords: ['setup', 'onboarding', 'guide', 'first run', 'wizard', 'import', 'opml', 'takeout', 'sections'], anchor: 'settings-setup' },

  // Home
  { section: 'home', label: 'Home themes', description: 'Choose or remix a starter Home design', keywords: ['home', 'theme', 'themes', 'layout', 'newspaper', 'broadsheet', 'editorial', 'sections', 'cards', 'starter', 'page', 'remix'], anchor: 'settings-home' },
  { section: 'home', label: 'Home schedule & designs', description: 'Switch Home designs by time of day and create, rename, or remove designs', keywords: ['home', 'morning', 'evening', 'schedule', 'designs', 'new design', 'rename', 'remove', 'undo', 'clock', 'time of day'], anchor: 'settings-home-schedule' },

  // Podcasts
  { section: 'podcasts', label: 'Podcast download schedule & limits', description: 'Default download hours, new episodes, transcripts, auto chapters, and audio storage ceiling', keywords: ['podcasts', 'downloads', 'hours', 'new episodes', 'latest', 'audio', 'gb', 'gib', 'mib', 'storage', 'ceiling', 'limit', 'defaults', 'episodes', 'transcripts', 'publisher', 'prefer local', 'chapters', 'auto chapters'], anchor: 'settings-podcasts-defaults' },
  { section: 'podcasts', label: 'Playback defaults', description: 'Speed, skip intro/outro, shorten silences, voice boost, and sponsor skipping', keywords: ['podcasts', 'playback', 'speed', 'skip intro', 'skip outro', 'intro', 'outro', 'silence', 'silences', 'shorten silences', 'trim', 'voice boost', 'volume', 'sponsor', 'sponsors', 'skip sponsors', 'ad breaks', 'ads', 'chapters', 'player'], anchor: 'settings-podcasts-playback' },
  { section: 'podcasts', label: 'Whisper models & FFmpeg', description: 'Download Whisper models and configure FFmpeg, ffprobe, and whisper-cli paths', keywords: ['whisper', 'ffmpeg', 'ffprobe', 'whisper-cli', 'transcribe', 'transcription', 'local', 'model', 'download', 'huggingface', 'paths', 'file locations', 'tools'], anchor: 'settings-podcasts-tools' },
  { section: 'podcasts', label: 'Podcasts refresh & retention', description: 'Section-wide feed refresh hours, collect now, and episode keep rules', keywords: ['podcasts', 'refresh', 'schedule', 'collect', 'keep', 'retention', 'shows', 'episodes'], anchor: 'settings-podcasts-section' },

  // Refresh & Storage
  { section: 'library', label: 'Default refresh schedule', description: 'Automatic collection hours for all sections', keywords: ['sync', 'refresh', 'collect', 'collection', 'hours', 'automatic', 'automatically', 'schedule', 'timer'], anchor: 'settings-refresh' },
  { section: 'library', label: 'Default storage & keep rules', description: 'How long items stay in your library before cleanup', keywords: ['storage', 'retention', 'keep', 'days', 'expire', 'cleanup', 'sweep', 'prune', 'delete', 'disk', 'size'], anchor: 'settings-storage' },
  { section: 'library', label: 'Websites refresh & retention', description: 'Refresh hours and keep rules for every website, in place of the defaults', keywords: ['websites', 'website', 'articles', 'rss', 'feeds', 'refresh', 'schedule', 'hours', 'keep', 'retention', 'delete', 'old', 'cleanup'], anchor: 'settings-websites' },
  { section: 'library', label: 'Library folder', description: 'Location of your SQLite database, sources, and items', keywords: ['library', 'folder', 'directory', 'location', 'path', 'data dir', 'sqlite', 'database', 'finder', 'reveal', 'open folder', 'sources', 'items'], anchor: 'settings-library' },
  { section: 'library', label: 'Library backups', description: 'Manual and automatic private backups, retention count, extra folder copy, and export', keywords: ['backup', 'backups', 'automatic', 'daily', 'weekly', 'icloud', 'external drive', 'copy to folder', 'snapshot', 'snapshots', 'archive', 'export', 'copy', 'restore'], anchor: 'settings-backups' },

  // Agent
  { section: 'agent', label: 'Agent CLIs (Claude Code, Codex, Grok Build)', description: 'Check sign-in status, subscription or API key method, update commands, and custom program paths', keywords: ['agent', 'ai', 'claude', 'claude code', 'codex', 'chatgpt', 'grok', 'cli', 'login', 'sign in', 'subscription', 'install', 'path', 'binary', 'program', 'version', 'releases', 'update'], anchor: 'settings-agent-clis' },
  { section: 'agent', label: 'Local or Tailscale model', description: 'Connect LM Studio, Ollama, llama.cpp, vLLM, or MLX on this computer or over Tailscale', keywords: ['local', 'model', 'tailscale', 'lan', 'loopback', 'lm studio', 'ollama', 'llama', 'mlx', 'vllm', 'qwen', 'gemma', 'self-hosted', 'openai', 'endpoint', 'server url', 'default model', 'api key', 'auth token', 'test connection', 'disconnect', 'agent'], anchor: 'settings-local-model' },
  { section: 'agent', label: 'Web search (Local models)', description: 'Default web search provider for local models (Brave, Perplexity, Firecrawl, Claude Code, or Codex)', keywords: ['search', 'web search', 'internet search', 'web', 'internet', 'local', 'model', 'tailscale', 'brave', 'perplexity', 'firecrawl', 'claude', 'claude code', 'codex', 'chatgpt', 'subscription', 'provider', 'default', 'ask in chat', 'confirmation', 'agent'], anchor: 'settings-local-model' },
  { section: 'agent', label: 'Web search confirmations', description: 'Skip confirmation cards for web searches you ask for, with prompt-injection and API cost trade-offs', keywords: ['search', 'web search', 'internet search', 'confirm', 'confirmation', 'confirmations', 'card', 'prompt', 'warning', 'skip', 'auto', 'reaches outside', 'agent', 'brave', 'perplexity', 'firecrawl', 'claude', 'codex'], anchor: 'settings-agent-web-search' },
  { section: 'agent', label: 'Browser open confirmations', description: 'Skip confirmation cards when asking the agent on this computer to open sites or pages in the built-in browser', keywords: ['browser', 'open', 'web', 'website', 'wikipedia', 'wiki', 'confirm', 'confirmation', 'confirmations', 'card', 'prompt', 'warning', 'skip', 'auto', 'reaches outside', 'agent'], anchor: 'settings-agent-web-search' },
  { section: 'agent', label: 'Shared with the agent', description: 'Choose which sections the on-board agent is allowed to read', keywords: ['agent', 'sharing', 'shared', 'privacy', 'readable', 'permissions', 'websites', 'podcasts', 'transcripts', 'saved links', 'bluesky', 'mastodon', 'youtube', 'x'], anchor: 'settings-agent-sharing' },

  // API Providers
  { section: 'providers', label: 'Anthropic API key', description: 'Use Claude Code with an Anthropic API key', keywords: ['providers', 'anthropic', 'claude', 'claude code', 'billing', 'api', 'key', 'test key'], anchor: 'settings-providers' },
  { section: 'providers', label: 'Web search & page reading keys', description: 'Brave Search, Firecrawl, and Perplexity API keys', keywords: ['providers', 'brave', 'brave search', 'firecrawl', 'perplexity', 'search', 'internet', 'internet search', 'scrape', 'crawl', 'page reading', 'web search', 'key', 'api', 'test key'], anchor: 'settings-providers' },
  { section: 'providers', label: 'Speech keys', description: 'ElevenLabs and OpenAI API keys', keywords: ['providers', 'elevenlabs', 'openai', 'realtime', 'tts', 'read aloud', 'speech', 'audio briefing', 'transcription', 'voice', 'voices', 'model', 'key', 'api', 'test key'], anchor: 'settings-providers' },

  // Accounts
  { section: 'account-x', label: 'X account & collection', description: 'Connect X, daily spend allowance, schedule, muted words, ranking topics, favorites, and agent access', keywords: ['x', 'twitter', 'account', 'oauth', 'bearer token', 'built-in app', 'app credentials', 'callback', 'allowance', 'spend', 'budget', 'custom budget', 'cost', 'posts per check', 'schedule', 'refresh', 'retention', 'people', 'follows', 'import', 'reconcile', 'ranking', 'muted words', 'hidden words', 'topics', 'favorites', 'agent', 'posting', 'direct messages', 'dm'], anchor: 'settings-account-x' },
  { section: 'account-youtube', label: 'YouTube account & Takeout import', description: 'Connect Google account, import subscriptions.csv, configure API key, or use public feeds', keywords: ['youtube', 'google', 'account', 'takeout', 'subscriptions', 'csv', 'import', 'reconcile', 'channels', 'public feeds', 'api key', 'oauth', 'redirect', 'refresh', 'retention'], anchor: 'settings-account-youtube' },
  { section: 'account-bluesky', label: 'Bluesky account & starter packs', description: 'Connect handle, reconcile follows, browse starter packs, and set agent app password', keywords: ['bluesky', 'bsky', 'atproto', 'account', 'profile', 'handle', 'follows', 'reconcile', 'starter packs', 'app password', 'agent', 'posting', 'direct messages', 'dm', 'refresh', 'retention'], anchor: 'settings-account-bluesky' },
  { section: 'account-mastodon', label: 'Mastodon server & access token', description: 'Connect your Mastodon server, check follows, and allow agent posting', keywords: ['mastodon', 'instance', 'server', 'account', 'token', 'access token', 'fediverse', 'follows', 'reconcile', 'mentions', 'agent', 'posting', 'refresh', 'retention'], anchor: 'settings-account-mastodon' },

  // Remote Access & Devices
  { section: 'devices', label: 'Tailscale Serve (Remote access)', description: 'Expose your library privately on your tailnet over HTTPS and limit access to your Tailscale account', keywords: ['tailscale', 'tailnet', 'serve', 'https', 'remote', 'remote address', 'limit access', 'funnel', 'sharing', 'network'], anchor: 'settings-tailnet' },
  { section: 'devices', label: 'Connected devices, QR & typed pairing codes', description: 'Pair iPhone, iPad, Android, Mac, or CLI clients with QR or typed code and manage approval permissions', keywords: ['devices', 'qr', 'qr code', 'scan', 'pairing link', 'code', 'typed code', 'pairing code', 'cli', 'scripts', 'pair', 'pairing', 'iphone', 'ipad', 'android', 'phone', 'tablet', 'mac', 'scopes', 'approve', 'revoke', 'remove', 'oauth', 'tailscale'], anchor: 'settings-devices' },

  // Server & About
  { section: 'server', label: 'Saved keys & Keychain', description: 'System credential store status, private files fallback, and encryption key health', keywords: ['keys', 'keychain', 'os store', 'credential store', 'credentials', 'encrypted', 'encryption', 'plain files', 'private files', 'security', 'locked'], anchor: 'settings-keys' },
  { section: 'server', label: 'Local server, port & logs', description: 'Server status, uptime, port number, local API address, restart, logs, and OpenAPI contract', keywords: ['server', 'port', 'change port', 'uptime', 'restart', 'log', 'logs', 'show log', 'diagnostics', 'api', 'api address', 'api contract', 'openapi', 'http', 'localhost'], anchor: 'settings-server' },
  { section: 'server', label: 'Version & signed updates', description: 'Check for updates, install new releases, view release notes, and read privacy & terms', keywords: ['about', 'version', 'update', 'updates', 'check for updates', 'install', 'release', 'release notes', 'signing key', 'privacy', 'terms', 'legal', 'license'], anchor: 'settings-about' },
];

const BY_ID = new Map<SettingsSection, SettingsNavItem>(SETTINGS_ITEMS.map(item => [item.id, item]));
const GROUP_LABEL = new Map<SettingsGroupId, string>(SETTINGS_GROUPS.map(group => [group.id, group.label]));

const HASH_ALIASES: Record<string, SettingsSection> = {
  settings: 'general',
  'settings/general': 'general',
  'settings/home': 'home',
  'settings/podcasts': 'podcasts',
  'settings/tools': 'podcasts',
  'settings/library': 'library',
  'settings/refresh': 'library',
  'settings/storage': 'library',
  'settings/backups': 'library',
  'settings/agent': 'agent',
  'settings/providers': 'providers',
  'settings/accounts': 'account-x',
  'settings/account-x': 'account-x',
  'settings/accounts/x': 'account-x',
  'settings/account-youtube': 'account-youtube',
  'settings/accounts/youtube': 'account-youtube',
  'settings/account-bluesky': 'account-bluesky',
  'settings/accounts/bluesky': 'account-bluesky',
  'settings/account-mastodon': 'account-mastodon',
  'settings/accounts/mastodon': 'account-mastodon',
  'settings/devices': 'devices',
  'settings/remote': 'devices',
  'settings/server': 'server',
  'settings/keys': 'server',
  'settings/about': 'server',
  'settings/updates': 'server',
  // Account and Podcasts section deep-links now open directly inside the unified Settings sheet.
  'connection/x': 'account-x',
  'connection/youtube': 'account-youtube',
  'connection/bluesky': 'account-bluesky',
  'connection/mastodon': 'account-mastodon',
  'connection/podcasts': 'podcasts',
  'connection/websites': 'library',
};

/** Where on its page an address lands, for one that names a part of a page rather than the page. */
const HASH_ANCHORS: Record<string, string> = {
  'settings/tools': 'settings-podcasts-tools',
  'settings/storage': 'settings-storage',
  'settings/backups': 'settings-backups',
  'settings/keys': 'settings-keys',
  'settings/about': 'settings-about',
  'settings/updates': 'settings-about',
  'connection/websites': 'settings-websites',
};

const bareHash = (value: string) => {
  const trimmed = value.trim();
  return (trimmed.startsWith('#') ? trimmed.slice(1) : trimmed).trim().toLowerCase().replace(/\/+$/, '');
};

export function settingsItem(section: SettingsSection): SettingsNavItem {
  return BY_ID.get(section) ?? SETTINGS_ITEMS[0]!;
}

/** Maps a location hash (with or without leading `#`) to the unified Settings section it opens, if any. */
export function settingsSectionFromHash(value: string): SettingsSection | null {
  const bare = bareHash(value);
  if (!bare) return null;
  if (bare in HASH_ALIASES) return HASH_ALIASES[bare]!;
  if (bare.startsWith('settings/')) return 'general';
  return null;
}

export const settingsAnchorFromHash = (value: string): string | undefined => HASH_ANCHORS[bareHash(value)];

/** Searches across every Settings section and entry; all whitespace-separated words must match. */
export function searchSettings(query: string): SettingsSearchHit[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored: Array<{ score: number; hit: SettingsSearchHit }> = [];
  for (const entry of SETTINGS_ENTRIES) {
    const nav = settingsItem(entry.section);
    const groupLabel = GROUP_LABEL.get(nav.group) ?? '';
    const labelLower = entry.label.toLowerCase();
    const navLower = nav.label.toLowerCase();
    const haystack = [
      labelLower,
      entry.description.toLowerCase(),
      navLower,
      groupLabel.toLowerCase(),
      ...entry.keywords,
    ].join(' ');
    if (!words.every(word => haystack.includes(word))) continue;
    let score = 0;
    for (const word of words) {
      if (labelLower === word || navLower === word) score += 100;
      else if (labelLower.startsWith(word) || navLower.startsWith(word)) score += 60;
      else if (labelLower.includes(word) || navLower.includes(word)) score += 35;
      else if (entry.keywords.some(keyword => keyword.includes(word))) score += 20;
      else score += 10;
    }
    scored.push({
      score,
      hit: {
        section: entry.section,
        sectionLabel: nav.label,
        groupLabel,
        label: entry.label,
        description: entry.description,
        anchor: entry.anchor,
      },
    });
  }
  scored.sort((a, b) => b.score - a.score || a.hit.label.localeCompare(b.hit.label));
  return scored.map(row => row.hit);
}

const SOURCE_KIND_LABELS: Record<string, string> = {
  rss: 'Website',
  podcast: 'Podcast',
  youtube: 'YouTube',
  x: 'X',
  bluesky: 'Bluesky',
  mastodon: 'Mastodon',
};

/** Searches individual websites, podcasts, channels, and social accounts for Settings search. */
export function searchSourceSettings(query: string, sources: readonly SearchableSource[], limit = 12): SourceSearchHit[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length || !sources.length) return [];
  const scored: Array<{ score: number; hit: SourceSearchHit }> = [];
  for (const source of sources) {
    const kindLabel = SOURCE_KIND_LABELS[source.connectorId] ?? source.connectorId;
    const nameLower = source.name.toLowerCase();
    const folderLower = (source.folder ?? '').trim().toLowerCase();
    const kindLower = kindLabel.toLowerCase();
    const statusWord = source.enabled ? '' : 'paused';
    const haystack = [nameLower, folderLower, kindLower, statusWord].filter(Boolean).join(' ');
    if (!words.every(word => haystack.includes(word))) continue;
    let score = 0;
    for (const word of words) {
      if (nameLower === word) score += 100;
      else if (nameLower.startsWith(word)) score += 65;
      else if (nameLower.includes(word)) score += 40;
      else if (folderLower && folderLower.includes(word)) score += 25;
      else score += 10;
    }
    const parts = [source.folder?.trim() || null, !source.enabled ? 'Paused' : null, source.lastError ? 'Error' : null].filter(Boolean);
    const description = parts.length ? `${parts.join(' · ')} · Source settings` : `${kindLabel} settings`;
    scored.push({
      score,
      hit: { sourceId: source.id, label: source.name, kindLabel, description },
    });
  }
  scored.sort((a, b) => b.score - a.score || a.hit.label.localeCompare(b.hit.label));
  return scored.slice(0, limit).map(row => row.hit);
}
