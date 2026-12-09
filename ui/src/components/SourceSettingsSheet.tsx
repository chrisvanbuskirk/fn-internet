import { useEffect, useId } from 'react';
import { SlidersHorizontal, X as Close } from 'lucide-react';
import { useApp } from '../lib/context.ts';
import { SourcePage } from '../views/ConnectionDetail.tsx';

/**
 * Focused per-source settings modal sheet opened directly from a source's header or podcast player.
 * Keeps the reader underneath intact so closing returns right to the current scroll position.
 */
export function SourceSettingsSheet({ sourceId, onClose }: { sourceId: string; onClose(): void }) {
  const { sources, route, navigate } = useApp();
  const titleId = useId();
  const source = sources.find(row => row.id === sourceId) ?? null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const handleRemoved = () => {
    onClose();
    if (route.view === 'source' && route.sourceId === sourceId) {
      navigate('today', { replace: true });
    }
  };

  return (
    <div className="sheet-backdrop" role="presentation" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="sheet is-form settings-source-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="sheet-head">
          <SlidersHorizontal size={16} aria-hidden="true" />
          <h2 id={titleId}>{source ? `${source.name} settings` : 'Source settings'}</h2>
          <button type="button" className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={onClose}><Close size={16} /></button>
        </div>
        <div className="sheet-body">
          {source ? (
            <SourcePage key={source.id} source={source} back="connections" embedded onRemoved={handleRemoved} onNavigate={onClose} />
          ) : (
            <p className="hint">This source is no longer in your library.</p>
          )}
        </div>
      </div>
    </div>
  );
}
