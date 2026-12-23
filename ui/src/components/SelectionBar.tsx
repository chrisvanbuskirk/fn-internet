import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Copy, MessageSquare } from 'lucide-react';
import { useApp } from '../lib/context.ts';

interface SelectionState {
  text: string;
  left: number;
  top: number;
}

const MAX_EXCERPT = 1200;

/**
 * Unobtrusive floating bar above highlighted text inside a reading pane or note.
 * Keeps native macOS right-click menus (Look Up, Translate, Speech, Writing Tools, Share, Services) completely intact,
 * while adding instant app actions for copying a cited quote or asking the on-board agent about the passage.
 */
export function SelectionBar({
  container,
  attribution,
  onAskSelection,
}: {
  container: HTMLElement | null;
  attribution?: { title?: string; source?: string; url?: string | null };
  onAskSelection?: ((excerpt: string) => void) | undefined;
}) {
  const { announce, fail } = useApp();
  const [selection, setSelection] = useState<SelectionState | null>(null);

  useEffect(() => {
    if (!container) return;
    const update = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) { setSelection(null); return; }
      const raw = sel.toString().replace(/\s+/g, ' ').trim();
      if (raw.length < 3) { setSelection(null); return; }
      const anchor = sel.anchorNode;
      const focus = sel.focusNode;
      if (!anchor || !focus || !container.contains(anchor) || !container.contains(focus)) { setSelection(null); return; }
      // Ignore selections inside text inputs / textareas so typing/editing stays completely undisturbed.
      const hostEl = anchor instanceof Element ? anchor : anchor.parentElement;
      if (hostEl?.closest('input, textarea, [contenteditable="true"]')) { setSelection(null); return; }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect.width && !rect.height) { setSelection(null); return; }
      const cx = Math.min(Math.max(120, rect.left + rect.width / 2), window.innerWidth - 120);
      const top = rect.top > 56 ? rect.top - 42 : rect.bottom + 8;
      setSelection({ text: raw.slice(0, MAX_EXCERPT), left: cx, top });
    };
    const clear = () => setSelection(null);
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelection(null); };
    document.addEventListener('selectionchange', update);
    container.addEventListener('scroll', clear, { passive: true });
    window.addEventListener('resize', clear);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('selectionchange', update);
      container.removeEventListener('scroll', clear);
      window.removeEventListener('resize', clear);
      window.removeEventListener('keydown', onKey);
    };
  }, [container]);

  if (!selection) return null;

  const copyQuote = () => {
    const parts = [`“${selection.text}”`];
    const meta = [attribution?.title, attribution?.source].filter(Boolean).join(' — ');
    if (meta) parts.push(meta);
    if (attribution?.url) parts.push(attribution.url);
    void navigator.clipboard?.writeText(parts.join('\n')).then(() => {
      announce('Quote copied.');
      window.getSelection()?.removeAllRanges();
      setSelection(null);
    }, () => fail(new Error('Could not copy quote.')));
  };

  return createPortal(
    <div
      className="selection-bar"
      role="toolbar"
      aria-label="Selection actions"
      style={{ left: selection.left, top: selection.top }}
      onMouseDown={event => event.preventDefault()}
    >
      {onAskSelection && (
        <button
          type="button"
          className="selection-bar-btn"
          onClick={() => {
            const excerpt = selection.text;
            window.getSelection()?.removeAllRanges();
            setSelection(null);
            onAskSelection(excerpt);
          }}
        >
          <MessageSquare size={13} aria-hidden="true" />
          <span>Ask agent</span>
        </button>
      )}
      <button type="button" className="selection-bar-btn" onClick={copyQuote}>
        <Copy size={13} aria-hidden="true" />
        <span>Copy quote</span>
      </button>
    </div>,
    document.body,
  );
}
