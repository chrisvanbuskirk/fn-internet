import { useCallback, useEffect, useState } from 'react';
import { CheckCheck, ListMusic, SlidersHorizontal } from 'lucide-react';
import { useAgentStatus } from '../lib/agent.ts';
import { api } from '../lib/api.ts';
import { useApp, useTask, type View } from '../lib/context.ts';
import type { SettingsSection } from '../lib/settings-nav.ts';
import { plural } from '../lib/format.ts';
import { usePage } from '../lib/usePage.ts';
import { SHOW_CHOICES, sectionChoices, type Show } from '../lib/list-filter.ts';
import type { Item, ItemPage, SectionFilter } from '../lib/types.ts';
import { usePodcastPlayback } from '../lib/podcast-playback.tsx';
import { CollectButton } from '../components/CollectButton.tsx';
import { Reader } from '../components/Reader.tsx';
import { Empty, Picker, SearchBox, Segmented } from '../components/ui.tsx';

const SECTIONS: Partial<Record<View, { title: string; connector?: string; noun: string; empty: string }>> = {
  youtube: { title: 'YouTube', connector: 'youtube', noun: 'video', empty: 'Connect your YouTube account or add a channel.' },
  podcasts: { title: 'Podcasts', connector: 'podcast', noun: 'episode', empty: 'Add a show by its RSS feed.' },
  everything: { title: 'Everything', noun: 'item', empty: 'Add a source and refresh to see items here.' },
  saved: { title: 'Saved', noun: 'item', empty: 'Items you save appear here.' },
};

export function Archive() {
  const playback = usePodcastPlayback();
  const { route, sources, status, announce, loadStatus, openConnections, openSettings, openSourceSettings } = useApp();
  const agent = useAgentStatus();
  const [marking, markAll] = useTask();
  const [savingUrl, runSaveUrl] = useTask();
  const [saveAddress, setSaveAddress] = useState('');
  const view = route.view;
  const folder = view === 'folder' ? route.folder ?? null : null;
  const routeSearch = route.searchQuery ?? '';
  const [draft, setDraft] = useState(routeSearch);
  const [query, setQuery] = useState(routeSearch);
  const [filter, setFilter] = useState<Show>('all');
  useEffect(() => {
    setDraft(routeSearch);
    setQuery(routeSearch);
  }, [view, route.sourceId, folder, routeSearch]);
  useEffect(() => {
    const trimmed = draft.trim();
    if (!trimmed) { setQuery(''); return; }
    const timer = setTimeout(() => setQuery(trimmed), 200);
    return () => clearTimeout(timer);
  }, [draft]);
  const unreadOnly = filter === 'unread';
  const saved = view === 'saved';
  const section = SECTIONS[view];
  // Everything and Saved mix every section, so they can narrow to one.
  const mixed = view === 'everything' || saved;
  const [only, setOnly] = useState('all');
  const source = view === 'source' ? sources.find(row => row.id === route.sourceId) : undefined;

  const params = new URLSearchParams({ limit: '50' });
  if (saved) params.set('saved', 'true');
  if (section?.connector) params.set('connectorId', section.connector);
  else if (mixed && only !== 'all') params.set('connectorId', only);
  if (view === 'source' && route.sourceId) params.set('sourceId', route.sourceId);
  if (folder) params.set('folder', folder);
  if (query) params.set('query', query);
  if (unreadOnly) params.set('unread', 'true');
  const { data: page, setData, loadMore, loadingMore, reload } = usePage<ItemPage>(`/items?${params}`);

  // Keep confirmed state without collapsing the pages already loaded.
  const onChange = useCallback((updated: Item, stay = false) => setData(current => {
    if (!current) return current;
    const keep = stay || (saved ? updated.saved : unreadOnly ? !updated.read : true);
    if (keep) return { ...current, items: current.items.map(item => item.id === updated.id ? { ...item, ...updated } : item) };
    return { ...current, items: current.items.filter(item => item.id !== updated.id), total: Math.max(0, current.total - 1), nextOffset: current.nextOffset === null ? null : Math.max(0, current.nextOffset - 1) };
  }), [saved, setData, unreadOnly]);
  const onPatch = useCallback((patch: Pick<Item, 'id'> & Partial<Pick<Item, 'hasText' | 'textWhole' | 'textTruncated'>>) => setData(current => (
    current ? { ...current, items: current.items.map(item => item.id === patch.id ? { ...item, ...patch } : item) } : current
  )), [setData]);

  const noun = section?.noun ?? 'item';
  const title = folder ?? section?.title ?? source?.name ?? page?.items[0]?.sourceName ?? 'Website';
  const filtering = Boolean(query || unreadOnly || (mixed && only !== 'all'));
  const canConnect = view !== 'saved' && view !== 'everything' && view !== 'folder';
  const sectionSettings: SettingsSection | null =
    view === 'podcasts' ? 'podcasts'
    : view === 'youtube' ? 'account-youtube'
    : null;
  const sourceSettingsId = view === 'source' && route.sourceId ? route.sourceId : null;
  const settingsLabel = source?.connectorId === 'podcast' ? 'Show settings' : 'Settings';
  const connector = section?.connector ?? source?.connectorId;
  // What this list can collect on its own. Everything and Saved mix sections, so the sidebar's refresh covers them, and X
  // is one shared request for everyone, so a person on X is collected from X's own list.
  const collects = section?.connector ? { section: section.connector } : source && source.connectorId !== 'x' ? { sourceId: source.id } : null;
  const screenFilter: SectionFilter | undefined = filtering ? {
    ...(query ? { query } : {}),
    ...(unreadOnly ? { unread: true } : {}),
    ...(mixed && only !== 'all' ? { connectorId: only } : {}),
  } : undefined;
  const folderReadable = Boolean(folder && sources.some(row => row.folder?.toLowerCase() === folder.toLowerCase() && agent.readable.includes(row.connectorId)));
  const mixedReadable = agent.readable.length > 0 && (only === 'all' || agent.readable.includes(only));
  const askSection = folder
    ? (folderReadable ? { section: `folder:${folder}`, label: folder, filter: screenFilter } : undefined)
    : view === 'source'
      ? (source && agent.readable.includes(source.connectorId) ? { section: `source:${source.id}`, label: source.name, filter: screenFilter } : undefined)
      : connector
        ? (agent.readable.includes(connector) ? { section: view, label: title, filter: screenFilter } : undefined)
        : (mixedReadable ? { section: view, label: title, filter: screenFilter } : undefined);
  const hasUnread = Boolean(page && (unreadOnly ? page.total > 0 : page.items.some(item => !item.read) || page.nextAfter !== null));
  const markAllRead = () => void markAll(async () => {
    const newest = page?.items[0];
    const body: Record<string, unknown> = {};
    if (saved) body.saved = true;
    if (section?.connector) body.connectorId = section.connector;
    else if (mixed && only !== 'all') body.connectorId = only;
    if (view === 'source' && route.sourceId) body.sourceId = route.sourceId;
    if (folder) body.folder = folder;
    if (query) body.query = query;
    if (newest) body.before = newest.publishedAt ?? newest.fetchedAt;
    const { marked } = await api<{ marked: number }>('/items/mark-read', { method: 'POST', body });
    if (unreadOnly) await reload();
    else setData(current => current ? { ...current, items: current.items.map(item => ({ ...item, read: true })) } : current);
    void loadStatus().catch(() => {});
    announce(marked ? `Marked ${plural(marked, noun)} read.` : 'Everything here is already read.');
  });
  const presentSections = [...sources.map(row => row.connectorId), ...(status?.sections['saved-page']?.items ? ['saved-page'] : [])];
  const saveLink = () => {
    const typed = saveAddress.trim();
    if (!typed) return;
    void runSaveUrl(async () => {
      const result = await api<{ item: Item; existing: boolean; fetched: boolean }>('/items/save-url', { method: 'POST', body: { url: typed } });
      setSaveAddress('');
      await reload();
      void loadStatus().catch(() => {});
      announce(result.existing ? 'Already in your library — marked saved.' : result.fetched ? 'Saved to read later.' : 'Saved link (page text couldn’t be fetched).');
    });
  };
  return (
    <Reader
      head={<>
        <div className="pane-title">
          <h1>{title}</h1>
          <p>{page ? plural(page.total, noun) : ' '}</p>
        </div>
        <div className="actions">
          {(view === 'podcasts' || source?.connectorId === 'podcast') && (
            <button type="button" className="btn btn-small" aria-expanded={playback.panel === 'queue'} onClick={() => playback.setPanel(playback.panel === 'queue' ? null : 'queue')}>
              <ListMusic size={13} />Queue{(playback.queue?.items.length ?? 0) > 0 && <span className="btn-count">{playback.queue!.items.length}</span>}
            </button>
          )}
          {hasUnread && <button type="button" className="icon-btn" disabled={marking} title="Mark all read" aria-label="Mark all read" onClick={markAllRead}><CheckCheck size={15} /></button>}
          {collects && <CollectButton what={collects} label={title} />}
          {sourceSettingsId && (
            <button type="button" className="btn btn-small" title={`${title} settings`} onClick={() => openSourceSettings(sourceSettingsId)}>
              <SlidersHorizontal size={13} />{settingsLabel}
            </button>
          )}
          {sectionSettings && (
            <button type="button" className="btn btn-small" title={`${title} settings`} onClick={() => openSettings(sectionSettings)}>
              <SlidersHorizontal size={13} />Settings
            </button>
          )}
        </div>
      </>}
      banner={<>
        {mixed ? <>
          {saved && (
            <form className="list-tools" onSubmit={event => { event.preventDefault(); saveLink(); }}>
              <input aria-label="Save a web address" placeholder="Save a web address to read later" spellCheck={false} autoCapitalize="off" autoCorrect="off" disabled={savingUrl} value={saveAddress} onChange={event => setSaveAddress(event.currentTarget.value)} />
              <button type="submit" className="btn btn-small" disabled={savingUrl || !saveAddress.trim()}>{savingUrl ? 'Saving…' : 'Save'}</button>
            </form>
          )}
          <div className="list-tools"><SearchBox value={draft} onChange={value => { setDraft(value); if (!value) setQuery(''); }} onSubmit={() => setQuery(draft.trim())} /></div>
          <div className="list-tools">
            <Picker label="Section" value={only} options={sectionChoices(presentSections, only)} onChange={setOnly} />
            <Segmented<Show> label="Filter" value={filter} options={SHOW_CHOICES} onChange={setFilter} />
          </div>
        </> : (
          <div className="list-tools">
            <SearchBox value={draft} onChange={value => { setDraft(value); if (!value) setQuery(''); }} onSubmit={() => setQuery(draft.trim())} />
            <Segmented<Show> label="Filter" value={filter} options={SHOW_CHOICES} onChange={setFilter} />
          </div>
        )}
        {view === 'podcasts' && <div className="list-tools"><a className="text-btn" href="#podcasts/transcripts">Search transcripts</a></div>}
        {source?.lastError && <p className="strip error-text">{source.lastError}</p>}
      </>}
      sections={[{ id: 'items', items: page?.items ?? [] }]}
      onChange={onChange}
      onPatch={onPatch}
      ask={askSection}
      empty={page ? (filtering
        ? <Empty title="No matches" detail={mixed ? 'Try a different search, or show all sections and all items.' : 'Try a different search or show all items.'} />
        : <Empty title={`No ${noun}s yet`} detail={section?.empty ?? (folder ? 'Refresh a website in this folder to collect its latest items.' : 'Refresh this source to collect its latest items.')}>
            {canConnect && <button type="button" className="btn btn-primary" onClick={() => openConnections(view === 'podcasts' ? 'podcasts' : view === 'youtube' ? 'youtube' : 'all')}>Open Connections</button>}
          </Empty>) : null}
      foot={loadingMore ? <p className="list-end">Loading…</p> : null}
      onEndReached={page?.nextAfter ? () => void loadMore() : undefined}
    />
  );
}
