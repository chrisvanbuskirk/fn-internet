import { useCallback, useEffect, useId, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { api, sourceAvatar } from '../lib/api.ts';
import { mentionAt, mentionStep, withMention, type MentionAt } from '../lib/mentions.ts';
import type { PersonMention } from '../lib/types.ts';
import { Face } from './Post.tsx';

const NETWORKS = { x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon' } as const;

/**
 * People to pick from while typing @ in a message to the agent, from all three networks in one list. The core chooses who is
 * offered and what gets written, so two people with one handle are told apart by network. This only shows the list.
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
  const id = useId();
  const [at, setAt] = useState<MentionAt | null>(null);
  const [items, setItems] = useState<PersonMention[]>([]);
  const [active, setActive] = useState(0);
  const look = useCallback(() => {
    const input = field.current;
    setAt(input && document.activeElement === input && input.selectionStart === input.selectionEnd ? mentionAt(input.value, input.selectionStart ?? 0) : null);
  }, [field]);
  useEffect(() => { look(); }, [draft, look]);
  const typing = at !== null;
  const query = at?.query ?? '';
  useEffect(() => {
    if (!typing) { setItems([]); return; }
    let stale = false;
    const timer = setTimeout(() => {
      api<{ items: PersonMention[] }>(`/people/mentions?query=${encodeURIComponent(query)}`)
        .then(page => { if (!stale) { setItems(page.items); setActive(0); } })
        .catch(() => { if (!stale) setItems([]); });
    }, 80);
    return () => { stale = true; clearTimeout(timer); };
  }, [typing, query]);
  const open = typing && items.length > 0;
  const choose = (person: PersonMention) => {
    const input = field.current;
    if (!input || !at) return;
    const next = withMention(input.value, at, input.selectionStart ?? input.value.length, person.mention);
    setDraft(next.text);
    setAt(null);
    requestAnimationFrame(() => { input.focus(); input.setSelectionRange(next.caret, next.caret); });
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
    <ul className="mention-list" id={id} role="listbox" aria-label="People">
      {items.map((person, index) => (
        <li key={person.id} id={`${id}-${index}`} role="option" aria-selected={index === active} className={index === active ? 'is-active' : undefined}
          // The field keeps its focus, so the caret is still where the name goes.
          onMouseDown={event => { event.preventDefault(); choose(person); }} onMouseEnter={() => setActive(index)}>
          <Face src={person.avatar ? sourceAvatar(person.id) : null} name={person.name} small />
          <span className="mention-name">{person.name}</span>
          <span className="mention-handle">{person.handle ? `@${person.handle}` : ''}</span>
          {/* The network is what tells two people with one name apart, so it's never the part that gets cut off. */}
          <span className="mention-network">{NETWORKS[person.network]}</span>
        </li>
      ))}
    </ul>
  ) : null;
  return { onKeyDown, onSelect: look, onBlur: () => setAt(null), list, aria: open ? { role: 'combobox', 'aria-expanded': true, 'aria-controls': id, 'aria-activedescendant': `${id}-${active}`, 'aria-autocomplete': 'list' } : {} };
}
