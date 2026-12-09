import { useCallback, useEffect, useState } from 'react';
import { CheckCheck, ListMusic, SlidersHorizontal } from 'lucide-react';
import { api, sourceAvatar } from '../lib/api.ts';
import { useApp, useTask, type View } from '../lib/context.ts';
import type { SettingsSection } from '../lib/settings-nav.ts';
import { plural } from '../lib/format.ts';
import { native } from '../lib/native.ts';
import { usePage } from '../lib/usePage.ts';
import { SHOW_CHOICES, sectionChoices, type Show } from '../lib/list-filter.ts';
import type { Item, ItemPage, Person } from '../lib/types.ts';
import { usePodcastPlayback } from '../lib/podcast-playback.tsx';
import { CollectButton } from '../components/CollectButton.tsx';
import { Face } from '../components/Post.tsx';
import { Reader } from '../components/Reader.tsx';
import { Empty, Picker, SearchBox, Segmented } from '../components/ui.tsx';

const NETWORKS: Record<Person['network'], string> = { x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon' };

const SECTIONS: Partial<Record<View, { title: string; connector?: string; noun: string; empty: string }>> = {
  youtube: { title: 'YouTube', connector: 'youtube', noun: 'video', empty: 'Connect your YouTube account or add a channel.' },
  podcasts: { title: 'Podcasts', connector: 'podcast', noun: 'episode', empty: 'Add a show by its RSS feed.' },
  bluesky: { title: 'Bluesky', connector: 'bluesky', noun: 'post', empty: 'Connect a public Bluesky profile. No password or key is needed.' },
  mastodon: { title: 'Mastodon', connector: 'mastodon', noun: 'post', empty: 'Connect your Mastodon account and check who you follow.' },
  everything: { title: 'Everything', noun: 'item', empty: 'Add a source and refresh to see items here.' },
  saved: { title: 'Saved', noun: 'item', empty: 'Items you save appear here.' },
};

export function Archive() {
  const playback = usePodcastPlayback();
  const { route, sources, status, epoch, fail, announce, loadStatus, openConnections, openSettings, openSourceSettings } = useApp();
  const [marking, markAll] = useTask();
  const [savingUrl, runSaveUrl] = useTask();
  const [saveAddress, setSaveAddress] = useState('');
  const view = route.view;
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Show>('all');
  const unreadOnly = filter === 'unread';
  const saved = view === 'saved';
  const section = SECTIONS[view];
  // Everything and Saved mix every section, so they can narrow to one.
  const mixed = view === 'everything' || saved;
  const [only, setOnly] = useState('all');
  const source = view === 'source' ? sources.find(row => row.id === route.sourceId) : undefined;
  // Someone on a social network gets their picture, handle, and a way to their page there.
  const personId = source && Object.hasOwn(NETWORKS, source.connectorId) ? source.id : null;
  const [person, setPerson] = useState<Person | null>(null);
  useEffect(() => {
    setPerson(null);
    if (!personId) return;
    let current = true;
    void api<Person>(`/people/${encodeURIComponent(personId)}`).then(value => { if (current) setPerson(value); }).catch(() => undefined);
    return () => { current = false; };
  }, [epoch, personId]);

  const params = new URLSearchParams({ limit: '50' });
  if (saved) params.set('saved', 'true');
  if (section?.connector) params.set('connectorId', section.connector);
  else if (mixed && only !== 'all') params.set('connectorId', only);
  if (view === 'source' && route.sourceId) params.set('sourceId', route.sourceId);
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

  const noun = section?.noun ?? 'item';
  const title = section?.title ?? source?.name ?? page?.items[0]?.sourceName ?? 'Website';
  const filtering = Boolean(query || unreadOnly || (mixed && only !== 'all'));
  const canConnect = view !== 'saved' && view !== 'everything';
  const sectionSettings: SettingsSection | null =
    view === 'podcasts' ? 'podcasts'
    : view === 'youtube' ? 'account-youtube'
    : view === 'bluesky' ? 'account-bluesky'
    : view === 'mastodon' ? 'account-mastodon'
    : null;
  const sourceSettingsId = view === 'source' && route.sourceId ? route.sourceId : null;
  const settingsLabel = source?.connectorId === 'podcast' ? 'Show settings' : 'Settings';
  const connector = section?.connector ?? source?.connectorId;
  // What this list can collect on its own. Everything and Saved mix sections, so the sidebar's refresh covers them, and X
  // is one shared request for everyone, so a person on X is collected from X's own list.
  const collects = section?.connector ? { section: section.connector } : source && source.connectorId !== 'x' ? { sourceId: source.id } : null;
  // X and YouTube text is not shared with the agent, so those sections have no field.
  const askSection = connector === 'youtube' || connector === 'x' ? undefined
    : view === 'source' ? (source ? { section: `source:${source.id}`, label: source.name } : undefined)
      : { section: view, label: title };
  const hasUnread = Boolean(page && (unreadOnly ? page.total > 0 : page.items.some(item => !item.read) || page.nextAfter !== null));
  const markAllRead = () => void markAll(async () => {
    const newest = page?.items[0];
    const body: Record<string, unknown> = {};
    if (saved) body.saved = true;
    if (section?.connector) body.connectorId = section.connector;
    else if (mixed && only !== 'all') body.connectorId = only;
    if (view === 'source' && route.sourceId) body.sourceId = route.sourceId;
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
        <div className="head-lead">
          {person && <Face src={person.avatar ? sourceAvatar(person.id) : null} name={person.name} />}
          <div className="pane-title">
            <h1>{title}</h1>
            <p>{person?.handle ? `@${person.handle} · ` : ''}{page ? plural(page.total, noun) : ' '}</p>
          </div>
        </div>
        <div className="actions">
          {person?.profileUrl && <button type="button" className="btn btn-small" title={person.profileUrl} onClick={() => void native.openExternal(person.profileUrl!).catch(fail)}>Open on {NETWORKS[person.network]}</button>}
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
      ask={askSection}
      empty={page ? (filtering
        ? <Empty title="No matches" detail={mixed ? 'Try a different search, or show all sections and all items.' : 'Try a different search or show all items.'} />
        : <Empty title={`No ${noun}s yet`} detail={section?.empty ?? 'Refresh this source to collect its latest items.'}>
            {canConnect && <button type="button" className="btn btn-primary" onClick={() => openConnections(view === 'podcasts' ? 'podcasts' : view === 'youtube' ? 'youtube' : 'all')}>Open Connections</button>}
          </Empty>) : null}
      foot={loadingMore ? <p className="list-end">Loading…</p> : null}
      onEndReached={page?.nextAfter ? () => void loadMore() : undefined}
    />
  );
}
