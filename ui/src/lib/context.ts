import { createContext, useCallback, useContext, useState } from 'react';
import { native } from './native.ts';
import type { KeysStatus, PublicSource, ServerStatus, Status } from './types.ts';
import type { SettingsSection } from './settings-nav.ts';
import type { ConnectionsSection } from './connections-nav.ts';
import type { PageArrows } from './arrows.ts';

export type View = 'home' | 'today' | 'source' | 'folder' | 'youtube' | 'podcasts' | 'everything' | 'saved' | 'agent' | 'automations' | 'browser' | 'connections' | 'connection' | 'settings' | 'people' | 'mentions';
export interface Route { view: View; transcripts?: boolean; collectionHistory?: boolean; sourceId: string | null; folder?: string | null; searchQuery?: string | null; chatId?: string | null; noteId?: string | null; automationId?: string | null; refreshId?: string | null; connectionId?: string | null; from?: string | null; settingsSection?: SettingsSection | null; /** In People: the one network shown, or null for all of them. */ network?: 'x' | 'bluesky' | 'mastodon' | null; /** In People: everyone as a list, with one person's page beside it, where `sourceId` says whose. */ everyone?: boolean }

/** The panels that can show on the window's right edge: a refresh as it runs, and what ran on a schedule. */
export type SidePanel = 'refresh' | 'runs';

export interface AppContextValue {
  route: Route;
  /** Goes to a place. `replace` is for one that's gone, so it doesn't stay behind the Back arrow. */
  /** `item` opens that item there, as if it had been chosen. */
  navigate(hash: string, options?: { replace?: boolean; item?: string }): void;
  canGoBack: boolean;
  canGoForward: boolean;
  /** The places before and after this one, by address, so the arrows can say where they go. */
  backPlace: string | null;
  forwardPlace: string | null;
  /** What holds the page while one shows, if anything. The arrows move that page first. */
  pageArrows: PageArrows | null;
  /** Holds the page for the arrows, until the function it returns lets go. */
  claimPageArrows(owner: PageArrows): () => void;
  goBack(): void;
  goForward(): void;
  /** The item last chosen in this place, for coming back to it. */
  rememberedItem(): string | null;
  /** The item a link opened, when that's how this place was reached. */
  openedItem(): string | null;
  rememberItem(id: string): void;
  status: Status | null;
  /** How many unread posts People shows, which leaves out anyone quieted and what X's hidden words hide. The core counts it. */
  peopleUnread: number;
  sources: PublicSource[];
  /** True once the initial source list has loaded for the running server. */
  sourcesLoaded: boolean;
  server: ServerStatus;
  /** Increases whenever the server (re)starts, so views reload what they show. */
  epoch: number;
  refreshing: boolean;
  /** Which panel is showing on the window's right edge, if any. Only one shows at a time. */
  panel: SidePanel | null;
  showPanel(next: SidePanel | null | ((showing: SidePanel | null) => SidePanel | null)): void;
  /**
   * Refreshes everything, or one section, and says how it went: new items in a notice, or failures in a message that links
   * to the refresh log. Every view reloads when it ends, even if its request was lost, because the window follows the server.
   */
  refreshAll(): Promise<void>;
  refreshSection(section: string, label: string): Promise<void>;
  /** Collects one source now, whatever its schedule says, the same way. */
  refreshSource(sourceId: string, label: string): Promise<void>;
  /** Reads the library's state. True when a refresh had ended or collected something since, and the views reloaded. */
  loadStatus(): Promise<boolean>;
  loadSources(): Promise<void>;
  announce(message: string): void;
  fail(error: unknown): void;
  /** How saved keys are kept, once the server has said. */
  keys: KeysStatus | null;
  loadKeys(): Promise<void>;
  /** Whether this system has Home yet, and where its frame's document is. Only the shell knows. */
  homeFrame: { available: boolean; address: string } | null;
  /** Whether the unified Settings modal sheet is open. */
  settingsOpen: boolean;
  /** Whether the unified Connections modal sheet is open. */
  connectionsOpen: boolean;
  /** Whether a per-source Settings modal sheet is open. */
  sourceSettingsOpen: boolean;
  /** Whether the first-run setup guide modal is open. */
  onboardingOpen: boolean;
  /** Opens the unified Settings modal sheet, optionally targeting a section and anchor. */
  openSettings(section?: SettingsSection, anchor?: string): void;
  /** Opens a setting that isn't on a Settings page, from its address in the search. */
  openPlace(hash: string): void;
  /** Closes the unified Settings modal sheet without disturbing the underlying view. */
  closeSettings(): void;
  /** Opens the unified Connections modal sheet, optionally targeting a category or pane. */
  openConnections(section?: ConnectionsSection): void;
  /** Closes the unified Connections modal sheet without disturbing the underlying view. */
  closeConnections(): void;
  /** Opens a focused per-source settings modal sheet over the current view. */
  openSourceSettings(sourceId: string): void;
  /** Closes the per-source settings modal sheet. */
  closeSourceSettings(): void;
  /** Opens the guided library setup flow from anywhere on this computer. */
  openOnboarding(): void;
  /** Signals mounted views to reload after an in-place Settings/account/retention change. */
  bumpEpoch(): void;
  /** Increments when navigating to a specific item on the already-active hash. */
  openSignal: number;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const value = useContext(AppContext);
  if (!value) throw new Error('Missing app context.');
  return value;
}

/** Runs one user action at a time for a control, routing failures to the shared notice. */
export function useTask(): [boolean, (work: () => Promise<void>) => Promise<void>] {
  const { fail } = useApp();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    try { await work(); }
    catch (error) { fail(error); }
    finally { setBusy(false); }
  }, [fail]);
  return [busy, run];
}

/**
 * One user action that ends or restarts the server. The shell answers as soon as the next server is on its way, so this
 * waits until it's back, or has said why not, and holds what the control says meanwhile. `then` gets how the server is.
 */
export function useServerTask<T>(): [T | null, (doing: T, work: () => Promise<unknown>, then?: (state: string) => unknown) => Promise<void>] {
  const { fail } = useApp();
  const [doing, setDoing] = useState<T | null>(null);
  const run = useCallback(async (next: T, work: () => Promise<unknown>, then?: (state: string) => unknown) => {
    setDoing(next);
    try {
      await work();
      let { state } = await native.serverStatus();
      while (state === 'starting') {
        await new Promise(resolve => { setTimeout(resolve, 150); });
        ({ state } = await native.serverStatus());
      }
      await then?.(state);
    } catch (error) { fail(error); }
    finally { setDoing(null); }
  }, [fail]);
  return [doing, run];
}
