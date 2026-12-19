import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AudioLines, Bookmark, CalendarClock, CalendarDays, Folder, Globe, House, Layers, MessageSquare, Plug, Rss, Search, Settings, StickyNote, Users } from 'lucide-react';
import { YouTubeGlyph } from './glyphs.tsx';
import { api } from '../lib/api.ts';
import { agentFree, ask, clearUnsent, setComposerDraft, useAgentStatus, useChosenRuntime } from '../lib/agent.ts';
import { useApp } from '../lib/context.ts';
import type { Note, Page } from '../lib/types.ts';
import { closeAgentReadingList } from '../lib/ui-actions.ts';

interface PaletteAction {
  id: string;
  group: string;
  label: string;
  detail?: string;
  keywords: string;
  icon: React.ReactNode;
  run(): void;
}

/**
 * Global Cmd+K / Ctrl+K navigation and Quick-Ask palette. Jumps to any view, folder, source, or note,
 * or sends a typed question straight to the on-board agent.
 */
export function CommandPalette({ onClose }: { onClose(): void }) {
  const { navigate, openSettings, openConnections, sources, homeFrame, fail } = useApp();
  const agent = useAgentStatus();
  const { runtime } = useChosenRuntime(agent);
  const [query, setQuery] = useState('');
  const [notes, setNotes] = useState<Note[]>([]);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    let current = true;
    void api<Page<Note>>('/notes?limit=30').then(page => { if (current) setNotes(page.items); }, () => {});
    return () => { current = false; };
  }, []);

  const go = (hash: string) => {
    closeAgentReadingList();
    navigate(hash);
    onClose();
  };

  const askNow = (question: string) => {
    const text = question.trim();
    if (!text) { go('agent'); return; }
    closeAgentReadingList();
    if (!runtime) {
      setComposerDraft(text);
      navigate('agent');
      onClose();
      return;
    }
    onClose();
    void agentFree().then(async free => {
      if (!free) {
        setComposerDraft(text);
        navigate('agent');
        return;
      }
      navigate('agent');
      clearUnsent('agent:new');
      await ask('agent:new', null, text, runtime.id, undefined, false, id => {
        navigate(`agent/${encodeURIComponent(id)}`);
        return `chat:${id}`;
      });
    }).catch(fail);
  };

  const actions = useMemo<PaletteAction[]>(() => {
    const trimmed = query.trim();
    const list: PaletteAction[] = [];

    if (trimmed && runtime) {
      list.push({
        id: 'ask-agent',
        group: 'Agent',
        label: `Ask agent: “${trimmed}”`,
        detail: `Send to ${runtime.name}`,
        keywords: trimmed.toLowerCase(),
        icon: <MessageSquare size={15} />,
        run: () => askNow(trimmed),
      });
    }

    const views: PaletteAction[] = [
      ...(homeFrame?.available ? [{ id: 'v:home', group: 'Views', label: 'Home', keywords: 'home start page', icon: <House size={15} />, run: () => go('home') }] : []),
      { id: 'v:today', group: 'Views', label: 'Today', keywords: 'today edition daily', icon: <CalendarDays size={15} />, run: () => go('today') },
      { id: 'v:everything', group: 'Views', label: 'Everything', keywords: 'everything archive all items', icon: <Layers size={15} />, run: () => go('everything') },
      { id: 'v:saved', group: 'Views', label: 'Saved', keywords: 'saved bookmarks read later', icon: <Bookmark size={15} />, run: () => go('saved') },
      { id: 'v:people', group: 'Views', label: 'People', keywords: 'people social x bluesky mastodon', icon: <Users size={15} />, run: () => go('people') },
      { id: 'v:podcasts', group: 'Views', label: 'Podcasts', keywords: 'podcasts audio episodes', icon: <AudioLines size={15} />, run: () => go('podcasts') },
      { id: 'v:transcripts', group: 'Views', label: 'Search transcripts', keywords: 'transcripts podcasts search', icon: <AudioLines size={15} />, run: () => go('podcasts/transcripts') },
      { id: 'v:youtube', group: 'Views', label: 'YouTube', keywords: 'youtube videos channels', icon: <YouTubeGlyph size={15} />, run: () => go('youtube') },
      { id: 'v:agent', group: 'Views', label: 'Agent', keywords: 'agent chat assistant', icon: <MessageSquare size={15} />, run: () => go('agent') },
      { id: 'v:automations', group: 'Views', label: 'Automations', keywords: 'automations schedules runs', icon: <CalendarClock size={15} />, run: () => go('automations') },
      { id: 'v:browser', group: 'Views', label: 'Browser', keywords: 'browser web page', icon: <Globe size={15} />, run: () => go('browser') },
      { id: 'v:connections', group: 'Views', label: 'Connections', keywords: 'connections add feeds sources directory', icon: <Plug size={15} />, run: () => { onClose(); openConnections(); } },
      { id: 'v:settings', group: 'Views', label: 'Settings', keywords: 'settings preferences sharing', icon: <Settings size={15} />, run: () => { onClose(); openSettings('general'); } },
    ];
    list.push(...views);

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
    const matched = list.filter(entry => entry.id === 'ask-agent' || words.every(word => entry.label.toLowerCase().includes(word) || entry.keywords.includes(word)));
    return matched.slice(0, 20);
  }, [homeFrame?.available, notes, query, runtime, sources]);

  useEffect(() => { setActive(0); }, [query]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(current => actions.length ? (current + 1) % actions.length : 0); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); setActive(current => actions.length ? (current - 1 + actions.length) % actions.length : 0); return; }
    if (event.key === 'Enter') {
      event.preventDefault();
      const chosen = actions[active] ?? actions[0];
      if (chosen) chosen.run();
      else if (query.trim()) askNow(query);
    }
  };

  return (
    <div className="palette-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Quick navigation and ask">
        <div className="palette-head">
          <Search size={15} aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            placeholder={runtime ? 'Jump to a view, folder, source, note, or ask the agent…' : 'Jump to a view, folder, source, or note…'}
            aria-label="Jump or ask"
            onChange={event => setQuery(event.currentTarget.value)}
            onKeyDown={onKeyDown}
          />
          <kbd className="palette-kbd">Esc</kbd>
        </div>
        <ul className="palette-list" role="listbox" aria-label="Results">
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
