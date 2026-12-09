import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AudioLines, Check, ChevronDown, ChevronRight, Globe, MonitorPlay, Plus, RefreshCw, Settings, X as Close } from 'lucide-react';
import { api, apiBase } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { plainNote } from '../lib/keys.ts';
import { DIRECTORY_SEARCH_EVENT, takeDirectorySearch, windowCountry } from '../lib/directory-search.ts';
import { couldBeAddress } from '../lib/links.ts';
import { monogram, plural, refreshedText, tone } from '../lib/format.ts';
import type { Catalog, CatalogEntry, ConnectionPlan, ConnectorInfo, DirectoryAddResult, DirectorySearchChange, DirectorySearchResult, DirectoryTopResult, FeedSearchResult, OnlineDirectory, PublicSource, SyncResult } from '../lib/types.ts';
import { FeedSubscriptions } from '../components/FeedSubscriptions.tsx';
import { ActionRow, DisclosureRow, LinkRow } from '../components/form.tsx';
import { ExternalLink, Field, SearchBox } from '../components/ui.tsx';

const NAMES: Record<string, string> = { rss: 'Website', youtube: 'YouTube', podcast: 'Podcast', x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon' };

const ADD_KINDS = [
  ['rss', 'Website', 'Website or feed address', 'https://example.com'],
  ['podcast', 'Podcast', 'Podcast feed address', 'https://example.com/podcast.xml'],
  ['youtube', 'YouTube channel', 'Channel address or @handle', 'https://www.youtube.com/@channel'],
  ['x', 'Person on X', 'X profile or @handle', '@handle'],
  ['bluesky', 'Person on Bluesky', 'Bluesky handle', 'name.bsky.social'],
] as const;

function AddSource({ connectors, onConnected, kind, initialInput, onDone }: { connectors: ConnectorInfo[]; onConnected(): Promise<void>; kind: string; initialInput: string; onDone(): void }) {
  const { announce, fail, loadStatus, loadSources } = useApp();
  const [input, setInput] = useState(initialInput);
  const [chosenKind, setChosenKind] = useState(kind);
  const [plan, setPlan] = useState<ConnectionPlan | null>(null);
  const [planning, runPlan] = useTask();
  const [connecting, runConnect] = useTask();
  const details = ADD_KINDS.find(([id]) => id === chosenKind);
  const prepare = (value: string, nextKind: string) => runPlan(async () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setInput(trimmed);
    setChosenKind(nextKind);
    setPlan(await api<ConnectionPlan>('/connections/plan', { method: 'POST', body: { input: trimmed, ...(nextKind ? { kind: nextKind } : {}) } }));
  });
  const first = useRef(true);
  useEffect(() => {
    if (first.current && initialInput) void prepare(initialInput, kind);
    first.current = false;
    // Only a search that opened this sheet looks up on arrival.
  }, []);
  const known = (id: string, configured: boolean) => connectors.flatMap(connector => connector.credentials).find(entry => entry.id === id)?.configured ?? configured;
  const missing = plan?.requirements.filter(requirement => requirement.required && !known(requirement.id, requirement.configured)) ?? [];
  const connect = () => runConnect(async () => {
    if (!plan?.source) return;
    const source = await api<PublicSource>('/sources', { method: 'POST', body: plan.source });
    let inserted: number | null = null;
    try {
      const result = await api<{ items: SyncResult[] }>('/sync', { method: 'POST', body: { sourceId: source.id } });
      inserted = result.items.reduce((count, item) => count + item.inserted, 0);
      const failed = result.items.find(item => item.status === 'error');
      if (failed) fail(new Error(`${source.name} was added, but its first refresh failed. ${failed.error ?? ''}`));
    } catch (error) { fail(new Error(`${source.name} was added, but its first refresh failed. ${(error as Error).message}`)); }
    await Promise.all([onConnected(), loadStatus(), loadSources()]);
    announce(inserted === null ? `${source.name} added.` : `${source.name} added · ${plural(inserted, 'new item')}.`);
    onDone();
  });
  return (
    <div className="stack">
      <form className="stack" onSubmit={event => { event.preventDefault(); void prepare(input, chosenKind); }}>
        <Field id="add-address" label={details?.[2] ?? 'Website, feed, @handle, or channel'}>
          <input id="add-address" autoFocus value={input} required maxLength={2048} autoComplete="off" placeholder={details?.[3] ?? 'https://example.com or @handle'} onChange={event => setInput(event.currentTarget.value)} />
        </Field>
        <div className="actions"><button type="submit" className="btn btn-primary" disabled={planning}>{planning ? 'Looking…' : 'Find'}</button></div>
      </form>
      {plan && (
        <div className="plan">
          <p>{plan.message}</p>
          {plan.choices && plan.choices.length > 0 && <div className="actions">{plan.choices.map(choice => <button key={choice.input} type="button" className="btn" disabled={planning} onClick={() => void prepare(choice.input, choice.kind)}>{choice.label}</button>)}</div>}
          {plan.source && <>
            <div className="plan-source"><span className={`avatar tone-${tone(plan.source.name)}`} aria-hidden="true">{monogram(plan.source.name)}</span><div><strong>{plan.source.name}</strong><span className="hint">{NAMES[plan.source.connectorId] ?? plan.source.connectorId}</span></div></div>
            {missing.map(requirement => <p key={requirement.id} className="hint">Needs {requirement.label}. <ExternalLink url={requirement.setupUrl}>Get a key</ExternalLink> Then add it on its page in Connections.</p>)}
            <div className="actions"><button type="button" className="btn btn-primary" disabled={missing.length > 0 || connecting} onClick={() => void connect()}>{connecting ? 'Adding…' : 'Add'}</button></div>
          </>}
        </div>
      )}
    </div>
  );
}

export function ApiKey({ requirement, onSaved }: { requirement: ConnectorInfo['credentials'][number]; onSaved(): Promise<void> }) {
  const { announce, keys } = useApp();
  const [secret, setSecret] = useState('');
  const [busy, run] = useTask();
  const id = `credential-${requirement.id}`;
  return (
    <DisclosureRow summary={<>{requirement.label}{requirement.configured && <span className="tag tag-on"><Check size={11} />Saved</span>}</>}>
      {requirement.description && <p className="hint">{requirement.description}</p>}
      <form className="form-sub" onSubmit={event => {
        event.preventDefault();
        const value = secret.trim();
        if (!value) return;
        void run(async () => {
          await api(`/credentials/${encodeURIComponent(requirement.id)}`, { method: 'PUT', body: { secret: value } });
          setSecret('');
          await onSaved();
          announce(`${requirement.label} saved.`);
        });
      }}>
        <Field id={id} label={requirement.configured ? 'Replacement key' : 'Key'} hint={`Saved on this computer. Never displayed again.${plainNote(keys)}`}><input id={id} type="password" value={secret} required minLength={8} maxLength={8192} autoComplete="new-password" onChange={event => setSecret(event.currentTarget.value)} /></Field>
        <ActionRow submit disabled={busy}>Save key</ActionRow>
        <LinkRow url={requirement.setupUrl}>Get a key</LinkRow>
      </form>
    </DisclosureRow>
  );
}

function AddManually({ onAdded }: { onAdded(): Promise<void> }) {
  const { announce, fail, loadSources, loadStatus } = useApp();
  const [type, setType] = useState('rss');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [channel, setChannel] = useState('');
  const [weight, setWeight] = useState(1);
  const [busy, run] = useTask();
  const usesUrl = type !== 'youtube';
  return (
    <section className="group">
      <details className="disclosure">
        <summary>Add by exact feed or channel ID</summary>
        <form className="manual-form" onSubmit={event => {
          event.preventDefault();
          let config: Record<string, string>;
          if (usesUrl) {
            let parsed: URL;
            try { parsed = new URL(url.trim()); } catch { fail(new Error('Enter a complete HTTPS feed URL.')); return; }
            if (parsed.protocol !== 'https:' || parsed.username || parsed.password) { fail(new Error('Use an HTTPS feed URL without a username or password.')); return; }
            config = { url: parsed.href };
          } else {
            if (!/^UC[A-Za-z0-9_-]{22}$/.test(channel.trim())) { fail(new Error('Enter a 24-character YouTube channel ID starting with UC.')); return; }
            config = { channelId: channel.trim() };
          }
          const label = name.trim();
          if (!label) return;
          void run(async () => {
            const source = await api<PublicSource>('/sources', { method: 'POST', body: { name: label, connectorId: type, config, weight } });
            setName(''); setUrl(''); setChannel('');
            try { await api('/sync', { method: 'POST', body: { sourceId: source.id } }); }
            catch (error) { fail(new Error(`Source added, but its first refresh failed: ${(error as Error).message}`)); }
            await Promise.all([onAdded(), loadStatus(), loadSources()]);
            announce(`${label} added.`);
          });
        }}>
          <Field id="source-type" label="Type"><select id="source-type" value={type} onChange={event => setType(event.currentTarget.value)}><option value="rss">Website feed</option><option value="youtube">YouTube channel</option><option value="podcast">Podcast feed</option></select></Field>
          <Field id="source-name" label="Name"><input id="source-name" value={name} required maxLength={200} autoComplete="off" onChange={event => setName(event.currentTarget.value)} /></Field>
          {usesUrl
            ? <Field id="source-url" label="Feed URL"><input id="source-url" type="url" value={url} required maxLength={8192} placeholder="https://example.com/feed" onChange={event => setUrl(event.currentTarget.value)} /></Field>
            : <Field id="source-channel" label="Channel ID" hint="24 characters starting with UC, not an @handle."><input id="source-channel" value={channel} required minLength={24} maxLength={24} autoComplete="off" onChange={event => setChannel(event.currentTarget.value)} /></Field>}
          <Field id="source-weight" label="Priority (0–10)"><input id="source-weight" type="number" min={0} max={10} step={0.5} value={weight} required onChange={event => setWeight(Number(event.currentTarget.value))} /></Field>
          <div className="actions"><button type="submit" className="btn" disabled={busy}>{busy ? 'Adding…' : 'Add source'}</button></div>
        </form>
      </details>
    </section>
  );
}

/** A connection in the list. Clicking anywhere on it opens its settings sheet. */
function ConnectionRow({ href, onOpen, tile, name, description, problem, paused }: { href: string; onOpen?(): void; tile: ReactNode; name: string; description: string; problem?: boolean; paused?: boolean }) {
  return (
    <li>
      <a className="dir-row dir-link" href={href} onClick={onOpen ? event => { event.preventDefault(); onOpen(); } : undefined}>
        {tile}
        <div className="dir-copy"><strong>{name}</strong><span className={problem ? 'error-text' : undefined}>{description}</span></div>
        <div className="dir-trailing">{paused && <span className="tag">Paused</span>}<ChevronRight size={15} aria-hidden="true" /></div>
      </a>
    </li>
  );
}

function SourceRows({ title, connectorId, section, matches }: { title: string; connectorId: string; section: string; matches(text: string): boolean }) {
  const { sources, openSourceSettings, openSettings } = useApp();
  const rows = sources.filter(source => source.connectorId === connectorId && matches(source.name));
  if (!rows.length) return null;
  return (
    <section className="dir-section">
      <h2>
        {section === 'podcasts' ? (
          <button type="button" className="dir-more" onClick={() => openSettings('podcasts')}>{title}<ChevronRight size={16} /></button>
        ) : (
          <a className="dir-more" href={`#connection/${section}`}>{title}<ChevronRight size={16} /></a>
        )}
      </h2>
      <ul className="dir-grid">
        {rows.map(source => (
          <ConnectionRow
            key={source.id}
            href={`#connection/source/${encodeURIComponent(source.id)}?from=${section}`}
            onOpen={() => openSourceSettings(source.id)}
            tile={<span className={`tile tile-letters tone-${tone(source.name)}`} aria-hidden="true">{monogram(source.name)}</span>}
            name={source.name}
            description={source.lastError ? 'Last refresh failed' : refreshedText(source.lastSyncedAt)}
            problem={Boolean(source.lastError)}
            paused={!source.enabled}
          />
        ))}
      </ul>
    </section>
  );
}

/** `form` is for a sheet that holds settings, drawn as a grouped form. */
function Sheet({ title, icon, form, onClose, children }: { title: string; icon?: ReactNode; form?: boolean; onClose(): void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={`sheet${form ? ' is-form' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <header className="sheet-head">
          {icon}
          <h2>{title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Close size={16} /></button>
        </header>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

function Tile({ entry }: { entry: CatalogEntry }) {
  const [broken, setBroken] = useState(false);
  if (!entry.hasIcon || broken) return <span className={`tile tile-letters tone-${tone(entry.name)}`} aria-hidden="true">{monogram(entry.name)}</span>;
  return <span className="tile" aria-hidden="true"><img src={`${apiBase()}/api/v1/catalog/${encodeURIComponent(entry.id)}/icon`} alt="" loading="lazy" crossOrigin="anonymous" referrerPolicy="no-referrer" onError={() => setBroken(true)} /></span>;
}

function DirectoryRow({ tile, name, description, trailing, wrap = false, onOpen }: { tile: ReactNode; name: string; description: string; trailing: ReactNode; wrap?: boolean; onOpen?: (() => void) | undefined }) {
  const copy = <span className="dir-copy"><strong>{name}</strong><span className={wrap ? 'dir-wrap' : undefined}>{description}</span></span>;
  return (
    <li className="dir-row">
      {onOpen ? <button type="button" className="dir-open" onClick={onOpen}>{tile}{copy}</button> : <>{tile}{copy}</>}
      <div className="dir-trailing">{trailing}</div>
    </li>
  );
}

function CatalogRow({ entry, onAdded }: { entry: CatalogEntry; onAdded(): Promise<void> }) {
  const { announce, loadStatus, loadSources, openSourceSettings, sources } = useApp();
  const [busy, run] = useTask();
  const existing = entry.added ? sources.find(source => source.connectorId === entry.connectorId && source.name === entry.name) : undefined;
  return (
    <DirectoryRow tile={<Tile entry={entry} />} name={entry.name} description={entry.description} onOpen={existing ? () => openSourceSettings(existing.id) : undefined} trailing={entry.added
      ? <span className="dir-added"><Check size={14} />Added</span>
      : <button type="button" className="icon-btn icon-btn-large" disabled={busy} aria-label={`Add ${entry.name}`} title={`Add ${entry.name}`} onClick={() => void run(async () => {
          const source = await api<PublicSource>('/sources', { method: 'POST', body: { connectorId: entry.connectorId, name: entry.name, config: entry.config } });
          let inserted: number | null = null;
          // A refresh already in progress is fine: the next one collects this source.
          try { inserted = (await api<{ items: SyncResult[] }>('/sync', { method: 'POST', body: { sourceId: source.id } })).items.reduce((count, item) => count + item.inserted, 0); } catch { /* Reported on the source. */ }
          await Promise.all([onAdded(), loadStatus(), loadSources()]);
          announce(inserted === null ? `${entry.name} added.` : `${entry.name} added · ${plural(inserted, 'new item')}.`);
        })}>{busy ? <RefreshCw size={16} className="spinning" /> : <Plus size={18} />}</button>} />
  );
}

/** What to try when a search finds nothing, for each kind. */
const NOTHING_FOUND: Record<OnlineDirectory['kind'], string> = {
  podcast: 'Nothing found. Try the show\'s name, or paste its feed address.',
  youtube: 'Nothing found. Try the channel\'s name, or paste its address.',
};

/** A show or channel from an online directory. The core reads it before adding it, and a refusal adds nothing. */
function FoundRow({ feed, kind, sourceId, onAdded }: { feed: FeedSearchResult; kind: DirectorySearchChange['kind']; sourceId: string | undefined; onAdded(feedId: string, sourceId: string): Promise<void> }) {
  const { announce, openSourceSettings, sources } = useApp();
  const [busy, run] = useTask();
  const [problem, setProblem] = useState<string | null>(null);
  // From the live list, so a row stays right after leaving this page, or after the source is removed.
  const added = sourceId !== undefined && sources.some(source => source.id === sourceId);
  const details = [feed.author, feed.genre, feed.episodes === undefined ? null : plural(feed.episodes, 'episode'), feed.description].filter(Boolean).join(' · ');
  const tile = <span className={`tile tile-letters tone-${tone(feed.name)}`} aria-hidden="true">{monogram(feed.name)}</span>;
  const add = () => void run(async () => {
    setProblem(null);
    const outcome = await api<DirectoryAddResult>('/directory/add', { method: 'POST', body: { kind, feedUrl: feed.feedUrl } });
    if (outcome.status === 'refused') { setProblem(outcome.message); return; }
    const { source, existing } = outcome;
    let refreshed: { items: SyncResult[] } | null = null;
    // A refresh already in progress is fine: the next one collects this source.
    if (!existing) try { refreshed = await api<{ items: SyncResult[] }>('/sync', { method: 'POST', body: { sourceId: source.id } }); } catch { /* Reported on the source. */ }
    await onAdded(feed.id, source.id);
    const failed = refreshed?.items.find(item => item.status === 'error');
    if (failed) setProblem(`Added, but its first refresh failed. ${failed.error ?? ''}`.trim());
    announce(existing ? `${source.name} is already in your library.` : refreshed ? `${source.name} added · ${plural(refreshed.items.reduce((count, item) => count + item.inserted, 0), 'new item')}.` : `${source.name} added.`);
  });
  return (
    <DirectoryRow tile={tile} name={feed.name} description={problem ?? details} wrap={problem !== null} onOpen={added && sourceId ? () => openSourceSettings(sourceId) : undefined} trailing={added
      ? <span className="dir-added"><Check size={14} />Added</span>
      : !feed.feedUrl
        ? <span className="dir-unavailable">No public feed</span>
        : <button type="button" className="icon-btn icon-btn-large" disabled={busy} aria-label={`Add ${feed.name}`} title={`Add ${feed.name}`} onClick={add}>{busy ? <RefreshCw size={16} className="spinning" /> : <Plus size={18} />}</button>} />
  );
}

interface ChartState { genre: string | null; result: DirectoryTopResult | null; error: string | null; loading: boolean }

/** A chart and its categories. Showing them asks no one, and each choice is a click that does. Chips stay live, so a choice shows at once and focus stays put. */
function TopShows({ directory, chart, onChoose, sourceFor, onAdded }: { directory: OnlineDirectory; chart: ChartState | null; onChoose(genre: string | null): void; sourceFor(feed: FeedSearchResult): string | undefined; onAdded(feedId: string, sourceId: string): Promise<void> }) {
  return (
    <section className="dir-section">
      <h2>Top {directory.noun} from {directory.provider}</h2>
      <p className="hint dir-top-note">Choosing one asks {directory.provider}, which sees your IP address and country.</p>
      <div className="chips dir-top-chips" role="group" aria-label={`Top ${directory.noun} by category`}>
        {[null, ...directory.categories].map(genre => <button key={genre ?? 'all'} type="button" aria-pressed={chart !== null && chart.genre === genre} onClick={() => onChoose(genre)}>{genre ?? 'All'}</button>)}
      </div>
      {chart?.loading && <p className="hint dir-none" role="status">Asking {directory.provider}…</p>}
      {chart?.error && <p className="hint dir-none">{chart.error}</p>}
      {chart?.result?.fallbackCountry && <p className="hint dir-top-note">{directory.provider} has no catalog for your country, so these are from the {chart.result.fallbackCountry} one.</p>}
      {chart?.result && <ul className="dir-grid">{chart.result.items.map(feed => <FoundRow key={feed.id} feed={feed} kind={chart.result!.kind} sourceId={sourceFor(feed)} onAdded={onAdded} />)}</ul>}
    </section>
  );
}

const PREVIEW_ROWS = 6;
type Modal = { type: 'feeds' } | { type: 'add'; kind: string; input: string };

export function Connections() {
  const { epoch, fail, sources, loadStatus, loadSources, openSettings } = useApp();
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  // Someone with connections mostly comes here to look after them.
  const [tab, setTab] = useState<'discover' | 'connected'>(() => sources.length ? 'connected' : 'discover');
  const [chip, setChip] = useState('all');
  const [query, setQuery] = useState('');
  const [modal, setModal] = useState<Modal | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [found, setFound] = useState<{ query: string; kind: OnlineDirectory['kind']; result: DirectorySearchResult | null; error: string | null } | null>(null);
  const [searching, setSearching] = useState<OnlineDirectory['kind'] | null>(null);
  const [addedFeeds, setAddedFeeds] = useState<Record<string, string>>({});
  // Here, so that typing in the search box or changing chips doesn't lose an open chart.
  const [chart, setChart] = useState<ChartState | null>(null);
  const chartRequest = useRef(0);
  const chooseChart = useCallback(async (kind: OnlineDirectory['kind'], genre: string | null) => {
    const request = ++chartRequest.current;
    setChart({ genre, result: null, error: null, loading: true });
    const suggestedCountry = windowCountry();
    let settled: Pick<ChartState, 'result' | 'error'>;
    try { settled = { result: await api<DirectoryTopResult>('/directory/top', { method: 'POST', body: { kind, ...(genre === null ? {} : { genre }), ...(suggestedCountry ? { suggestedCountry } : {}) } }), error: null }; }
    catch (error) { settled = { result: null, error: (error as Error).message }; }
    // A later choice wins.
    if (request === chartRequest.current) setChart({ genre, ...settled, loading: false });
  }, []);
  const searchOnline = useCallback(async (kind: DirectorySearchChange['kind'], words: string) => {
    setSearching(kind);
    const suggestedCountry = windowCountry();
    try { setFound({ query: words, kind, result: await api<DirectorySearchResult>('/directory/search', { method: 'POST', body: { query: words, kind, ...(suggestedCountry ? { suggestedCountry } : {}) } }), error: null }); }
    catch (error) { setFound({ query: words, kind, result: null, error: (error as Error).message }); }
    finally { setSearching(null); }
  }, []);
  const load = useCallback(async () => {
    const directory = api<Catalog>('/catalog').then(setCatalog).catch(fail);
    const known = api<{ items: ConnectorInfo[] }>('/connectors').then(res => setConnectors(res.items)).catch(fail);
    await Promise.all([directory, known]);
  }, [fail]);
  useEffect(() => {
    void load();
    const onFocus = () => { void load(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load, epoch]);

  const feedAdded = useCallback(async (feedId: string, sourceId: string) => {
    setAddedFeeds(current => ({ ...current, [feedId]: sourceId }));
    await Promise.all([load(), loadStatus(), loadSources()]);
  }, [load, loadStatus, loadSources]);

  // A person clicked a card asking for this search, and this page may only just have opened.
  useEffect(() => {
    const take = () => {
      const asked = takeDirectorySearch();
      if (!asked) return;
      setTab('discover'); setChip('all'); setQuery(asked.query);
      void searchOnline(asked.kind, asked.query);
    };
    take();
    window.addEventListener(DIRECTORY_SEARCH_EVENT, take);
    return () => window.removeEventListener(DIRECTORY_SEARCH_EVENT, take);
  }, [searchOnline]);

  const needle = query.trim().toLowerCase();
  // Every word, in any order, so "accidental podcast" finds "Accidental Tech Podcast".
  const needleWords = needle.split(/\s+/).filter(Boolean);
  const matches = (text: string) => { const lower = text.toLowerCase(); return needleWords.every(word => lower.includes(word)); };
  const sections = useMemo(() => (catalog?.sections ?? []).map(section => ({ ...section, items: section.items.filter(item => matches(`${item.name} ${item.description}`)) })).filter(section => section.items.length), [catalog, needle]);
  const chips = [['all', 'All'], ...(catalog?.sections ?? []).map(section => [section.id, section.title])] as [string, string][];
  const shownSections = chip === 'all' ? sections : sections.filter(section => section.id === chip);
  const connectedCount = sources.filter(source => source.connectorId === 'podcast' || source.connectorId === 'rss').length;
  const startAdd = (kind: string, input = '') => { setMenuOpen(false); setModal({ type: 'add', kind, input }); };
  const words = query.trim();
  // Typing never sends anything. The core decides what can be sent, and says why when it can't.
  const onlineSearches = words ? (catalog?.online ?? []).filter(search => chip === 'all' || chip === search.section) : [];
  const topShows = needle ? undefined : catalog?.online.find(search => chip === search.section && search.charts);
  // Not tied to the rows above, because a card a person clicked can run a search if the directory failed to load.
  const shownFound = found?.query === words && (chip === 'all' || catalog?.online.find(search => search.kind === found.kind)?.section === chip) ? found : null;
  const sourceFor = (feed: FeedSearchResult) => addedFeeds[feed.id] ?? feed.sourceId;

  return (
    <div className="single">
      <div className="directory-head" data-tauri-drag-region>
        <div className="directory-title">
          <h1>Connections</h1>
          <p>Add websites, podcasts, channels, and feeds. Manage accounts and AI providers in Settings.</p>
        </div>
        <div className="directory-tools">
          <SearchBox value={query} onChange={setQuery} onSubmit={() => { if (query.trim() && !sections.length) startAdd('', query.trim()); }} placeholder="Search or paste an address" />
          <button type="button" className="btn" onClick={() => openSettings('account-x')}><Settings size={14} />Accounts &amp; Providers</button>
          <button type="button" className="btn" onClick={() => { setMenuOpen(false); setModal({ type: 'feeds' }); }}>Import / Export OPML</button>
          <div className="menu-anchor">
            <button type="button" className="btn btn-primary" aria-expanded={menuOpen} aria-haspopup="menu" onClick={() => setMenuOpen(value => !value)}>Add<ChevronDown size={14} /></button>
            {menuOpen && (
              <div className="menu" role="menu">
                {ADD_KINDS.map(([id, label]) => <button key={id} type="button" role="menuitem" onClick={() => startAdd(id)}>{label}</button>)}
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="single-scroll" onClick={() => setMenuOpen(false)}>
        <div className="directory">
          <div className="tabs" role="group" aria-label="Connections view">
            <button type="button" aria-pressed={tab === 'discover'} onClick={() => setTab('discover')}>Discover</button>
            <button type="button" aria-pressed={tab === 'connected'} onClick={() => setTab('connected')}>Connected{connectedCount > 0 && <span>{connectedCount}</span>}</button>
          </div>

          {tab === 'discover' && <>
            <div className="chips" role="group" aria-label="Category">
              {chips.map(([id, label]) => <button key={id} type="button" aria-pressed={chip === id} onClick={() => setChip(id)}>{label}</button>)}
            </div>
            {needle && couldBeAddress(words) && (
              <button type="button" className="lookup" onClick={() => startAdd('', query.trim())}>
                <span className="tile tile-glyph"><Globe size={18} /></span>
                <span className="dir-copy"><strong>Look up “{query.trim()}”</strong><span>Find a website, feed, channel, or person by address or handle</span></span>
                <ChevronRight size={16} />
              </button>
            )}
            {onlineSearches.filter(search => searching === search.kind || shownFound?.kind !== search.kind).map(search => (
              <button key={search.kind} type="button" className="lookup" aria-busy={searching === search.kind} onClick={() => { if (!searching) void searchOnline(search.kind, words); }}>
                <span className="tile tile-glyph">{search.kind === 'youtube' ? <MonitorPlay size={18} /> : <AudioLines size={18} />}</span>
                <span className="dir-copy"><strong>Search {search.noun} for “{words}”</strong><span>Sends these words to {search.provider}</span></span>
                {searching === search.kind ? <RefreshCw size={16} className="spinning" /> : <ChevronRight size={16} />}
              </button>
            ))}
            {shownFound && (
              <section className="dir-section">
                {shownFound.result && <h2><span className="dir-heading">{shownFound.result.noun}</span> from {shownFound.result.provider}</h2>}
                {shownFound.result?.fallbackCountry && <p className="hint dir-top-note">{shownFound.result.provider} has no catalog for your country, so these are from the {shownFound.result.fallbackCountry} one.</p>}
                {shownFound.error && <p className="hint dir-none">{shownFound.error}</p>}
                {shownFound.result && !shownFound.result.items.length && <p className="hint dir-none">{NOTHING_FOUND[shownFound.kind]}</p>}
                {shownFound.result && shownFound.result.items.length > 0 && <ul className="dir-grid">{shownFound.result.items.map(feed => <FoundRow key={feed.id} feed={feed} kind={shownFound.result!.kind} sourceId={sourceFor(feed)} onAdded={feedAdded} />)}</ul>}
              </section>
            )}
            {topShows && <TopShows directory={topShows} chart={chart} onChoose={genre => void chooseChart(topShows.kind, genre)} sourceFor={sourceFor} onAdded={feedAdded} />}
            {shownSections.map(section => (
              <section key={section.id} className="dir-section">
                {chip === 'all' && section.items.length > PREVIEW_ROWS && !needle
                  ? <h2><button type="button" className="dir-more" onClick={() => setChip(section.id)}>{section.title}<ChevronRight size={16} /></button></h2>
                  : <h2>{section.title}</h2>}
                <ul className="dir-grid">
                  {(chip === 'all' && !needle ? section.items.slice(0, PREVIEW_ROWS) : section.items).map(entry => <CatalogRow key={entry.id} entry={entry} onAdded={load} />)}
                </ul>
              </section>
            ))}
            {needle && !shownFound && !shownSections.length && <p className="hint dir-none">{couldBeAddress(words) ? 'Nothing in the directory matches. Look it up above to add it by address.' : onlineSearches.length ? 'Nothing in the directory matches. Search online above, or paste its address.' : 'Nothing in the directory matches. Paste its address to add it.'}</p>}
          </>}

          {tab === 'connected' && <div className="connected">
            {!connectedCount && <p className="hint">No websites or podcasts added yet. Find something to add in Discover, or connect social accounts in Settings.</p>}
            <SourceRows title="Podcasts" connectorId="podcast" section="podcasts" matches={matches} />
            <SourceRows title="Websites" connectorId="rss" section="websites" matches={matches} />
            <AddManually onAdded={load} />
          </div>}
        </div>
      </div>

      {modal?.type === 'feeds' && <Sheet title="Feed subscriptions" onClose={() => setModal(null)}>
        <FeedSubscriptions onChanged={async () => { await Promise.all([loadStatus(), loadSources(), load()]); }} />
      </Sheet>}
      {modal?.type === 'add' && <Sheet title={`Add ${ADD_KINDS.find(([id]) => id === modal.kind)?.[1].toLowerCase() ?? 'by address'}`} icon={modal.kind === 'podcast' ? <AudioLines size={16} /> : <Plus size={16} />} onClose={() => setModal(null)}>
        <AddSource connectors={connectors} onConnected={load} kind={modal.kind} initialInput={modal.input} onDone={() => setModal(null)} />
      </Sheet>}
    </div>
  );
}
