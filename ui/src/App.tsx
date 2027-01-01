import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, X as Close } from 'lucide-react';
import { api, ApiError, setApiBase } from './lib/api.ts';
import { keysBanner, keysMayChange } from './lib/keys.ts';
import { AppContext, useApp, type AppContextValue, type Route, type SidePanel } from './lib/context.ts';
import { routeFromHash } from './lib/routes.ts';
import { isNetwork } from './lib/people.ts';
import { settingsAnchorFromHash, settingsSectionFromHash, type SettingsSection } from './lib/settings-nav.ts';
import { connectionsSectionFromHash, sourceSettingsIdFromHash, type ConnectionsSection } from './lib/connections-nav.ts';
import { DIRECTORY_SEARCH_EVENT } from './lib/directory-search.ts';
import { arrowStep, samePress, type PageArrows } from './lib/arrows.ts';
import { currentEntry, openAt, openedItem as opened, rememberItem as remember, replaceVisit, startTrail, stepTrail, type Trail, visit } from './lib/history.ts';
import { refreshAgentStatus } from './lib/agent.ts';
import { inApp, native } from './lib/native.ts';
import { chooseTextSize, stepTextSize, textSize, textSizeKey } from './lib/text-size.ts';
import { PlaybackProvider } from './lib/podcast-playback.tsx';
import { SpeechProvider } from './lib/speech.tsx';
import { NowPlaying } from './components/NowPlaying.tsx';
import { PodcastBar } from './components/PodcastBar.tsx';
import { SpeechBar } from './components/SpeechBar.tsx';
import { PodcastExcerpt } from './components/PodcastExcerpt.tsx';
import { AgentReadingList } from './components/AgentReadingList.tsx';
import { CommandPalette } from './components/CommandPalette.tsx';
import { ShortcutsModal } from './components/ShortcutsModal.tsx';
import { closeAgentReadingList, setUiActionHandler, useAgentReadingList } from './lib/ui-actions.ts';
import { onItemsChanged, onTurnEnded } from './lib/live-turn.ts';
import { libraryMoved, refreshFor, syncMessage, type Seen } from './lib/refresh.ts';
import type { HomeView, KeysStatus, OnboardingState, OnboardingView, Page, PublicSource, RefreshRun, RefreshRunDetail, ServerStatus, SignInRequest, Status, SyncResponse, UpdateState } from './lib/types.ts';
import { DeviceSignIn } from './components/DeviceSignIn.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { RefreshPanel } from './components/RefreshPanel.tsx';
import { RunsPanel } from './components/RunsPanel.tsx';
import { Boot } from './views/Boot.tsx';
import { Home } from './views/Home.tsx';
import { TranscriptSearch } from './views/TranscriptSearch.tsx';
import { Today } from './views/Today.tsx';
import { Archive } from './views/Archive.tsx';
import { AgentView } from './views/Agent.tsx';
import { AutomationsView } from './views/Automations.tsx';
import { BrowserView } from './views/Browser.tsx';
import { ConnectionDetail } from './views/ConnectionDetail.tsx';
import { ConnectionsModal } from './components/ConnectionsModal.tsx';
import { OnboardingModal } from './components/OnboardingModal.tsx';
import { OnboardingSaver, type OnboardingPatch } from './lib/onboarding.ts';
import { collectPicks, loadOnboardingPicks, removeOnboardingPick, type SetupSessionPicks } from './lib/setup-collect.ts';
import { useOpenItem } from './lib/open-item.ts';
import { takeRestored } from './components/RestoreBackup.tsx';
import { SettingsModal } from './components/SettingsModal.tsx';
import { SourceSettingsSheet } from './components/SourceSettingsSheet.tsx';
import { PeopleView } from './views/People.tsx';
import { MentionsView } from './views/Mentions.tsx';

const parseRoute = () => routeFromHash(location.hash);
const isOverlayHash = (hash: string) => settingsSectionFromHash(hash) !== null || connectionsSectionFromHash(hash) !== null || sourceSettingsIdFromHash(hash) !== null;

/** The sources, a page at a time. */
async function everySource(): Promise<PublicSource[]> {
  const rows: PublicSource[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page: { items: PublicSource[]; nextOffset: number | null } = await api(`/sources?limit=100&offset=${offset}`);
    rows.push(...page.items);
    offset = page.nextOffset;
  }
  return rows;
}

/** Wires safe local UI actions from the agent (`ui_open_item`, `ui_open_note`, `ui_open_view`) into app navigation and playback. */
function UiActionBridge() {
  const { navigate, openSettings, openConnections, fail } = useApp();
  const { openItemById } = useOpenItem();
  useEffect(() => {
    setUiActionHandler(async action => {
      try {
        if (action.ui === 'open_item') {
          await openItemById(action.id, action.seconds);
          return;
        }
        if (action.ui === 'open_note') {
          navigate(`agent/note/${encodeURIComponent(action.id)}`);
          return;
        }
        if (action.ui === 'open_view') {
          if (action.view === 'settings') { const place = `settings/${action.settingsSection ?? 'general'}`; openSettings(settingsSectionFromHash(place) ?? 'general', settingsAnchorFromHash(place)); return; }
          if (action.view === 'connections') { openConnections('all'); return; }
          if (action.view === 'source' && action.sourceId) { navigate(`source/${encodeURIComponent(action.sourceId)}`); return; }
          if (action.view === 'folder' && action.folder) { navigate(`folder/${encodeURIComponent(action.folder)}`); return; }
          navigate(action.view);
        }
      } catch (error) {
        fail(error);
      }
    });
    return () => setUiActionHandler(null);
  }, [fail, navigate, openConnections, openItemById, openSettings]);
  return null;
}

export function App() {
  const [server, setServer] = useState<ServerStatus | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [openSignal, setOpenSignal] = useState(0);
  const initialSettingsOverlay = settingsSectionFromHash(location.hash);
  const initialConnectionsOverlay = initialSettingsOverlay ? null : connectionsSectionFromHash(location.hash);
  const initialSourceOverlay = initialSettingsOverlay || initialConnectionsOverlay ? null : sourceSettingsIdFromHash(location.hash);
  const initialOverlay = initialSettingsOverlay !== null || initialConnectionsOverlay !== null || initialSourceOverlay !== null;
  const initialContentHash = initialOverlay ? 'today' : ((location.hash.startsWith('#') ? location.hash.slice(1) : location.hash).trim() || 'today');
  const [route, setRoute] = useState<Route>(() => (initialOverlay ? { view: 'today', sourceId: null } : parseRoute()));
  const [settingsModal, setSettingsModal] = useState<{ section: SettingsSection; anchor?: string; nonce: number } | null>(() => (initialSettingsOverlay ? { section: initialSettingsOverlay, anchor: settingsAnchorFromHash(location.hash), nonce: 0 } : null));
  const [connectionsModal, setConnectionsModal] = useState<ConnectionsSection | null>(() => initialConnectionsOverlay);
  const lastSettingsSection = useRef<SettingsSection>(initialSettingsOverlay ?? 'general');
  const lastContentHash = useRef<string>(initialContentHash);
  const scrollNonce = useRef(0);
  const [sourceSettingsId, setSourceSettingsId] = useState<string | null>(() => initialSourceOverlay);
  const [onboardingState, setOnboardingState] = useState<OnboardingState | null>(null);
  const [libraryId, setLibraryId] = useState<string | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  // Setup set aside while Settings or Connections, opened from it, is showing. It comes back when the last of them
  // closes, however they close. Only Skip setup and the last step's button end setup.
  const [onboardingSuspended, setOnboardingSuspended] = useState(false);
  const onboardingOpenRef = useRef(false);
  onboardingOpenRef.current = onboardingOpen;
  const onboardingSuspendedRef = useRef(false);
  onboardingSuspendedRef.current = onboardingSuspended;
  // Once setup has shown in this window, or ended, what this window knows is newer than the server's answer, so a
  // server restart never opens it again by itself.
  const onboardingShownRef = useRef(false);
  const onboardingFailRef = useRef<(error: unknown) => void>(() => {});
  const [onboardingSaver] = useState(() => new OnboardingSaver(
    patch => api<OnboardingView>('/onboarding', { method: 'PATCH', body: patch }).then(view => view.state),
    {
      onSaved: setOnboardingState,
      onGiveUp: () => onboardingFailRef.current(new Error('Your setup progress could not be saved, so setup may open again next time.')),
    },
  ));
  const anyOtherModalRef = useRef(false);
  anyOtherModalRef.current = settingsModal !== null || connectionsModal !== null || sourceSettingsId !== null;
  const shellRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [peopleUnread, setPeopleUnread] = useState(0);
  const [sources, setSources] = useState<PublicSource[]>([]);
  const [sourcesLoaded, setSourcesLoaded] = useState(false);
  // A refresh's message links to its place in the log, which has what the message leaves out.
  const [error, setError] = useState<{ message: string; details?: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [keys, setKeys] = useState<KeysStatus | null>(null);
  const [refreshingLocally, setRefreshingLocally] = useState(false);
  const [approvedDevice, setApprovedDevice] = useState<SignInRequest | null>(null);
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const agentReadingList = useAgentReadingList();
  useEffect(() => { closeAgentReadingList(); }, [route]);
  useEffect(() => {
    const onNavClick = (event: MouseEvent) => {
      if ((event.target as HTMLElement | null)?.closest('.sidebar a')) closeAgentReadingList();
    };
    window.addEventListener('click', onNavClick, true);
    return () => window.removeEventListener('click', onNavClick, true);
  }, []);
  const [dismissedUpdate, setDismissedUpdate] = useState<string | null>(null);
  const lastUpdateCheckAt = useRef(0);
  const [panel, showPanel] = useState<SidePanel | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const statusTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const statusSeq = useRef(0);
  // What the window last knew of refreshing, when it last reloaded its views for one, and a refresh it asked for and is
  // following because its request was lost, with the section's name for the message.
  const seen = useRef<Seen | null>(null);
  const caughtUpAt = useRef(0);
  const following = useRef<number | null>(null);
  const followLabel = useRef<string | undefined>(undefined);
  // Where the arrows go. It's only for this window, and starts again when the app does.
  const trail = useRef<Trail>(startTrail(`#${initialContentHash}`));
  const [trailEnds, setTrailEnds] = useState<{ back: string | null; forward: string | null }>({ back: null, forward: null });
  const canGoBack = trailEnds.back !== null;
  const canGoForward = trailEnds.forward !== null;
  // While a page shows, what holds it, so the one pair of arrows moves the page first. See `ui/src/lib/arrows.ts`.
  const pageArrows = useRef<PageArrows | null>(null);
  const [pageOwner, setPageOwner] = useState<PageArrows | null>(null);
  // Presses wait their turn, because the shell answers whether the page moved, and the next press goes on from there.
  const stepping = useRef<Promise<void>>(Promise.resolve());
  // When the window last took ⌘[ or ⌘] itself, so the Go menu's copy of that press does nothing.
  const keyStepAt = useRef(Number.NEGATIVE_INFINITY);
  const [homeFrame, setHomeFrame] = useState<{ available: boolean; address: string } | null>(null);
  const openedHome = useRef(false);

  const moveTrail = useCallback((next: Trail) => {
    trail.current = next;
    setTrailEnds({ back: next.entries[next.index - 1]?.hash ?? null, forward: next.entries[next.index + 1]?.hash ?? null });
  }, []);
  // The trail moves first, so the address change that follows is already where it is.
  const stepPlace = useCallback((by: -1 | 1) => {
    const next = stepTrail(trail.current, by);
    if (next === trail.current) return;
    moveTrail(next);
    location.replace(`#${currentEntry(next).hash}`);
  }, [moveTrail]);
  const step = useCallback((by: -1 | 1) => {
    stepping.current = stepping.current.then(async () => {
      const owner = pageArrows.current;
      const where = await arrowStep(by, owner, way => native.browserGo(way < 0 ? 'back' : 'forward'));
      if (where === 'leave') owner?.leave?.();
      else if (where === 'place') stepPlace(by);
    });
  }, [stepPlace]);
  const claimPageArrows = useCallback((owner: PageArrows) => {
    pageArrows.current = owner;
    setPageOwner(owner);
    return () => {
      if (pageArrows.current !== owner) return;
      pageArrows.current = null;
      setPageOwner(null);
    };
  }, []);
  const navigate = useCallback((hash: string, options?: { replace?: boolean; item?: string }) => {
    // Navigating to a new destination supersedes restoring focus to the button that opened a modal.
    returnFocusRef.current = null;
    closeAgentReadingList();
    setSettingsModal(null);
    setConnectionsModal(null);
    setSourceSettingsId(null);
    const clean = hash.startsWith('#') ? hash.slice(1) : hash;
    if (options?.item !== undefined && !options.replace) {
      moveTrail(openAt(trail.current, hash, options.item));
      const current = (location.hash.startsWith('#') ? location.hash.slice(1) : location.hash) || 'today';
      if (current === clean) {
        setOpenSignal(n => n + 1);
      } else {
        location.hash = clean;
      }
      return;
    }
    if (!options?.replace) { location.hash = clean; return; }
    moveTrail(replaceVisit(trail.current, clean));
    location.replace(`#${clean}`);
  }, [moveTrail]);
  const goBack = useCallback(() => step(-1), [step]);
  const goForward = useCallback(() => step(1), [step]);
  const rememberedItem = useCallback(() => currentEntry(trail.current).item, []);
  const rememberItem = useCallback((id: string) => { trail.current = remember(trail.current, id); }, []);
  const openedItem = useCallback(() => opened(trail.current), []);

  const bumpEpoch = useCallback(() => {
    setEpoch(value => value + 1);
  }, []);

  const captureFocus = useCallback(() => {
    if (!returnFocusRef.current && document.activeElement instanceof HTMLElement && shellRef.current?.contains(document.activeElement)) {
      returnFocusRef.current = document.activeElement;
    }
  }, []);

  const persistOnboarding = useCallback((patch: OnboardingPatch) => {
    setOnboardingState(current => ({
      status: patch.status ?? current?.status ?? 'in_progress',
      step: patch.step !== undefined ? patch.step : (current?.step ?? null),
      selectedKinds: patch.selectedKinds ?? current?.selectedKinds ?? [],
      selectedSocial: patch.selectedSocial ?? current?.selectedSocial ?? [],
      completedAt: patch.status === 'completed'
        ? (current?.status === 'completed' && current.completedAt ? current.completedAt : new Date().toISOString())
        : patch.status !== undefined ? null : (current?.completedAt ?? null),
    }));
    void onboardingSaver.save(patch);
  }, [onboardingSaver]);

  // Settings or Connections opened from setup, by a button, a link, the agent, or the address, sets it aside rather
  // than ending it. The refs change at once, because one action can arrive here twice before React renders.
  const suspendOnboardingIfOpen = useCallback(() => {
    if (!onboardingOpenRef.current) return;
    onboardingOpenRef.current = false;
    onboardingSuspendedRef.current = true;
    setOnboardingOpen(false);
    setOnboardingSuspended(true);
  }, []);

  const openSettings = useCallback((section?: SettingsSection, anchor?: string) => {
    captureFocus();
    suspendOnboardingIfOpen();
    const next = section ?? lastSettingsSection.current;
    lastSettingsSection.current = next;
    setConnectionsModal(null);
    setSourceSettingsId(null);
    scrollNonce.current += 1;
    setSettingsModal({ section: next, anchor, nonce: scrollNonce.current });
  }, [captureFocus, suspendOnboardingIfOpen]);

  const closeSettings = useCallback(() => {
    setSettingsModal(null);
    // Restore the underlying content hash without mutating the trail or wiping rememberedItem.
    if (isOverlayHash(location.hash)) location.replace(`#${lastContentHash.current || 'today'}`);
  }, []);

  // Setup set aside comes back once nothing it was set aside for is showing.
  useEffect(() => {
    if (!onboardingSuspended || settingsModal !== null || connectionsModal !== null || sourceSettingsId !== null) return;
    onboardingSuspendedRef.current = false;
    onboardingOpenRef.current = true;
    setOnboardingSuspended(false);
    setOnboardingOpen(true);
  }, [connectionsModal, onboardingSuspended, settingsModal, sourceSettingsId]);

  const onboardingStatus = onboardingState?.status;
  const openOnboarding = useCallback(() => {
    captureFocus();
    onboardingShownRef.current = true;
    onboardingSuspendedRef.current = false;
    onboardingOpenRef.current = true;
    setOnboardingSuspended(false);
    setSettingsModal(null);
    setConnectionsModal(null);
    setSourceSettingsId(null);
    if (isOverlayHash(location.hash)) location.replace(`#${lastContentHash.current || 'today'}`);
    setOnboardingOpen(true);
    // Setup left part-way picks up at the same step. Setup that was finished or skipped starts from the top.
    persistOnboarding(
      onboardingStatus === 'in_progress'
        ? { status: 'in_progress' }
        : { status: 'in_progress', step: 'welcome', selectedKinds: [] },
    );
  }, [captureFocus, onboardingStatus, persistOnboarding]);

  const closeOnboarding = useCallback(() => {
    onboardingShownRef.current = true;
    onboardingOpenRef.current = false;
    onboardingSuspendedRef.current = false;
    setOnboardingOpen(false);
    setOnboardingSuspended(false);
  }, []);

  // An item cited in setup's chat, or a reading link on a page shown in setup, opens with setup set aside, still in
  // progress. The Setup guide in Settings, or the next launch, picks it up at the same step.
  const setAsideOnboarding = useCallback((destination?: { hash: string; item?: string }) => {
    closeOnboarding();
    if (destination) navigate(destination.hash, destination.item !== undefined ? { item: destination.item } : undefined);
  }, [closeOnboarding, navigate]);

  const openConnections = useCallback((section: ConnectionsSection = 'all') => {
    captureFocus();
    suspendOnboardingIfOpen();
    setSettingsModal(null);
    setSourceSettingsId(null);
    setConnectionsModal(section);
  }, [captureFocus, suspendOnboardingIfOpen]);

  const closeConnections = useCallback(() => {
    setConnectionsModal(null);
    if (isOverlayHash(location.hash)) {
      location.replace(`#${lastContentHash.current || 'today'}`);
    }
  }, []);

  const openSourceSettings = useCallback((sourceId: string) => {
    captureFocus();
    setSourceSettingsId(sourceId);
  }, [captureFocus]);

  const openPlace = useCallback((hash: string) => {
    const connections = connectionsSectionFromHash(hash);
    if (connections) openConnections(connections);
    else if (hash === 'shortcuts') {
      closeSettings();
      // Setup set aside comes back when Settings closes, and it's the whole task.
      if (!onboardingSuspendedRef.current) { captureFocus(); setShortcutsOpen(true); }
    } else {
      // Navigating to a non-modal view sets suspended setup aside rather than bouncing back into it.
      if (onboardingSuspendedRef.current) closeOnboarding();
      navigate(hash);
    }
  }, [captureFocus, closeOnboarding, closeSettings, navigate, openConnections]);

  const closeSourceSettings = useCallback(() => {
    setSourceSettingsId(null);
    if (sourceSettingsIdFromHash(location.hash) !== null) {
      location.replace(`#${lastContentHash.current || 'today'}`);
    }
  }, []);

  const announce = useCallback((message: string) => {
    clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = setTimeout(() => setNotice(null), 5000);
  }, []);
  const fail = useCallback((value: unknown) => {
    if ((value as Error | undefined)?.name === 'AbortError') return;
    setError({ message: value instanceof Error ? value.message : typeof value === 'string' ? value : 'Something went wrong. Please try again.' });
  }, []);
  onboardingFailRef.current = fail;

  const loadSources = useCallback(async () => {
    setSources(await everySource());
    setSourcesLoaded(true);
  }, []);

  const loadStatus = useCallback(async (): Promise<boolean> => {
    const seq = ++statusSeq.current;
    clearTimeout(statusTimer.current);
    const next = await api<Status>('/status');
    // Ignore stale responses if a newer status poll has already started.
    if (seq !== statusSeq.current) return false;
    const nextSeen: Seen = { syncing: next.syncing, lastSyncedAt: next.lastSyncedAt, total: next.total, sourceCount: next.sourceCount };
    const moved = libraryMoved(seen.current, nextSeen);
    seen.current = nextSeen;
    if (next.libraryId) {
      setLibraryId(next.libraryId);
      serverLibraryKeyRef.current = next.libraryId;
    }
    setStatus(next);
    // What People shows as unread is the core's count of its own list, read whenever the library's counts are.
    void api<{ total: number }>('/people/posts?unread=true&limit=1')
      .then(page => { if (seq === statusSeq.current) setPeopleUnread(page.total); })
      .catch(() => {});
    // Scheduled and other clients' refreshes run on the server, so follow them while they last.
    if (next.syncing) statusTimer.current = setTimeout(() => void loadStatus().catch(() => {}), 1500);
    // Every view loads again, as changing sections would, so what a refresh brought shows wherever the person is.
    if (moved) { caughtUpAt.current = Date.now(); setEpoch(value => value + 1); }
    return moved;
  }, []);

  const loadKeys = useCallback(async () => {
    setKeys((await api<{ keys: KeysStatus }>('/credentials')).keys);
  }, []);

  const reportSync = useCallback((result: SyncResponse, label?: string) => {
    const message = syncMessage(result, label);
    if ('error' in message) setError(message.error);
    else announce(message.announce);
  }, [announce]);

  const catchUpAfter = useCallback((askedAt: number) => {
    if (caughtUpAt.current >= askedAt) return;
    caughtUpAt.current = Date.now();
    setEpoch(value => value + 1);
  }, []);

  const collect = useCallback(async (body: { section?: string; sourceId?: string }, label?: string) => {
    const askedAt = Date.now();
    setRefreshingLocally(true);
    // Follow the refresh on the server as well, so the window sees it end even if this request doesn't come back.
    const look = setTimeout(() => void loadStatus().catch(() => {}), 500);
    try {
      const result = await api<SyncResponse>('/sync', { method: 'POST', body });
      await loadStatus();
      catchUpAfter(askedAt);
      reportSync(result, label);
    } catch (value) {
      // A long refresh can outlast the window's request, and one can already be running. Either way the server carries
      // on, so this follows it, and says how it went once it ends, rather than calling it a failure.
      const now = await api<Status>('/status').catch(() => null);
      const ended = now && !now.syncing ? await api<Page<RefreshRun>>('/refreshes?limit=1').then(page => refreshFor(page.items, askedAt)).catch(() => null) : null;
      if (now?.syncing || ended) {
        followLabel.current = label;
        following.current = askedAt;
        if (ended) {
          await loadStatus().catch(() => {});
          catchUpAfter(askedAt);
        } else {
          void loadStatus().catch(() => {});
        }
      } else fail(value);
    } finally {
      clearTimeout(look);
      setRefreshingLocally(false);
    }
  }, [catchUpAfter, fail, loadStatus, reportSync]);
  const refreshAll = useCallback(() => collect({}), [collect]);
  const refreshSection = useCallback((section: string, label: string) => collect({ section }, label), [collect]);
  const refreshSource = useCallback((sourceId: string, label: string) => collect({ sourceId }, label), [collect]);

  // Setup closed before its last step collected what was picked, so the app does it, and shows each as it comes in.
  const collectingSetupRef = useRef(false);
  const queuedSetupPicksRef = useRef<{ picks: SetupSessionPicks; libraryKey: string } | null>(null);
  const serverLibraryKeyRef = useRef('default');
  if (libraryId) serverLibraryKeyRef.current = libraryId;
  else if (server?.dataDir || server?.url) serverLibraryKeyRef.current = server.dataDir || server.url || 'default';
  const collectSetupPicks = useCallback(async (picks: SetupSessionPicks, explicitLibraryKey?: string) => {
    if (picks.sourceIds.length === 0) return;
    const batchKey = explicitLibraryKey || serverLibraryKeyRef.current;
    if (collectingSetupRef.current) {
      const prev = queuedSetupPicksRef.current;
      queuedSetupPicksRef.current = {
        libraryKey: batchKey,
        picks: {
          sourceIds: [...new Set([...(prev?.libraryKey === batchKey ? prev.picks.sourceIds : []), ...picks.sourceIds])],
        },
      };
      return;
    }
    collectingSetupRef.current = true;
    setRefreshingLocally(true);
    try {
      let next: { picks: SetupSessionPicks; libraryKey: string } | null = { picks, libraryKey: batchKey };
      while (next) {
        const batch = next.picks;
        const key = next.libraryKey;
        try {
          const items = await collectPicks({
            sources: everySource,
            source: id => api<PublicSource>(`/sources/${encodeURIComponent(id)}`).catch(error => (
              error instanceof ApiError && error.status === 404 ? null : Promise.reject(error)
            )),
            syncing: async () => (await api<Status>('/status')).syncing,
            sync: body => api<SyncResponse>('/sync', { method: 'POST', body }),
            busy: error => error instanceof ApiError && error.code === 'busy',
            collected: () => Promise.all([loadStatus(), loadSources()]),
            onResolved: sourceId => {
              removeOnboardingPick(typeof localStorage !== 'undefined' ? localStorage : null, key, sourceId);
            },
          }, batch);
          if (items.length) reportSync({ ok: items.every(item => item.status === 'ok'), items, failures: items.filter(item => item.status === 'error'), run: null }, 'What you picked');
        } catch (value) {
          fail(value);
        }
        next = queuedSetupPicksRef.current;
        queuedSetupPicksRef.current = null;
      }
    } finally {
      collectingSetupRef.current = false;
      setRefreshingLocally(false);
      void loadStatus().catch(() => {});
    }
  }, [fail, loadSources, loadStatus, reportSync]);

  const completeOnboarding = useCallback((collected: boolean, picks: SetupSessionPicks) => {
    closeOnboarding();
    persistOnboarding({ status: 'completed', step: 'finish' });
    navigate(homeFrame?.available ? 'home' : 'today');
    if (!collected) void collectSetupPicks(picks);
  }, [closeOnboarding, collectSetupPicks, homeFrame?.available, navigate, persistOnboarding]);

  const skipOnboarding = useCallback((picks: SetupSessionPicks) => {
    closeOnboarding();
    persistOnboarding({ status: 'skipped' });
    void collectSetupPicks(picks);
  }, [closeOnboarding, collectSetupPicks, persistOnboarding]);

  // Keep sidebar unread and saved counts in sync whenever agent saves, marks, or Undo completes.
  useEffect(() => {
    if (server?.state !== 'running') return;
    return onItemsChanged(() => { void loadStatus().catch(() => {}); });
  }, [loadStatus, server?.state]);

  // Once a refresh the window lost track of has ended, say how it went, from the refresh log.
  useEffect(() => {
    if (following.current === null || !status || status.syncing) return;
    const askedAt = following.current;
    const label = followLabel.current;
    following.current = null;
    catchUpAfter(askedAt);
    void api<Page<RefreshRun>>('/refreshes?limit=1').then(async page => {
      const run = refreshFor(page.items, askedAt);
      if (run) reportSync({ ok: run.failed === 0, items: [], failures: [], run: await api<RefreshRunDetail>(`/refreshes/${encodeURIComponent(run.id)}`) }, label);
    }).catch(() => {});
  }, [catchUpAfter, reportSync, status]);
  const refreshRef = useRef(refreshAll);
  refreshRef.current = refreshAll;

  // The agent can add, subscribe to, or change a source without a card, so the sidebar catches up when it finishes.
  useEffect(() => onTurnEnded(() => {
    void loadSources().catch(() => {});
    void loadStatus().catch(() => {});
  }), [loadSources, loadStatus]);

  // The window can open before the server is ready, and the server can restart under it.
  useEffect(() => {
    let current = true;
    const apply = (next: ServerStatus) => {
      if (!current) return;
      setServer(next);
      setApiBase(next.url);
      if (next.state === 'running') setEpoch(value => value + 1);
      else { setSourcesLoaded(false); setLibraryId(null); }
    };
    const stop = native.onServerStatus(apply);
    void native.serverStatus().then(apply);
    const stopTray = native.onTrayRefresh(() => void refreshRef.current());
    const stopUpdate = native.onUpdateStatus(setUpdate);
    const stopCheckUpdates = native.onCheckForUpdates(() => {
      setDismissedUpdate(null);
      lastUpdateCheckAt.current = Date.now();
      announce('Checking for updates…');
      void native.checkForUpdate(false).then(next => {
        setUpdate(next);
        if (next.status === 'available' && next.version) announce(`fn internet ${next.version} is available.`);
        else if (next.status === 'up_to_date') announce(`fn internet ${next.currentVersion} is up to date.`);
        else if (next.status === 'error') fail(new Error(next.error ?? 'Could not check for updates right now.'));
      }).catch(fail);
    });
    void native.updateStatus().then(setUpdate).catch(() => {});
    return () => { current = false; stop(); stopTray(); stopUpdate(); stopCheckUpdates(); };
  }, [announce, fail]);

  useEffect(() => {
    if (server?.state !== 'running') return;
    const restored = takeRestored();
    if (restored) announce(restored);
  }, [announce, server?.state]);

  // Quietly check for a signed app update shortly after launch, then every 6 hours while the app stays open.
  // Also re-check on window focus or visibility after sleep once 6 hours have passed.
  useEffect(() => {
    if (!inApp || server?.state !== 'running') return;
    const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
    const POLL_INTERVAL_MS = 30 * 60 * 1000;
    const runSilentCheck = () => {
      lastUpdateCheckAt.current = Date.now();
      void native.checkForUpdate(true).then(setUpdate).catch(() => {});
    };
    const checkIfDue = () => {
      if (lastUpdateCheckAt.current > 0 && Date.now() - lastUpdateCheckAt.current >= CHECK_INTERVAL_MS) {
        runSilentCheck();
      }
    };
    let initialTimer: ReturnType<typeof setTimeout> | undefined;
    if (lastUpdateCheckAt.current === 0) {
      initialTimer = setTimeout(() => {
        if (lastUpdateCheckAt.current === 0) runSilentCheck();
      }, 4000);
    } else {
      checkIfDue();
    }
    const interval = setInterval(checkIfDue, POLL_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') checkIfDue();
    };
    window.addEventListener('focus', checkIfDue);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      if (initialTimer) clearTimeout(initialTimer);
      clearInterval(interval);
      window.removeEventListener('focus', checkIfDue);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [server?.state]);

  useEffect(() => {
    if (server?.state !== 'running') return;
    void loadStatus().catch(fail);
    void loadSources().catch(fail);
    void loadKeys().catch(() => {});
  }, [epoch, fail, loadKeys, loadSources, loadStatus, server?.state]);

  // Quietly poll /status while the window is visible so scheduled or external refreshes update open views automatically.
  useEffect(() => {
    if (server?.state !== 'running') return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void loadStatus().catch(() => {});
    }, 30_000);
    return () => clearInterval(timer);
  }, [loadStatus, server?.state]);

  // The app opens to Home once someone has chosen a page, unless the address says otherwise, as it does when the window
  // is replaced to get away from a frozen page. A page that never finished drawing, or was refused, opens as Today.
  useEffect(() => { void native.homeFrame().then(setHomeFrame).catch(() => setHomeFrame({ available: false, address: '' })); }, []);
  useEffect(() => {
    if (server?.state !== 'running' || !homeFrame?.available || openedHome.current) return;
    openedHome.current = true;
    if (location.hash.length > 1) return;
    void api<HomeView>('/home').then(home => {
      if (home.chosen && !home.problem && !home.unfinished && location.hash.length <= 1) navigate('home', { replace: true });
    }).catch(() => {});
  }, [homeFrame, navigate, server?.state]);

  // The shell replaced the window to get away from this page, and only something in the window can report that.
  useEffect(() => {
    if (server?.state !== 'running') return;
    void native.homeFrozen().then(async version => {
      if (version === null) return;
      await api('/home/render-report', { method: 'POST', body: { version, state: 'refused', reason: 'froze' } });
      announce('Home froze the window, so that page isn\'t being shown. You can undo it on Home.');
    }).catch(() => {});
  }, [announce, server?.state]);

  // A person answering a prompt or unlocking the store changes this with nothing else to say so.
  const keysUnsettled = server?.state === 'running' && keys !== null && keysMayChange(keys);
  useEffect(() => {
    if (!keysUnsettled) return;
    const timer = setInterval(() => void loadKeys().catch(() => {}), 5000);
    return () => clearInterval(timer);
  }, [keysUnsettled, loadKeys]);

  // What views were told while keys were locked, such as that an agent isn't ready, is out of date once they open.
  const keysWereUnsettled = useRef(false);
  useEffect(() => {
    if (server?.state !== 'running' || keys === null) return;
    if (keysWereUnsettled.current && !keysUnsettled) { refreshAgentStatus(); bumpEpoch(); }
    keysWereUnsettled.current = keysUnsettled;
  }, [bumpEpoch, keys, keysUnsettled, server?.state]);

  const settingsOpenRef = useRef(false);
  settingsOpenRef.current = settingsModal !== null;
  const connectionsOpenRef = useRef(false);
  connectionsOpenRef.current = connectionsModal !== null;
  const sourceSettingsOpenRef = useRef(false);
  sourceSettingsOpenRef.current = sourceSettingsId !== null;
  // Set-aside setup and Command Palette count as open, so the shell is inert while any modal is showing.
  const modalOpen = settingsModal !== null || connectionsModal !== null || sourceSettingsId !== null || onboardingOpen || onboardingSuspended || paletteOpen || shortcutsOpen;

  // Whether this library's setup should open, asked when the server is running. Once setup has shown in this window
  // or ended, the window's own state is newer, so a later answer, after a restart, changes nothing.
  useEffect(() => {
    if (server?.state !== 'running') return;
    let active = true;
    void api<OnboardingView>('/onboarding')
      .then(view => {
        if (!active || onboardingShownRef.current || onboardingSaver.busy) return;
        if (view.libraryId) {
          setLibraryId(view.libraryId);
          serverLibraryKeyRef.current = view.libraryId;
        }
        setOnboardingState(view.state);
        if (!view.shouldShow) {
          const key = view.libraryId || serverLibraryKeyRef.current;
          const pendingIds = loadOnboardingPicks(typeof localStorage !== 'undefined' ? localStorage : null, key);
          if (pendingIds.length > 0) void collectSetupPicks({ sourceIds: pendingIds }, key);
          return;
        }
        onboardingShownRef.current = true;
        captureFocus();
        // Opened at an address for Settings or Connections, setup waits until that closes.
        if (anyOtherModalRef.current) {
          onboardingSuspendedRef.current = true;
          setOnboardingSuspended(true);
        } else {
          onboardingOpenRef.current = true;
          setOnboardingOpen(true);
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [captureFocus, collectSetupPicks, onboardingSaver, server?.state, server?.url]);

  // Make the background shell inert while a modal sheet is open, and restore focus when all modals close.
  useEffect(() => {
    const shell = shellRef.current;
    if (shell) shell.inert = modalOpen;
    if (!modalOpen && returnFocusRef.current) {
      const prev = returnFocusRef.current;
      returnFocusRef.current = null;
      if (prev.isConnected) prev.focus();
    }
  }, [modalOpen]);

  useEffect(() => {
    const onHash = () => {
      const settingsOverlay = settingsSectionFromHash(location.hash);
      if (settingsOverlay) {
        captureFocus();
        suspendOnboardingIfOpen();
        lastSettingsSection.current = settingsOverlay;
        setConnectionsModal(null);
        setSourceSettingsId(null);
        scrollNonce.current += 1;
        setSettingsModal({ section: settingsOverlay, anchor: settingsAnchorFromHash(location.hash), nonce: scrollNonce.current });
        setError(null);
        return;
      }
      const connectionsOverlay = connectionsSectionFromHash(location.hash);
      if (connectionsOverlay) {
        captureFocus();
        suspendOnboardingIfOpen();
        setSettingsModal(null);
        setSourceSettingsId(null);
        setConnectionsModal(connectionsOverlay);
        setError(null);
        return;
      }
      const sourceOverlay = sourceSettingsIdFromHash(location.hash);
      if (sourceOverlay) {
        captureFocus();
        setSourceSettingsId(sourceOverlay);
        setError(null);
        return;
      }
      const clean = (location.hash.startsWith('#') ? location.hash.slice(1) : location.hash).trim() || 'today';
      lastContentHash.current = clean;
      // The page under setup can change, as it does when Home opens at launch, and setup stays where it is.
      setSettingsModal(null);
      setConnectionsModal(null);
      setSourceSettingsId(null);
      moveTrail(visit(trail.current, location.hash));
      setRoute(parseRoute());
      setError(null);
    };
    const onDirectorySearch = () => { openConnections('all'); };
    const onFocus = () => { if (server?.state === 'running') { void loadStatus().catch(() => {}); void loadKeys().catch(() => {}); } };
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key === '?') {
        if (onboardingOpenRef.current || settingsOpenRef.current || connectionsOpenRef.current || sourceSettingsOpenRef.current) return;
        const target = event.target as HTMLElement | null;
        if (target && (['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName) || target.isContentEditable)) return;
        event.preventDefault();
        captureFocus();
        setPaletteOpen(false);
        setShortcutsOpen(open => !open);
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      // While setup is showing it's the whole task: only text size works, and the app's other shortcuts do nothing.
      if (onboardingOpenRef.current) {
        const size = inApp ? textSizeKey(event.key) : null;
        if (size) { event.preventDefault(); chooseTextSize(stepTextSize(textSize(), size)); return; }
        if (/^[,r[\]0-7]$/.test(event.key)) event.preventDefault();
        return;
      }
      if (event.key.toLowerCase() === 'k') {
        if (onboardingSuspended) return;
        event.preventDefault();
        captureFocus();
        setShortcutsOpen(false);
        setPaletteOpen(open => !open);
        return;
      }
      if (event.key === ',') { event.preventDefault(); setPaletteOpen(false); setShortcutsOpen(false); if (settingsOpenRef.current) closeSettings(); else openSettings(); return; }
      if (event.key === 'r') { event.preventDefault(); setPaletteOpen(false); setShortcutsOpen(false); void refreshRef.current(); }
      // In a browser these are the browser's own, and it does the same thing with them.
      const size = inApp ? textSizeKey(event.key) : null;
      if (size) { event.preventDefault(); chooseTextSize(stepTextSize(textSize(), size)); }
      if (event.key === '[' || event.key === ']') { event.preventDefault(); keyStepAt.current = performance.now(); returnFocusRef.current = null; setPaletteOpen(false); setShortcutsOpen(false); step(event.key === '[' ? -1 : 1); }
      if (event.key === '4') { event.preventDefault(); setPaletteOpen(false); setShortcutsOpen(false); if (connectionsOpenRef.current) closeConnections(); else openConnections(); return; }
      if (event.key === '5') { event.preventDefault(); setPaletteOpen(false); setShortcutsOpen(false); openSettings(); return; }
      const place = ['today', 'everything', 'saved', 'connections', 'settings', 'agent', 'browser'][Number(event.key) - 1];
      if (place) { event.preventDefault(); returnFocusRef.current = null; setPaletteOpen(false); setShortcutsOpen(false); setSettingsModal(null); setConnectionsModal(null); setSourceSettingsId(null); location.hash = place; return; }
      if (event.key === '0') { event.preventDefault(); returnFocusRef.current = null; setPaletteOpen(false); setShortcutsOpen(false); setSettingsModal(null); setConnectionsModal(null); setSourceSettingsId(null); location.hash = 'home'; }
    };
    const onContext = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      // Preserve native macOS context menus (Look Up, Translate, Writing Tools, Speech, Share, Services, Copy/Paste)
      // on selected text, editable inputs, and real links; suppress WebKit's generic "Reload" menu on bare app chrome.
      if (window.getSelection()?.toString().trim()) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"], a[href^="http"]')) return;
      event.preventDefault();
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener(DIRECTORY_SEARCH_EVENT, onDirectorySearch);
    window.addEventListener('focus', onFocus);
    window.addEventListener('keydown', onKey);
    window.addEventListener('contextmenu', onContext);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener(DIRECTORY_SEARCH_EVENT, onDirectorySearch);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('contextmenu', onContext);
    };
  }, [captureFocus, closeConnections, closeSettings, loadKeys, loadStatus, moveTrail, openConnections, openSettings, server?.state, step, suspendOnboardingIfOpen]);

  // The Go menu's Back and Forward, which have ⌘[ and ⌘] while the page or reading mode has the keyboard too.
  useEffect(() => native.onGo(by => {
    if (onboardingOpenRef.current || samePress(keyStepAt.current, performance.now())) return;
    returnFocusRef.current = null;
    setPaletteOpen(false);
    setShortcutsOpen(false);
    step(by);
  }), [step]);

  const refreshing = refreshingLocally || Boolean(status?.syncing);
  const settingsOpen = settingsModal !== null;
  const connectionsOpen = connectionsModal !== null;
  const sourceSettingsOpen = sourceSettingsId !== null;
  // A link to a person from anywhere else, such as an answer's citation, names their source. Their page is in People.
  const personOpen = route.view === 'source' && sources.some(source => source.id === route.sourceId && isNetwork(source.connectorId));
  const value = useMemo<AppContextValue | null>(() => server && {
    route, navigate, canGoBack, canGoForward, backPlace: trailEnds.back, forwardPlace: trailEnds.forward, pageArrows: pageOwner, claimPageArrows, goBack, goForward, rememberedItem, rememberItem, openedItem, status, peopleUnread, sources, sourcesLoaded, server, epoch, refreshing, panel, showPanel, refreshAll, refreshSection, refreshSource, loadStatus, loadSources, announce, fail, keys, loadKeys, homeFrame, settingsOpen, connectionsOpen, sourceSettingsOpen, onboardingOpen, openSettings, openPlace, closeSettings, openConnections, closeConnections, openSourceSettings, closeSourceSettings, openOnboarding, bumpEpoch, openSignal,
  }, [announce, bumpEpoch, canGoBack, canGoForward, claimPageArrows, closeConnections, closeSettings, closeSourceSettings, connectionsOpen, epoch, fail, goBack, goForward, homeFrame, keys, loadKeys, loadSources, loadStatus, navigate, onboardingOpen, openConnections, openOnboarding, openPlace, openSettings, openSignal, openSourceSettings, pageOwner, panel, peopleUnread, refreshAll, refreshSection, refreshSource, refreshing, rememberItem, rememberedItem, route, server, settingsOpen, sourceSettingsOpen, sources, sourcesLoaded, status, trailEnds]);

  if (!server || !value) return <Boot server={null} onChange={setServer} />;
  // First start or a failure only takes over the window until a library is available.
  if (server.state !== 'running' && epoch === 0) return <Boot server={server} onChange={setServer} />;
  const keysProblem = server.state === 'running' && keys ? keysBanner(keys) : null;
  const updatePct = update?.total && update.total > 0 ? Math.min(100, Math.round((update.downloaded / update.total) * 100)) : null;
  const showUpdateBanner = inApp && update && (
    (update.status === 'available' && update.version && update.version !== dismissedUpdate)
    || update.status === 'downloading'
    || update.status === 'installing'
  );

  const showWizard = onboardingOpen && onboardingState !== null && !settingsModal && !connectionsModal && !sourceSettingsId;

  return (
    <AppContext.Provider value={value}><PlaybackProvider key={server.url}><SpeechProvider>
      <UiActionBridge />
      {showWizard ? (
        <OnboardingModal
          initialState={onboardingState}
          libraryId={libraryId ?? status?.libraryId ?? server.dataDir ?? server.url ?? 'default'}
          onPersist={persistOnboarding}
          onComplete={completeOnboarding}
          onSetAside={setAsideOnboarding}
          onSkip={skipOnboarding}
        />
      ) : (
        <div ref={shellRef} className={`shell${panel ? ' has-panel' : ''}`}>
          <Sidebar
            availableUpdateVersion={inApp && update?.status === 'available' ? update.version : null}
            onInstallUpdate={() => void native.installUpdate().catch(fail)}
            onOpenPalette={() => { captureFocus(); setPaletteOpen(true); }}
          />
          <div className="content">
            {showUpdateBanner && update && (
              <div className="banner" role="status">
                <span>
                  {update.status === 'downloading'
                    ? `Downloading fn internet ${update.version ?? ''}…${updatePct !== null ? ` ${updatePct}%` : ''}`
                    : update.status === 'installing'
                      ? `Installing fn internet ${update.version ?? ''}…`
                      : `fn internet ${update.version} is available.`}
                </span>
                {update.status === 'available' && (
                  <>
                    <button type="button" className="btn btn-small" onClick={() => void native.installUpdate().catch(fail)}>Install and restart</button>
                    <button type="button" className="banner-link" onClick={() => openSettings('server', 'settings-about')}>Settings</button>
                    <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setDismissedUpdate(update.version)}><Close size={14} /></button>
                  </>
                )}
              </div>
            )}
            {server.state !== 'running' && <div className="banner banner-warn" role="status">{server.state === 'failed' || server.state === 'stopped' ? <AlertCircle size={15} /> : <span className="spinner" aria-hidden="true" />}<span>{server.state === 'failed' ? 'The server stopped. Open Settings to restart it.' : server.state === 'stopped' ? 'The server is stopped, so nothing is collected and your other devices can’t reach the library.' : 'The server is restarting…'}</span>{server.state === 'stopped' && <button type="button" className="banner-link" onClick={() => void native.restartServer().catch(fail)}>Start it</button>}{server.state === 'failed' && <button type="button" className="banner-link" onClick={() => openSettings('server')}>Settings</button>}</div>}
            {keysProblem && <div className="banner banner-warn" role="status"><AlertCircle size={15} /><span>{keysProblem}</span><button type="button" className="banner-link" onClick={() => openSettings('server', 'settings-keys')}>Settings</button></div>}
            {error && !settingsModal && !connectionsModal && <div className="banner banner-error" role="alert"><AlertCircle size={15} /><span>{error.message}</span>{error.details && <a className="banner-link" href={`#${error.details}`}>Details</a>}<button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setError(null)}><Close size={14} /></button></div>}
            {notice && route.view === 'browser' && <div className="banner" role="status"><span>{notice}</span></div>}
            <main key={agentReadingList ? `agent-list-${agentReadingList.id}` : route.view === 'source' ? `source-${route.sourceId}` : route.view === 'folder' ? `folder-${route.folder ?? ''}` : route.view === 'automations' ? `automations-${route.automationId ?? ''}-${route.refreshId ?? ''}` : route.view === 'connection' ? `connection-${route.connectionId}-${route.sourceId}` : route.view}>
              {agentReadingList ? <AgentReadingList list={agentReadingList} onClose={closeAgentReadingList} /> : <>
                {route.view === 'home' && <Home />}
                {route.view === 'today' && <Today />}
                {['source', 'folder', 'youtube', 'podcasts', 'everything', 'saved'].includes(route.view) && !personOpen && (route.transcripts ? <TranscriptSearch /> : <Archive />)}
                {route.view === 'agent' && <AgentView />}
                {route.view === 'automations' && <AutomationsView />}
                {route.view === 'browser' && <BrowserView />}
                {route.view === 'connection' && <ConnectionDetail />}
                {(route.view === 'people' || personOpen) && <PeopleView />}
                {route.view === 'mentions' && <MentionsView />}
              </>}
            </main>
          </div>
          {/* A column of its own, so opening or closing it moves nothing over the page and covers nothing. */}
          {panel === 'refresh' && <RefreshPanel onClose={() => showPanel(null)} />}
          {panel === 'runs' && <RunsPanel onClose={() => showPanel(null)} />}
          <NowPlaying />
          {/* Across the bottom of the whole window, under the sidebar, the page, and any column on the right. */}
          <PodcastBar />
          <SpeechBar />
        </div>
      )}
      {server.state === 'running' && <DeviceSignIn key={server.url} onApproved={setApprovedDevice} />}
      {paletteOpen && !showWizard && !onboardingSuspended && <CommandPalette onClose={navigating => { if (navigating) returnFocusRef.current = null; setPaletteOpen(false); }} onOpenShortcuts={() => setShortcutsOpen(true)} />}
      {shortcutsOpen && !showWizard && !onboardingSuspended && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}
      <PodcastExcerpt />
      {connectionsModal && (
        <ConnectionsModal
          section={connectionsModal}
          topModal={!sourceSettingsId}
          error={error}
          onClearError={() => setError(null)}
          onSelect={setConnectionsModal}
          onClose={closeConnections}
        />
      )}
      {settingsModal && (
        <SettingsModal
          section={settingsModal.section}
          anchor={settingsModal.anchor}
          scrollNonce={settingsModal.nonce}
          topModal={!sourceSettingsId}
          approvedDevice={approvedDevice}
          error={error}
          onClearError={() => setError(null)}
          onSelect={(section, anchor) => {
            lastSettingsSection.current = section;
            scrollNonce.current += 1;
            setSettingsModal({ section, anchor, nonce: scrollNonce.current });
          }}
          onClose={closeSettings}
        />
      )}
      {sourceSettingsId && (
        <SourceSettingsSheet
          sourceId={sourceSettingsId}
          error={error?.message ?? null}
          onDismissError={() => setError(null)}
          onClose={closeSourceSettings}
        />
      )}
      {/* A page would cover it in the Browser view, so a notice shows above the page there instead. */}
      <div className={`toast${notice && route.view !== 'browser' ? ' is-visible' : ''}`} role="status" aria-live="polite" aria-atomic="true">{notice}</div>
    </SpeechProvider></PlaybackProvider></AppContext.Provider>
  );
}
