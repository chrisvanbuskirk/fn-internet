import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, ChevronRight, MonitorPlay, RefreshCw, Settings } from 'lucide-react';
import { api } from '../../lib/api.ts';
import { useApp, useTask } from '../../lib/context.ts';
import { windowCountry } from '../../lib/directory-search.ts';
import { monogram, plural, tone } from '../../lib/format.ts';
import type { PodcastLibrary } from '../../lib/podcasts.ts';
import type { SettingsSection } from '../../lib/settings-nav.ts';
import type {
  Catalog, ConnectionPlan, ConnectorInfo, DirectorySearchChange, DirectorySearchResult,
  DirectoryTopResult, FeedSearchResult, OnlineDirectory, PublicSource, SyncResult,
} from '../../lib/types.ts';
import { CatalogRow, FoundRow, TopShows, type ChartState } from '../ConnectionsModal.tsx';
import { OpmlImporter } from '../FeedSubscriptions.tsx';
import { ActionRow, Section } from '../form.tsx';
import { ExternalLink, Field, SearchBox, Segmented, Switch } from '../ui.tsx';
import { YouTubeTakeoutImport } from '../../views/ConnectionDetail.tsx';

/** Whether a file import on this step is running, told to the setup window as well, which holds still meanwhile. */
function useImporting(tell: (importing: boolean) => void): [boolean, (importing: boolean) => void] {
  const [importing, setImporting] = useState(false);
  const change = useCallback((next: boolean) => { setImporting(next); tell(next); }, [tell]);
  return [importing, change];
}

const WEBSITE_SECTION_IDS = new Set(['news', 'technology', 'science', 'business', 'culture']);

function AddressLookup({
  kind,
  label,
  placeholder,
  connectors,
  onAdded,
}: {
  kind: 'rss' | 'podcast' | 'youtube';
  label: string;
  placeholder: string;
  connectors: ConnectorInfo[];
  onAdded(): Promise<void>;
}) {
  const { announce, fail, loadSources, loadStatus } = useApp();
  const [input, setInput] = useState('');
  const [plan, setPlan] = useState<ConnectionPlan | null>(null);
  const [blockedReason, setBlockedReason] = useState<string | null>(null);
  const [planning, runPlan] = useTask();
  const [adding, runAdd] = useTask();

  const prepare = (value: string, nextKind: string) => runPlan(async () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setInput(trimmed);
    setBlockedReason(null);
    const next = await api<ConnectionPlan>('/connections/plan', { method: 'POST', body: { input: trimmed, kind: nextKind } });
    // Never allow onboarding's Websites/Podcasts/YouTube address lookup to create or sync a paid X source
    // or silently jump to a different connector type.
    if (next.source?.connectorId === 'x') {
      setPlan(null);
      setBlockedReason('X accounts are set up on the X settings page, not here.');
      return;
    }
    if (next.source && next.source.connectorId !== kind) {
      setPlan(null);
      setBlockedReason('That address belongs to a different source type. Add it from its matching step or Connections.');
      return;
    }
    setPlan(next);
  });

  const known = (id: string, configured: boolean) => connectors.flatMap(c => c.credentials).find(entry => entry.id === id)?.configured ?? configured;
  const missing = plan?.requirements.filter(req => req.required && !known(req.id, req.configured)) ?? [];

  const connect = () => runAdd(async () => {
    if (!plan?.source || plan.source.connectorId !== kind) return;
    const source = await api<PublicSource>('/sources', { method: 'POST', body: plan.source });
    let inserted: number | null = null;
    try {
      const result = await api<{ items: SyncResult[] }>('/sync', { method: 'POST', body: { sourceId: source.id } });
      inserted = result.items.reduce((count, item) => count + item.inserted, 0);
      const failed = result.items.find(item => item.status === 'error');
      if (failed) fail(new Error(`${source.name} was added, but its first refresh failed. ${failed.error ?? ''}`));
    } catch (error) {
      fail(new Error(`${source.name} was added, but its first refresh failed. ${(error as Error).message}`));
    }
    await Promise.all([onAdded(), loadStatus(), loadSources()]);
    announce(inserted === null ? `${source.name} added.` : `${source.name} added · ${plural(inserted, 'new item')}.`);
    setInput('');
    setPlan(null);
  });

  return (
    <div className="form-sub stack">
      <form className="stack" onSubmit={event => { event.preventDefault(); void prepare(input, kind); }}>
        <Field id={`onboarding-addr-${kind}`} label={label}>
          <input
            id={`onboarding-addr-${kind}`}
            value={input}
            required
            maxLength={2048}
            autoComplete="off"
            placeholder={placeholder}
            onChange={event => { setInput(event.currentTarget.value); setBlockedReason(null); }}
          />
        </Field>
        <div className="actions">
          <button type="submit" className="btn btn-primary" disabled={planning}>{planning ? 'Looking…' : 'Find'}</button>
        </div>
      </form>
      {blockedReason && <p className="hint" role="status">{blockedReason}</p>}
      {plan && (
        <div className="plan">
          <p>{plan.message}</p>
          {plan.choices && plan.choices.length > 0 && (
            <div className="actions">
              {plan.choices.filter(choice => choice.kind === kind).map(choice => (
                <button key={choice.input} type="button" className="btn" disabled={planning} onClick={() => void prepare(choice.input, choice.kind)}>{choice.label}</button>
              ))}
            </div>
          )}
          {plan.source && (
            <>
              <div className="plan-source">
                <span className={`avatar tone-${tone(plan.source.name)}`} aria-hidden="true">{monogram(plan.source.name)}</span>
                <div><strong>{plan.source.name}</strong><span className="hint">{plan.source.connectorId}</span></div>
              </div>
              {missing.map(req => <p key={req.id} className="hint">Needs {req.label}. <ExternalLink url={req.setupUrl}>Get a key</ExternalLink></p>)}
              <div className="actions">
                <button type="button" className="btn btn-primary" disabled={missing.length > 0 || adding} onClick={() => void connect()}>{adding ? 'Adding…' : 'Add'}</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function WebsitesStep({
  catalog,
  connectors,
  onChanged,
  onImporting,
}: {
  catalog: Catalog | null;
  connectors: ConnectorInfo[];
  onChanged(): Promise<void>;
  onImporting(importing: boolean): void;
}) {
  const [importing, setImporting] = useImporting(onImporting);
  const [mode, setMode] = useState<'opml' | 'directory' | 'address'>('directory');
  const [category, setCategory] = useState('all');
  const [query, setQuery] = useState('');

  const websiteSections = useMemo(
    () => (catalog?.sections ?? []).filter(sec => WEBSITE_SECTION_IDS.has(sec.id) || sec.items.some(item => item.connectorId === 'rss')),
    [catalog],
  );
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    const words = needle.split(/\s+/).filter(Boolean);
    return websiteSections.map(sec => ({
      ...sec,
      items: sec.items.filter(item => item.connectorId === 'rss' && words.every(word => `${item.name} ${item.description}`.toLowerCase().includes(word))),
    })).filter(sec => sec.items.length > 0 && (category === 'all' || sec.id === category));
  }, [websiteSections, needle, category]);

  return (
    <div className="connections-pane-column">
      <div className="onboarding-mode-bar">
        <Segmented<'directory' | 'opml' | 'address'>
          label="How to add websites"
          value={mode}
          disabled={importing}
          options={[['directory', 'Directory'], ['opml', 'Import OPML'], ['address', 'Add by address']]}
          onChange={setMode}
        />
      </div>

      {mode === 'opml' && (
        <div className="onboarding-narrow">
          <Section title="Import from another RSS reader">
            <div className="form-sub">
              <OpmlImporter
                id="onboarding-websites-opml"
                heading={null}
                onImporting={setImporting}
                hint="Choose an .opml or .xml export from NetNewsWire, Feedly, Reeder, Inoreader, or Miniflux. Any podcast feeds in the file are added to Podcasts automatically."
                onChanged={onChanged}
              />
            </div>
          </Section>
        </div>
      )}

      {mode === 'directory' && (
        <>
          <div className="onboarding-filter-row">
            <SearchBox value={query} onChange={setQuery} onSubmit={() => {}} placeholder="Filter websites" />
            <div className="chips" role="group" aria-label="Website category">
              <button type="button" aria-pressed={category === 'all'} onClick={() => setCategory('all')}>All</button>
              {websiteSections.map(sec => (
                <button key={sec.id} type="button" aria-pressed={category === sec.id} onClick={() => setCategory(sec.id)}>{sec.title}</button>
              ))}
            </div>
          </div>
          {filtered.map(sec => (
            <section key={sec.id} className="dir-section">
              <h2>{sec.title}</h2>
              <ul className="dir-grid connections-grid">
                {sec.items.map(entry => <CatalogRow key={entry.id} entry={entry} onAdded={onChanged} />)}
              </ul>
            </section>
          ))}
          {!filtered.length && <p className="hint dir-none">No starter websites match. Switch to Add by address to look up any site or feed.</p>}
        </>
      )}

      {mode === 'address' && (
        <div className="onboarding-narrow">
          <Section title="Add a website, blog, or newsletter">
            <AddressLookup
              kind="rss"
              label="Website or feed address"
              placeholder="https://example.com"
              connectors={connectors}
              onAdded={onChanged}
            />
          </Section>
        </div>
      )}
    </div>
  );
}

export function PodcastsStep({
  catalog,
  connectors,
  onChanged,
  onImporting,
}: {
  catalog: Catalog | null;
  connectors: ConnectorInfo[];
  onChanged(): Promise<void>;
  onImporting(importing: boolean): void;
}) {
  const { announce, fail, server } = useApp();
  const [importing, setImporting] = useImporting(onImporting);
  const [mode, setMode] = useState<'directory' | 'opml' | 'address'>('directory');
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ query: string; result: DirectorySearchResult | null; error: string | null } | null>(null);
  const [searching, setSearching] = useState(false);
  const [addedFeeds, setAddedFeeds] = useState<Record<string, string>>({});
  const [chart, setChart] = useState<ChartState | null>(null);
  const chartRequest = useRef(0);
  const searchRequest = useRef(0);
  const [library, setLibrary] = useState<PodcastLibrary | null>(null);
  const [savingDefault, runSaveDefault] = useTask();

  useEffect(() => {
    if (server.state !== 'running') return;
    void api<PodcastLibrary>('/podcasts/library').then(setLibrary).catch(() => {});
  }, [server.state]);

  const podcastSection = catalog?.sections.find(sec => sec.id === 'podcasts') ?? null;
  const podcastOnline = catalog?.online.find(entry => entry.kind === 'podcast') ?? null;

  const chooseChart = useCallback(async (genre: string | null) => {
    const request = ++chartRequest.current;
    setChart({ genre, result: null, error: null, loading: true });
    const suggestedCountry = windowCountry();
    let settled: Pick<ChartState, 'result' | 'error'>;
    try {
      settled = {
        result: await api<DirectoryTopResult>('/directory/top', {
          method: 'POST',
          body: { kind: 'podcast', ...(genre === null ? {} : { genre }), ...(suggestedCountry ? { suggestedCountry } : {}) },
        }),
        error: null,
      };
    } catch (error) {
      settled = { result: null, error: (error as Error).message };
    }
    if (request === chartRequest.current) setChart({ genre, ...settled, loading: false });
  }, []);

  const searchApple = useCallback(async (words: string) => {
    const trimmed = words.trim();
    if (!trimmed) return;
    const request = ++searchRequest.current;
    setSearching(true);
    const suggestedCountry = windowCountry();
    try {
      const result = await api<DirectorySearchResult>('/directory/search', {
        method: 'POST',
        body: { query: trimmed, kind: 'podcast', ...(suggestedCountry ? { suggestedCountry } : {}) },
      });
      if (request === searchRequest.current) setFound({ query: trimmed, result, error: null });
    } catch (error) {
      if (request === searchRequest.current) setFound({ query: trimmed, result: null, error: (error as Error).message });
    } finally {
      if (request === searchRequest.current) setSearching(false);
    }
  }, []);

  const feedAdded = useCallback(async (feedId: string, sourceId: string) => {
    setAddedFeeds(current => ({ ...current, [feedId]: sourceId }));
    await onChanged();
  }, [onChanged]);

  const sourceFor = (feed: FeedSearchResult) => addedFeeds[feed.id] ?? feed.sourceId;
  const words = query.trim();
  const needleWords = words.toLowerCase().split(/\s+/).filter(Boolean);
  const matchingCatalog = (podcastSection?.items ?? []).filter(item => needleWords.every(w => `${item.name} ${item.description}`.toLowerCase().includes(w)));
  const shownFound = found?.query === words ? found : null;

  return (
    <div className="connections-pane-column">
      <div className="onboarding-mode-bar">
        <Segmented<'directory' | 'opml' | 'address'>
          label="How to add podcasts"
          value={mode}
          disabled={importing}
          options={[['directory', 'Directory & charts'], ['opml', 'Import OPML'], ['address', 'Add feed']]}
          onChange={setMode}
        />
      </div>

      {mode === 'opml' && (
        <div className="onboarding-narrow">
          <Section title="Import from another podcast app">
            <div className="form-sub">
              <ul className="onboarding-hints-list">
                <li><strong>Overcast:</strong> Sign in at overcast.fm/account and choose Export OPML.</li>
                <li><strong>Pocket Casts:</strong> Profile → Settings → Import &amp; Export → Export OPML.</li>
                <li><strong>Castro, AntennaPod, Downcast:</strong> Settings → Export OPML.</li>
                <li><strong>Apple Podcasts:</strong> Does not export OPML natively; use Directory &amp; charts to search shows by name.</li>
              </ul>
              <OpmlImporter id="onboarding-podcasts-opml" heading={null} onChanged={onChanged} onImporting={setImporting} />
            </div>
          </Section>
        </div>
      )}

      {mode === 'directory' && (
        <>
          <div className="onboarding-filter-row">
            <SearchBox value={query} onChange={setQuery} onSubmit={() => { if (words) void searchApple(words); }} placeholder="Filter starter shows or search Apple Podcasts" />
          </div>
          {words && podcastOnline && (!shownFound || searching) && (
            <button type="button" className="lookup" aria-busy={searching} onClick={() => { if (!searching) void searchApple(words); }}>
              <span className="tile tile-glyph"><AudioLines size={18} /></span>
              <span className="dir-copy"><strong>Search podcasts for “{words}”</strong><span>Sends these words to {podcastOnline.provider}</span></span>
              {searching ? <RefreshCw size={16} className="spinning" /> : <ChevronRight size={16} />}
            </button>
          )}
          {shownFound && (
            <section className="dir-section">
              {shownFound.result && <h2><span className="dir-heading">{shownFound.result.noun}</span> from {shownFound.result.provider}</h2>}
              {shownFound.error && <p className="hint dir-none">{shownFound.error}</p>}
              {shownFound.result && !shownFound.result.items.length && <p className="hint dir-none">Nothing found. Try the show&apos;s name, or paste its feed address.</p>}
              {shownFound.result && shownFound.result.items.length > 0 && (
                <ul className="dir-grid connections-grid">
                  {shownFound.result.items.map(feed => <FoundRow key={feed.id} feed={feed} kind="podcast" sourceId={sourceFor(feed)} onAdded={feedAdded} />)}
                </ul>
              )}
            </section>
          )}
          {!words && podcastOnline?.charts && (
            <TopShows directory={podcastOnline} chart={chart} onChoose={genre => void chooseChart(genre)} sourceFor={sourceFor} onAdded={feedAdded} />
          )}
          {matchingCatalog.length > 0 && (
            <section className="dir-section">
              <h2>Starter shows</h2>
              <ul className="dir-grid connections-grid">
                {matchingCatalog.map(entry => <CatalogRow key={entry.id} entry={entry} onAdded={onChanged} />)}
              </ul>
            </section>
          )}
        </>
      )}

      {mode === 'address' && (
        <div className="onboarding-narrow">
          <Section title="Add a podcast RSS feed">
            <AddressLookup
              kind="podcast"
              label="Podcast feed address"
              placeholder="https://example.com/podcast.xml"
              connectors={connectors}
              onAdded={onChanged}
            />
          </Section>
        </div>
      )}

      {library && (
        <div className="onboarding-narrow">
          <Section title="Default audio downloads" footer="You can adjust downloads, transcripts, and playback settings per show later.">
            <Switch
              label="Download new episodes automatically when refreshing"
              hint="Off downloads episodes only when you press Download or add them to Up Next."
              checked={library.defaults.newEpisodes}
              disabled={savingDefault}
              onChange={next => void runSaveDefault(async () => {
                try {
                  const updated = await api<PodcastLibrary>('/podcasts/library', {
                    method: 'PUT',
                    // Only this one choice, so defaults changed elsewhere since this step opened are kept.
                    body: { defaults: { newEpisodes: next } },
                  });
                  setLibrary(updated);
                  announce(next ? 'Automatic downloads for new episodes enabled.' : 'Automatic downloads for new episodes turned off.');
                } catch (error) { fail(error); }
              })}
            />
          </Section>
        </div>
      )}
    </div>
  );
}

export function YouTubeStep({
  catalog,
  connectors,
  onChanged,
  onSuspendToSettings,
}: {
  catalog: Catalog | null;
  connectors: ConnectorInfo[];
  onChanged(): Promise<void>;
  onSuspendToSettings(section: SettingsSection): void;
}) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ query: string; result: DirectorySearchResult | null; error: string | null } | null>(null);
  const [searching, setSearching] = useState(false);
  const [addedFeeds, setAddedFeeds] = useState<Record<string, string>>({});
  const searchRequest = useRef(0);

  const youtubeSection = catalog?.sections.find(sec => sec.id === 'youtube') ?? null;
  const youtubeOnline: OnlineDirectory | undefined = catalog?.online.find(entry => entry.kind === 'youtube');

  const searchYouTube = useCallback(async (words: string) => {
    const trimmed = words.trim();
    if (!trimmed) return;
    const request = ++searchRequest.current;
    setSearching(true);
    try {
      const result = await api<DirectorySearchResult>('/directory/search', {
        method: 'POST',
        body: { query: trimmed, kind: 'youtube' },
      });
      if (request === searchRequest.current) setFound({ query: trimmed, result, error: null });
    } catch (error) {
      if (request === searchRequest.current) setFound({ query: trimmed, result: null, error: (error as Error).message });
    } finally {
      if (request === searchRequest.current) setSearching(false);
    }
  }, []);

  const feedAdded = useCallback(async (feedId: string, sourceId: string) => {
    setAddedFeeds(current => ({ ...current, [feedId]: sourceId }));
    await onChanged();
  }, [onChanged]);

  const sourceFor = (feed: FeedSearchResult) => addedFeeds[feed.id] ?? feed.sourceId;
  const words = query.trim();
  const shownFound = found?.query === words ? found : null;

  return (
    <div className="connections-pane-column">
      <div className="onboarding-narrow">
        <YouTubeTakeoutImport onChanged={onChanged} />
      </div>

      <div className="onboarding-narrow">
        <Section title="Add a channel by address or ID">
          <AddressLookup
            kind="youtube"
            label="Channel URL or UC… channel ID"
            placeholder="https://www.youtube.com/channel/UC..."
            connectors={connectors}
            onAdded={onChanged}
          />
        </Section>
      </div>

      {youtubeOnline && (
        <div className="onboarding-narrow">
          <Section title="Search YouTube channels">
            <div className="form-sub">
              <SearchBox value={query} onChange={setQuery} onSubmit={() => { if (words) void searchYouTube(words); }} placeholder="Channel name" />
              {words && (!shownFound || searching) && (
                <button type="button" className="lookup" aria-busy={searching} onClick={() => { if (!searching) void searchYouTube(words); }}>
                  <span className="tile tile-glyph"><MonitorPlay size={18} /></span>
                  <span className="dir-copy"><strong>Search YouTube for “{words}”</strong><span>Uses your connected YouTube account or API key</span></span>
                  {searching ? <RefreshCw size={16} className="spinning" /> : <ChevronRight size={16} />}
                </button>
              )}
              {shownFound && (
                <section className="dir-section">
                  {shownFound.error && <p className="hint dir-none">{shownFound.error}</p>}
                  {shownFound.result && !shownFound.result.items.length && <p className="hint dir-none">Nothing found. Try the channel&apos;s name, or paste its address.</p>}
                  {shownFound.result && shownFound.result.items.length > 0 && (
                    <ul className="dir-grid connections-grid">
                      {shownFound.result.items.map(feed => <FoundRow key={feed.id} feed={feed} kind={'youtube' as DirectorySearchChange['kind']} sourceId={sourceFor(feed)} onAdded={feedAdded} />)}
                    </ul>
                  )}
                </section>
              )}
            </div>
          </Section>
        </div>
      )}

      {youtubeSection && youtubeSection.items.length > 0 && (
        <section className="dir-section">
          <h2>Starter channels</h2>
          <ul className="dir-grid connections-grid">
            {youtubeSection.items.map(entry => <CatalogRow key={entry.id} entry={entry} onAdded={onChanged} />)}
          </ul>
        </section>
      )}

      <div className="onboarding-narrow">
        <Section title="Automatic sync with Google Cloud (optional)" footer="Returns you to this step when you close Settings.">
          <div className="form-sub">
            <p className="hint">To keep subscriptions synced automatically or search YouTube channels by name, connect a Google account or add a YouTube Data API key in Settings.</p>
          </div>
          <ActionRow icon={Settings} onClick={() => onSuspendToSettings('account-youtube')}>Open YouTube settings</ActionRow>
        </Section>
      </div>
    </div>
  );
}
