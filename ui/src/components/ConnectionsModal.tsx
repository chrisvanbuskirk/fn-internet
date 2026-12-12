import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle, ArrowLeftRight, Atom, AudioLines, BookOpen, Briefcase, Check, ChevronRight, Compass, Cpu,
  Globe, Link2, MonitorPlay, Newspaper, Plus, RefreshCw, Search, Settings, X as Close,
} from 'lucide-react';
import { api, apiBase } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import type { ConnectionsSection } from '../lib/connections-nav.ts';
import { DIRECTORY_SEARCH_EVENT, takeDirectorySearch, windowCountry } from '../lib/directory-search.ts';
import { monogram, plural, refreshedText, tone } from '../lib/format.ts';
import { couldBeAddress } from '../lib/links.ts';
import type { SettingsSection } from '../lib/settings-nav.ts';
import type {
  Catalog, CatalogEntry, ConnectionPlan, ConnectorInfo, DirectoryAddResult, DirectorySearchChange,
  DirectorySearchResult, DirectoryTopResult, FeedSearchResult, OnlineDirectory, PublicSource, SyncResult,
} from '../lib/types.ts';
import { FeedSubscriptions } from './FeedSubscriptions.tsx';
import { DisclosureRow, Section } from './form.tsx';
import { ExternalLink, Field } from './ui.tsx';

const NAMES: Record<string, string> = { rss: 'Website', youtube: 'YouTube', podcast: 'Podcast', x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon' };

const ADD_KINDS = [
  ['', 'Any', 'Website, feed, @handle, or channel', 'https://example.com or @handle'],
  ['rss', 'Website', 'Website or feed address', 'https://example.com'],
  ['podcast', 'Podcast', 'Podcast feed address', 'https://example.com/podcast.xml'],
  ['youtube', 'YouTube channel', 'Channel address or @handle', 'https://www.youtube.com/@channel'],
  ['x', 'Person on X', 'X profile or @handle', '@handle'],
  ['bluesky', 'Person on Bluesky', 'Bluesky handle', 'name.bsky.social'],
] as const;

const PREVIEW_ROWS = 6;

const NOTHING_FOUND: Record<OnlineDirectory['kind'], string> = {
  podcast: 'Nothing found. Try the show\'s name, or paste its feed address.',
  youtube: 'Nothing found. Try the channel\'s name, or paste its address.',
};

function categoryIcon(id: string): ReactNode {
  switch (id) {
    case 'news': return <Newspaper size={15} />;
    case 'technology': return <Cpu size={15} />;
    case 'science': return <Atom size={15} />;
    case 'business': return <Briefcase size={15} />;
    case 'culture': return <BookOpen size={15} />;
    case 'podcasts': return <AudioLines size={15} />;
    case 'youtube': return <MonitorPlay size={15} />;
    default: return <Globe size={15} />;
  }
}

function AddSourcePane({
  connectors,
  initialKind,
  initialInput,
  lookupNonce,
  onConnected,
  onOpenSettings,
}: {
  connectors: ConnectorInfo[];
  initialKind: string;
  initialInput: string;
  lookupNonce: number;
  onConnected(): Promise<void>;
  onOpenSettings(section: SettingsSection): void;
}) {
  const { announce, fail, loadStatus, loadSources } = useApp();
  const [input, setInput] = useState(initialInput);
  const [chosenKind, setChosenKind] = useState(initialKind);
  const [plan, setPlan] = useState<ConnectionPlan | null>(null);
  const [planning, runPlan] = useTask();
  const [connecting, runConnect] = useTask();
  const inputRef = useRef<HTMLInputElement>(null);

  const details = ADD_KINDS.find(([id]) => id === chosenKind) ?? ADD_KINDS[0];

  const prepare = useCallback((value: string, nextKind: string) => runPlan(async () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setInput(trimmed);
    setChosenKind(nextKind);
    setPlan(await api<ConnectionPlan>('/connections/plan', { method: 'POST', body: { input: trimmed, ...(nextKind ? { kind: nextKind } : {}) } }));
  }), [runPlan]);

  useEffect(() => {
    if (lookupNonce > 0 && initialInput.trim()) {
      setInput(initialInput);
      setChosenKind(initialKind);
      void prepare(initialInput, initialKind);
    }
  }, [initialInput, initialKind, lookupNonce, prepare]);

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
    setInput('');
    setPlan(null);
    inputRef.current?.focus();
  });

  return (
    <div className="settings-pane-column">
      <Section title="Look up a website, feed, channel, or handle">
        <div className="form-sub connections-add-form">
          <div className="chips" role="group" aria-label="Source type">
            {ADD_KINDS.map(([id, label]) => (
              <button key={id || 'any'} type="button" aria-pressed={chosenKind === id} onClick={() => setChosenKind(id)}>{label}</button>
            ))}
          </div>
          <form className="stack" onSubmit={event => { event.preventDefault(); void prepare(input, chosenKind); }}>
            <Field id="add-address" label={details[2]}>
              <input
                ref={inputRef}
                id="add-address"
                value={input}
                required
                maxLength={2048}
                autoComplete="off"
                placeholder={details[3]}
                onChange={event => setInput(event.currentTarget.value)}
              />
            </Field>
            <div className="actions">
              <button type="submit" className="btn btn-primary" disabled={planning}>{planning ? 'Looking…' : 'Find'}</button>
            </div>
          </form>
          {plan && (
            <div className="plan">
              <p>{plan.message}</p>
              {plan.choices && plan.choices.length > 0 && (
                <div className="actions">
                  {plan.choices.map(choice => (
                    <button key={choice.input} type="button" className="btn" disabled={planning} onClick={() => void prepare(choice.input, choice.kind)}>{choice.label}</button>
                  ))}
                </div>
              )}
              {plan.source && (
                <>
                  <div className="plan-source">
                    <span className={`avatar tone-${tone(plan.source.name)}`} aria-hidden="true">{monogram(plan.source.name)}</span>
                    <div><strong>{plan.source.name}</strong><span className="hint">{NAMES[plan.source.connectorId] ?? plan.source.connectorId}</span></div>
                  </div>
                  {missing.map(requirement => (
                    <p key={requirement.id} className="hint">
                      Needs {requirement.label}. <ExternalLink url={requirement.setupUrl}>Get a key</ExternalLink>{' '}
                      <button type="button" className="text-btn" onClick={() => onOpenSettings(plan.source?.connectorId === 'youtube' ? 'account-youtube' : plan.source?.connectorId === 'x' ? 'account-x' : 'providers')}>Open Settings</button>
                    </p>
                  ))}
                  <div className="actions">
                    <button type="button" className="btn btn-primary" disabled={missing.length > 0 || connecting} onClick={() => void connect()}>{connecting ? 'Adding…' : 'Add'}</button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </Section>

      <AddManuallySection onAdded={onConnected} />
    </div>
  );
}

function AddManuallySection({ onAdded }: { onAdded(): Promise<void> }) {
  const { announce, fail, loadSources, loadStatus } = useApp();
  const [type, setType] = useState('rss');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [channel, setChannel] = useState('');
  const [weight, setWeight] = useState(1);
  const [busy, run] = useTask();
  const usesUrl = type !== 'youtube';
  return (
    <Section title="Manual entry">
      <DisclosureRow summary="Add by exact feed or channel ID">
        <form className="form-sub" onSubmit={event => {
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
          <Field id="source-type" label="Type">
            <select id="source-type" value={type} onChange={event => setType(event.currentTarget.value)}>
              <option value="rss">Website feed</option>
              <option value="youtube">YouTube channel</option>
              <option value="podcast">Podcast feed</option>
            </select>
          </Field>
          <Field id="source-name" label="Name"><input id="source-name" value={name} required maxLength={200} autoComplete="off" onChange={event => setName(event.currentTarget.value)} /></Field>
          {usesUrl
            ? <Field id="source-url" label="Feed URL"><input id="source-url" type="url" value={url} required maxLength={8192} placeholder="https://example.com/feed" onChange={event => setUrl(event.currentTarget.value)} /></Field>
            : <Field id="source-channel" label="Channel ID" hint="24 characters starting with UC, not an @handle."><input id="source-channel" value={channel} required minLength={24} maxLength={24} autoComplete="off" onChange={event => setChannel(event.currentTarget.value)} /></Field>}
          <Field id="source-weight" label="Priority (0–10)"><input id="source-weight" type="number" min={0} max={10} step={0.5} value={weight} required onChange={event => setWeight(Number(event.currentTarget.value))} /></Field>
          <div className="actions"><button type="submit" className="btn" disabled={busy}>{busy ? 'Adding…' : 'Add source'}</button></div>
        </form>
      </DisclosureRow>
    </Section>
  );
}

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

function SourceRows({ title, connectorId, section, matches, onOpenPodcastsSettings, onOpenWebsitesDetail }: {
  title: string;
  connectorId: string;
  section: string;
  matches(text: string): boolean;
  onOpenPodcastsSettings(): void;
  onOpenWebsitesDetail(): void;
}) {
  const { sources, openSourceSettings } = useApp();
  const rows = sources.filter(source => source.connectorId === connectorId && matches(source.name));
  if (!rows.length) return null;
  return (
    <section className="dir-section">
      <h2>
        {section === 'podcasts' ? (
          <button type="button" className="dir-more" onClick={onOpenPodcastsSettings}>{title}<ChevronRight size={16} /></button>
        ) : (
          <button type="button" className="dir-more" onClick={onOpenWebsitesDetail}>{title}<ChevronRight size={16} /></button>
        )}
      </h2>
      <ul className="dir-grid connections-grid">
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

export function CatalogRow({ entry, onAdded }: { entry: CatalogEntry; onAdded(): Promise<void> }) {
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

export function FoundRow({ feed, kind, sourceId, onAdded }: { feed: FeedSearchResult; kind: DirectorySearchChange['kind']; sourceId: string | undefined; onAdded(feedId: string, sourceId: string): Promise<void> }) {
  const { announce, openSourceSettings, sources } = useApp();
  const [busy, run] = useTask();
  const [problem, setProblem] = useState<string | null>(null);
  const added = sourceId !== undefined && sources.some(source => source.id === sourceId);
  const details = [feed.author, feed.genre, feed.episodes === undefined ? null : plural(feed.episodes, 'episode'), feed.description].filter(Boolean).join(' · ');
  const tile = <span className={`tile tile-letters tone-${tone(feed.name)}`} aria-hidden="true">{monogram(feed.name)}</span>;
  const add = () => void run(async () => {
    setProblem(null);
    const outcome = await api<DirectoryAddResult>('/directory/add', { method: 'POST', body: { kind, feedUrl: feed.feedUrl } });
    if (outcome.status === 'refused') { setProblem(outcome.message); return; }
    const { source, existing } = outcome;
    let refreshed: { items: SyncResult[] } | null = null;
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

export interface ChartState { genre: string | null; result: DirectoryTopResult | null; error: string | null; loading: boolean }

export function TopShows({ directory, chart, onChoose, sourceFor, onAdded }: { directory: OnlineDirectory; chart: ChartState | null; onChoose(genre: string | null): void; sourceFor(feed: FeedSearchResult): string | undefined; onAdded(feedId: string, sourceId: string): Promise<void> }) {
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
      {chart?.result && <ul className="dir-grid connections-grid">{chart.result.items.map(feed => <FoundRow key={feed.id} feed={feed} kind={chart.result!.kind} sourceId={sourceFor(feed)} onAdded={onAdded} />)}</ul>}
    </section>
  );
}

/**
 * Unified Connections modal sheet matching SettingsModal: left-hand search + directory/library rail,
 * right-hand detail pane with zero nested modals.
 */
export function ConnectionsModal({
  section,
  topModal,
  error,
  onClearError,
  onSelect,
  onClose,
}: {
  section: ConnectionsSection;
  topModal: boolean;
  error?: { message: string; details?: string } | null;
  onClearError?(): void;
  onSelect(section: ConnectionsSection): void;
  onClose(): void;
}) {
  const { epoch, fail, sources, loadStatus, loadSources, navigate, openSettings, server } = useApp();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [query, setQuery] = useState('');
  const [addDraft, setAddDraft] = useState<{ kind: string; input: string; nonce: number }>({ kind: '', input: '', nonce: 0 });
  const [found, setFound] = useState<{ query: string; kind: OnlineDirectory['kind']; result: DirectorySearchResult | null; error: string | null } | null>(null);
  const [searching, setSearching] = useState<OnlineDirectory['kind'] | null>(null);
  const [addedFeeds, setAddedFeeds] = useState<Record<string, string>>({});
  const [chart, setChart] = useState<ChartState | null>(null);
  const chartRequest = useRef(0);

  // Move focus into the dialog on mount so Home's iframe or Reader never retains keyboard focus behind it.
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  // Scroll right pane back to top when switching sections.
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [section]);

  const chooseChart = useCallback(async (kind: OnlineDirectory['kind'], genre: string | null) => {
    const request = ++chartRequest.current;
    setChart({ genre, result: null, error: null, loading: true });
    const suggestedCountry = windowCountry();
    let settled: Pick<ChartState, 'result' | 'error'>;
    try { settled = { result: await api<DirectoryTopResult>('/directory/top', { method: 'POST', body: { kind, ...(genre === null ? {} : { genre }), ...(suggestedCountry ? { suggestedCountry } : {}) } }), error: null }; }
    catch (error) { settled = { result: null, error: (error as Error).message }; }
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
    if (server.state !== 'running') return;
    const directory = api<Catalog>('/catalog').then(setCatalog).catch(fail);
    const known = api<{ items: ConnectorInfo[] }>('/connectors').then(res => setConnectors(res.items)).catch(fail);
    await Promise.all([directory, known]);
  }, [fail, server.state]);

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

  // Honor pending online directory searches triggered from Agent cards.
  useEffect(() => {
    const take = () => {
      const asked = takeDirectorySearch();
      if (!asked) return;
      onSelect('all');
      setQuery(asked.query);
      void searchOnline(asked.kind, asked.query);
    };
    take();
    window.addEventListener(DIRECTORY_SEARCH_EVENT, take);
    return () => window.removeEventListener(DIRECTORY_SEARCH_EVENT, take);
  }, [onSelect, searchOnline]);

  // Bubble-phase Escape & ⌘F only when ConnectionsModal is topmost (and no <dialog> or menu is open above it).
  useEffect(() => {
    if (!topModal) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'f') {
        const input = searchInputRef.current;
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
        if (query.length > 0) setQuery('');
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, query, topModal]);

  const words = query.trim();
  const needle = words.toLowerCase();
  const needleWords = needle.split(/\s+/).filter(Boolean);
  const matches = useCallback((text: string) => {
    const lower = text.toLowerCase();
    return needleWords.every(word => lower.includes(word));
  }, [needleWords]);

  const catalogSections = catalog?.sections ?? [];
  const filteredSections = useMemo(
    () => catalogSections.map(cat => ({ ...cat, items: cat.items.filter(item => matches(`${item.name} ${item.description}`)) })).filter(cat => cat.items.length),
    [catalogSections, matches],
  );

  const isDiscover = section !== 'add' && section !== 'connected' && section !== 'opml';
  const activeCategory = isDiscover && section !== 'all' ? catalogSections.find(cat => cat.id === section) ?? null : null;
  const effectiveChip = activeCategory ? activeCategory.id : 'all';
  const shownSections = effectiveChip === 'all' ? filteredSections : filteredSections.filter(cat => cat.id === effectiveChip);

  const connectedSources = useMemo(() => sources.filter(source => source.connectorId === 'podcast' || source.connectorId === 'rss'), [sources]);
  const connectedCount = connectedSources.length;
  const connectedMatchesCount = useMemo(() => connectedSources.filter(source => matches(source.name)).length, [connectedSources, matches]);

  const onlineSearches = words ? (catalog?.online ?? []).filter(search => effectiveChip === 'all' || effectiveChip === search.section) : [];
  const topShows = needle ? undefined : catalog?.online.find(search => effectiveChip === search.section && search.charts);
  const shownFound = found?.query === words && (effectiveChip === 'all' || catalog?.online.find(search => search.kind === found.kind)?.section === effectiveChip) ? found : null;
  const sourceFor = (feed: FeedSearchResult) => addedFeeds[feed.id] ?? feed.sourceId;

  const startLookup = useCallback((kind: string, input: string) => {
    setAddDraft(prev => ({ kind, input, nonce: prev.nonce + 1 }));
    onSelect('add');
  }, [onSelect]);

  const switchToSettings = useCallback((target: SettingsSection) => {
    onClose();
    openSettings(target);
  }, [onClose, openSettings]);

  const paneTitle = section === 'add' ? 'Add by address'
    : section === 'connected' ? 'Connected'
      : section === 'opml' ? 'Import / Export OPML'
        : activeCategory ? activeCategory.title : 'All';

  const paneDescription = section === 'add' ? 'Look up a website, RSS feed, podcast, YouTube channel, or social handle'
    : section === 'connected' ? 'Websites and podcasts in your library — click any row to adjust its settings'
      : section === 'opml' ? 'Move website and podcast subscriptions between apps'
        : activeCategory ? `Suggested ${activeCategory.title.toLowerCase()} feeds and channels` : 'Featured websites, podcasts, and YouTube channels';

  return (
    <div className="sheet-backdrop settings-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialogRef} tabIndex={-1} className="sheet settings-modal connections-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <aside className="settings-nav" aria-label="Connections sections">
          <div className="settings-nav-head">
            <h1 id={titleId}>Connections</h1>
            <div className="settings-search">
              <div className="search">
                <Search size={14} aria-hidden="true" />
                <input
                  ref={searchInputRef}
                  type="search"
                  aria-label="Search or paste an address"
                  value={query}
                  placeholder="Search or paste an address"
                  onChange={event => {
                    const next = event.currentTarget.value;
                    setQuery(next);
                    if (next.trim() && (section === 'add' || section === 'opml')) onSelect('all');
                  }}
                  onKeyDown={event => {
                    if (event.key === 'Enter' && words && (couldBeAddress(words) || !filteredSections.length)) {
                      event.preventDefault();
                      startLookup('', words);
                    }
                  }}
                />
                {query && <button type="button" className="icon-btn" aria-label="Clear search" onClick={() => setQuery('')}><Close size={13} /></button>}
              </div>
            </div>
          </div>

          <div className="settings-nav-scroll">
            <div className="settings-nav-group">
              <p className="settings-nav-label">Discover</p>
              <button type="button" className={`settings-nav-item${isDiscover && effectiveChip === 'all' ? ' is-active' : ''}`} aria-current={isDiscover && effectiveChip === 'all' ? 'page' : undefined} onClick={() => onSelect('all')}>
                <span className="settings-nav-icon" aria-hidden="true"><Compass size={15} /></span>
                <span className="settings-nav-text">All</span>
              </button>
              {catalogSections.map(cat => {
                const active = isDiscover && effectiveChip === cat.id;
                return (
                  <button key={cat.id} type="button" className={`settings-nav-item${active ? ' is-active' : ''}`} aria-current={active ? 'page' : undefined} onClick={() => onSelect(cat.id)}>
                    <span className="settings-nav-icon" aria-hidden="true">{categoryIcon(cat.id)}</span>
                    <span className="settings-nav-text">{cat.title}</span>
                  </button>
                );
              })}
            </div>

            <div className="settings-nav-group">
              <p className="settings-nav-label">Add &amp; Manage</p>
              <button type="button" className={`settings-nav-item${section === 'add' ? ' is-active' : ''}`} aria-current={section === 'add' ? 'page' : undefined} onClick={() => onSelect('add')}>
                <span className="settings-nav-icon" aria-hidden="true"><Plus size={15} /></span>
                <span className="settings-nav-text">Add by address</span>
              </button>
              <button type="button" className={`settings-nav-item${section === 'connected' ? ' is-active' : ''}`} aria-current={section === 'connected' ? 'page' : undefined} onClick={() => onSelect('connected')}>
                <span className="settings-nav-icon" aria-hidden="true"><Link2 size={15} /></span>
                <span className="settings-nav-text">Connected</span>
                {connectedCount > 0 && <span className="settings-nav-count">{connectedCount}</span>}
              </button>
              <button type="button" className={`settings-nav-item${section === 'opml' ? ' is-active' : ''}`} aria-current={section === 'opml' ? 'page' : undefined} onClick={() => onSelect('opml')}>
                <span className="settings-nav-icon" aria-hidden="true"><ArrowLeftRight size={15} /></span>
                <span className="settings-nav-text">Import / Export OPML</span>
              </button>
            </div>

            <div className="settings-nav-group">
              <p className="settings-nav-label">Accounts</p>
              <button type="button" className="settings-nav-item" onClick={() => switchToSettings('account-x')}>
                <span className="settings-nav-icon" aria-hidden="true"><Settings size={15} /></span>
                <span className="settings-nav-text">Accounts &amp; Providers</span>
                <ChevronRight size={14} className="settings-nav-chevron" aria-hidden="true" />
              </button>
            </div>
          </div>
        </aside>

        <div className="settings-pane">
          <header className="settings-pane-head">
            <div className="settings-pane-title">
              <h2>{paneTitle}</h2>
              <p>{paneDescription}</p>
            </div>
            <button type="button" className="icon-btn" aria-label="Close Connections" onClick={onClose}><Close size={16} /></button>
          </header>

          {error && (
            <div className="banner banner-error settings-modal-banner" role="alert">
              <AlertCircle size={15} />
              <span>{error.message}</span>
              <button type="button" className="icon-btn" aria-label="Dismiss" onClick={onClearError}><Close size={14} /></button>
            </div>
          )}

          <div ref={bodyRef} className="settings-pane-body">
            {server.state !== 'running' ? (
              <div className="settings-pane-column">
                <p className="hint">Waiting for the local server…</p>
              </div>
            ) : isDiscover ? (
              <div className="connections-pane-column">
                {needle && couldBeAddress(words) && (
                  <button type="button" className="lookup" onClick={() => startLookup('', words)}>
                    <span className="tile tile-glyph"><Globe size={18} /></span>
                    <span className="dir-copy"><strong>Look up “{words}”</strong><span>Find a website, feed, channel, or person by address or handle</span></span>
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
                    {shownFound.result && shownFound.result.items.length > 0 && (
                      <ul className="dir-grid connections-grid">{shownFound.result.items.map(feed => <FoundRow key={feed.id} feed={feed} kind={shownFound.result!.kind} sourceId={sourceFor(feed)} onAdded={feedAdded} />)}</ul>
                    )}
                  </section>
                )}
                {topShows && <TopShows directory={topShows} chart={chart} onChoose={genre => void chooseChart(topShows.kind, genre)} sourceFor={sourceFor} onAdded={feedAdded} />}
                {shownSections.map(cat => (
                  <section key={cat.id} className="dir-section">
                    {effectiveChip === 'all' && cat.items.length > PREVIEW_ROWS && !needle
                      ? <h2><button type="button" className="dir-more" onClick={() => onSelect(cat.id)}>{cat.title}<ChevronRight size={16} /></button></h2>
                      : <h2>{cat.title}</h2>}
                    <ul className="dir-grid connections-grid">
                      {(effectiveChip === 'all' && !needle ? cat.items.slice(0, PREVIEW_ROWS) : cat.items).map(entry => <CatalogRow key={entry.id} entry={entry} onAdded={load} />)}
                    </ul>
                  </section>
                ))}
                {needle && !shownFound && !shownSections.length && (
                  <p className="hint dir-none">
                    {couldBeAddress(words) ? 'Nothing in the directory matches. Look it up above to add it by address.' : onlineSearches.length ? 'Nothing in the directory matches. Search online above, or paste its address.' : 'Nothing in the directory matches. Paste its address to add it.'}
                  </p>
                )}
              </div>
            ) : section === 'add' ? (
              <AddSourcePane
                connectors={connectors}
                initialKind={addDraft.kind}
                initialInput={addDraft.input}
                lookupNonce={addDraft.nonce}
                onConnected={load}
                onOpenSettings={switchToSettings}
              />
            ) : section === 'connected' ? (
              <div className="connections-pane-column">
                {!connectedCount && (
                  <p className="hint">No websites or podcasts added yet. Pick something in Discover, add by address, or connect social accounts in Settings.</p>
                )}
                {connectedCount > 0 && needle && connectedMatchesCount === 0 && (
                  <p className="hint dir-none">
                    No connected websites or podcasts match “{words}”.{' '}
                    <button type="button" className="text-btn" onClick={() => onSelect('all')}>Search Discover instead</button>
                  </p>
                )}
                <SourceRows
                  title="Podcasts"
                  connectorId="podcast"
                  section="podcasts"
                  matches={matches}
                  onOpenPodcastsSettings={() => switchToSettings('podcasts')}
                  onOpenWebsitesDetail={() => { onClose(); navigate('connection/websites'); }}
                />
                <SourceRows
                  title="Websites"
                  connectorId="rss"
                  section="websites"
                  matches={matches}
                  onOpenPodcastsSettings={() => switchToSettings('podcasts')}
                  onOpenWebsitesDetail={() => { onClose(); navigate('connection/websites'); }}
                />
              </div>
            ) : (
              <div className="settings-pane-column">
                <Section>
                  <div className="form-sub">
                    <FeedSubscriptions onChanged={async () => { await Promise.all([loadStatus(), loadSources(), load()]); }} />
                  </div>
                </Section>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
