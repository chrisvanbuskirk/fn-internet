import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { BackgroundServer, HostSettings, OwnBackup, PageState, ServerStatus, TailscaleStatus, UpdateState, VoiceStatus, VoiceText } from './types.ts';
import type { ReaderAction, ReaderLook, ReaderOutcome } from './reading-mode.ts';

export interface NativeSpeechVoice {
  voiceURI: string;
  name: string;
  lang: string;
  localService: boolean;
  default: boolean;
  quality: 'premium' | 'enhanced' | 'default';
}

export interface NativeSpeechVoicesResult {
  available: boolean;
  voices: NativeSpeechVoice[];
}

export interface NativeSpeechEvent {
  id: number;
  kind: 'start' | 'end' | 'cancel' | 'error';
}

export interface NativeVoiceEvent {
  id: number;
  /** level: the loudest sample since the last one, 0 to 1, twenty times a second. limit: the recording reached its two minutes. error: the microphone stopped. */
  kind: 'level' | 'limit' | 'error';
  level?: number;
}

export const inApp = '__TAURI_INTERNALS__' in window;

// Outside the app window (design previews in a browser) these stand in for the host, against
// the synthetic demo server. They are never reachable from the packaged app.
const previewUrl = (import.meta.env.VITE_API_BASE as string | undefined) ?? 'http://127.0.0.1:4399';
let previewSettings: HostSettings = { port: 4399, tailnetPort: 8444, tailscaleOrigin: null, tailscaleOnlySelf: false, tailscaleUserLogin: null, refreshEnabled: true, refreshHours: [7, 12, 19], keepRunning: true, agentCliPaths: { claude: null, codex: null, grok: null }, podcastTools: { ffmpeg: null, ffprobe: null, whisper: null, model: null }, voiceInput: { model: null, language: null } };
const previewTailscale = (): TailscaleStatus => ({
  installed: true, connected: true, backendState: 'Running', hostName: 'studio.example-tailnet.ts.net', userLogin: 'owner@example.org', origin: 'https://studio.example-tailnet.ts.net:8444',
  served: Boolean(previewSettings.tailscaleOrigin), conflict: false, funnel: false,
});
let previewAutostart = false;
let previewBackground: BackgroundServer = { state: 'off', inUse: false };
const NO_PREVIEW_PAGE: PageState = { url: null, title: null, loading: false, notice: null, error: null, reader: false, load: 0, canGoBack: false, canGoForward: false, historyKnown: true };
let previewPage: PageState = NO_PREVIEW_PAGE;
const previewPageListeners = new Set<(page: PageState) => void>();
const setPreviewPage = (page: PageState): PageState => {
  previewPage = page;
  for (const listener of previewPageListeners) listener(page);
  return page;
};

export const native = {
  exportPodcastClip: (id: string, revision: string, start: number, end: number): Promise<boolean> => inApp
    ? invoke('export_podcast_clip', { request: { id, revision, start, end } })
    : Promise.reject(new Error('Open the desktop app to export an audio clip.')),
  serverStatus: (): Promise<ServerStatus> => inApp ? invoke('server_status') : Promise.resolve({ state: 'running', port: 4399, url: previewUrl, dataDir: '/Users/you/Library/Application Support/fn internet', error: null, errorDetail: null, version: '0.3.1' }),
  // Required by the agent's routes. A preview runs against the synthetic demo server's fixed token.
  agentToken: (): Promise<string | null> => inApp ? invoke('agent_token') : Promise.resolve('demo-agent-token'),
  restartServer: (): Promise<void> => inApp ? invoke('restart_server') : Promise.resolve(),
  /** Stays stopped until the person starts it, opens the app again, or logs in. */
  stopServer: (): Promise<void> => inApp ? invoke('stop_server') : Promise.resolve(),
  backgroundServer: (): Promise<BackgroundServer> => inApp ? invoke('background_server') : Promise.resolve(previewBackground),
  setBackgroundServer: (enabled: boolean): Promise<BackgroundServer> => {
    if (inApp) return invoke('set_background_server', { enabled });
    previewBackground = { state: enabled ? 'on' : 'off', inUse: enabled };
    return Promise.resolve(previewBackground);
  },
  /** Where the system asks the person to allow the background server. */
  openLoginItems: (): Promise<void> => inApp ? invoke('open_login_items') : Promise.resolve(),
  getSettings: (): Promise<HostSettings> => inApp ? invoke('get_settings') : Promise.resolve(previewSettings),
  updateSettings: async (change: Partial<Pick<HostSettings, 'port' | 'tailscaleOnlySelf' | 'refreshEnabled' | 'refreshHours' | 'keepRunning' | 'agentCliPaths' | 'podcastTools' | 'voiceInput'>>): Promise<HostSettings> => {
    if (inApp) return invoke('update_settings', { change });
    previewSettings = { ...previewSettings, ...change, ...(change.tailscaleOnlySelf ? { tailscaleUserLogin: previewTailscale().userLogin } : {}) };
    return previewSettings;
  },
  tailscaleStatus: (): Promise<TailscaleStatus> => inApp ? invoke('tailscale_status') : Promise.resolve(previewTailscale()),
  tailscaleEnable: async (): Promise<{ status: TailscaleStatus; consentUrl: string | null }> => {
    if (inApp) return invoke('tailscale_enable');
    previewSettings = { ...previewSettings, tailscaleOrigin: previewTailscale().origin };
    return { status: previewTailscale(), consentUrl: null };
  },
  tailscaleDisable: async (): Promise<TailscaleStatus> => {
    if (inApp) return invoke('tailscale_disable');
    previewSettings = { ...previewSettings, tailscaleOrigin: null };
    return previewTailscale();
  },
  getAutostart: async (): Promise<boolean> => inApp ? (await invoke<{ enabled: boolean }>('get_autostart')).enabled : previewAutostart,
  setAutostart: async (enabled: boolean): Promise<boolean> => {
    if (inApp) return (await invoke<{ enabled: boolean }>('set_autostart', { enabled })).enabled;
    previewAutostart = enabled;
    return enabled;
  },
  homeFrame: (): Promise<{ available: boolean; address: string }> => {
    if (inApp) return invoke('home_frame');
    // A preview gets the frame from the demo server, with the same headers. The real server never serves it.
    const address = new URL(previewUrl);
    address.port = String(Number(address.port) + 1);
    return Promise.resolve({ available: true, address: address.href });
  },
  /** Tells the shell this window can still run, for the page it's showing, or that no page is showing. */
  homeBeat: (version: number | null): Promise<void> => inApp ? invoke('home_beat', { version }) : Promise.resolve(),
  /** The version the shell replaced the window to get away from, once. */
  homeFrozen: (): Promise<number | null> => inApp ? invoke('home_frozen') : Promise.resolve(null),
  /** Lists installed native macOS AVFoundation voices (including downloaded Enhanced/Premium and Siri voices). */
  speechVoices: (): Promise<NativeSpeechVoicesResult> => inApp
    ? invoke<{ available: boolean; voices: Array<Omit<NativeSpeechVoice, 'voiceURI'> & { voiceURI?: string; voiceUri?: string }> }>('speech_voices').then(result => ({
      available: result.available,
      voices: result.voices.flatMap(voice => {
        const uri = (voice.voiceURI ?? voice.voiceUri ?? '').trim();
        if (!uri) return [];
        const { voiceUri: _legacy, ...rest } = voice;
        return [{ ...rest, voiceURI: uri }];
      }),
    }))
    : Promise.resolve({ available: false, voices: [] }),
  speechSpeak: (request: { id: number; text: string; voiceUri: string | null; rate: number; volume: number }): Promise<void> => inApp
    ? invoke('speech_speak', { request })
    : Promise.reject(new Error('Native system speech is only available in the desktop app.')),
  speechStop: (): Promise<void> => inApp ? invoke('speech_stop') : Promise.resolve(),
  /**
   * Has the Mac's own voice read one part of reading mode's article, by number, for the page it shows. The shell keeps
   * the article's words and speaks them itself: all that comes back is how many parts there are.
   */
  browserReaderListen: (request: { id: number; load: number; part: number; voiceUri: string | null; rate: number; volume: number }): Promise<{ parts: number }> => inApp
    ? invoke<{ parts: number }>('browser_reader_listen', { request })
    : Promise.reject(new Error('Listening in reading mode is only in the desktop app.')),
  /**
   * Voice input. The shell records and transcribes on this computer, and the window only ever gets the words back.
   * A browser preview has no microphone of the app's, so it says voice input isn't there.
   */
  voiceStatus: (): Promise<VoiceStatus | null> => inApp ? invoke<VoiceStatus>('voice_status') : Promise.resolve(null),
  voiceStart: (id: number): Promise<void> => inApp ? invoke('voice_start', { request: { id } }) : Promise.reject(new Error('Voice input is only in the desktop app.')),
  voiceStop: (id: number): Promise<VoiceText> => inApp ? invoke<VoiceText>('voice_stop', { id }) : Promise.reject(new Error('Voice input is only in the desktop app.')),
  voiceCancel: (id: number): Promise<void> => inApp ? invoke('voice_cancel', { id }) : Promise.resolve(),
  onVoiceEvent: (handler: (event: NativeVoiceEvent) => void): (() => void) => {
    if (!inApp) return () => {};
    const stop = getCurrentWebview().listen<NativeVoiceEvent>('voice-input-event', message => handler(message.payload));
    return () => { void stop.then(unlisten => unlisten()); };
  },
  onNativeSpeechEvent: (handler: (event: NativeSpeechEvent) => void): (() => void) => {
    if (!inApp) return () => {};
    const stop = getCurrentWebview().listen<NativeSpeechEvent>('native-speech-event', message => handler(message.payload));
    return () => { void stop.then(unlisten => unlisten()); };
  },
  openExternal: (url: string): Promise<void> => {
    if (inApp) return invoke('open_external', { url });
    window.open(url, '_blank', 'noopener,noreferrer');
    return Promise.resolve();
  },
  /** A page from somewhere else in the app begins a visit, and one typed in the page's own bar `continues` it. */
  browserOpen: (url: string, continues = false): Promise<PageState> => inApp ? invoke('browser_open', { url, continues }) : Promise.resolve(setPreviewPage({ ...NO_PREVIEW_PAGE, url, load: previewPage.load + 1 })),
  browserPlace: (bounds: { x: number; y: number; width: number; height: number } | null): Promise<void> => inApp ? invoke('browser_place', { bounds }) : Promise.resolve(),
  /** Whether the page moved. Back from the first page of a visit, or Forward with nothing ahead, leaves it where it is. */
  browserGo: (action: 'back' | 'forward' | 'reload'): Promise<boolean> => inApp ? invoke('browser_go', { action }) : Promise.resolve(false),
  /** Reading mode, run by the shell inside the page. A preview has no page to run it in. */
  browserReader: (action: ReaderAction, look?: ReaderLook, auto = false): Promise<ReaderOutcome> => inApp
    ? invoke('browser_reader', { action, look: look ?? null, auto })
    : Promise.resolve(action === 'show' ? 'noArticle' : 'hidden'),
  browserClose: async (): Promise<void> => {
    if (inApp) return invoke('browser_close');
    setPreviewPage({ ...NO_PREVIEW_PAGE, load: previewPage.load });
  },
  browserState: (): Promise<PageState> => inApp ? invoke('browser_state') : Promise.resolve(previewPage),
  onBrowserState: (handler: (page: PageState) => void): (() => void) => {
    if (inApp) return subscribe('browser-state', handler);
    previewPageListeners.add(handler);
    return () => previewPageListeners.delete(handler);
  },
  revealDataDir: (feedExports = false, backups = false): Promise<void> => inApp ? invoke('reveal_data_dir', { feedExports, backups }) : Promise.resolve(),
  pickBackupFolder: (): Promise<string | null> => inApp ? invoke('pick_backup_folder') : Promise.resolve(null),
  exportBackupFile: (name: string): Promise<boolean> => inApp ? invoke('export_backup_file', { name }) : Promise.reject(new Error('Open the desktop app to export a backup.')),
  /** The library's own backups, read by the shell's server program, so it works while the library can't be opened. */
  listBackups: async (): Promise<OwnBackup[]> => inApp ? await invoke<OwnBackup[]>('list_backups') : [],
  /** Stops the server, puts the backup in the library's place with the library set aside, and starts it again. */
  restoreBackup: async (name: string): Promise<void> => {
    if (!inApp) throw new Error('Open the desktop app to restore a backup.');
    await invoke('restore_backup', { name });
  },
  revealLogs: (): Promise<void> => inApp ? invoke('reveal_logs') : Promise.resolve(),
  updateStatus: (): Promise<UpdateState> => inApp
    ? invoke('update_status')
    : Promise.resolve({ status: 'idle', currentVersion: '0.1.0', version: null, notes: null, downloaded: 0, total: null, error: null }),
  checkForUpdate: (silent = false): Promise<UpdateState> => inApp
    ? invoke('check_for_update', { silent })
    : Promise.resolve({ status: silent ? 'idle' : 'up_to_date', currentVersion: '0.1.0', version: null, notes: null, downloaded: 0, total: null, error: null }),
  installUpdate: (): Promise<void> => inApp ? invoke('install_update') : Promise.resolve(),
  onUpdateStatus: (handler: (state: UpdateState) => void): (() => void) => subscribe('update-status', handler),
  onCheckForUpdates: (handler: () => void): (() => void) => subscribe('check-for-updates', handler),
  /** Back (-1) or Forward (1) from the Go menu, which has ⌘[ and ⌘] even while the page has the keyboard. */
  onGo: (handler: (by: -1 | 1) => void): (() => void) => subscribe<number>('go', by => handler(by < 0 ? -1 : 1)),
  onServerStatus: (handler: (status: ServerStatus) => void): (() => void) => subscribe('server-status', handler),
  onTrayRefresh: (handler: () => void): (() => void) => subscribe('tray-refresh', handler),
  onSignInReview: (handler: () => void): (() => void) => {
    if (!inApp) return () => {};
    const stop = getCurrentWebview().listen('review-sign-in', handler);
    return () => { void stop.then(unlisten => unlisten()); };
  },
  takeSignInReview: (): Promise<string | null> => inApp ? invoke('take_sign_in_review') : Promise.resolve(null),
  // Keeps the window's own frame and menus matching a theme chosen in Settings. Null follows the system.
  setWindowTheme: (theme: 'light' | 'dark' | null): void => { if (inApp) void getCurrentWindow().setTheme(theme).catch(() => {}); },
  // The app's own webview only, as a browser's zoom is. In a browser the browser's own zoom does this.
  setZoom: (factor: number): void => { if (inApp) void getCurrentWebview().setZoom(factor).catch(() => {}); },
  focusWindow: (): void => { if (inApp) void getCurrentWindow().setFocus(); },
};

function subscribe<T>(event: string, handler: (payload: T) => void): () => void {
  if (!inApp) return () => {};
  const stop = listen<T>(event, message => handler(message.payload));
  return () => { void stop.then(unlisten => unlisten()); };
}
