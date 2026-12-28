import { useCallback, useEffect, useState } from 'react';
import { Bookmark, CheckCheck, X } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { plural } from '../lib/format.ts';
import type { Item } from '../lib/types.ts';
import type { CuratedReadingList } from '../lib/ui-actions.ts';
import { Reader } from './Reader.tsx';
import { Empty } from './ui.tsx';

/**
 * Interactive reading list opened by the agent's `ui_show_items` tool. Reuses the real Reader
 * so keyboard navigation (j/k/m/s), inline reading, and Ask all work identically to library sections.
 */
export function AgentReadingList({ list, onClose }: { list: CuratedReadingList; onClose(): void }) {
  const { announce, fail, loadStatus } = useApp();
  const [items, setItems] = useState<Item[] | null>(null);
  const [busy, run] = useTask();

  useEffect(() => {
    let current = true;
    setItems(null);
    void Promise.all(list.ids.map(id => api<Item>(`/items/${encodeURIComponent(id)}`).catch(() => null)))
      .then(results => {
        if (!current) return;
        setItems(results.filter((entry): entry is Item => entry !== null));
      });
    return () => { current = false; };
  }, [list.id, list.ids]);

  const onChange = useCallback((updated: Item) => {
    setItems(current => current ? current.map(item => item.id === updated.id ? { ...item, ...updated } : item) : current);
  }, []);
  const onPatch = useCallback((patch: Pick<Item, 'id'> & Partial<Pick<Item, 'hasText' | 'textWhole' | 'textTruncated'>>) => {
    setItems(current => current ? current.map(item => item.id === patch.id ? { ...item, ...patch } : item) : current);
  }, []);

  const unreadIds = (items ?? []).filter(item => !item.read).map(item => item.id);
  const unsavedIds = (items ?? []).filter(item => !item.saved).map(item => item.id);

  const markAllRead = () => void run(async () => {
    if (!unreadIds.length) return;
    const { marked } = await api<{ marked: number }>('/items/mark-read', { method: 'POST', body: { ids: unreadIds } });
    setItems(current => current ? current.map(item => ({ ...item, read: true })) : current);
    await loadStatus();
    announce(marked ? `Marked ${plural(marked, 'item')} read.` : 'Already read.');
  }).catch(fail);

  const saveAll = () => void run(async () => {
    if (!unsavedIds.length) return;
    const updated = await Promise.all(unsavedIds.map(id => api<Item>(`/items/${encodeURIComponent(id)}`, { method: 'PATCH', body: { saved: true } })));
    const byId = new Map(updated.map(item => [item.id, item]));
    setItems(current => current ? current.map(item => byId.get(item.id) ?? item) : current);
    await loadStatus();
    announce(`Saved ${plural(updated.length, 'item')}.`);
  }).catch(fail);

  return (
    <Reader
      head={
        <>
          <div className="pane-title">
            <h1>{list.title}</h1>
            <p>{items ? plural(items.length, 'item') : 'Loading…'}</p>
          </div>
          <div className="actions">
            {unsavedIds.length > 0 && (
              <button type="button" className="icon-btn" title="Save all items in this list" aria-label="Save all" disabled={busy} onClick={saveAll}>
                <Bookmark size={15} />
              </button>
            )}
            {unreadIds.length > 0 && (
              <button type="button" className="icon-btn" title="Mark all items in this list read" aria-label="Mark all read" disabled={busy} onClick={markAllRead}>
                <CheckCheck size={16} />
              </button>
            )}
            <button type="button" className="btn btn-small" onClick={onClose}>
              <X size={13} />Close list
            </button>
          </div>
        </>
      }
      sections={[{ id: 'agent-list', items: items ?? [] }]}
      onChange={onChange}
      onPatch={onPatch}
      empty={items ? <Empty title="No items available" detail="Those items are no longer in your library." /> : null}
      foot={items && items.length > 0 ? <p className="list-end">Curated reading list from the agent.</p> : null}
    />
  );
}
