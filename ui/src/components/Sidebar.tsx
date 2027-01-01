import { ArrowLeft, ArrowRight, AudioLines, Bookmark, CheckCheck, Download, History, CalendarClock, CalendarDays, ChevronDown, Folder, Globe, House, Layers, Link2, MessageSquare, Moon, Pause, RefreshCw, Search, Settings, SlidersHorizontal, Sun, Users, AtSign } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../lib/api.ts';
import { arrowsNow, placeName } from '../lib/arrows.ts';
import { useApp } from '../lib/context.ts';
import { monogram, plural, refreshedText } from '../lib/format.ts';
import { groupWebsitesByFolder, loadCollapsed, loadCollapsedFolders, saveCollapsed, saveCollapsedFolders, toggleFolder, toggleGroup, type SideGroup } from '../lib/side-groups.ts';
import { useWaitingCards } from '../lib/waiting-cards.ts';
import { chooseTheme, effectiveTheme, onThemeChange, oppositeTheme, storedTheme, systemPrefersDark, type Theme } from '../lib/theme.ts';
import { YouTubeGlyph } from './glyphs.tsx';
import { isNetwork } from '../lib/people.ts';
import { Menu, SEPARATOR, type MenuEntry, type MenuPlace } from './Menu.tsx';
import { usePageState } from './PagePane.tsx';

type SideSource = ReturnType<typeof useApp>['sources'][number];

type SideMenuTarget =
  | { kind: 'source'; source: SideSource }
  | { kind: 'folder'; name: string; sources: SideSource[] }
  | { kind: 'section'; view: 'people' | 'youtube' | 'podcasts' | 'everything' };

export function Sidebar({
  availableUpdateVersion = null,
  onInstallUpdate,
  onOpenPalette,
}: {
  availableUpdateVersion?: string | null;
  onInstallUpdate?(): void;
  onOpenPalette?(): void;
} = {}) {
  const { route, status, peopleUnread, sources, server, refreshing, panel, showPanel, refreshAll, refreshSection, refreshSource, loadStatus, loadSources, epoch, bumpEpoch, announce, fail, backPlace, forwardPlace, pageArrows, goBack, goForward, homeFrame, settingsOpen, connectionsOpen, openSettings, openConnections, openSourceSettings } = useApp();
  const cards = useWaitingCards(epoch);
  // The one pair of arrows. While a page shows, they move it first, then go back to where it was opened.
  const page = usePageState();
  const arrows = arrowsNow(page, pageArrows, backPlace === null ? null : placeName(backPlace, sources), forwardPlace === null ? null : placeName(forwardPlace, sources));
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const [collapsedFolders, setCollapsedFolders] = useState(loadCollapsedFolders);
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const [systemDark, setSystemDark] = useState(systemPrefersDark);
  const [sideMenu, setSideMenu] = useState<{ target: SideMenuTarget; place: MenuPlace } | null>(null);
  useEffect(() => {
    const stopTheme = onThemeChange(setTheme);
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return stopTheme;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener('change', onSystemChange);
    return () => { stopTheme(); media.removeEventListener('change', onSystemChange); };
  }, []);
  const isDark = effectiveTheme(theme, systemDark) === 'dark';
  const toggleTheme = () => chooseTheme(oppositeTheme(theme, systemDark));
  const toggle = (group: SideGroup) => setCollapsed(current => {
    const next = toggleGroup(current, group);
    saveCollapsed(next);
    return next;
  });
  const toggleWebsiteFolder = (folder: string) => setCollapsedFolders(current => {
    const next = toggleFolder(current, folder);
    saveCollapsedFolders(next);
    return next;
  });
  // A folded group still shows the page that's open, so the sidebar always says where you are.
  const group = (id: SideGroup, label: string, links: ReactNode) => {
    const folded = collapsed.has(id);
    return <>
      <button type="button" className="side-heading" aria-expanded={!folded} aria-controls={`side-${id}`} title={folded ? `Show ${label}` : `Hide ${label}`} onClick={() => toggle(id)}>
        <span>{label}</span><ChevronDown size={12} aria-hidden="true" />
      </button>
      <nav id={`side-${id}`} aria-label={label} className={folded ? 'is-collapsed' : undefined}>{links}</nav>
    </>;
  };
  // A link to a person from elsewhere opens their page in People.
  const onPerson = route.view === 'source' && sources.some(source => source.id === route.sourceId && isNetwork(source.connectorId));
  // `waiting` counts cards the person has to answer, so it stands out from a count of things to read, and stays in the narrow sidebar.
  const item = (view: string, label: string, icon: React.ReactNode, count?: number, menuSection?: 'people' | 'youtube' | 'podcasts' | 'everything', waiting = 0) => (
    <a
      key={view}
      href={`#${view}`}
      aria-current={route.view === view || (view === 'connections' && route.view === 'connection') || (view === 'people' && onPerson) ? 'page' : undefined}
      title={waiting ? `${label}, ${plural(waiting, 'card')} waiting for you` : label}
      onContextMenu={menuSection ? event => {
        event.preventDefault();
        setSideMenu({ target: { kind: 'section', view: menuSection }, place: { x: event.clientX, y: event.clientY } });
      } : undefined}
    >
      <span className="side-icon">{icon}</span>
      <span className="side-label">{label}</span>
      {Boolean(count) && <span className="side-count">{count! > 999 ? '999+' : count}</span>}
      {waiting > 0 && <span className="side-waiting" aria-label={`${plural(waiting, 'card')} waiting for you`}>{waiting > 99 ? '99+' : waiting}</span>}
    </a>
  );
  // Only what's bringing in new items. What's stored stays in Everything, and on each connection's page.
  const collecting = new Set(status?.collecting ?? []);
  const websites = sources.filter(source => source.connectorId === 'rss' && source.enabled);
  const { folders: websiteFolders, unfiled: unfiledWebsites } = groupWebsitesByFolder(websites);
  const websiteLink = (source: typeof websites[number]) => (
    <a
      key={source.id}
      href={`#source/${encodeURIComponent(source.id)}`}
      aria-current={route.view === 'source' && route.sourceId === source.id ? 'page' : undefined}
      title={source.name}
      onContextMenu={event => {
        event.preventDefault();
        setSideMenu({ target: { kind: 'source', source }, place: { x: event.clientX, y: event.clientY } });
      }}
    >
      <span className="side-icon"><span className="side-monogram">{monogram(source.name)}</span></span>
      <span className="side-label">{source.name}</span>
    </a>
  );
  // Everyone followed on a social network, collected or not, so someone quieted can be found again.
  const hasPeople = sources.some(source => isNetwork(source.connectorId));
  const social = [
    // One row for everyone on X, Bluesky, and Mastodon. A network is a way to narrow People, not a page of its own.
    hasPeople && item('people', 'People', <Users size={16} />, peopleUnread, 'people'),
    // Mentions come from a connected Mastodon account, read on this computer only.
    sources.some(source => source.connectorId === 'mastodon') && item('mentions', 'Mentions', <AtSign size={16} />),
  ].filter(Boolean);
  const media = [
    collecting.has('youtube') && item('youtube', 'YouTube', <YouTubeGlyph size={16} />, undefined, 'youtube'),
    collecting.has('podcast') && item('podcasts', 'Podcasts', <AudioLines size={16} />, undefined, 'podcasts'),
  ].filter(Boolean);

  const sideMenuEntries = useMemo<(MenuEntry | typeof SEPARATOR)[]>(() => {
    if (!sideMenu) return [];
    const { target } = sideMenu;
    if (target.kind === 'source') {
      const { source } = target;
      return [
        { label: 'Refresh now', icon: <RefreshCw size={14} />, onSelect: () => { void refreshSource(source.id, source.name); } },
        {
          label: 'Mark all read',
          icon: <CheckCheck size={14} />,
          onSelect: () => {
            void api<{ marked: number }>('/items/mark-read', { method: 'POST', body: { sourceId: source.id } })
              .then(({ marked }) => {
                bumpEpoch();
                void loadStatus().catch(() => {});
                announce(marked ? `Marked ${plural(marked, 'item')} read.` : `${source.name} is already read.`);
              })
              .catch(fail);
          },
        },
        SEPARATOR,
        { label: 'Source settings…', icon: <SlidersHorizontal size={14} />, onSelect: () => openSourceSettings(source.id) },
        {
          label: `Pause ${source.name}`,
          icon: <Pause size={14} />,
          onSelect: () => {
            void api(`/sources/${encodeURIComponent(source.id)}`, { method: 'PATCH', body: { enabled: false } })
              .then(() => {
                void loadSources().catch(() => {});
                announce(`Paused ${source.name}.`);
              })
              .catch(fail);
          },
        },
      ];
    }
    if (target.kind === 'folder') {
      return [
        {
          label: 'Refresh folder',
          icon: <RefreshCw size={14} />,
          onSelect: () => {
            void (async () => {
              for (const source of target.sources) await refreshSource(source.id, source.name);
            })().catch(fail);
          },
        },
        {
          label: 'Mark folder read',
          icon: <CheckCheck size={14} />,
          onSelect: () => {
            void api<{ marked: number }>('/items/mark-read', { method: 'POST', body: { folder: target.name } })
              .then(({ marked }) => {
                bumpEpoch();
                void loadStatus().catch(() => {});
                announce(marked ? `Marked ${plural(marked, 'item')} read.` : `${target.name} is already read.`);
              })
              .catch(fail);
          },
        },
      ];
    }
    const entries: (MenuEntry | typeof SEPARATOR)[] = [];
    if (target.view === 'youtube' || target.view === 'podcasts') {
      const connector = target.view === 'podcasts' ? 'podcast' : 'youtube';
      const label = target.view === 'podcasts' ? 'Podcasts' : 'YouTube';
      const settingsSection = target.view === 'podcasts' ? 'podcasts' : 'account-youtube';
      entries.push(
        { label: `Refresh ${label}`, icon: <RefreshCw size={14} />, onSelect: () => { void refreshSection(connector, label); } },
        {
          label: `Mark all ${label} read`,
          icon: <CheckCheck size={14} />,
          onSelect: () => {
            void api<{ marked: number }>('/items/mark-read', { method: 'POST', body: { connectorId: connector } })
              .then(({ marked }) => {
                bumpEpoch();
                void loadStatus().catch(() => {});
                announce(marked ? `Marked ${plural(marked, 'item')} read.` : `${label} is already read.`);
              })
              .catch(fail);
          },
        },
        SEPARATOR,
        { label: `${label} settings…`, icon: <SlidersHorizontal size={14} />, onSelect: () => openSettings(settingsSection) },
      );
    } else if (target.view === 'people') {
      entries.push({
        label: 'Mark all posts read',
        icon: <CheckCheck size={14} />,
        onSelect: () => {
          void api<{ marked: number }>('/people/posts/mark-read', { method: 'POST', body: {} })
            .then(({ marked }) => {
              bumpEpoch();
              void loadStatus().catch(() => {});
              announce(marked ? `Marked ${plural(marked, 'post')} read.` : 'People is already read.');
            })
            .catch(fail);
        },
      });
    } else if (target.view === 'everything') {
      entries.push({
        label: 'Refresh all feeds',
        icon: <RefreshCw size={14} />,
        onSelect: () => {
          void refreshAll();
          showPanel('refresh');
        },
      });
    }
    return entries;
  }, [announce, bumpEpoch, fail, loadSources, loadStatus, openSettings, openSourceSettings, refreshAll, refreshSection, refreshSource, showPanel, sideMenu]);
  return (
    <aside className="sidebar">
      <div className="side-top" data-tauri-drag-region>
        <div className="side-history" role="group" aria-label="History">
          <button type="button" className="icon-btn" disabled={!arrows.back.on} title={arrows.back.title} aria-label="Back" onClick={goBack}><ArrowLeft size={15} /></button>
          <button type="button" className="icon-btn" disabled={!arrows.forward.on} title={arrows.forward.title} aria-label="Forward" onClick={goForward}><ArrowRight size={15} /></button>
        </div>
        {/* It starts a refresh and opens the panel that follows it, or, while one runs, opens and closes that. */}
        <div className="side-actions">
          {onOpenPalette && (
            <button type="button" className="icon-btn" title="Search library or jump (⌘K)" aria-label="Search library or jump" onClick={onOpenPalette}>
              <Search size={15} />
            </button>
          )}
          {/* What ran on a schedule. It opens and closes the panel, and never starts anything. */}
          <button type="button" className="icon-btn" title={panel === 'runs' ? 'Hide runs' : 'Runs'} aria-label={panel === 'runs' ? 'Hide runs' : 'Show runs'} aria-controls="runs-panel" aria-expanded={panel === 'runs'} onClick={() => showPanel(showing => showing === 'runs' ? null : 'runs')}>
            <History size={15} />
          </button>
          <button type="button" className="icon-btn" title={refreshing ? (panel === 'refresh' ? 'Refreshing. Hide progress' : 'Refreshing. Show progress') : 'Refresh feeds (⌘R)'} aria-label={refreshing ? (panel === 'refresh' ? 'Hide refresh progress' : 'Show refresh progress') : 'Refresh feeds'} aria-controls="refresh-panel" aria-expanded={panel === 'refresh'} onClick={() => {
            if (refreshing) { showPanel(showing => showing === 'refresh' ? null : 'refresh'); return; }
            void refreshAll();
            showPanel('refresh');
          }}>
            <RefreshCw size={15} className={refreshing ? 'spinning' : ''} />
          </button>
        </div>
      </div>
      <div className="side-scroll">
        <nav aria-label="Library">
          {homeFrame?.available && item('home', 'Home', <House size={16} />)}
          {item('today', 'Today', <CalendarDays size={16} />)}
          {item('everything', 'Everything', <Layers size={16} />, status?.unread, 'everything')}
          {item('saved', 'Saved', <Bookmark size={16} />, status?.saved)}
          {item('agent', 'Agent', <MessageSquare size={16} />, undefined, undefined, cards.chats)}
          {item('automations', 'Automations', <CalendarClock size={16} />, undefined, undefined, cards.automations)}
          {item('browser', 'Browser', <Globe size={16} />)}
        </nav>
        {social.length > 0 && group('social', 'Social', social)}
        {media.length > 0 && group('media', 'Video and audio', media)}
        {websites.length > 0 && group('websites', 'Websites', <>
          {websiteFolders.map(folder => {
            const folderFolded = collapsedFolders.has(folder.name);
            const active = route.view === 'folder' && route.folder?.toLowerCase() === folder.name.toLowerCase();
            return (
              <div key={folder.name} className={`side-folder${folderFolded ? ' is-collapsed' : ''}`}>
                <div className="side-folder-row">
                  <a
                    href={`#folder/${encodeURIComponent(folder.name)}`}
                    className="side-folder-link"
                    aria-current={active ? 'page' : undefined}
                    title={`Read ${folder.name}`}
                    onContextMenu={event => {
                      event.preventDefault();
                      setSideMenu({ target: { kind: 'folder', name: folder.name, sources: folder.sources }, place: { x: event.clientX, y: event.clientY } });
                    }}
                  >
                    <span className="side-icon"><Folder size={14} aria-hidden="true" /></span>
                    <span className="side-label">{folder.name}</span>
                    <span className="side-count">{folder.sources.length}</span>
                  </a>
                  <button type="button" className="side-folder-toggle" aria-expanded={!folderFolded} aria-label={folderFolded ? `Show ${folder.name} sources` : `Hide ${folder.name} sources`} title={folderFolded ? `Show ${folder.name}` : `Hide ${folder.name}`} onClick={() => toggleWebsiteFolder(folder.name)}>
                    <ChevronDown size={12} className="side-folder-chevron" aria-hidden="true" />
                  </button>
                </div>
                <div className="side-folder-items">{folder.sources.map(websiteLink)}</div>
              </div>
            );
          })}
          {unfiledWebsites.map(websiteLink)}
        </>)}
      </div>
      <div className="side-foot">
        <nav aria-label="Setup">
          {availableUpdateVersion && onInstallUpdate && (
            <button
              type="button"
              className="side-action-link side-update-link"
              title={`Install fn internet ${availableUpdateVersion} and restart`}
              onClick={onInstallUpdate}
            >
              <span className="side-icon"><Download size={16} /></span>
              <span className="side-label">Update to {availableUpdateVersion}</span>
            </button>
          )}
          <button type="button" className={`side-action-link${connectionsOpen ? ' is-active' : ''}`} aria-haspopup="dialog" aria-expanded={connectionsOpen} title="Connections (⌘4)" onClick={() => openConnections()}>
            <span className="side-icon"><Link2 size={16} /></span>
            <span className="side-label">Connections</span>
          </button>
          <button type="button" className={`side-action-link${settingsOpen ? ' is-active' : ''}`} aria-haspopup="dialog" aria-expanded={settingsOpen} title="Settings (⌘,)" onClick={() => openSettings()}>
            <span className="side-icon"><Settings size={16} /></span>
            <span className="side-label">Settings</span>
          </button>
        </nav>
        <div className="side-status-row">
          <p className="side-status" title={server.state === 'running' ? `Server running on port ${server.port}` : `Server ${server.state}`}>
            <span className={`dot dot-${server.state}`} aria-hidden="true" />
            <span>{server.state === 'running' ? (refreshing ? 'Refreshing…' : refreshedText(status?.lastSyncedAt)) : server.state === 'failed' || server.state === 'stopped' ? 'Server stopped' : 'Server starting…'}</span>
          </p>
          <button
            type="button"
            className="icon-btn side-theme-btn"
            title={isDark ? 'Switch to light appearance' : 'Switch to dark appearance'}
            aria-label={isDark ? 'Switch to light appearance' : 'Switch to dark appearance'}
            onClick={toggleTheme}
          >
            {isDark ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        </div>
      </div>
      {sideMenu && sideMenuEntries.length > 0 && <Menu label="Sidebar actions" place={sideMenu.place} entries={sideMenuEntries} onClose={() => setSideMenu(null)} />}
    </aside>
  );
}
