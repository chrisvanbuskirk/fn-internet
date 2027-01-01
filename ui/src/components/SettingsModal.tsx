import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { AudioLines, Bot, HardDrive, House, KeyRound, Laptop, Search, Server, Sliders, X as Close } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp } from '../lib/context.ts';
import { keysBanner } from '../lib/keys.ts';
import { native } from '../lib/native.ts';
import { SETTINGS_GROUPS, SETTINGS_ITEMS, searchSettings, searchSourceSettings, settingsItem, type SettingsSection } from '../lib/settings-nav.ts';
import type { Account, BlueskyStatus, ConnectorInfo, MastodonStatus, SignInRequest, UpdateState } from '../lib/types.ts';
import { BlueskyGlyph, MastodonGlyph, XGlyph, YouTubeGlyph } from './glyphs.tsx';
import { TwoPaneModal } from './TwoPaneModal.tsx';
import { BlueskyPage, MastodonPage, XPage, YouTubePage } from '../views/ConnectionDetail.tsx';
import { AgentPane, DevicesPane, GeneralPane, HomePane, LibraryPane, PodcastsPane, ProvidersPane, ServerPane, useHostState } from '../views/Settings.tsx';
import { serverWords } from './SettingControls.tsx';

function navIcon(id: SettingsSection): ReactNode {
  switch (id) {
    case 'general': return <Sliders size={15} />;
    case 'home': return <House size={15} />;
    case 'podcasts': return <AudioLines size={15} />;
    case 'library': return <HardDrive size={15} />;
    case 'agent': return <Bot size={15} />;
    case 'providers': return <KeyRound size={15} />;
    case 'account-x': return <XGlyph size={13} />;
    case 'account-youtube': return <YouTubeGlyph size={15} />;
    case 'account-bluesky': return <BlueskyGlyph size={14} />;
    case 'account-mastodon': return <MastodonGlyph size={13} />;
    case 'devices': return <Laptop size={15} />;
    case 'server': return <Server size={15} />;
  }
}

interface AccountDots {
  x: boolean;
  youtube: boolean;
  bluesky: boolean;
  mastodon: boolean;
}

const DOT_LABELS: Record<'on' | 'problem' | 'accent', string> = {
  on: 'Connected',
  problem: 'Needs attention',
  accent: 'Update available',
};

/**
 * One unified Settings modal sheet: left-hand category rail + instant cross-settings search + focused right-hand detail pane.
 */
export function SettingsModal({
  section,
  anchor,
  scrollNonce,
  topModal,
  approvedDevice,
  error,
  onClearError,
  onSelect,
  onClose,
}: {
  section: SettingsSection;
  anchor?: string | undefined;
  scrollNonce: number;
  topModal: boolean;
  approvedDevice: SignInRequest | null;
  error?: { message: string; details?: string } | null;
  onClearError?(): void;
  onSelect(section: SettingsSection, anchor?: string): void;
  onClose(): void;
}) {
  const { server, keys, epoch, homeFrame, sources, openPlace, openSourceSettings } = useApp();
  const host = useHostState();
  const titleId = useId();
  const listboxId = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [selectedHit, setSelectedHit] = useState(0);
  const [dots, setDots] = useState<AccountDots>({ x: false, youtube: false, bluesky: false, mastodon: false });
  const [updateAvailable, setUpdateAvailable] = useState(false);

  // Subtle status indicators in the left rail (connected accounts & available app update).
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void Promise.all([
      api<{ items: Account[] }>('/accounts').catch(() => ({ items: [] })),
      api<{ items: ConnectorInfo[] }>('/connectors').catch(() => ({ items: [] })),
      api<BlueskyStatus>('/bluesky/connection').catch(() => null),
      api<MastodonStatus>('/mastodon/connection').catch(() => null),
    ]).then(([accounts, connectors, blue, toot]) => {
      if (!active) return;
      const youtubeKey = Boolean(connectors.items.flatMap(c => c.credentials).find(entry => entry.id === 'youtube.apiKey')?.configured);
      setDots({
        x: Boolean(accounts.items.find(row => row.provider === 'x')?.connected),
        youtube: Boolean(accounts.items.find(row => row.provider === 'youtube')?.connected) || youtubeKey,
        bluesky: Boolean(blue?.connected),
        mastodon: Boolean(toot?.connected),
      });
    });
    return () => { active = false; };
  }, [epoch, server.state, section, sources]);

  useEffect(() => {
    let active = true;
    const apply = (next: UpdateState) => { if (active) setUpdateAvailable(next.status === 'available'); };
    const stop = native.onUpdateStatus(apply);
    void native.updateStatus().then(apply).catch(() => {});
    return () => { active = false; stop(); };
  }, []);

  // Scroll right pane to top or requested anchor, waiting briefly for async-mounted sections to appear.
  useEffect(() => {
    const container = bodyRef.current;
    if (!container) return;
    if (!anchor) {
      container.scrollTo({ top: 0 });
      return;
    }
    const selector = `#${CSS.escape(anchor)}`;
    const scrollToTarget = (behavior: ScrollBehavior) => {
      const target = container.querySelector<HTMLElement>(selector);
      if (!target) return false;
      // Expand any ancestor <details>, the target itself if it is a <details>, or a single nested disclosure so the target control is immediately visible.
      let ancestor = target.closest('details');
      while (ancestor) {
        ancestor.open = true;
        ancestor = ancestor.parentElement?.closest('details') ?? null;
      }
      if (target instanceof HTMLDetailsElement) {
        target.open = true;
      } else {
        const disclosures = target.querySelectorAll<HTMLDetailsElement>('details.form-disclosure');
        if (disclosures.length === 1) disclosures[0]!.open = true;
      }
      target.scrollIntoView({ behavior, block: 'start' });
      return true;
    };
    let found = scrollToTarget('smooth');
    // Not every part is always there: X has nothing to collect until it's connected. The page still starts at its top.
    if (!found) container.scrollTo({ top: 0 });
    // Async sections (e.g. PodcastLibrarySettings expanding above PodcastToolsSection, or fetched Storage/Backups/Devices)
    // may mount or resize right after opening; re-align until settled unless the user scrolls manually.
    let cancelled = false;
    const cancel = () => { cancelled = true; observer.disconnect(); clearTimeout(timeout); };
    const observer = new MutationObserver(() => {
      if (cancelled) return;
      if (scrollToTarget(found ? 'auto' : 'smooth')) found = true;
    });
    observer.observe(container, { childList: true, subtree: true });
    container.addEventListener('wheel', cancel, { passive: true, once: true });
    container.addEventListener('pointerdown', cancel, { passive: true, once: true });
    const timeout = window.setTimeout(cancel, 1500);
    return () => {
      cancelled = true;
      observer.disconnect();
      clearTimeout(timeout);
      container.removeEventListener('wheel', cancel);
      container.removeEventListener('pointerdown', cancel);
    };
  }, [section, anchor, scrollNonce]);

  // Home is a Mac window of its own, so elsewhere there's nothing on its page to set.
  const listed = (id: SettingsSection) => id !== 'home' || homeFrame?.available !== false;
  const settingHits = useMemo(() => searchSettings(query).filter(hit => hit.section !== 'home' || homeFrame?.available !== false), [homeFrame?.available, query]);
  const sourceHits = useMemo(() => searchSourceSettings(query, sources), [query, sources]);
  const allHits = useMemo(
    () => [
      ...settingHits.map(hit => ({ kind: 'setting' as const, hit })),
      ...sourceHits.map(hit => ({ kind: 'source' as const, hit })),
    ],
    [settingHits, sourceHits],
  );
  const searching = query.trim().length > 0;
  useEffect(() => { setSelectedHit(0); }, [query]);

  // Keep keyboard-selected search result scrolled into view.
  useEffect(() => {
    if (!searching) return;
    const active = listRef.current?.querySelector<HTMLElement>(`[data-hit-index="${selectedHit}"]`);
    active?.scrollIntoView({ block: 'nearest' });
  }, [searching, selectedHit]);

  const current = settingsItem(section);
  const serverProblem = server.state === 'failed' || Boolean(keys && keysBanner(keys));

  const badgeState = (id: SettingsSection): 'on' | 'problem' | 'accent' | null => {
    if (id === 'account-x') return dots.x ? 'on' : null;
    if (id === 'account-youtube') return dots.youtube ? 'on' : null;
    if (id === 'account-bluesky') return dots.bluesky ? 'on' : null;
    if (id === 'account-mastodon') return dots.mastodon ? 'on' : null;
    if (id === 'server') return serverProblem ? 'problem' : updateAvailable ? 'accent' : null;
    return null;
  };

  const openHit = (hitIndex: number) => {
    const entry = allHits[hitIndex];
    if (!entry) return;
    if (entry.kind === 'setting') {
      if (entry.hit.section) onSelect(entry.hit.section, entry.hit.anchor);
      else openPlace(entry.hit.hash!);
      setQuery('');
    } else {
      openSourceSettings(entry.hit.sourceId);
    }
  };

  const activeDescendant = searching && allHits[selectedHit] ? `${listboxId}-hit-${selectedHit}` : undefined;

  return (
    <TwoPaneModal
      titleId={titleId}
      navLabel="Settings sections"
      paneLabel={current.label}
      paneTitle={current.label}
      paneSubtitle={current.subtitle}
      closeLabel="Close settings"
      topModal={topModal}
      bodyRef={bodyRef}
      searchInputRef={searchInputRef}
      onEscapeOverride={() => { if (query.length > 0) { setQuery(''); return true; } return false; }}
      error={error?.message ?? null}
      onClearError={onClearError}
      onClose={onClose}
      nav={
        <>
          <div className="settings-nav-head">
            <h1 id={titleId}>Settings</h1>
            <div className="settings-search">
              <div className="search">
                <Search size={14} aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="search"
                  role="combobox"
                  aria-label="Search settings and sources"
                  aria-expanded={searching}
                  aria-controls={listboxId}
                  aria-activedescendant={activeDescendant}
                  aria-autocomplete="list"
                  value={query}
                  placeholder="Search settings or sources"
                  onChange={event => setQuery(event.currentTarget.value)}
                  onKeyDown={event => {
                    if (!searching || !allHits.length) return;
                    if (event.key === 'ArrowDown') { event.preventDefault(); setSelectedHit(index => (index + 1) % allHits.length); }
                    else if (event.key === 'ArrowUp') { event.preventDefault(); setSelectedHit(index => (index - 1 + allHits.length) % allHits.length); }
                    else if (event.key === 'Enter') { event.preventDefault(); openHit(selectedHit); }
                  }}
                />
                {query && <button type="button" className="icon-btn" aria-label="Clear search" onClick={() => setQuery('')}><Close size={13} /></button>}
              </div>
            </div>
          </div>

          <div className="settings-nav-scroll">
            {searching ? (
              allHits.length > 0 ? (
                <div ref={listRef} id={listboxId} className="settings-search-results" role="listbox" aria-label="Matching settings and sources">
                  {settingHits.map((hit, index) => (
                    <button
                      key={`setting-${hit.where}-${hit.label}`}
                      id={`${listboxId}-hit-${index}`}
                      data-hit-index={index}
                      type="button"
                      role="option"
                      aria-selected={index === selectedHit}
                      className={`settings-hit${index === selectedHit ? ' is-selected' : ''}`}
                      onMouseEnter={() => setSelectedHit(index)}
                      onClick={() => openHit(index)}
                    >
                      <span className="settings-hit-top">
                        <strong>{hit.label}</strong>
                        <span className="settings-hit-section">{hit.where}</span>
                      </span>
                      <span className="settings-hit-desc">{hit.description}</span>
                    </button>
                  ))}
                  {sourceHits.length > 0 && (
                    <>
                      <p className="settings-nav-label settings-search-subhead" aria-hidden="true">Content sources</p>
                      {sourceHits.map((hit, offset) => {
                        const index = settingHits.length + offset;
                        return (
                          <button
                            key={`source-${hit.sourceId}`}
                            id={`${listboxId}-hit-${index}`}
                            data-hit-index={index}
                            type="button"
                            role="option"
                            aria-selected={index === selectedHit}
                            className={`settings-hit${index === selectedHit ? ' is-selected' : ''}`}
                            onMouseEnter={() => setSelectedHit(index)}
                            onClick={() => openHit(index)}
                          >
                            <span className="settings-hit-top">
                              <strong>{hit.label}</strong>
                              <span className="settings-hit-section">{hit.kindLabel}</span>
                            </span>
                            <span className="settings-hit-desc">{hit.description}</span>
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              ) : (
                <p id={listboxId} role="status" className="hint settings-search-empty">No settings or sources match “{query.trim()}”.</p>
              )
            ) : (
              SETTINGS_GROUPS.map(group => (
                <div key={group.id} className="settings-nav-group">
                  <p className="settings-nav-label">{group.label}</p>
                  {SETTINGS_ITEMS.filter(item => item.group === group.id && listed(item.id)).map(item => {
                    const dot = badgeState(item.id);
                    const dotLabel = dot ? DOT_LABELS[dot] : null;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`settings-nav-item${item.id === section ? ' is-active' : ''}`}
                        aria-current={item.id === section ? 'page' : undefined}
                        aria-label={dotLabel ? `${item.label} (${dotLabel})` : undefined}
                        title={dotLabel ? `${item.label} · ${dotLabel}` : item.label}
                        onClick={() => onSelect(item.id)}
                      >
                        <span className="settings-nav-icon" aria-hidden="true">{navIcon(item.id)}</span>
                        <span className="settings-nav-text">{item.label}{item.id === 'server' && <span className="settings-nav-sub">{serverWords(server.state, host.background).short}</span>}</span>
                        {dot && <span className={`settings-nav-dot is-${dot}`} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </>
      }
    >
      {section === 'general' && <GeneralPane host={host} />}
      {section === 'home' && <HomePane theme={host.theme} />}
      {section === 'podcasts' && <PodcastsPane host={host} />}
      {section === 'library' && <LibraryPane host={host} />}
      {section === 'agent' && <AgentPane />}
      {section === 'providers' && <ProvidersPane />}
      {section === 'account-x' && <XPage embedded />}
      {section === 'account-youtube' && <YouTubePage embedded />}
      {section === 'account-bluesky' && <BlueskyPage embedded />}
      {section === 'account-mastodon' && <MastodonPage embedded />}
      {section === 'devices' && <DevicesPane host={host} approvedDevice={approvedDevice} />}
      {section === 'server' && <ServerPane host={host} />}
    </TwoPaneModal>
  );
}
