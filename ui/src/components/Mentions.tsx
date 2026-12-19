import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Folder, Rss, StickyNote } from 'lucide-react';
import { api, sourceAvatar } from '../lib/api.ts';
import { useAgentStatus } from '../lib/agent.ts';
import { useApp } from '../lib/context.ts';
import { hashMentionAt, mentionAt, mentionStep, withMention, type MentionAt } from '../lib/mentions.ts';
import { isNetwork } from '../lib/people.ts';
import type { Note, Page, PersonMention } from '../lib/types.ts';
import { Face } from './Post.tsx';

const NETWORKS = { x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon' } as const;

type PickerItem =
  | { kind: 'person'; key: string; insert: string; person: PersonMention }
  | { kind: 'folder'; key: string; name: string; detail: string; insert: string }
  | { kind: 'source'; key: string; name: string; detail: string; insert: string }
  | { kind: 'note'; key: string; name: string; detail: string; insert: string };

/**
 * Pickers while typing in a message to the agent: `@` offers people across all three social networks,
 * and `#` offers shared folders, non-social sources, and notes in the library.
 */
export function useMentions(draft: string, setDraft: (text: string) => void, field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>): {
  /** True when the key was the list's, so the field leaves it alone. */
  onKeyDown(event: KeyboardEvent): boolean;
  onSelect(): void;
  onBlur(): void;
  list: ReactNode;
  /** For the field, so a screen reader knows which row is active. */
  aria: { role?: 'combobox'; 'aria-expanded'?: boolean; 'aria-controls'?: string; 'aria-activedescendant'?: string; 'aria-autocomplete'?: 'list' };
} {
  const { sources } = useApp();
  const agent = useAgentStatus();
  const id = useId();
  const [at, setAt] = useState<(MentionAt & { trigger: '@' | '#' }) | null>(null);
  const [people, setPeople] = useState<PersonMention[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [active, setActive] = useState(0);
  const suppressLook = useRef(false);
  const listRef = useRef<HTMLUListElement>(null);

  const look = useCallback(() => {
    if (suppressLook.current) return;
    const input = field.current;
    if (!input || document.activeElement !== input || input.selectionStart !== input.selectionEnd) { setAt(null); return; }
    const caret = input.selectionStart ?? 0;
    const personHit = mentionAt(input.value, caret);
    if (personHit) { setAt({ ...personHit, trigger: '@' }); return; }
    const hashHit = hashMentionAt(input.value, caret);
    setAt(hashHit ? { ...hashHit, trigger: '#' } : null);
  }, [field]);
  useEffect(() => { look(); }, [draft, look]);
  const trigger = at?.trigger ?? null;
  const query = at?.query ?? '';

  useEffect(() => {
    if (trigger !== '@') { setPeople([]); return; }
    let stale = false;
    const timer = setTimeout(() => {
      api<{ items: PersonMention[] }>(`/people/mentions?query=${encodeURIComponent(query)}`)
        .then(page => { if (!stale) { setPeople(page.items); setActive(0); } })
        .catch(() => { if (!stale) setPeople([]); });
    }, 80);
    return () => { stale = true; clearTimeout(timer); };
  }, [trigger, query]);

  useEffect(() => {
    if (trigger !== '#') { setNotes([]); return; }
    let stale = false;
    const timer = setTimeout(() => {
      const q = query.trim();
      api<Page<Note>>(`/notes?limit=12${q ? `&query=${encodeURIComponent(q)}` : ''}`)
        .then(page => { if (!stale) setNotes(page.items); })
        .catch(() => { if (!stale) setNotes([]); });
    }, 80);
    return () => { stale = true; clearTimeout(timer); };
  }, [trigger, query]);

  const items = useMemo<PickerItem[]>(() => {
    if (trigger === '@') {
      return people.map(person => ({ kind: 'person', key: `p:${person.id}`, insert: person.mention, person }));
    }
    if (trigger === '#') {
      const needle = query.toLowerCase();
      const readable = new Set(agent.readable);
      const sharedSources = sources.filter(source => !isNetwork(source.connectorId) && readable.has(source.connectorId));
      const folders: PickerItem[] = [];
      const seenFolders = new Set<string>();
      for (const source of sharedSources) {
        if (source.folder && !seenFolders.has(source.folder.toLowerCase())) {
          seenFolders.add(source.folder.toLowerCase());
          if (!needle || source.folder.toLowerCase().includes(needle)) {
            folders.push({ kind: 'folder', key: `f:${source.folder}`, name: source.folder, detail: 'Folder', insert: `folder "${source.folder}"` });
          }
        }
      }
      const sourceEntries: PickerItem[] = sharedSources
        .filter(source => !needle || source.name.toLowerCase().includes(needle))
        .slice(0, 6)
        .map(source => ({ kind: 'source', key: `s:${source.id}`, name: source.name, detail: source.folder ?? source.connectorId, insert: source.name }));
      const noteEntries: PickerItem[] = notes
        .filter(note => !needle || note.title.toLowerCase().includes(needle))
        .slice(0, 4)
        .map(note => ({ kind: 'note', key: `n:${note.id}`, name: note.title, detail: 'Note', insert: `note "${note.title}"` }));
      return [...folders.slice(0, 4), ...sourceEntries, ...noteEntries].slice(0, 12);
    }
    return [];
  }, [agent.readable, notes, people, query, sources, trigger]);

  useEffect(() => { setActive(0); }, [trigger, query]);
  useEffect(() => {
    const row = listRef.current?.children[active] as HTMLElement | undefined;
    row?.scrollIntoView({ block: 'nearest' });
  }, [active, items.length]);

  const open = trigger !== null && items.length > 0;
  const choose = (entry: PickerItem) => {
    const input = field.current;
    if (!input || !at) return;
    suppressLook.current = true;
    const next = withMention(input.value, at, input.selectionStart ?? input.value.length, entry.insert);
    setDraft(next.text);
    setAt(null);
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(next.caret, next.caret);
      suppressLook.current = false;
    });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!open || event.nativeEvent.isComposing) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') setActive(current => mentionStep(current, items.length, event.key === 'ArrowDown' ? 1 : -1));
    else if (event.key === 'Enter' || event.key === 'Tab') choose(items[active] ?? items[0]!);
    else if (event.key === 'Escape') setAt(null);
    else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
  const list = open ? (
    <ul ref={listRef} className="mention-list" id={id} role="listbox" aria-label={trigger === '@' ? 'People' : 'Library references'}>
      {items.map((entry, index) => (
        <li key={entry.key} id={`${id}-${index}`} role="option" aria-selected={index === active} className={index === active ? 'is-active' : undefined}
          onMouseDown={event => { event.preventDefault(); choose(entry); }} onMouseEnter={() => setActive(index)}>
          {entry.kind === 'person' ? <>
            <Face src={entry.person.avatar ? sourceAvatar(entry.person.id) : null} name={entry.person.name} small />
            <span className="mention-name">{entry.person.name}</span>
            <span className="mention-handle">{entry.person.handle ? `@${entry.person.handle}` : ''}</span>
            <span className="mention-network">{NETWORKS[entry.person.network]}</span>
          </> : <>
            <span className="mention-kind" aria-hidden="true">{entry.kind === 'folder' ? <Folder size={13} /> : entry.kind === 'note' ? <StickyNote size={13} /> : <Rss size={13} />}</span>
            <span className="mention-ref-name" title={entry.name}>{entry.name}</span>
            <span className="mention-network">{entry.detail}</span>
          </>}
        </li>
      ))}
    </ul>
  ) : null;
  return { onKeyDown, onSelect: look, onBlur: () => setAt(null), list, aria: open ? { role: 'combobox', 'aria-expanded': true, 'aria-controls': id, 'aria-activedescendant': `${id}-${active}`, 'aria-autocomplete': 'list' } : {} };
}
