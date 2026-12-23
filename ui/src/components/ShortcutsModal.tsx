import { useEffect, useRef } from 'react';
import { Keyboard, X } from 'lucide-react';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const MOD = IS_MAC ? '⌘' : 'Ctrl+';

interface ShortcutGroup {
  title: string;
  items: readonly { keys: readonly string[]; label: string }[];
}

const GROUPS: readonly ShortcutGroup[] = [
  {
    title: 'Navigation',
    items: [
      { keys: [`${MOD}K`], label: 'Quick jump, save link, or ask' },
      { keys: [`${MOD}0`], label: 'Home' },
      { keys: [`${MOD}1`], label: 'Today' },
      { keys: [`${MOD}2`], label: 'Everything' },
      { keys: [`${MOD}3`], label: 'Saved' },
      { keys: [`${MOD}4`], label: 'Connections' },
      { keys: [`${MOD}5`, `${MOD},`], label: 'Settings' },
      { keys: [`${MOD}6`], label: 'Agent' },
      { keys: [`${MOD}7`], label: 'Browser' },
      { keys: [`${MOD}[`, `${MOD}]`], label: 'Back and forward' },
      { keys: [`${MOD}R`], label: 'Collect now' },
      { keys: ['?'], label: 'Keyboard shortcuts' },
    ],
  },
  {
    title: 'Reading',
    items: [
      { keys: ['J', '↓'], label: 'Next item' },
      { keys: ['K', '↑'], label: 'Previous item' },
      { keys: ['M'], label: 'Toggle seen / unread' },
      { keys: ['S'], label: 'Toggle saved' },
      { keys: ['O'], label: 'Open beside list' },
      { keys: ['V'], label: 'Open in your browser' },
      { keys: ['C'], label: 'Open comments' },
      { keys: ['A'], label: 'Focus Ask field' },
      { keys: ['Esc'], label: 'Close page or answer' },
    ],
  },
  {
    title: 'Podcasts & display',
    items: [
      { keys: ['Space'], label: 'Play or pause loaded episode' },
      { keys: [`${MOD}+`, `${MOD}-`], label: 'Larger or smaller text' },
    ],
  },
];

/** Lightweight keyboard shortcut reference modal opened via `?` or the Command Palette. */
export function ShortcutsModal({ onClose }: { onClose(): void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || (event.key === '?' && !event.metaKey && !event.ctrlKey && !event.altKey)) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      previousFocus.current?.focus();
    };
  }, [onClose]);

  return (
    <div className="palette-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="palette shortcuts-dialog" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
        <div className="shortcuts-head">
          <Keyboard size={16} aria-hidden="true" />
          <h2>Keyboard shortcuts</h2>
          <button ref={closeRef} type="button" className="icon-btn" aria-label="Close keyboard shortcuts" onClick={onClose}><X size={15} /></button>
        </div>
        <div className="shortcuts-grid">
          {GROUPS.map(group => (
            <section key={group.title} className="shortcuts-group" aria-label={group.title}>
              <h3>{group.title}</h3>
              <dl>
                {group.items.map(item => (
                  <div key={item.label} className="shortcuts-row">
                    <dt>{item.label}</dt>
                    <dd>{item.keys.map(key => <kbd key={key} className="palette-kbd">{key}</kbd>)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
