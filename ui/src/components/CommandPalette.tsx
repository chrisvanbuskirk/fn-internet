import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AudioLines, Bookmark, BookmarkPlus, CalendarClock, CalendarDays, FileText, Folder, Globe, House, Keyboard, Layers, MessageSquare, Plug, Rss, Search, Settings, StickyNote, Users } from 'lucide-react';
import { api } from '../lib/api.ts';
import { agentApi, agentFree, ask, clearUnsent, CREATE_AUTOMATION, openAgentDraft, useAgentStatus, useChosenRuntime, useNoticeSeen } from '../lib/agent.ts';
import { useApp } from '../lib/context.ts';
import { linkHost, safeLink } from '../lib/links.ts';
import { useOpenItem } from '../lib/open-item.ts';
import { searchSettings } from '../lib/settings-nav.ts';
import type { ChatSearchHit, Item, ItemPage, Note, Page } from '../lib/types.ts';
import { closeAgentReadingList } from '../lib/ui-actions.ts';
import { YouTubeGlyph } from './glyphs.tsx';

interface PaletteAction {
  id: string;
  group: string;
  label: string;
  detail?: string;
  keywords: string;
  icon: React.ReactNode;
  run(): void;
}

const ITEM_SEARCH_LIMIT = 8;
const CHAT_SEARCH_LIMIT = 4;
const SETTING_LIMIT = 4;
const LIVE_SEARCH_DEBOUNCE_MS = 150;

function itemIcon(item: Item): React.ReactNode {
  if (item.connectorId === 'podcast') return <AudioLines size={15} />;
  if (item.connectorId === 'youtube') return <YouTubeGlyph size={15} />;
  if (item.connectorId === 'x' || item.connectorId === 'bluesky' || item.connectorId === 'mastodon') return <Users size={15} />;
  return <FileText size={15} />;
}

/**
 * Global Cmd+K / Ctrl+K library search, navigation, and Quick-Ask palette.
 * Searches library items, chats, views, folders, sources, notes, and settings, or sends a question to the agent.
 */
export function CommandPalette({ onClose, onOpenShortcuts }: { onClose(): void; onOpenShortcuts?: () => void }) {
  const { navigate, openSettings, openPlace, openConnections, sources, homeFrame, announce, bumpEpoch, loadStatus, fail } = useApp();
  const { openItem } = useOpenItem();
  const agent = useAgentStatus();
  const { runtime } = useChosenRuntime(agent);
  const noticeSeen = useNoticeSeen(runtime?.id ?? '');
  const [query, setQuery] = useState('');
  const [notes, setNotes] = useState<Note[]>([]);
  const [itemSearch, setItemSearch] = useState<{ query: string; items: Item[]; total: number }>({ query: '', items: [], total: 0 });
  const [chatSearch, setChatSearch] = useState<{ query: string; items: ChatSearchHit[] }>({ query: '', items: [] });
  const [searching, setSearching] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    let current = true;
    void api<Page<Note>>('/notes?limit=30').then(page => { if (current) setNotes(page.items); }, () => {});
    const onWindowKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onWindowKey, true);
    return () => {
      current = false;
      window.removeEventListener('keydown', onWindowKey, true);
      previousFocus.current?.focus();
    };
  }, [onClose]);

  const trimmedQuery = query.trim();
  const isPastedUrl = /^https?:\/\/\S+$/i.test(trimmedQuery) && Boolean(safeLink(trimmedQuery));

  useEffect(() => {
    if (trimmedQuery.length < 2 || isPastedUrl) {
      setItemSearch({ query: '', items: [], total: 0 });
      setChatSearch({ query: '', items: [] });
      setSearching(false);
      return;
    }
    let current = true;
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      const encoded = encodeURIComponent(trimmedQuery);
      const itemsReq = api<ItemPage>(`/items?limit=${ITEM_SEARCH_LIMIT}&query=${encoded}`, { signal: controller.signal })
        .then(page => {
          if (current) setItemSearch({ query: trimmedQuery, items: page.items, total: page.total });
        })
        .catch(() => {
          if (current && !controller.signal.aborted) setItemSearch({ query: trimmedQuery, items: [], total: 0 });
        });
      const chatsReq = agent.available
        ? agentApi<Page<ChatSearchHit>>(`/agent/chats/search?limit=12&query=${encoded}`, { signal: controller.signal })
          .then(page => {
            if (!current) return;
            const seen = new Set<string>();
            const unique: ChatSearchHit[] = [];
            for (const hit of page.items) {
              if (seen.has(hit.chatId)) continue;
              seen.add(hit.chatId);
              unique.push(hit);
              if (unique.length >= CHAT_SEARCH_LIMIT) break;
            }
            setChatSearch({ query: trimmedQuery, items: unique });
          })
          .catch(() => {
            if (current && !controller.signal.aborted) setChatSearch({ query: trimmedQuery, items: [] });
          })
        : Promise.resolve().then(() => { if (current) setChatSearch({ query: trimmedQuery, items: [] }); });
      void Promise.all([itemsReq, chatsReq]).finally(() => {
        if (current) setSearching(false);
      });
    }, LIVE_SEARCH_DEBOUNCE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [agent.available, isPastedUrl, trimmedQuery]);

  const go = useCallback((hash: string) => {
    closeAgentReadingList();
    navigate(hash);
    onClose();
  }, [navigate, onClose]);

  const openLibraryItem = useCallback((item: Item) => {
    closeAgentReadingList();
    openItem(item);
    onClose();
  }, [onClose, openItem]);

  const prefillAgent = useCallback((text: string) => {
    openAgentDraft(text, navigate);
  }, [navigate]);

  const askNow = useCallback((question: string) => {
    const text = question.trim();
    if (!text) { go('agent'); return; }
    closeAgentReadingList();
    // Respect readiness, FirstUseNotice consent, and busy state before sending anything to the provider.
    if (!runtime || !runtime.ready || !noticeSeen) {
      prefillAgent(text);
      onClose();
      return;
    }
    onClose();
    void agentFree().then(async free => {
      if (!free) {
        prefillAgent(text);
        return;
      }
      navigate('agent');
      clearUnsent('agent:new');
      await ask('agent:new', null, text, runtime.id, undefined, false, id => {
        navigate(`agent/${encodeURIComponent(id)}`);
        window.dispatchEvent(new Event('fn:chats-changed'));
        return `chat:${id}`;
      });
      window.dispatchEvent(new Event('fn:chats-changed'));
    }).catch(fail);
  }, [fail, go, navigate, noticeSeen, onClose, prefillAgent, runtime]);

  const saveUrl = useCallback((url: string) => {
    onClose();
    announce('Saving link…');
    void api<{ item: Item; existing: boolean; fetched: boolean }>('/items/save-url', { method: 'POST', body: { url } })
      .then(result => {
        bumpEpoch();
        void loadStatus().catch(() => {});
        announce(result.existing ? 'Already in Saved.' : result.fetched ? 'Saved with article text.' : 'Saved link.');
      })
      .catch(fail);
  }, [announce, bumpEpoch, fail, loadStatus, onClose]);

  const actions = useMemo<PaletteAction[]>(() => {
    const trimmed = trimmedQuery;
    const pastedUrl = /^https?:\/\/\S+$/i.test(trimmed) ? safeLink(trimmed) : null;
    const list: PaletteAction[] = [
      ...(homeFrame?.available ? [{ id: 'v:home', group: 'Views', label: 'Home', keywords: 'home start page', icon: <House size={15} />, run: () => go('home') }] : []),
      { id: 'v:today', group: 'Views', label: 'Today', keywords: 'today edition daily', icon: <CalendarDays size={15} />, run: () => go('today') },
      { id: 'v:everything', group: 'Views', label: 'Everything', keywords: 'everything archive all items', icon: <Layers size={15} />, run: () => go('everything') },
      { id: 'v:saved', group: 'Views', label: 'Saved', keywords: 'saved bookmarks read later', icon: <Bookmark size={15} />, run: () => go('saved') },
      { id: 'v:people', group: 'Views', label: 'People', keywords: 'people social x bluesky mastodon', icon: <Users size={15} />, run: () => go('people') },
      { id: 'v:podcasts', group: 'Views', label: 'Podcasts', keywords: 'podcasts audio episodes', icon: <AudioLines size={15} />, run: () => go('podcasts') },
      { id: 'v:podcast-queue', group: 'Views', label: 'Podcast queue & recently played', keywords: 'up next queue recently played history listening podcasts', icon: <AudioLines size={15} />, run: () => { onClose(); window.dispatchEvent(new Event('fn:open-up-next')); } },
      { id: 'v:transcripts', group: 'Views', label: 'Search transcripts', keywords: 'transcripts podcasts search', icon: <AudioLines size={15} />, run: () => go('podcasts/transcripts') },
      { id: 'v:youtube', group: 'Views', label: 'YouTube', keywords: 'youtube videos channels', icon: <YouTubeGlyph size={15} />, run: () => go('youtube') },
      { id: 'v:agent', group: 'Views', label: 'Agent', keywords: 'agent chat assistant', icon: <MessageSquare size={15} />, run: () => go('agent') },
      { id: 'v:automations', group: 'Views', label: 'Automations', keywords: 'automations schedules runs', icon: <CalendarClock size={15} />, run: () => go('automations') },
      ...(runtime ? [{ id: 'a:create-automation-chat', group: 'Actions', label: 'Create automation with chat', detail: 'Agent', keywords: 'new automation schedule briefing chat agent create', icon: <CalendarClock size={15} />, run: () => { closeAgentReadingList(); openAgentDraft(CREATE_AUTOMATION, navigate, 'automation'); onClose(); } }] : []),
      { id: 'v:browser', group: 'Views', label: 'Browser', keywords: 'browser web page', icon: <Globe size={15} />, run: () => go('browser') },
      { id: 'v:connections', group: 'Views', label: 'Connections', keywords: 'connections add feeds sources directory', icon: <Plug size={15} />, run: () => { onClose(); openConnections(); } },
      { id: 'v:settings', group: 'Views', label: 'Settings', keywords: 'settings preferences sharing', icon: <Settings size={15} />, run: () => { onClose(); openSettings('general'); } },
      ...(onOpenShortcuts ? [{ id: 'v:shortcuts', group: 'Help', label: 'Keyboard shortcuts', detail: '?', keywords: 'keyboard shortcuts keys help cheat sheet', icon: <Keyboard size={15} />, run: () => { onClose(); onOpenShortcuts(); } }] : []),
    ];

    const seenFolders = new Map<string, number>();
    for (const source of sources) {
      if (source.folder) seenFolders.set(source.folder, (seenFolders.get(source.folder) ?? 0) + 1);
    }
    for (const [folder, count] of [...seenFolders.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      list.push({
        id: `f:${folder}`,
        group: 'Folders',
        label: folder,
        detail: `${count} ${count === 1 ? 'source' : 'sources'}`,
        keywords: `folder ${folder.toLowerCase()}`,
        icon: <Folder size={15} />,
        run: () => go(`folder/${encodeURIComponent(folder)}`),
      });
    }

    for (const source of sources) {
      list.push({
        id: `s:${source.id}`,
        group: 'Sources',
        label: source.name,
        detail: source.folder ?? source.connectorId,
        keywords: `${source.name.toLowerCase()} ${source.connectorId} ${(source.folder ?? '').toLowerCase()}`,
        icon: source.connectorId === 'podcast' ? <AudioLines size={15} /> : source.connectorId === 'youtube' ? <YouTubeGlyph size={15} /> : <Rss size={15} />,
        run: () => go(`source/${encodeURIComponent(source.id)}`),
      });
    }

    for (const note of notes) {
      list.push({
        id: `n:${note.id}`,
        group: 'Notes',
        label: note.title,
        detail: 'Note',
        keywords: `note ${note.title.toLowerCase()}`,
        icon: <StickyNote size={15} />,
        run: () => go(`agent/note/${encodeURIComponent(note.id)}`),
      });
    }

    if (!trimmed) return list.slice(0, 20);
    const words = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
    const matched = list.filter(entry => words.every(word => entry.label.toLowerCase().includes(word) || entry.keywords.includes(word))).slice(0, 12);
    if (pastedUrl) {
      const host = linkHost(pastedUrl);
      matched.unshift({
        id: 'save-url',
        group: 'Saved',
        label: host ? `Save link from ${host}` : 'Save link to Saved',
        detail: 'Read later',
        keywords: pastedUrl.toLowerCase(),
        icon: <BookmarkPlus size={15} />,
        run: () => saveUrl(pastedUrl),
      });
    }

    const liveItems = itemSearch.query === trimmed ? itemSearch.items : [];
    const liveItemTotal = itemSearch.query === trimmed ? itemSearch.total : 0;
    const liveChats = chatSearch.query === trimmed ? chatSearch.items : [];

    for (const item of liveItems) {
      matched.push({
        id: `item:${item.id}`,
        group: 'Library',
        label: item.title,
        detail: item.sourceName,
        keywords: `${item.title.toLowerCase()} ${item.sourceName.toLowerCase()}`,
        icon: itemIcon(item),
        run: () => openLibraryItem(item),
      });
    }

    // After the library, because a word like "claude" is more often about what was read than about a setting.
    const settings = pastedUrl ? [] : searchSettings(trimmed)
      .filter(hit => (hit.section !== 'home' || homeFrame?.available !== false) && !matched.some(entry => entry.label === hit.label));
    for (const hit of settings.slice(0, SETTING_LIMIT)) {
      matched.push({
        id: `setting:${hit.where}:${hit.label}`,
        group: 'Settings',
        label: hit.label,
        detail: hit.where,
        keywords: '',
        icon: <Settings size={15} />,
        run: () => { onClose(); if (hit.section) openSettings(hit.section, hit.anchor); else openPlace(hit.hash!); },
      });
    }

    const searchEverythingAction: PaletteAction | null = !pastedUrl && trimmed.length >= 2
      ? {
        id: 'search-everything',
        group: 'Library',
        label: liveItemTotal > liveItems.length
          ? `See all ${liveItemTotal.toLocaleString()} matches in Everything`
          : `Search Everything for “${trimmed}”`,
        detail: searching ? 'Searching…' : liveItemTotal > 0 ? 'Everything' : 'All items',
        keywords: trimmed.toLowerCase(),
        icon: <Search size={15} />,
        run: () => go(`everything?q=${encodeURIComponent(trimmed)}`),
      }
      : null;

    if (searchEverythingAction && (liveItemTotal > liveItems.length || (searching && !trimmed.endsWith('?')))) {
      matched.push(searchEverythingAction);
    }

    for (const hit of liveChats) {
      matched.push({
        id: `chat:${hit.chatId}`,
        group: 'Chats',
        label: hit.chatTitle,
        detail: hit.archived ? 'Archived chat' : 'Chat',
        keywords: hit.chatTitle.toLowerCase(),
        icon: <MessageSquare size={15} />,
        run: () => go(`agent/${encodeURIComponent(hit.chatId)}`),
      });
    }

    // Navigation and library matches come first; Ask Agent appears below (or first for unmatched questions).
    if (runtime) {
      matched.push({
        id: 'ask-agent',
        group: 'Agent',
        label: `Ask agent: “${trimmed}”`,
        detail: runtime.ready && noticeSeen ? `Send to ${runtime.name}` : 'Open in Agent',
        keywords: trimmed.toLowerCase(),
        icon: <MessageSquare size={15} />,
        run: () => askNow(trimmed),
      });
    }

    if (searchEverythingAction && !(liveItemTotal > liveItems.length || (searching && !trimmed.endsWith('?')))) {
      matched.push(searchEverythingAction);
    }
    return matched;
  }, [askNow, chatSearch, go, homeFrame?.available, itemSearch, notes, noticeSeen, onClose, onOpenShortcuts, openConnections, openLibraryItem, openPlace, openSettings, runtime, saveUrl, searching, sources, trimmedQuery]);

  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    if (active >= actions.length && actions.length > 0) setActive(0);
  }, [active, actions.length]);
  useEffect(() => {
    const row = listRef.current?.children[active] as HTMLElement | undefined;
    row?.scrollIntoView({ block: 'nearest' });
  }, [active, actions.length]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); return; }
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(current => actions.length ? (current + 1) % actions.length : 0); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); setActive(current => actions.length ? (current - 1 + actions.length) % actions.length : 0); return; }
    if (event.key === 'Enter') {
      event.preventDefault();
      const chosen = actions[active] ?? actions[0];
      if (chosen) chosen.run();
    }
  };

  return (
    <div className="palette-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search library, jump, or ask" onKeyDown={onKeyDown}>
        <div className="palette-head">
          <Search size={15} aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder={runtime ? 'Search library, jump, paste a link, or ask…' : 'Search library, jump to a view or source, or paste a link…'}
            aria-label="Search library, jump, or ask"
            onChange={event => setQuery(event.currentTarget.value)}
          />
          <kbd className="palette-kbd">Esc</kbd>
        </div>
        <ul ref={listRef} className="palette-list" role="listbox" aria-label="Results">
          {actions.map((entry, index) => (
            <li key={entry.id} role="option" aria-selected={index === active} className={index === active ? 'is-active' : undefined} onMouseEnter={() => setActive(index)} onMouseDown={event => { event.preventDefault(); entry.run(); }}>
              <span className="palette-icon" aria-hidden="true">{entry.icon}</span>
              <span className="palette-label">{entry.label}</span>
              {entry.detail && <span className="palette-detail">{entry.detail}</span>}
              <span className="palette-group">{entry.group}</span>
            </li>
          ))}
          {!actions.length && <li className="palette-empty">Nothing matches “{query.trim()}”.</li>}
        </ul>
      </div>
    </div>
  );
}
