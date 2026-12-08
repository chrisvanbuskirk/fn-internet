import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export interface MenuEntry { label: string; icon?: ReactNode; danger?: boolean; disabled?: boolean; onSelect(): void }
/** A line between groups of entries. */
export const SEPARATOR = 'separator' as const;
/** Where a menu opens: at the pointer for a right-click, or under the button that opened it. */
export type MenuPlace = { x: number; y: number; under?: DOMRect };

const MARGIN = 8;

/**
 * A short list of actions, for a right-click or a `…` button. It closes on a choice, Escape, a click elsewhere, or
 * scrolling elsewhere, and gives focus back to whatever had it.
 */
export function Menu({ label, place, entries, onClose }: { label: string; place: MenuPlace; entries: readonly (MenuEntry | typeof SEPARATOR)[]; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const returnTo = useRef<Element | null>(document.activeElement);
  const close = useRef(onClose);
  close.current = onClose;

  // Measured before it shows, so it never opens past the window's edge.
  useLayoutEffect(() => {
    const menu = box.current;
    if (!menu) return;
    const { width, height } = menu.getBoundingClientRect();
    const room = { width: window.innerWidth, height: window.innerHeight };
    let left = place.under ? place.under.right - width : place.x;
    let top = place.under ? place.under.bottom + 4 : place.y;
    if (place.under && top + height > room.height - MARGIN) top = place.under.top - height - 4;
    if (!place.under && top + height > room.height - MARGIN) top = place.y - height;
    left = Math.min(Math.max(MARGIN, left), room.width - width - MARGIN);
    top = Math.min(Math.max(MARGIN, top), room.height - height - MARGIN);
    setAt({ left, top });
  }, [place]);

  useEffect(() => {
    box.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const away = (event: Event) => { if (!box.current?.contains(event.target as Node)) close.current(); };
    const leave = () => close.current();
    document.addEventListener('pointerdown', away, true);
    // Someone scrolling moves what it opened for. A scroll the app makes, as an answer arrives, doesn't count.
    document.addEventListener('wheel', away, { capture: true, passive: true });
    window.addEventListener('resize', leave);
    window.addEventListener('blur', leave);
    const back = returnTo.current;
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('wheel', away, { capture: true });
      window.removeEventListener('resize', leave);
      window.removeEventListener('blur', leave);
      // Only when focus would otherwise be lost, so a field the choice opened keeps it.
      if (back instanceof HTMLElement && (!document.activeElement || document.activeElement === document.body)) back.focus();
    };
  }, []);

  const move = (step: number | 'first' | 'last') => {
    const items = [...box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []];
    if (!items.length) return;
    const now = items.indexOf(document.activeElement as HTMLElement);
    const next = step === 'first' ? 0 : step === 'last' ? items.length - 1 : (now + step + items.length) % items.length;
    items[next]!.focus();
  };

  return createPortal(
    <div ref={box} className="menu menu-floating" role="menu" aria-label={label} style={at ? { left: at.left, top: at.top } : { left: 0, top: 0, visibility: 'hidden' }}
      onContextMenu={event => event.preventDefault()}
      onKeyDown={event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); move(1); }
        else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1); }
        else if (event.key === 'Home') { event.preventDefault(); move('first'); }
        else if (event.key === 'End') { event.preventDefault(); move('last'); }
        else if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); onClose(); }
      }}>
      {entries.map((entry, index) => entry === SEPARATOR
        ? <div key={`separator-${index}`} className="menu-separator" role="separator" />
        : <button key={entry.label} type="button" role="menuitem" className={entry.danger ? 'is-danger' : undefined} disabled={entry.disabled} onClick={() => { onClose(); entry.onSelect(); }}>
            {entry.icon && <span className="menu-icon" aria-hidden="true">{entry.icon}</span>}{entry.label}
          </button>)}
    </div>,
    document.body,
  );
}
