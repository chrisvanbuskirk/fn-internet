import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { AlertCircle, X as Close } from 'lucide-react';

/**
 * Shared two-pane modal shell for Settings, Connections, and Source Settings.
 * Owns backdrop dismissal, focus capture/restore, top-modal-aware Escape & Cmd/Ctrl+F,
 * consistent pinned error banner, and right-pane scroll reset.
 */
export function TwoPaneModal({
  titleId,
  className,
  navLabel,
  paneLabel,
  paneTitle,
  paneSubtitle,
  paneActions,
  closeLabel = 'Close',
  topModal = true,
  restoreFocus = false,
  scrollResetKey,
  bodyRef: externalBodyRef,
  wrapColumn = true,
  searchInputRef,
  onEscapeOverride,
  error,
  onClearError,
  onClose,
  nav,
  children,
}: {
  titleId: string;
  className?: string;
  navLabel: string;
  paneLabel?: string;
  paneTitle: string;
  paneSubtitle: string;
  paneActions?: ReactNode;
  closeLabel?: string;
  topModal?: boolean;
  restoreFocus?: boolean;
  scrollResetKey?: string;
  bodyRef?: RefObject<HTMLDivElement | null>;
  wrapColumn?: boolean;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  /** Return true if Escape was consumed (for example, clearing a search query) instead of closing. */
  onEscapeOverride?(): boolean;
  error?: string | null;
  onClearError?(): void;
  onClose(): void;
  nav: ReactNode;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const internalBodyRef = useRef<HTMLDivElement>(null);
  const bodyRef = externalBodyRef ?? internalBodyRef;
  const escapeOverrideRef = useRef(onEscapeOverride);
  escapeOverrideRef.current = onEscapeOverride;

  // Move focus into the dialog on mount so Home's iframe or an underlying modal never retains keyboard focus.
  useEffect(() => {
    const prev = restoreFocus && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    return () => {
      if (prev && prev.isConnected && !prev.closest('[inert]')) prev.focus();
    };
  }, [restoreFocus]);

  useEffect(() => {
    if (scrollResetKey !== undefined) bodyRef.current?.scrollTo({ top: 0 });
  }, [bodyRef, scrollResetKey]);

  // Bubble-phase Escape & Cmd/Ctrl+F only when this modal is topmost (and no <dialog> or menu sits above it).
  useEffect(() => {
    if (!topModal) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'f') {
        const input = searchInputRef?.current;
        if (input) {
          event.preventDefault();
          input.focus();
          input.select();
        }
        return;
      }
      if (event.key === 'Escape') {
        if (document.querySelector('dialog[open], [role="menu"]')) return;
        event.preventDefault();
        if (escapeOverrideRef.current?.()) return;
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, searchInputRef, topModal]);

  return (
    <div className="sheet-backdrop settings-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialogRef} tabIndex={-1} className={`sheet settings-modal${className ? ` ${className}` : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <aside className="settings-nav" aria-label={navLabel}>
          {nav}
        </aside>

        <section className="settings-pane" aria-label={paneLabel ?? paneTitle}>
          <header className="settings-pane-head">
            <div className="settings-pane-title">
              <h2>{paneTitle}</h2>
              <p>{paneSubtitle}</p>
            </div>
            {paneActions ? (
              <div className="settings-pane-actions">
                {paneActions}
                <button type="button" className="icon-btn" aria-label={closeLabel} title="Close (Esc)" onClick={onClose}><Close size={16} /></button>
              </div>
            ) : (
              <button type="button" className="icon-btn" aria-label={closeLabel} title="Close (Esc)" onClick={onClose}><Close size={16} /></button>
            )}
          </header>
          {error && (
            <div className="banner banner-error settings-modal-banner" role="alert">
              <AlertCircle size={15} />
              <span>{error}</span>
              {onClearError && <button type="button" className="icon-btn" aria-label="Dismiss" onClick={onClearError}><Close size={14} /></button>}
            </div>
          )}
          <div ref={bodyRef} className="settings-pane-body">
            {wrapColumn ? <div className="settings-pane-column">{children}</div> : children}
          </div>
        </section>
      </div>
    </div>
  );
}
