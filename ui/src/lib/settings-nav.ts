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
}

interface SearchText {
  label: string;
  description: string;
  /** Other words for it, each as somebody would type it. Typing one in full ranks its entry above a word found in passing. */
  keywords: readonly string[];
}

/** A setting on a Settings page, or one that's elsewhere in the app: `place` says where, and `hash` opens it. */
export type SettingsSearchEntry = SearchText & (
  | { section: SettingsSection; anchor: string; place?: undefined; hash?: undefined }
  | { place: string; hash: string; section?: undefined; anchor?: undefined });

export interface SettingsSearchHit {
  /** The page's name, or where else in the app it is. */
  where: string;
  label: string;
  description: string;
  section?: SettingsSection;
  anchor?: string;
  hash?: string;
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
    subtitle: 'Appearance, color themes, font, text size, reading mode, read aloud, and startup',
  },
  {
    id: 'home',
    group: 'app',
    label: 'Home',
    subtitle: 'Themes, written pages, and the daily schedule',
  },
  {
    id: 'podcasts',
    group: 'app',
    label: 'Podcasts',
    subtitle: 'Downloads, playback, Whisper, and FFmpeg',
  },
  {
    id: 'library',
    group: 'app',
    label: 'Refresh & Storage',
    subtitle: 'Refresh hours, retention, folder, and backups',
  },
  {
    id: 'agent',
    group: 'agent-accounts',
    label: 'Agent',
    subtitle: 'Agent CLIs, local models, web search, and sharing',
  },
  {
    id: 'providers',
    group: 'agent-accounts',
    label: 'API Providers',
    subtitle: 'Keys for search, reading, speech, and models',
  },
  {
    id: 'account-x',
    group: 'agent-accounts',
    label: 'X',
    subtitle: 'Following feed, ranking, allowance, and agent',
  },
  {
    id: 'account-youtube',
    group: 'agent-accounts',
    label: 'YouTube',
    subtitle: 'Account sync, Takeout import, and channels',
  },
  {
    id: 'account-bluesky',
    group: 'agent-accounts',
    label: 'Bluesky',
    subtitle: 'Profile follows, starter packs, and posting',
  },
  {
    id: 'account-mastodon',
    group: 'agent-accounts',
    label: 'Mastodon',
    subtitle: 'Server, access token, follows, and posting',
  },
  {
    id: 'devices',
    group: 'system',
    label: 'Remote Access & Devices',
    subtitle: 'Tailscale Serve, QR pairing, and phones',
  },
  {
    id: 'server',
    group: 'system',
    label: 'Server & About',
    subtitle: 'Saved keys, port, log, version, and updates',
  },
];

/** Where two match equally well, the one listed first is shown first, so a rule for everything comes before one section's. */
export const SETTINGS_ENTRIES: readonly SettingsSearchEntry[] = [
  // General
  { section: 'general', label: 'Appearance', description: 'Auto, Light, or Dark theme', keywords: ['dark mode', 'light mode', 'night mode', 'theme', 'system', 'auto'], anchor: 'settings-appearance' },
  { section: 'general', label: 'Color theme', description: 'Backgrounds and accent color, one for each mode', keywords: ['color', 'colour', 'palette', 'accent', 'slate', 'paper', 'sepia', 'forest', 'plum'], anchor: 'settings-colors' },
  { section: 'general', label: 'Font', description: 'System, Serif, Rounded, or Mono', keywords: ['font', 'typeface', 'serif', 'rounded', 'mono', 'monospace'], anchor: 'settings-text' },
  { section: 'general', label: 'Text size', description: 'Makes everything in the window larger or smaller (⌘+ and ⌘−)', keywords: ['font size', 'text size', 'scale', 'zoom', 'bigger', 'larger', 'smaller', 'readability'], anchor: 'settings-text' },
  { section: 'general', label: 'Reading mode', description: 'Open pages in reading mode, without ads or the rest of the page', keywords: ['reading mode', 'reader', 'reader mode', 'reader view', 'reading view', 'open pages in reading mode', 'ads', 'no ads', 'block ads', 'ad blocker', 'clutter', 'distraction free', 'browser', 'page', 'pages', 'web page', 'article', 'safari', 'chrome'], anchor: 'settings-pages' },
  { section: 'general', label: 'Read aloud & voices', description: 'Which service reads, its voice and model, how fast, and whether to ask before each paid use', keywords: ['read aloud', 'listen', 'audio', 'speech', 'tts', 'narration', 'voice', 'voices', 'reading speed', 'speed', 'elevenlabs', 'openai', 'realtime', 'gpt-realtime', 'system voice', 'preview', 'custom voice', 'voice id', 'model', 'models', 'flash', 'turbo', 'cost', 'cloud', 'cloud audio', 'skip', 'skip cloud audio confirmations', 'confirm', 'confirmation', 'confirmations'], anchor: 'settings-read-aloud' },
  { section: 'general', label: 'Cloud voices', description: 'Voices and models for non-default OpenAI and ElevenLabs read aloud', keywords: ['cloud', 'cloud voices', 'openai', 'elevenlabs', 'voice', 'voices', 'read aloud', 'audio', 'briefing', 'notes'], anchor: 'settings-cloud-voices' },
  { section: 'general', label: 'Open at login & Keep running', description: 'Starting in the background, and what closing the window does', keywords: ['open at login', 'autostart', 'auto start', 'startup', 'launch', 'login', 'keep running', 'keep running when the window closes', 'when', 'window', 'closes', 'close window', 'background', 'tray', 'menu bar', 'quit', 'exit'], anchor: 'settings-general' },
  { section: 'general', label: 'Setup guide', description: 'Walk through sections, imports, accounts, and an agent again', keywords: ['setup', 'set up', 'onboarding', 'guide', 'first run', 'wizard', 'takeout', 'sections'], anchor: 'settings-setup' },

  // Home
  { section: 'home', label: 'Home themes', description: 'Choose or remix a starter Home design', keywords: ['home', 'theme', 'themes', 'layout', 'newspaper', 'broadsheet', 'editorial', 'cards', 'starter', 'page', 'remix'], anchor: 'settings-home-themes' },
  { section: 'home', label: 'Written Home pages', description: 'Go back to a page you or the agent wrote', keywords: ['home', 'page', 'pages', 'written', 'agent', 'version', 'versions', 'earlier'], anchor: 'settings-home-pages' },
  { section: 'home', label: 'Home schedule & designs', description: 'Switch Home designs by time of day, and create, rename, or remove designs', keywords: ['home', 'morning', 'evening', 'schedule', 'designs', 'new design', 'rename', 'remove', 'undo', 'clock', 'time of day'], anchor: 'settings-home-schedule' },

  // Refresh & Storage
  { section: 'library', label: 'Scheduled work & default refresh', description: 'The switch for everything that runs by itself, and the hours a section uses unless it has its own', keywords: ['sync', 'refresh', 'collect', 'collection', 'hours', 'automatic', 'automatically', 'automations', 'run scheduled work', 'schedule', 'schedules', 'timer', 'master switch', 'pause everything', 'default schedule'], anchor: 'settings-refresh' },
  { section: 'library', label: 'Storage & default keep rule', description: 'How long items stay before they are removed', keywords: ['storage', 'retention', 'keep', 'days', 'expire', 'cleanup', 'clean up', 'sweep', 'prune', 'delete', 'remove', 'delete old items', 'old items', 'disk', 'size'], anchor: 'settings-storage' },
  { section: 'library', label: 'Rules by group', description: 'What each section uses now, and which sources have their own', keywords: ['groups', 'group', 'rules', 'sections', 'exceptions', 'overrides', 'refresh', 'keep', 'retention', 'schedule'], anchor: 'settings-groups' },
  { section: 'library', label: 'Websites refresh & keep rule', description: 'When websites are checked, and how long their articles stay', keywords: ['websites', 'website', 'articles', 'rss', 'feeds', 'refresh', 'schedule', 'hours', 'keep', 'retention', 'delete', 'old'], anchor: 'settings-websites' },
  { section: 'library', label: 'Library folder', description: 'Where the database, saved keys, and sign-ins are on this computer', keywords: ['library', 'folder', 'directory', 'location', 'path', 'data dir', 'sqlite', 'database', 'finder', 'reveal', 'open folder', 'sources', 'items'], anchor: 'settings-library' },
  { section: 'library', label: 'Library backups', description: 'Make, schedule, copy, and restore whole copies of the library', keywords: ['backup', 'backups', 'automatic', 'daily', 'weekly', 'icloud', 'external drive', 'backup folder', 'copy to folder', 'snapshot', 'snapshots', 'archive', 'export library', 'copy', 'restore'], anchor: 'settings-backups' },

  // Podcasts
  { section: 'podcasts', label: 'Downloads & transcripts for every show', description: 'When to download, how many episodes, what to transcribe, and chapters from the agent', keywords: ['podcasts', 'download', 'downloads', 'automatic downloads', 'hours', 'new episodes', 'latest', 'episodes', 'transcripts', 'transcribe', 'transcription', 'after downloading', 'publisher', 'prefer local', 'defaults', 'chapters', 'auto chapters'], anchor: 'settings-podcasts-defaults' },
  { section: 'podcasts', label: 'Podcast storage limit', description: 'How much space downloaded audio can take, for all shows together', keywords: ['podcasts', 'storage', 'limit', 'audio', 'disk', 'space', 'gb', 'gib', 'mib', 'ceiling', 'size'], anchor: 'settings-podcasts-storage' },
  { section: 'podcasts', label: 'Playback for every show', description: 'Speed, shorter silences, voice boost, and skipping sponsors', keywords: ['podcasts', 'playback', 'playback speed', 'speed', 'intro', 'outro', 'silence', 'silences', 'shorten silences', 'trim', 'voice boost', 'volume', 'sponsor', 'sponsors', 'automatically', 'automatically skip sponsors', 'skip sponsors', 'skip ads', 'ad breaks', 'ads', 'player', 'defaults'], anchor: 'settings-podcasts-playback' },
  { section: 'podcasts', label: 'Whisper models & FFmpeg', description: 'The tools that transcribe on this computer, and where they are', keywords: ['whisper', 'ffmpeg', 'ffprobe', 'whisper-cli', 'transcribe', 'transcription', 'local transcription', 'local transcription & audio tools', 'audio tools', 'audio', 'model', 'download', 'huggingface', 'paths', 'file locations', 'tools'], anchor: 'settings-podcasts-tools' },
  { section: 'podcasts', label: 'Podcasts refresh & keep rule', description: 'When feeds are checked, and how long episodes stay', keywords: ['podcasts', 'refresh', 'schedule', 'collect', 'keep', 'retention', 'shows', 'episodes'], anchor: 'settings-podcast-refresh' },

  // Agent
  { section: 'agent', label: 'Agent CLIs (Claude Code, Codex, Grok Build)', description: 'Sign-in, subscription or API key, updates, and custom program paths', keywords: ['agent', 'ai', 'claude', 'claude code', 'codex', 'chatgpt', 'grok', 'cli', 'login', 'sign in', 'subscription', 'install', 'path', 'binary', 'program', 'version', 'releases', 'update'], anchor: 'settings-agent-clis' },
  { section: 'agent', label: 'Local or Tailscale model', description: 'Connect LM Studio, Ollama, llama.cpp, vLLM, or MLX on this computer or over Tailscale', keywords: ['local', 'local model', 'model', 'tailscale', 'lan', 'loopback', 'lm studio', 'ollama', 'llama', 'mlx', 'vllm', 'qwen', 'gemma', 'self-hosted', 'openai', 'endpoint', 'server url', 'api key', 'auth token', 'test connection', 'disconnect', 'agent'], anchor: 'settings-local-model' },
  { section: 'agent', label: 'Web search (Local models)', description: 'Which service a local model searches with', keywords: ['search', 'web search', 'internet search', 'web', 'internet', 'local', 'model', 'tailscale', 'brave', 'perplexity', 'firecrawl', 'claude', 'claude code', 'codex', 'chatgpt', 'subscription', 'provider', 'default', 'ask in chat', 'confirmation', 'agent'], anchor: 'settings-local-model' },
  { section: 'agent', label: 'Web search confirmations', description: 'Whether the agent asks before a web search you asked for', keywords: ['search', 'web search', 'web search & browser', 'search & browser', 'browser', 'internet search', 'confirm', 'confirmation', 'confirmations', 'card', 'prompt', 'warning', 'skip', 'auto', 'reaches outside', 'agent', 'brave', 'perplexity', 'firecrawl', 'claude', 'codex'], anchor: 'settings-agent-web-search' },
  { section: 'agent', label: 'Browser open confirmations', description: 'Whether the agent asks before opening a page you asked for', keywords: ['browser', 'open', 'web', 'web search', 'web search & browser', 'search & browser', 'website', 'wikipedia', 'wiki', 'confirm', 'confirmation', 'confirmations', 'card', 'prompt', 'warning', 'skip', 'auto', 'reaches outside', 'agent'], anchor: 'settings-agent-web-search' },
  { section: 'agent', label: 'Shared with the agent', description: 'Which sections the agent may read', keywords: ['agent', 'sharing', 'shared', 'privacy', 'readable', 'permissions', 'websites', 'podcasts', 'transcripts', 'saved links', 'bluesky', 'mastodon', 'youtube', 'x'], anchor: 'settings-agent-sharing' },

  // API Providers
  { section: 'providers', label: 'Anthropic API key', description: 'Use Claude Code with an Anthropic API key', keywords: ['providers', 'anthropic', 'claude', 'claude code', 'billing', 'api key', 'test key'], anchor: 'settings-provider-anthropic' },
  { section: 'providers', label: 'Brave Search API key', description: 'Web search key for Brave Search', keywords: ['providers', 'brave', 'brave search', 'search', 'internet', 'internet search', 'web search', 'api key', 'test key'], anchor: 'settings-provider-brave' },
  { section: 'providers', label: 'Firecrawl API key', description: 'Web search and page reading key for Firecrawl', keywords: ['providers', 'firecrawl', 'search', 'internet', 'internet search', 'scrape', 'crawl', 'page reading', 'web search', 'api key', 'test key'], anchor: 'settings-provider-firecrawl' },
  { section: 'providers', label: 'Perplexity API key', description: 'Web search key for Perplexity', keywords: ['providers', 'perplexity', 'search', 'internet', 'internet search', 'web search', 'api key', 'test key'], anchor: 'settings-provider-perplexity' },
  { section: 'providers', label: 'ElevenLabs API key', description: 'Speech and podcast transcription key for ElevenLabs', keywords: ['providers', 'elevenlabs', 'tts', 'read aloud', 'speech', 'audio briefing', 'transcription', 'voice', 'voices', 'model', 'api key', 'test key'], anchor: 'settings-provider-elevenlabs' },
  { section: 'providers', label: 'OpenAI API key', description: 'Speech and read-aloud key for OpenAI Realtime', keywords: ['providers', 'openai', 'realtime', 'tts', 'read aloud', 'speech', 'audio briefing', 'voice', 'voices', 'model', 'api key', 'test key'], anchor: 'settings-provider-openai' },

  // X
  { section: 'account-x', label: 'X account', description: 'Connect X, use your own app, and check who you follow', keywords: ['x', 'twitter', 'account', 'sign in', 'oauth', 'bearer token', 'built-in app', 'app credentials', 'callback', 'follows', 'import', 'reconcile', 'disconnect'], anchor: 'settings-x-account' },
  { section: 'account-x', label: 'X collecting & daily allowance', description: 'Start or stop, how often, and the most you pay X in a day', keywords: ['x', 'twitter', 'collecting', 'collect', 'refresh', 'schedule', 'hours', 'allowance', 'daily allowance', 'spend', 'spending', 'budget', 'custom budget', 'cost', 'money', 'price', 'limit', 'posts per check', 'stop'], anchor: 'settings-x-collecting' },
  { section: 'account-x', label: 'X topics & hidden words', description: 'What comes first in X, and what is left out', keywords: ['x', 'twitter', 'topics', 'interests', 'ranking', 'order', 'hide', 'hidden words', 'mute', 'muted words', 'mute words', 'filter', 'block words'], anchor: 'settings-x-view' },
  { section: 'account-x', label: 'People on X', description: 'Favorite someone to see more of them, or quiet them', keywords: ['x', 'twitter', 'people', 'follows', 'favorite', 'favorites', 'favourites', 'star', 'quiet', 'mute person', 'mute'], anchor: 'settings-x-people' },
  { section: 'account-x', label: 'X keep rule', description: 'How long posts from X stay', keywords: ['x', 'twitter', 'posts', 'keep', 'retention', 'days', 'delete', 'old'], anchor: 'settings-x-keep' },
  { section: 'account-x', label: 'Agent on your X account', description: 'Let the agent read, post, and message as you', keywords: ['x', 'twitter', 'agent', 'posting', 'post', 'reply', 'direct messages', 'dm', 'full access'], anchor: 'settings-x-agent' },

  // YouTube, Bluesky, and Mastodon
  { section: 'account-youtube', label: 'YouTube account or API key', description: 'Optional: a Google account brings in subscriptions, and a key adds channel search', keywords: ['youtube', 'google', 'account', 'sign in', 'api key', 'oauth', 'redirect', 'subscriptions', 'reconcile', 'channels', 'disconnect'], anchor: 'settings-youtube-account' },
  { section: 'account-youtube', label: 'YouTube Takeout import', description: 'Add your subscriptions from subscriptions.csv or a Takeout .zip', keywords: ['youtube', 'google', 'takeout', 'subscriptions', 'csv', 'zip', 'import', 'channels', 'public feeds'], anchor: 'settings-youtube-import' },
  { section: 'account-youtube', label: 'YouTube refresh & keep rule', description: 'When channels are checked, and how long videos stay', keywords: ['youtube', 'channels', 'videos', 'refresh', 'schedule', 'hours', 'keep', 'retention'], anchor: 'settings-youtube-refresh' },
  { section: 'account-bluesky', label: 'Bluesky account', description: 'Connect your handle, and check who you follow', keywords: ['bluesky', 'bsky', 'atproto', 'account', 'profile', 'handle', 'follows', 'reconcile', 'import'], anchor: 'settings-bluesky-account' },
  { section: 'account-bluesky', label: 'Agent on your Bluesky account', description: 'Let the agent post as you, with an app password', keywords: ['bluesky', 'bsky', 'agent', 'app password', 'posting', 'post', 'reply', 'direct messages', 'dm'], anchor: 'settings-bluesky-agent' },
  { section: 'account-bluesky', label: 'Bluesky starter packs', description: 'Find lists of people to follow', keywords: ['bluesky', 'bsky', 'starter packs', 'lists', 'people', 'find people'], anchor: 'settings-bluesky-packs' },
  { section: 'account-bluesky', label: 'Bluesky refresh & keep rule', description: 'When people are checked, and how long posts stay', keywords: ['bluesky', 'bsky', 'refresh', 'schedule', 'hours', 'keep', 'retention'], anchor: 'settings-bluesky-refresh' },
  { section: 'account-mastodon', label: 'Mastodon server & access token', description: 'Connect your server, and check who you follow', keywords: ['mastodon', 'instance', 'server', 'account', 'token', 'access token', 'fediverse', 'follows', 'reconcile'], anchor: 'settings-mastodon-account' },
  { section: 'account-mastodon', label: 'Agent on your Mastodon account', description: 'Let the agent post as you', keywords: ['mastodon', 'fediverse', 'agent', 'posting', 'post', 'reply', 'mentions'], anchor: 'settings-mastodon-agent' },
  { section: 'account-mastodon', label: 'Mastodon refresh & keep rule', description: 'When people are checked, and how long posts stay', keywords: ['mastodon', 'fediverse', 'refresh', 'schedule', 'hours', 'keep', 'retention'], anchor: 'settings-mastodon-refresh' },

  // Remote Access & Devices
  { section: 'devices', label: 'Tailscale Serve (Remote access)', description: 'Reach this library from your own devices over HTTPS, and limit it to your account', keywords: ['tailscale', 'tailnet', 'serve', 'https', 'remote', 'remote address', 'limit access', 'funnel', 'sharing', 'network'], anchor: 'settings-tailnet' },
  { section: 'devices', label: 'Connected devices, QR & typed pairing codes', description: 'Pair a phone, tablet, computer, or script, and choose what each may do', keywords: ['devices', 'qr', 'qr code', 'scan', 'pairing link', 'code', 'typed code', 'pairing code', 'cli', 'scripts', 'pair', 'pairing', 'pair phone', 'iphone', 'ipad', 'android', 'phone', 'tablet', 'mac', 'scopes', 'approve', 'can approve changes', 'revoke', 'remove', 'oauth', 'tailscale'], anchor: 'settings-devices' },

  // Server & About
  { section: 'server', label: 'Saved keys & Keychain', description: 'Whether keys are encrypted, and how to encrypt them', keywords: ['keys', 'keychain', 'os store', 'credential store', 'credentials', 'encrypt', 'encrypted', 'not encrypted', 'encryption', 'plain files', 'private files', 'security', 'locked'], anchor: 'settings-keys' },
  { section: 'server', label: 'Local server, port & logs', description: 'Whether it is running, its port and address, restart, log, and API contract', keywords: ['server', 'port', 'change port', 'uptime', 'restart', 'log', 'logs', 'show log', 'diagnostics', 'api', 'api address', 'api contract', 'openapi', 'http', 'localhost'], anchor: 'settings-server' },
  { section: 'server', label: 'Version & signed updates', description: 'Check for updates, read release notes, and see privacy and terms', keywords: ['about', 'version', 'update', 'updates', 'auto update', 'automatic updates', 'check for updates', 'install', 'release', 'release notes', 'signing key', 'privacy', 'terms', 'legal', 'license'], anchor: 'settings-about' },

  // Elsewhere in the app
  { place: 'On each source', hash: 'connections/connected', label: 'Refresh, keep, or pause one source', description: 'A source can have its own hours and keep rule. Type its name here, or pick it in Connections', keywords: ['pause', 'resume', 'stop', 'own schedule', 'own hours', 'refresh', 'schedule', 'keep', 'remove source', 'remove', 'unsubscribe', 'unfollow'] },
  { place: 'On each source', hash: 'connections/connected', label: 'Name, folder & priority of a source', description: 'What it is called, where it sits in the sidebar, and how much of it Today picks. Type its name here, or pick it in Connections', keywords: ['name', 'rename', 'folder', 'sidebar', 'priority', 'weight', 'more', 'less'] },
  { place: 'On each website', hash: 'connections/connected', label: 'Fetch full text', description: 'Reads the whole article when a feed has only a summary. Type a website here, or pick it in Connections', keywords: ['full text', 'full article', 'full articles', 'whole article', 'excerpt', 'summary', 'paywall'] },
  { place: 'On each show', hash: 'connections/connected', label: 'Release alerts', description: 'A notification on this computer when a refresh finds a new episode. Type a show here, or pick it in Connections', keywords: ['notifications', 'notification', 'notify', 'alert', 'alerts', 'new episode', 'podcast', 'podcasts'] },
  { place: 'On each show', hash: 'connections/connected', label: 'Skip intro & outro', description: 'Also how long one show keeps audio, and its own speed and downloads. Type a show here, or pick it in Connections', keywords: ['skip', 'intro', 'outro', 'keep offline', 'keep downloaded audio', 'audio', 'show', 'podcast', 'podcasts'] },
  { place: 'Connections', hash: 'connections/opml', label: 'OPML import & export', description: 'Bring a list of feeds in, or take yours out', keywords: ['opml', 'import', 'export', 'import feeds', 'export feeds', 'subscriptions', 'feeds', 'move'] },
  { place: 'Automations', hash: 'automations', label: 'Automations', description: 'What the agent does by itself, and when', keywords: ['automation', 'briefing', 'briefings', 'runs', 'schedule', 'agent', 'tasks'] },
  { place: 'Agent', hash: 'agent', label: 'Agent & model for a chat', description: 'Pick them under the message box. The agent you pick stays picked', keywords: ['default agent', 'default model', 'switch agent', 'change model', 'choose model', 'agent', 'model', 'picker', 'runtime'] },
  { place: 'Help', hash: 'shortcuts', label: 'Keyboard shortcuts', description: 'Every key the app answers to', keywords: ['keyboard', 'shortcuts', 'shortcut', 'keys', 'hotkeys', 'help', 'cheat sheet'] },
];

const BY_ID = new Map<SettingsSection, SettingsNavItem>(SETTINGS_ITEMS.map(item => [item.id, item]));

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

const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
// What a sentence adds around the words that matter, as in "turn off notifications" or "how do I change the port".
const FILLER = new Set(['a', 'an', 'the', 'to', 'for', 'of', 'in', 'on', 'off', 'my', 'how', 'do', 'i', 'is', 'and', 'or', 'turn', 'change', 'setting', 'settings']);
const INDEX = SETTINGS_ENTRIES.map(entry => {
  const where = entry.section ? settingsItem(entry.section).label : entry.place!;
  return { entry, where, label: wordsOf(entry.label), page: wordsOf(where), keywords: entry.keywords.map(wordsOf), description: wordsOf(entry.description) };
});

/** Searches every setting, wherever it is in the app. Each word typed has to start a word of the entry, so half a word already finds it. */
export function searchSettings(query: string): SettingsSearchHit[] {
  const typed = wordsOf(query);
  const meant = typed.filter(word => !FILLER.has(word));
  // One "s" less finds "notification" and "notifications" alike.
  const words = (meant.length ? meant : typed).map(word => word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word);
  if (!words.length) return [];
  const phrase = typed.join(' ');
  const scored: Array<{ score: number; hit: SettingsSearchHit }> = [];
  for (const { entry, where, label, page, keywords, description } of INDEX) {
    let score = 0;
    for (const word of words) {
      const starts = (text: string[]) => text.some(part => part.startsWith(word));
      const found = starts(label) ? 40 : starts(page) ? 30 : keywords.some(starts) ? 20 : starts(description) ? 10 : 0;
      if (!found) { score = 0; break; }
      score += found;
    }
    if (!score) continue;
    if (label.join(' ') === phrase) score += 100;
    else if (keywords.some(keyword => keyword.join(' ') === phrase)) score += 50;
    scored.push({ score, hit: { where, label: entry.label, description: entry.description, section: entry.section, anchor: entry.anchor, hash: entry.hash } });
  }
  return scored.sort((a, b) => b.score - a.score).map(row => row.hit);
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
