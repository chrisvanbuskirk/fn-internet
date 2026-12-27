import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpRight, Check, CheckCheck, ChevronDown, SlidersHorizontal, Star, Volume2, VolumeX } from 'lucide-react';
import { useAgentStatus, useChosenRuntime } from '../lib/agent.ts';
import { api, sourceAvatar } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { ago, plural, refreshedText } from '../lib/format.ts';
import { safeLink } from '../lib/links.ts';
import { native } from '../lib/native.ts';
import { isNetwork, NETWORK_NAMES, NETWORKS, peopleHash, personTrouble, type Network, type PeoplePlace } from '../lib/people.ts';
import type { SettingsSection } from '../lib/settings-nav.ts';
import { usePage } from '../lib/usePage.ts';
import type { Item, ItemPage, PeoplePage, Person, SectionFilter } from '../lib/types.ts';
import { Answers, AskField } from '../components/Ask.tsx';
import { CollectButton } from '../components/CollectButton.tsx';
import { Menu, SEPARATOR, type MenuEntry, type MenuPlace } from '../components/Menu.tsx';
import { NetworkGlyph, NetworkStrip } from '../components/NetworkStrip.tsx';
import { Face, PostInList, PostNetwork, postFace } from '../components/Post.tsx';
import { Reader } from '../components/Reader.tsx';
import { ChatSoFar } from '../components/StoredChat.tsx';
import { Empty, SearchBox, Segmented } from '../components/ui.tsx';
import { XFeed } from './XFeed.tsx';

const SETTINGS: Record<Network, SettingsSection> = { x: 'account-x', bluesky: 'account-bluesky', mastodon: 'account-mastodon' };
type Changed = (updated: Item) => void;

/**
 * The people you follow on X, Bluesky, and Mastodon, as one section: what they posted, newest first, and everyone in it.
 * A network is a way to narrow it, not a place of its own. A favorite and a quiet are this app's own, and neither changes
 * who the account follows. It decides nothing: which posts show, and in what order, come from the core.
 */
export function PeopleView() {
  const { route, sources, peopleUnread, navigate } = useApp();
  // A link to a person from elsewhere in the app names their source, and lands on their page here.
  const place: PeoplePlace = route.view === 'source'
    ? { network: null, everyone: true, personId: route.sourceId }
    : { network: route.network ?? null, everyone: Boolean(route.everyone), personId: route.sourceId };
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  // Posts and people both search live as you type (200 ms debounce), with Enter applying immediately.
  const [draft, setDraft] = useState('');
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [words, setWords] = useState('');
  useEffect(() => {
    const trimmed = draft.trim();
    if (!trimmed) { setQuery(''); return; }
    const timer = setTimeout(() => setQuery(trimmed), 200);
    return () => clearTimeout(timer);
  }, [draft]);
  useEffect(() => {
    const timer = setTimeout(() => setWords(name.trim()), name ? 200 : 0);
    return () => clearTimeout(timer);
  }, [name]);

  const here = NETWORKS.filter(network => sources.some(source => source.connectorId === network));
  const count = sources.filter(source => isNetwork(source.connectorId)).length;
  const title = (
    <div className="pane-title">
      <h1>People</h1>
      <p>{peopleUnread > 0 ? `${peopleUnread.toLocaleString()} unread · ` : ''}{plural(count, 'person', 'people')}</p>
    </div>
  );
  const go = (next: Partial<PeoplePlace>) => navigate(peopleHash({ network: place.network, everyone: place.everyone, personId: null, ...next }));
  const tools = (
    <>
      <div className="list-tools people-switch">
        <Segmented<'posts' | 'everyone'> label="Show" value={place.everyone ? 'everyone' : 'posts'} options={[['posts', 'Posts'], ['everyone', 'Everyone']]} onChange={value => go({ everyone: value === 'everyone' })} />
        {here.length > 0 && (
          <div className="net-pick" role="group" aria-label="Network">
            <button type="button" aria-pressed={place.network === null} title="All networks" onClick={() => go({ network: null })}>All</button>
            {here.map(network => (
              <button key={network} type="button" aria-pressed={place.network === network} title={NETWORK_NAMES[network]} aria-label={NETWORK_NAMES[network]} onClick={() => go({ network })}><NetworkGlyph network={network} size={13} /></button>
            ))}
          </div>
        )}
      </div>
      <div className="list-tools">
        {place.everyone
          ? <SearchBox value={name} onChange={setName} placeholder="Find a person" />
          : <SearchBox value={draft} onChange={value => { setDraft(value); if (!value) setQuery(''); }} onSubmit={() => setQuery(draft.trim())} placeholder="Search posts" />}
        <button type="button" className="chip chip-favorite" aria-pressed={favoriteOnly} onClick={() => setFavoriteOnly(value => !value)}><Star size={12} />Favorites</button>
        {!place.everyone && <button type="button" className="chip" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(value => !value)}>Unread</button>}
      </div>
    </>
  );

  if (place.everyone) return <Everyone key={place.network ?? 'all'} place={place} title={title} tools={tools} words={words} favoriteOnly={favoriteOnly} nobody={count === 0} />;
  if (place.network === 'x') return <XFeed title={title} tools={tools} query={query} favoriteOnly={favoriteOnly} unreadOnly={unreadOnly} />;
  return <Posts network={place.network} title={title} tools={tools} query={query} favoriteOnly={favoriteOnly} unreadOnly={unreadOnly} nobody={count === 0} />;
}

function Nobody() {
  const { openConnections } = useApp();
  return (
    <Empty title="Nobody here yet" detail="Connect X, Bluesky, or Mastodon to read the people you follow.">
      <button type="button" className="btn btn-primary" onClick={() => openConnections('all')}>Open Connections</button>
    </Empty>
  );
}

/** Posts from everyone, or from one network, newest first. The core leaves out anyone quieted and what X's hidden words hide. */
function Posts({ network, title, tools, query, favoriteOnly, unreadOnly, nobody }: { network: Exclude<Network, 'x'> | null; title: ReactNode; tools: ReactNode; query: string; favoriteOnly: boolean; unreadOnly: boolean; nobody: boolean }) {
  const { status, announce, loadStatus, openSettings } = useApp();
  const agent = useAgentStatus();
  const [marking, markAll] = useTask();
  const filter: Record<string, string> = {};
  if (network) filter.network = network;
  if (favoriteOnly) filter.favorite = 'true';
  if (query) filter.query = query;
  const params = new URLSearchParams({ limit: '50', ...filter, ...(unreadOnly ? { unread: 'true' } : {}) });
  const { data: page, setData, loadMore, loadingMore, reload } = usePage<ItemPage>(`/people/posts?${params}`);

  // Keep confirmed state without collapsing the pages already loaded.
  const onChange = useCallback((updated: Item, stay = false) => setData(current => {
    if (!current) return current;
    if (stay || !unreadOnly || !updated.read) return { ...current, items: current.items.map(item => item.id === updated.id ? { ...item, ...updated } : item) };
    return { ...current, items: current.items.filter(item => item.id !== updated.id), total: Math.max(0, current.total - 1) };
  }), [setData, unreadOnly]);
  const hasUnread = Boolean(page && (unreadOnly ? page.total > 0 : page.items.some(item => !item.read) || page.nextAfter !== null));
  const markAllRead = () => void markAll(async () => {
    const newest = page?.items[0];
    const body: Record<string, unknown> = {};
    if (network) body.network = network;
    if (favoriteOnly) body.favorite = true;
    if (query) body.query = query;
    if (newest) body.before = newest.publishedAt ?? newest.fetchedAt;
    const { marked } = await api<{ marked: number }>('/people/posts/mark-read', { method: 'POST', body });
    if (unreadOnly) await reload();
    else setData(current => current ? { ...current, items: current.items.map(item => ({ ...item, read: true })) } : current);
    void loadStatus().catch(() => {});
    announce(marked ? `Marked ${plural(marked, 'post')} read.` : 'Everything here is already read.');
  });
  const filtering = Boolean(query || unreadOnly || favoriteOnly);
  const screenFilter: SectionFilter | undefined = filtering ? {
    ...(query ? { query } : {}),
    ...(unreadOnly ? { unread: true } : {}),
    ...(favoriteOnly ? { favorite: true } : {}),
  } : undefined;
  const canAsk = network ? agent.readable.includes(network) : NETWORKS.some(entry => agent.readable.includes(entry));
  return (
    <Reader
      head={<>
        {title}
        <div className="actions">
          {hasUnread && <button type="button" className="icon-btn" disabled={marking} title="Mark all read" aria-label="Mark all read" onClick={markAllRead}><CheckCheck size={15} /></button>}
        </div>
      </>}
      banner={<>
        {tools}
        {network && (
          <NetworkStrip network={network} detail={plural(status?.sections[network]?.sources ?? 0, 'person', 'people')}>
            <CollectButton what={{ section: network }} label={NETWORK_NAMES[network]} />
            <button type="button" className="btn btn-small" title={`${NETWORK_NAMES[network]} settings`} onClick={() => openSettings(SETTINGS[network])}><SlidersHorizontal size={13} />Settings</button>
          </NetworkStrip>
        )}
      </>}
      sections={[{ id: 'posts', items: page?.items ?? [] }]}
      onChange={onChange}
      ask={canAsk ? { section: network ?? 'people', label: network ? NETWORK_NAMES[network] : 'People', filter: screenFilter } : undefined}
      empty={page ? (nobody ? <Nobody />
        : filtering ? <Empty title={unreadOnly && !query ? 'All read' : 'No matches'} detail={unreadOnly && !query ? 'Nothing here is unread.' : 'Try other words, or show everyone.'} />
        : <Empty title="No posts yet" detail="Refresh to collect what the people you follow have posted." />) : null}
      foot={loadingMore ? <p className="list-end">Loading…</p> : null}
      onEndReached={page?.nextAfter ? () => void loadMore() : undefined}
    />
  );
}

function PersonRow({ person, place, selected, busy, onFavorite, onContextMenu }: { person: Person; place: PeoplePlace; selected: boolean; busy: boolean; onFavorite(person: Person): void; onContextMenu(event: MouseEvent<HTMLDivElement>): void }) {
  const trouble = personTrouble(person);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (selected) ref.current?.scrollIntoView({ block: 'nearest' }); }, [selected]);
  return (
    <div ref={ref} className={`row person${person.collecting ? '' : ' is-quiet'}`} aria-current={selected ? 'true' : undefined} onContextMenu={onContextMenu}>
      <a className="person-open" href={peopleHash({ network: place.network, everyone: true, personId: person.id })} title={`Read ${person.name}`}>
        <span className="person-face">
          <Face src={person.avatar ? sourceAvatar(person.id) : null} name={person.name} />
          <span className="person-net" title={NETWORK_NAMES[person.network]}><NetworkGlyph network={person.network} size={10} /></span>
        </span>
        <span className="person-main">
          <strong>{person.name}</strong>
          <span className={`person-last${trouble ? ` is-${trouble.tone}` : ''}`}>{trouble?.text ?? (person.latest ? person.latest.text || 'A post with no words' : 'No posts yet')}</span>
        </span>
        <span className="person-side">
          {person.latest && <time dateTime={person.latest.at}>{ago(person.latest.at)}</time>}
          {person.collecting && person.unread > 0 && <span className="pill" aria-label={`${person.unread} unread`}>{person.unread > 99 ? '99+' : person.unread}</span>}
        </span>
      </a>
      <button type="button" className={`icon-btn star-btn${person.favorite ? ' is-on' : ''}`} disabled={busy} aria-pressed={person.favorite} aria-label={`${person.favorite ? 'Remove favorite' : 'Favorite'}: ${person.name}`} title={person.favorite ? 'Remove favorite' : 'Favorite'} onClick={() => onFavorite(person)}>
        <Star size={15} fill={person.favorite ? 'currentColor' : 'none'} />
      </button>
    </div>
  );
}

/** Everyone followed or added, with whoever posted most recently first, and one person's page beside the list. */
function Everyone({ place, title, tools, words, favoriteOnly, nobody }: { place: PeoplePlace; title: ReactNode; tools: ReactNode; words: string; favoriteOnly: boolean; nobody: boolean }) {
  const { announce, fail, loadSources, loadStatus } = useApp();
  const list = (extra: Record<string, string>) => `/people?${new URLSearchParams({ sort: 'recent', limit: '50', ...(place.network ? { network: place.network } : {}), ...(words ? { query: words } : {}), ...extra })}`;
  // Three lists, each in the core's own order, so a favorite or a quiet moves someone between them and never out of place.
  const favorites = usePage<PeoplePage>(list({ collecting: 'true', favorite: 'true' }));
  const others = usePage<PeoplePage>(list({ collecting: 'true', favorite: 'false' }));
  const quieted = usePage<PeoplePage>(list({ collecting: 'false', ...(favoriteOnly ? { favorite: 'true' } : {}) }));
  const [quietOpen, setQuietOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [personMenu, setPersonMenu] = useState<{ person: Person; place: MenuPlace } | null>(null);
  const { setData: setFavorites, reload: reloadFavorites } = favorites;
  const { setData: setOthers, reload: reloadOthers } = others;
  const { setData: setQuieted, reload: reloadQuieted } = quieted;
  // What someone's row says changed, such as how many of their posts are unread. They stay where they are in the list.
  const patch = useCallback((person: Person) => {
    const within = (page: PeoplePage | null) => page && { ...page, items: page.items.map(row => row.id === person.id ? person : row) };
    setFavorites(within); setOthers(within); setQuieted(within);
  }, [setFavorites, setOthers, setQuieted]);
  // A favorite or a quiet moves someone to another list. Only the list they arrive in is read again, so the rest of what
  // was loaded stays as it was.
  const moved = useCallback((person: Person) => {
    const without = (page: PeoplePage | null) => page && page.items.some(row => row.id === person.id) ? { ...page, items: page.items.filter(row => row.id !== person.id), total: Math.max(0, page.total - 1) } : page;
    setFavorites(without); setOthers(without); setQuieted(without);
    void (!person.collecting ? reloadQuieted() : person.favorite ? reloadFavorites() : reloadOthers());
  }, [reloadFavorites, reloadOthers, reloadQuieted, setFavorites, setOthers, setQuieted]);

  const favorite = useCallback((person: Person) => {
    setBusy(person.id);
    void api<Person>(`/people/${encodeURIComponent(person.id)}`, { method: 'PATCH', body: { favorite: !person.favorite } }).then(moved).catch(fail).finally(() => setBusy(null));
  }, [fail, moved]);
  const toggleQuiet = useCallback((person: Person) => {
    setBusy(person.id);
    void api(`/sources/${encodeURIComponent(person.id)}`, { method: 'PATCH', body: { enabled: !person.collecting } })
      .then(() => {
        moved({ ...person, collecting: !person.collecting });
        void loadSources().catch(() => {});
        void loadStatus().catch(() => {});
        announce(person.collecting ? `Quieted ${person.name}.` : `Unquieted ${person.name}.`);
      })
      .catch(fail)
      .finally(() => setBusy(null));
  }, [announce, fail, loadSources, loadStatus, moved]);
  const markPersonRead = useCallback((person: Person) => {
    void api<{ marked: number }>('/items/mark-read', { method: 'POST', body: { sourceId: person.id } })
      .then(({ marked }) => {
        patch({ ...person, unread: 0 });
        void loadStatus().catch(() => {});
        announce(marked ? `Marked ${plural(marked, 'post')} from ${person.name} read.` : `${person.name} is already read.`);
      })
      .catch(fail);
  }, [announce, fail, loadStatus, patch]);
  const personMenuEntries = useMemo<(MenuEntry | typeof SEPARATOR)[]>(() => {
    if (!personMenu) return [];
    const { person } = personMenu;
    const profileHref = safeLink(person.profileUrl);
    const entries: (MenuEntry | typeof SEPARATOR)[] = [
      { label: person.favorite ? 'Remove favorite' : 'Make favorite', icon: <Star size={14} />, onSelect: () => favorite(person) },
      { label: person.collecting ? 'Quiet' : 'Stop quieting', icon: person.collecting ? <VolumeX size={14} /> : <Volume2 size={14} />, onSelect: () => toggleQuiet(person) },
    ];
    if (person.unread > 0) {
      entries.push({ label: 'Mark all posts read', icon: <CheckCheck size={14} />, onSelect: () => markPersonRead(person) });
    }
    if (profileHref) {
      entries.push(SEPARATOR, { label: `Open on ${NETWORK_NAMES[person.network]}`, icon: <ArrowUpRight size={14} />, onSelect: () => { void native.openExternal(profileHref).catch(fail); } });
    }
    return entries;
  }, [fail, favorite, markPersonRead, personMenu, toggleQuiet]);
  const shown = [...(favorites.data?.items ?? []), ...(favoriteOnly ? [] : others.data?.items ?? [])];
  const quiet = quieted.data?.items ?? [];
  const loaded = Boolean(favorites.data && others.data && quieted.data);
  // Someone is always open, as an item is in every other list. Whoever that is stays open when a favorite or a quiet moves
  // them, or someone else, to another place in the list.
  const [first, setFirst] = useState<string | null>(null);
  const top = shown[0]?.id ?? quiet[0]?.id ?? null;
  useEffect(() => { if (loaded && !place.personId && !first && top) setFirst(top); }, [first, loaded, place.personId, top]);
  const openId = place.personId ?? first ?? (loaded ? top : null);
  const open = [...shown, ...quiet].find(person => person.id === openId);
  useEffect(() => { if (open && !open.collecting) setQuietOpen(true); }, [open]);

  // Reading one of their posts changes what their page says is unread, and their page then tells their row.
  const changed = useRef<Changed>(() => {});
  const onChange = useCallback((updated: Item) => changed.current(updated), []);
  const rows = (people: Person[]) => people.map(person => (
    <PersonRow
      key={person.id}
      person={person}
      place={place}
      selected={person.id === openId}
      busy={busy === person.id}
      onFavorite={favorite}
      onContextMenu={event => {
        event.preventDefault();
        setPersonMenu({ person, place: { x: event.clientX, y: event.clientY } });
      }}
    />
  ));
  const more = (page: { data: PeoplePage | null; loadingMore: boolean; loadMore(): Promise<void> }) => page.data?.nextAfter
    ? <p className="people-more"><button type="button" className="btn btn-small" disabled={page.loadingMore} onClick={() => void page.loadMore()}>{page.loadingMore ? 'Loading…' : 'Show more'}</button></p> : null;
  const favoriteRows = favorites.data?.items ?? [];
  const otherRows = favoriteOnly ? [] : others.data?.items ?? [];

  return (
    <Reader
      head={title}
      banner={tools}
      sections={[]}
      onChange={onChange}
      paneKey={openId}
      paneBack={open?.name ?? 'Back'}
      list={!loaded ? null : !shown.length && !quiet.length ? (
        nobody ? <Nobody /> : <Empty title="Nobody matches" detail={favoriteOnly && !words ? 'Star someone to keep them here.' : 'Try another name, or show everyone.'} />
      ) : (
        <div className="people-list">
          {favoriteRows.length > 0 && <>
            {!favoriteOnly && <h2 className="people-group">Favorites</h2>}
            {rows(favoriteRows)}
            {more(favorites)}
          </>}
          {otherRows.length > 0 && <>
            {favoriteRows.length > 0 && <h2 className="people-group">Everyone else</h2>}
            {rows(otherRows)}
            {more(others)}
          </>}
          {quiet.length > 0 && <>
            <button type="button" className="people-group people-group-toggle" aria-expanded={quietOpen} onClick={() => setQuietOpen(value => !value)}><ChevronDown size={12} aria-hidden="true" />Quieted · {quieted.data!.total.toLocaleString()}</button>
            {quietOpen && rows(quiet)}
            {quietOpen && more(quieted)}
          </>}
          <p className="people-note">A favorite and a quiet only change this app. Neither changes who you follow. You can also ask the agent, such as “make @someone a favorite” or “quiet these three”.</p>
          {personMenu && <Menu label="Person actions" place={personMenu.place} entries={personMenuEntries} onClose={() => setPersonMenu(null)} />}
        </div>
      )}
      pane={openItem => openId
        ? <PersonPage key={openId} id={openId} onOpen={openItem} onPerson={patch} onMoved={moved} bind={changed} />
        : <div className="detail-bar" data-tauri-drag-region />}
    />
  );
}

/**
 * One person: who they are, a favorite and a quiet, and what they've posted, with their saved posts a tab away. How they're
 * collected is one line at the bottom, and only says more when something is wrong.
 */
function PersonPage({ id, onOpen, onPerson, onMoved, bind }: { id: string; onOpen(item: Item): void; /** What the core now says of them, for their row. */ onPerson(person: Person): void; /** A favorite or a quiet changed, which moves their row. */ onMoved(person: Person): void; bind: { current: Changed } }) {
  const { epoch, fail, announce, loadStatus, loadSources, openSourceSettings } = useApp();
  const agent = useAgentStatus();
  const { runtime, ready: runtimes } = useChosenRuntime(agent);
  // Undefined while loading. Null for someone no longer in the library, whose saved posts are still here.
  const [person, setPerson] = useState<Person | null | undefined>(undefined);
  const [version, setVersion] = useState(0);
  const [tab, setTab] = useState<'posts' | 'saved'>('posts');
  const [busy, act] = useTask();
  const told = useRef(onPerson);
  told.current = onPerson;
  useEffect(() => {
    let current = true;
    void api<Person | null>(`/people/${encodeURIComponent(id)}`).then(value => {
      if (!current) return;
      setPerson(value ?? null);
      if (value) told.current(value);
    }).catch(() => { if (current) setPerson(null); });
    return () => { current = false; };
  }, [epoch, id, version]);
  const { data: page, setData, loadMore, loadingMore } = usePage<ItemPage>(`/items?${new URLSearchParams({ sourceId: id, limit: '30', ...(tab === 'saved' ? { saved: 'true' } : {}) })}`);
  useEffect(() => {
    bind.current = updated => {
      setData(current => current && { ...current, items: tab === 'saved' && !updated.saved ? current.items.filter(item => item.id !== updated.id) : current.items.map(item => item.id === updated.id ? { ...item, ...updated } : item) });
      setVersion(value => value + 1);
    };
    return () => { bind.current = () => {}; };
  }, [bind, setData, tab]);

  const favorite = () => person && void act(async () => {
    const next = await api<Person>(`/people/${encodeURIComponent(id)}`, { method: 'PATCH', body: { favorite: !person.favorite } });
    setPerson(next);
    onMoved(next);
  });
  // A quiet is the source's own pause, so X's rule about what resuming can cost is the server's to keep.
  const quiet = () => person && void act(async () => {
    await api(`/sources/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled: !person.collecting } });
    const next = { ...person, collecting: !person.collecting };
    setPerson(next);
    onMoved(next);
    await Promise.all([loadStatus(), loadSources()]);
    announce(person.collecting ? `${person.name} quieted.` : `${person.name} is no longer quieted.`);
  });
  const name = person?.name ?? page?.items[0]?.sourceName ?? '';
  const network = person ? NETWORK_NAMES[person.network] : '';
  const note = !person ? null
    : person.lastError ? <p className="profile-note is-error" role="alert">{person.lastError}</p>
    : person.following === false ? <p className="profile-note">You no longer follow {person.name} on {network}. What was collected stays here, and nothing new arrives.</p>
    : !person.collecting ? <p className="profile-note">Quieted. Their posts are left out of People. You still follow them on {network}.</p>
    : null;

  return (
    <>
      <div className="detail-bar" data-tauri-drag-region>
        <span className="spacer" data-tauri-drag-region />
        {person?.profileUrl && <button type="button" className="btn btn-small" title={person.profileUrl} onClick={() => void native.openExternal(person.profileUrl!).catch(fail)}>Open on {network}<ArrowUpRight size={13} /></button>}
        {person && <button type="button" className="btn btn-small" title={`${person.name} settings`} onClick={() => openSourceSettings(id)}><SlidersHorizontal size={13} />Settings</button>}
      </div>
      <div className="detail-scroll">
        <div className="detail person-page">
          {person !== undefined && <div className="profile">
            <span className="profile-face"><Face src={person?.avatar ? sourceAvatar(id) : null} name={name || '?'} /></span>
            <div className="profile-text">
              <h2>{name || 'Someone no longer here'}</h2>
              {person && <p className="profile-handle"><NetworkGlyph network={person.network} size={12} />{person.handle ? `@${person.handle} · ` : ''}{network}</p>}
              {person === null && <p className="profile-handle">No longer in your library. What you saved from them is kept.</p>}
              {person && <div className="profile-actions">
                <button type="button" className={`btn btn-small${person.favorite ? ' is-on is-favorite' : ''}`} disabled={busy} aria-pressed={person.favorite} onClick={favorite}><Star size={13} fill={person.favorite ? 'currentColor' : 'none'} />{person.favorite ? 'Favorite' : 'Make favorite'}</button>
                <button type="button" className={`btn btn-small${person.collecting ? '' : ' is-on'}`} disabled={busy} aria-pressed={!person.collecting} title={person.collecting ? 'Leave their posts out of People. Nothing changes on the network.' : 'Show their posts again'} onClick={quiet}>{!person.collecting && <Check size={13} />}{person.collecting ? 'Quiet' : 'Quieted'}</button>
              </div>}
            </div>
          </div>}
          {note}
          <div className="profile-tabs">
            <Segmented<'posts' | 'saved'> label="Show" value={tab} options={[['posts', 'Posts'], ['saved', 'Saved']]} onChange={setTab} />
            <small>{page ? `${page.total.toLocaleString()} here` : ' '}{person && person.unread > 0 ? ` · ${person.unread.toLocaleString()} unread` : ''}</small>
          </div>
          <div className="profile-stream">
            {/* On their own page a face on every post says nothing. Only a post by someone else, which they reposted, shows one. */}
            {page?.items.map(item => (
              <button key={item.id} type="button" className={`row row-post${item.read ? ' is-read' : ''}`} onClick={() => onOpen(item)}>
                {!item.read && <span className="row-unread" aria-label="Unread" />}
                {item.post
                  ? <>{item.post.repostedBy && <Face src={postFace(item, item.post)} name={item.post.author?.name ?? item.sourceName} />}<PostInList item={item} post={item.post} /></>
                  : <><span className="row-text"><span className="row-meta"><PostNetwork connectorId={item.connectorId} /><time dateTime={item.publishedAt ?? item.fetchedAt}>{ago(item.publishedAt ?? item.fetchedAt)}</time></span><span className="row-body">{item.summary || item.title}</span></span></>}
              </button>
            ))}
            {page && !page.items.length && <Empty title={tab === 'saved' ? 'Nothing saved' : 'No posts yet'} detail={tab === 'saved' ? 'Posts of theirs you save show here.' : 'Their posts show here once they’re collected.'} />}
          </div>
          {page?.nextAfter && <p className="people-more"><button type="button" className="btn btn-small" disabled={loadingMore} onClick={() => void loadMore()}>{loadingMore ? 'Loading…' : 'Show more'}</button></p>}
          {person && !person.lastError && <p className="profile-foot">{!person.collecting ? 'Not collected while quieted.' : person.lastCollectedAt ? `${refreshedText(person.lastCollectedAt).replace(/^Refreshed/, 'Collected')}.` : 'Not collected yet.'}</p>}
          {person && agent.readable.includes(person.network) && <>
            <ChatSoFar threadKey={`section:source:${id}`} onOpen={onOpen} onChanged={updated => { if (updated) bind.current(updated); void loadStatus().catch(() => {}); void loadSources().catch(() => {}); }} />
            <Answers threadKey={`section:source:${id}`} onOpen={onOpen} onChanged={updated => { if (updated) bind.current(updated); void loadStatus().catch(() => {}); void loadSources().catch(() => {}); }} />
          </>}
        </div>
      </div>
      {person && runtime && agent.readable.includes(person.network) && (
        <AskField key={id} runtime={runtime} choices={runtimes} threadKey={`section:source:${id}`} scope={{ kind: 'section', section: `source:${id}` }} placeholder={`Ask about ${name || 'this person'}…`} className="ask-bar" showNotice />
      )}
    </>
  );
}
