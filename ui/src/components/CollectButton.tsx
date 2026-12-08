import { RefreshCw } from 'lucide-react';
import { useApp } from '../lib/context.ts';

/**
 * Collects what a list shows, now, from the top of that list: one section, or one source. It asks the server the same way
 * the sidebar's refresh does, so it says how it went the same way, and every view catches up when it ends.
 */
export function CollectButton({ what, label }: { what: { section: string } | { sourceId: string }; label: string }) {
  const { refreshing, refreshSection, refreshSource } = useApp();
  const collect = () => 'section' in what ? refreshSection(what.section, label) : refreshSource(what.sourceId, label);
  return (
    <button type="button" className="icon-btn" disabled={refreshing} title={refreshing ? 'Refreshing…' : `Collect ${label} now`} aria-label={`Collect ${label} now`} onClick={() => void collect()}>
      <RefreshCw size={15} className={refreshing ? 'spinning' : ''} />
    </button>
  );
}
