import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { AudioLines, Bot, HardDrive, House, Info, KeyRound, Laptop, Server, Sliders, X as Close } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp } from '../lib/context.ts';
import { keysBanner } from '../lib/keys.ts';
import { native } from '../lib/native.ts';
import { SETTINGS_GROUPS, SETTINGS_ITEMS, searchSettings, settingsItem, type SettingsSection } from '../lib/settings-nav.ts';
import type { Account, BlueskyStatus, MastodonStatus, SignInRequest, UpdateState } from '../lib/types.ts';
import { BlueskyGlyph, MastodonGlyph, XGlyph, YouTubeGlyph } from './glyphs.tsx';
import { SearchBox } from './ui.tsx';
import { AboutPane, AccountBlueskyPane, AccountMastodonPane, AccountXPane, AccountYouTubePane, AgentPane, DevicesPane, GeneralPane, HomePane, LibraryPane, PodcastsPane, ProvidersPane, ServerPane, useHostState } from '../views/Settings.tsx';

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
    case 'about': return <Info size={15} />;
  }
}

interface AccountDots {
  x: boolean;
  youtube: boolean;
  bluesky: boolean;
  mastodon: boolean;
}

/**
 * One unified Settings modal sheet: left-hand category rail + instant cross-settings search + focused right-hand detail pane.
 */
export function SettingsModal({
  section,
  anchor,
  approvedDevice,
  onSelect,
  onClose,
}: {
  section: SettingsSection;
  anchor?: string | undefined;
  approvedDevice: SignInRequest | null;
  onSelect(section: SettingsSection, anchor?: string): void;
  onClose(): void;
}) {
  const { server, keys, epoch } = useApp();
  const host = useHostState();
  const titleId = useId();
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);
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
      api<BlueskyStatus>('/bluesky/connection').catch(() => null),
      api<MastodonStatus>('/mastodon/connection').catch(() => null),
    ]).then(([accounts, blue, toot]) => {
      if (!active) return;
      setDots({
        x: Boolean(accounts.items.find(row => row.provider === 'x')?.connected),
        youtube: Boolean(accounts.items.find(row => row.provider === 'youtube')?.connected),
        bluesky: Boolean(blue?.connected),
        mastodon: Boolean(toot?.connected),
      });
    });
    return () => { active = false; };
  }, [epoch, server.state, section]);

  useEffect(() => {
    let active = true;
    const apply = (next: UpdateState) => { if (active) setUpdateAvailable(next.status === 'available'); };
    const stop = native.onUpdateStatus(apply);
    void native.updateStatus().then(apply).catch(() => {});
    return () => { active = false; stop(); };
  }, []);

  // Scroll right pane to top or requested anchor when section/anchor changes.
  useEffect(() => {
    const container = bodyRef.current;
    if (!container) return;
    if (anchor) {
      const target = container.querySelector<HTMLElement>(`#${CSS.escape(anchor)}`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
    container.scrollTo({ top: 0 });
  }, [section, anchor]);

  const hits = useMemo(() => searchSettings(query), [query]);
  const searching = query.trim().length > 0;
  useEffect(() => { setSelectedHit(0); }, [query]);

  // Escape clears search first, otherwise closes the modal; ⌘F focuses the settings search input.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'f') {
        const input = searchWrapRef.current?.querySelector<HTMLInputElement>('input');
        if (input) {
          event.preventDefault();
          event.stopPropagation();
          input.focus();
          input.select();
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (query.trim()) setQuery('');
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, query]);

  const current = settingsItem(section);
  const serverProblem = server.state === 'failed' || Boolean(keys && keysBanner(keys));

  const badgeState = (id: SettingsSection): 'on' | 'problem' | 'accent' | null => {
    if (id === 'account-x') return dots.x ? 'on' : null;
    if (id === 'account-youtube') return dots.youtube ? 'on' : null;
    if (id === 'account-bluesky') return dots.bluesky ? 'on' : null;
    if (id === 'account-mastodon') return dots.mastodon ? 'on' : null;
    if (id === 'server') return serverProblem ? 'problem' : null;
    if (id === 'about') return updateAvailable ? 'accent' : null;
    return null;
  };

  const openHit = (hitIndex: number) => {
    const hit = hits[hitIndex];
    if (!hit) return;
    onSelect(hit.section, hit.anchor);
    setQuery('');
  };

  return (
    <div className="sheet-backdrop settings-backdrop" role="presentation" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="sheet settings-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <aside className="settings-nav" aria-label="Settings sections">
          <div className="settings-nav-head">
            <h2 id={titleId}>Settings</h2>
            <div
              ref={searchWrapRef}
              className="settings-search"
              onKeyDown={event => {
                if (!searching || !hits.length) return;
                if (event.key === 'ArrowDown') { event.preventDefault(); setSelectedHit(index => (index + 1) % hits.length); }
                else if (event.key === 'ArrowUp') { event.preventDefault(); setSelectedHit(index => (index - 1 + hits.length) % hits.length); }
                else if (event.key === 'Enter') { event.preventDefault(); openHit(selectedHit); }
              }}
            >
              <SearchBox value={query} onChange={setQuery} placeholder="Search settings" />
            </div>
          </div>

          <div className="settings-nav-scroll">
            {searching ? (
              hits.length > 0 ? (
                <ul className="settings-search-results" role="listbox" aria-label="Matching settings">
                  {hits.map((hit, index) => (
                    <li key={`${hit.section}-${hit.label}`} role="option" aria-selected={index === selectedHit}>
                      <button
                        type="button"
                        className={`settings-hit${index === selectedHit ? ' is-selected' : ''}`}
                        onMouseEnter={() => setSelectedHit(index)}
                        onClick={() => openHit(index)}
                      >
                        <span className="settings-hit-top">
                          <strong>{hit.label}</strong>
                          <span className="settings-hit-section">{hit.sectionLabel}</span>
                        </span>
                        <span className="settings-hit-desc">{hit.description}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="hint settings-search-empty">No settings match “{query.trim()}”.</p>
              )
            ) : (
              SETTINGS_GROUPS.map(group => (
                <div key={group.id} className="settings-nav-group">
                  <p className="settings-nav-label">{group.label}</p>
                  {SETTINGS_ITEMS.filter(item => item.group === group.id).map(item => {
                    const dot = badgeState(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`settings-nav-item${item.id === section ? ' is-active' : ''}`}
                        aria-current={item.id === section ? 'page' : undefined}
                        onClick={() => onSelect(item.id)}
                      >
                        <span className="settings-nav-icon" aria-hidden="true">{navIcon(item.id)}</span>
                        <span className="settings-nav-text">{item.label}</span>
                        {dot && <span className={`settings-nav-dot is-${dot}`} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </aside>

        <section className="settings-pane" aria-label={current.label}>
          <header className="settings-pane-head">
            <div className="settings-pane-title">
              <h3>{current.label}</h3>
              <p>{current.subtitle}</p>
            </div>
            <button type="button" className="icon-btn" aria-label="Close settings" title="Close (Esc)" onClick={onClose}><Close size={16} /></button>
          </header>
          <div className="settings-pane-body" ref={bodyRef}>
            <div className="settings-pane-column">
              {section === 'general' && <GeneralPane host={host} />}
              {section === 'home' && <HomePane theme={host.theme} />}
              {section === 'podcasts' && <PodcastsPane host={host} />}
              {section === 'library' && <LibraryPane host={host} />}
              {section === 'agent' && <AgentPane />}
              {section === 'providers' && <ProvidersPane />}
              {section === 'account-x' && <AccountXPane />}
              {section === 'account-youtube' && <AccountYouTubePane />}
              {section === 'account-bluesky' && <AccountBlueskyPane />}
              {section === 'account-mastodon' && <AccountMastodonPane />}
              {section === 'devices' && <DevicesPane host={host} approvedDevice={approvedDevice} />}
              {section === 'server' && <ServerPane host={host} />}
              {section === 'about' && <AboutPane version={server.version} />}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
