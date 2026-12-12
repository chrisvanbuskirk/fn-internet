import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FeedImportResult, YouTubeChannelImportResult } from '../../../../src/core/types.ts';
import { MAX_YOUTUBE_IMPORT_BATCH, parseYouTubeSubscriptionsCsv, type ParsedYouTubeCsv } from '../../../../src/core/youtube-csv.ts';
import { readYouTubeTakeoutFile } from '../../lib/takeout-zip.ts';
import { agentApi } from '../../lib/agent.ts';
import { api } from '../../lib/api.ts';
import { useApp, useTask } from '../../lib/context.ts';
import { windowCountry } from '../../lib/directory-search.ts';
import { plural } from '../../lib/format.ts';
import { native } from '../../lib/native.ts';
import { KIND_META } from '../../lib/onboarding.ts';
import { readOpmlFile, type OpmlFile } from '../../lib/opml.ts';
import type {
  Catalog, CatalogEntry, ConnectionPlan, ConnectorInfo, DirectoryAddResult,
  DirectorySearchResult, FeedSearchResult, PublicSource,
} from '../../lib/types.ts';
import { KindIcon, WizardIcon, WizardNameAvatar, WizardTileAvatar } from './WizardIcons.tsx';

type ContentKind = 'websites' | 'podcasts' | 'youtube';
const WEBSITE_SECTION_IDS = new Set(['news', 'technology', 'science', 'business', 'culture']);
const MAX_YOUTUBE_BATCH_BYTES = 12_000;

function connectorFor(kind: ContentKind): 'rss' | 'podcast' | 'youtube' {
  if (kind === 'websites') return 'rss';
  if (kind === 'podcasts') return 'podcast';
  return 'youtube';
}

function chunkChannels(channels: ParsedYouTubeCsv['channels']): ParsedYouTubeCsv['channels'][] {
  const batches: ParsedYouTubeCsv['channels'][] = [];
  let current: ParsedYouTubeCsv['channels'] = [];
  let bytes = 16;
  for (const entry of channels) {
    const size = new Blob([JSON.stringify(entry)]).size + 1;
    if (current.length >= MAX_YOUTUBE_IMPORT_BATCH || (current.length > 0 && bytes + size > MAX_YOUTUBE_BATCH_BYTES)) {
      batches.push(current);
      current = [];
      bytes = 16;
    }
    current.push(entry);
    bytes += size;
  }
  if (current.length) batches.push(current);
  return batches;
}

/** Drag-and-drop file importer for reader/podcast lists, keeping OPML/RSS jargon out of main headlines. */
function WizardFeedFileImport({
  id,
  kind,
  onChanged,
  onImporting,
}: {
  id: string;
  kind: 'websites' | 'podcasts';
  onChanged(): Promise<void>;
  onImporting(importing: boolean): void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<OpmlFile | null>(null);
  const [busy, setBusy] = useState<'reading' | 'importing' | null>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState(0);
  const [done, setDone] = useState<{ websites: number; podcasts: number; existing: number; skipped: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef(false);
  const tellRef = useRef(onImporting);
  tellRef.current = onImporting;

  useEffect(() => () => { stopRef.current = true; }, []);
  const importing = busy === 'importing';
  useEffect(() => {
    tellRef.current(importing);
    return () => { if (importing) tellRef.current(false); };
  }, [importing]);

  const runImport = useCallback(async (parsed: OpmlFile) => {
    stopRef.current = false;
    setBusy('importing');
    setError(null);
    setProgress(0);
    setDone(null);
    let websites = 0;
    let podcasts = 0;
    let existing = 0;
    let skipped = 0;
    try {
      for (let i = 0; i < parsed.feeds.length; i++) {
        if (stopRef.current) break;
        const { label, url, folder } = parsed.feeds[i]!;
        const body = { url, ...(label ? { name: label } : {}), ...(folder ? { folder } : {}) };
        const result: FeedImportResult = url.length > 8192 || new Blob([JSON.stringify(body)]).size > 16_384
          ? { status: 'skipped', message: 'This feed address is too long.' }
          : await agentApi('/library/subscriptions/import', { method: 'POST', body });
        if (result.status === 'added') {
          if (result.connectorId === 'podcast') podcasts += 1;
          else websites += 1;
        } else if (result.status === 'existing') {
          existing += 1;
        } else {
          skipped += 1;
        }
        setProgress(i + 1);
      }
      setDone({ websites, podcasts, existing, skipped });
    } catch (caught) {
      setError(`Import stopped. ${(caught as Error).message} You can safely try this file again.`);
    } finally {
      setBusy(null);
      if (websites + podcasts > 0) {
        try { await onChanged(); } catch { /* Refresh surfaces separately. */ }
      }
    }
  }, [onChanged]);

  const choose = async (picked: File | undefined) => {
    if (!picked || busy) return;
    setError(null);
    setDone(null);
    setFile(null);
    setBusy('reading');
    try {
      const parsed = await readOpmlFile(picked);
      setFile(parsed);
      await runImport(parsed);
    } catch (caught) {
      setError((caught as Error).message);
      setBusy(null);
    }
  };

  if (done && done.websites + done.podcasts > 0) {
    const parts = [
      done.websites ? plural(done.websites, 'website') : null,
      done.podcasts ? plural(done.podcasts, 'podcast') : null,
    ].filter(Boolean).join(' and ');
    return (
      <div className="wiz-stack">
        <p className="wiz-done-line">
          <WizardIcon name="check" size={16} />
          Added {parts} from your file.
        </p>
        {(done.existing > 0 || done.skipped > 0) && (
          <p className="wiz-fine">
            {[
              done.existing ? `${done.existing} already in your library` : null,
              done.skipped ? `${done.skipped} skipped` : null,
            ].filter(Boolean).join(' · ')}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="wiz-stack">
      <div
        className={`wiz-drop${dragging ? ' is-over' : ''}`}
        onDragOver={event => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => {
          event.preventDefault();
          setDragging(false);
          void choose(event.dataTransfer.files?.[0]);
        }}
      >
        <input
          ref={inputRef}
          id={id}
          type="file"
          className="sr-only"
          accept=".opml,.xml,text/x-opml,application/xml,text/xml"
          disabled={busy !== null}
          onChange={event => {
            void choose(event.currentTarget.files?.[0]);
            event.currentTarget.value = '';
          }}
        />
        <WizardIcon name="file" size={24} />
        {busy === 'importing' && file ? (
          <>
            <span>Checking {Math.min(progress + 1, file.feeds.length)} of {file.feeds.length}…</span>
            <button type="button" className="wiz-btn is-small" onClick={() => { stopRef.current = true; }}>
              Stop
            </button>
          </>
        ) : busy === 'reading' ? (
          <span>Reading file…</span>
        ) : (
          <>
            <span>Drop the file here</span>
            <button type="button" className="wiz-btn is-small" onClick={() => inputRef.current?.click()}>
              Choose a file
            </button>
          </>
        )}
      </div>
      {done && done.websites + done.podcasts === 0 && (
        <p className="wiz-fine">
          {done.existing > 0
            ? `Every ${kind === 'podcasts' ? 'show' : 'site'} in that file is already in your library.`
            : 'No readable feeds were found in that file.'}
        </p>
      )}
      {error && <p className="wiz-error" role="alert">{error}</p>}
    </div>
  );
}

const TAKEOUT_YOUTUBE_URL = 'https://takeout.google.com/takeout/custom/youtube';

function TakeoutOpenButtons() {
  const [copied, setCopied] = useState(false);
  return (
    <div className="wiz-row">
      <button
        type="button"
        className="wiz-btn is-small"
        onClick={() => void native.openExternal(TAKEOUT_YOUTUBE_URL)}
      >
        Open
      </button>
      <button
        type="button"
        className="wiz-btn is-small is-ghost"
        onClick={() => {
          void navigator.clipboard?.writeText(TAKEOUT_YOUTUBE_URL).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1800);
          }).catch(() => {});
        }}
      >
        {copied ? 'Copied' : 'Copy link'}
      </button>
    </div>
  );
}

/** Drag-and-drop YouTube Takeout (.zip or subscriptions.csv) importer with channel checkboxes before adding. */
function WizardYouTubeFileImport({
  onChanged,
  onImporting,
}: {
  onChanged(): Promise<void>;
  onImporting(importing: boolean): void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [parsed, setParsed] = useState<ParsedYouTubeCsv | null>(null);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [outcome, setOutcome] = useState<{ added: number; existing: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tellRef = useRef(onImporting);
  tellRef.current = onImporting;

  useEffect(() => {
    tellRef.current(busy);
    return () => { if (busy) tellRef.current(false); };
  }, [busy]);

  const choose = async (picked: File | undefined) => {
    if (!picked || busy) return;
    setError(null);
    setOutcome(null);
    setParsed(null);
    setFilter('');
    setBusy(true);
    try {
      const text = await readYouTubeTakeoutFile(picked);
      const next = parseYouTubeSubscriptionsCsv(text);
      setParsed(next);
      setSelectedIds(new Set(next.channels.map(entry => entry.channelId)));
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const importSelected = async () => {
    if (!parsed || busy) return;
    const chosen = parsed.channels.filter(entry => selectedIds.has(entry.channelId));
    if (chosen.length === 0) return;
    setError(null);
    setBusy(true);
    let added = 0;
    let existing = 0;
    try {
      for (const batch of chunkChannels(chosen)) {
        const result = await agentApi<YouTubeChannelImportResult>('/library/subscriptions/import-youtube', {
          method: 'POST',
          body: { channels: batch },
        });
        added += result.added;
        existing += result.existing;
      }
      setOutcome({ added, existing });
      setParsed(null);
      if (added > 0) await onChanged();
    } catch (caught) {
      setError((caught as Error).message);
      if (added > 0) await onChanged();
    } finally {
      setBusy(false);
    }
  };

  if (outcome && outcome.added > 0) {
    return (
      <p className="wiz-done-line">
        <WizardIcon name="check" size={16} />
        Added {plural(outcome.added, 'channel')} from your file.
      </p>
    );
  }

  if (parsed) {
    const query = filter.trim().toLowerCase();
    const visible = parsed.channels.filter(entry => !query || entry.name.toLowerCase().includes(query));
    const selectedCount = parsed.channels.filter(entry => selectedIds.has(entry.channelId)).length;

    return (
      <div className="wiz-stack">
        <div className="wiz-search-meta">
          <span>
            <strong>{plural(parsed.channels.length, 'channel')}</strong> found. Uncheck any you don&apos;t want.
          </span>
          <div className="wiz-row">
            <button
              type="button"
              className="wiz-skip"
              disabled={busy}
              onClick={() => setSelectedIds(new Set(parsed.channels.map(entry => entry.channelId)))}
            >
              All
            </button>
            <button
              type="button"
              className="wiz-skip"
              disabled={busy}
              onClick={() => setSelectedIds(new Set())}
            >
              None
            </button>
          </div>
        </div>
        {parsed.channels.length > 8 && (
          <input
            className="wiz-field"
            value={filter}
            placeholder="Filter channels"
            aria-label="Filter channels"
            onChange={event => setFilter(event.currentTarget.value)}
          />
        )}
        <div className="wiz-pick-list">
          {visible.map(entry => {
            const checked = selectedIds.has(entry.channelId);
            return (
              <label key={entry.channelId} className="wiz-pick-item">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={busy}
                  onChange={() => setSelectedIds(current => {
                    const next = new Set(current);
                    if (next.has(entry.channelId)) next.delete(entry.channelId);
                    else next.add(entry.channelId);
                    return next;
                  })}
                />
                <span>{entry.name}</span>
              </label>
            );
          })}
        </div>
        <div className="wiz-row">
          <button
            type="button"
            className="wiz-btn is-emphasis is-small"
            disabled={busy || selectedCount === 0}
            onClick={() => void importSelected()}
          >
            {busy ? 'Adding…' : `Add ${plural(selectedCount, 'channel')}`}
          </button>
          <button
            type="button"
            className="wiz-btn is-small is-ghost"
            disabled={busy}
            onClick={() => { setParsed(null); setError(null); }}
          >
            Cancel
          </button>
        </div>
        {error && <p className="wiz-error" role="alert">{error}</p>}
      </div>
    );
  }

  return (
    <div className="wiz-stack">
      <div
        className={`wiz-drop${dragging ? ' is-over' : ''}`}
        onDragOver={event => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => {
          event.preventDefault();
          setDragging(false);
          void choose(event.dataTransfer.files?.[0]);
        }}
      >
        <input
          ref={inputRef}
          id="wiz-youtube-csv"
          type="file"
          className="sr-only"
          accept=".csv,.zip,text/csv,application/zip,application/x-zip-compressed"
          disabled={busy}
          onChange={event => {
            void choose(event.currentTarget.files?.[0]);
            event.currentTarget.value = '';
          }}
        />
        <WizardIcon name="file" size={24} />
        {busy ? (
          <span>Reading file…</span>
        ) : (
          <>
            <span>Drop the file here</span>
            <button type="button" className="wiz-btn is-small" onClick={() => inputRef.current?.click()}>
              Choose a file
            </button>
          </>
        )}
      </div>
      {outcome && outcome.added === 0 && (
        <p className="wiz-fine">Every channel in that file is already in your library.</p>
      )}
      {error && <p className="wiz-error" role="alert">{error}</p>}
    </div>
  );
}

/** Single-row address/link lookup that adds via POST /sources without syncing yet (Finish collects it). */
function WizardAddressLookup({
  kind,
  placeholder,
  ariaLabel,
  connectors,
  onAdded,
}: {
  kind: 'rss' | 'podcast' | 'youtube';
  placeholder: string;
  ariaLabel: string;
  connectors: ConnectorInfo[];
  onAdded(source: PublicSource): Promise<void>;
}) {
  const [input, setInput] = useState('');
  const [plan, setPlan] = useState<ConnectionPlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [lastAdded, setLastAdded] = useState<string | null>(null);
  const [planning, runPlan] = useTask();
  const [adding, runAdd] = useTask();

  const known = (id: string, configured: boolean) =>
    connectors.flatMap(c => c.credentials).find(entry => entry.id === id)?.configured ?? configured;
  const missing = plan?.requirements.filter(req => req.required && !known(req.id, req.configured)) ?? [];

  const prepare = (value: string, nextKind: string) => void runPlan(async () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setInput(trimmed);
    setProblem(null);
    setLastAdded(null);
    try {
      const next = await api<ConnectionPlan>('/connections/plan', { method: 'POST', body: { input: trimmed, kind: nextKind } });
      if (next.source?.connectorId === 'x') {
        setPlan(null);
        setProblem('X accounts are set up later in Settings.');
        return;
      }
      if (next.source && next.source.connectorId !== kind) {
        setPlan(null);
        setProblem('That address belongs to a different type of source.');
        return;
      }
      setPlan(next);
    } catch (caught) {
      setPlan(null);
      setProblem((caught as Error).message);
    }
  });

  const add = () => void runAdd(async () => {
    if (!plan?.source || plan.source.connectorId !== kind) return;
    setProblem(null);
    try {
      const source = await api<PublicSource>('/sources', { method: 'POST', body: plan.source });
      await onAdded(source);
      setLastAdded(source.name);
      setInput('');
      setPlan(null);
    } catch (caught) {
      setProblem((caught as Error).message);
    }
  });

  return (
    <div className="wiz-stack">
      <form className="wiz-row" onSubmit={event => { event.preventDefault(); prepare(input, kind); }}>
        <input
          className="wiz-field"
          value={input}
          maxLength={2048}
          autoComplete="off"
          placeholder={placeholder}
          aria-label={ariaLabel}
          onChange={event => { setInput(event.currentTarget.value); setProblem(null); }}
        />
        <button type="submit" className="wiz-btn" disabled={planning || !input.trim()}>
          {planning ? 'Finding…' : 'Find'}
        </button>
      </form>
      {problem && <p className="wiz-error" role="alert">{problem}</p>}
      {lastAdded && (
        <p className="wiz-done-line">
          <WizardIcon name="check" size={16} />
          Added {lastAdded}.
        </p>
      )}
      {plan && (
        <div className="wiz-stack">
          {!plan.source && <p className="wiz-fine">{plan.message}</p>}
          {plan.choices && plan.choices.filter(choice => choice.kind === kind).length > 0 && (
            <div className="wiz-chips">
              {plan.choices.filter(choice => choice.kind === kind).map(choice => (
                <button
                  key={choice.input}
                  type="button"
                  disabled={planning}
                  onClick={() => prepare(choice.input, choice.kind)}
                >
                  {choice.label}
                </button>
              ))}
            </div>
          )}
          {plan.source && (
            <div className="wiz-result">
              <span className="wiz-result-lead">
                <WizardNameAvatar name={plan.source.name} />
                <span className="wiz-result-copy">
                  <b>{plan.source.name}</b>
                </span>
              </span>
              <button type="button" className="wiz-btn is-small is-emphasis" disabled={missing.length > 0 || adding} onClick={add}>
                {adding ? <><i className="wiz-spin" aria-hidden="true" />Adding…</> : <><WizardIcon name="plus" size={14} />Add</>}
              </button>
            </div>
          )}
          {missing.map(req => (
            <p key={req.id} className="wiz-fine">Needs {req.label} in Settings.</p>
          ))}
        </div>
      )}
    </div>
  );
}

/** Explicit-click Apple Podcasts search with full-card tappable tiles matching starter shows. */
function WizardPodcastSearch({
  onAdded,
  onRemoved,
}: {
  onAdded(source: PublicSource): Promise<void>;
  onRemoved(): Promise<void>;
}) {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [found, setFound] = useState<{ query: string; items: FeedSearchResult[]; error: string | null } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [wizardAdded, setWizardAdded] = useState<Record<string, string>>({});
  const [addError, setAddError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const search = async () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const req = ++requestRef.current;
    setSearching(true);
    setAddError(null);
    const suggestedCountry = windowCountry();
    try {
      const result = await api<DirectorySearchResult>('/directory/search', {
        method: 'POST',
        body: { query: trimmed, kind: 'podcast', ...(suggestedCountry ? { suggestedCountry } : {}) },
      });
      if (req === requestRef.current) setFound({ query: trimmed, items: result.items.slice(0, 9), error: null });
    } catch (caught) {
      if (req === requestRef.current) setFound({ query: trimmed, items: [], error: (caught as Error).message });
    } finally {
      if (req === requestRef.current) setSearching(false);
    }
  };

  const toggleShow = async (feed: FeedSearchResult) => {
    if (busyId) return;
    const wizardSourceId = wizardAdded[feed.id];
    if (feed.sourceId && !wizardSourceId) return;
    if (!wizardSourceId && !feed.feedUrl) return;

    setBusyId(feed.id);
    setAddError(null);
    try {
      if (wizardSourceId) {
        await api(`/sources/${encodeURIComponent(wizardSourceId)}/remove`, { method: 'POST', body: { removes: 0 } });
        setWizardAdded(current => {
          const copy = { ...current };
          delete copy[feed.id];
          return copy;
        });
        await onRemoved();
      } else {
        const outcome = await api<DirectoryAddResult>('/directory/add', {
          method: 'POST',
          body: { kind: 'podcast', feedUrl: feed.feedUrl },
        });
        if (outcome.status === 'refused') {
          setAddError(outcome.message);
          return;
        }
        setWizardAdded(current => ({ ...current, [feed.id]: outcome.source.id }));
        await onAdded(outcome.source);
      }
    } catch (caught) {
      setAddError((caught as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="wiz-search-card">
      <form className="wiz-row" onSubmit={event => { event.preventDefault(); void search(); }}>
        <input
          className="wiz-field"
          value={query}
          placeholder="Search for any podcast by name"
          aria-label="Search podcasts by name"
          onChange={event => setQuery(event.currentTarget.value)}
        />
        <button type="submit" className="wiz-btn is-emphasis" disabled={searching || !query.trim()}>
          {searching ? 'Searching…' : 'Search Apple Podcasts'}
        </button>
      </form>
      <div className="wiz-search-meta">
        <p className="wiz-fine">Searching sends the name to Apple.</p>
        {found && (
          <button
            type="button"
            className="wiz-skip"
            onClick={() => { setFound(null); setQuery(''); setAddError(null); }}
          >
            Clear results
          </button>
        )}
      </div>
      {addError && <p className="wiz-error" role="alert">{addError}</p>}
      {found?.error && <p className="wiz-error" role="alert">{found.error}</p>}
      {found && !found.error && found.items.length === 0 && (
        <p className="wiz-fine">Nothing found for &ldquo;{found.query}&rdquo;. Try another name, or paste its address below.</p>
      )}
      {found && found.items.length > 0 && (
        <div className="wiz-tiles">
          {found.items.map(feed => {
            const on = Boolean(wizardAdded[feed.id] || feed.sourceId);
            const preExisting = Boolean(feed.sourceId && !wizardAdded[feed.id]);
            const unavailable = !on && !feed.feedUrl;
            const busy = busyId === feed.id;
            const subtitle = unavailable
              ? 'No public feed'
              : [feed.author, feed.genre].filter(Boolean).join(' · ') || 'Podcast';
            return (
              <button
                key={feed.id}
                type="button"
                className="wiz-tile"
                aria-pressed={on}
                disabled={busy || preExisting || unavailable}
                onClick={() => void toggleShow(feed)}
              >
                <WizardNameAvatar name={feed.name} />
                <span>
                  <b>{feed.name}</b>
                  <small>{subtitle}</small>
                </span>
                <span className="wiz-plus">
                  {busy ? <i className="wiz-spin" aria-hidden="true" /> : <WizardIcon name={on ? 'check' : 'plus'} size={15} />}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function PickContentStep({
  kind,
  catalog,
  connectors,
  wizardCatalogSources,
  onCatalogAdded,
  onCatalogRemoved,
  onChanged,
  onImporting,
}: {
  kind: ContentKind;
  catalog: Catalog | null;
  connectors: ConnectorInfo[];
  /** Maps catalog entry ID -> source ID for tiles tapped during this wizard session (allows undo tap). */
  wizardCatalogSources: Readonly<Record<string, string>>;
  onCatalogAdded(entryId: string, source: PublicSource): void;
  onCatalogRemoved(entryId: string, sourceId: string): void;
  onChanged(): Promise<void>;
  onImporting(importing: boolean): void;
}) {
  const { fail } = useApp();
  const [topic, setTopic] = useState('All');
  const [busyId, setBusyId] = useState<string | null>(null);
  const meta = KIND_META[kind];

  useEffect(() => { setTopic('All'); }, [kind]);

  const websiteSections = useMemo(
    () => (catalog?.sections ?? []).filter(sec => WEBSITE_SECTION_IDS.has(sec.id) || sec.items.some(item => item.connectorId === 'rss')),
    [catalog],
  );

  const topics = useMemo(() => {
    if (kind !== 'websites') return null;
    const names = websiteSections.filter(sec => sec.items.some(item => item.connectorId === 'rss')).map(sec => sec.title);
    return names.length > 1 ? ['All', ...names] : null;
  }, [kind, websiteSections]);

  const entries = useMemo<CatalogEntry[]>(() => {
    if (!catalog) return [];
    if (kind === 'websites') {
      return websiteSections
        .filter(sec => topic === 'All' || sec.title === topic)
        .flatMap(sec => sec.items.filter(item => item.connectorId === 'rss'));
    }
    const secId = kind === 'podcasts' ? 'podcasts' : 'youtube';
    const targetConnector = connectorFor(kind);
    return (catalog.sections.find(sec => sec.id === secId)?.items ?? []).filter(item => item.connectorId === targetConnector);
  }, [catalog, kind, topic, websiteSections]);

  const toggleTile = async (entry: CatalogEntry) => {
    if (busyId) return;
    const wizardSourceId = wizardCatalogSources[entry.id];
    // Pre-existing library source (not added during this wizard): leave untouched.
    if (entry.added && !wizardSourceId) return;

    setBusyId(entry.id);
    try {
      if (wizardSourceId) {
        await api(`/sources/${encodeURIComponent(wizardSourceId)}/remove`, { method: 'POST', body: { removes: 0 } });
        onCatalogRemoved(entry.id, wizardSourceId);
      } else {
        const source = await api<PublicSource>('/sources', {
          method: 'POST',
          body: { connectorId: entry.connectorId, name: entry.name, config: entry.config },
        });
        onCatalogAdded(entry.id, source);
      }
      await onChanged();
    } catch (error) {
      fail(error);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="wiz-col is-wide">
      <span className="wiz-badge"><KindIcon kind={kind} size={26} /></span>
      <h1>{meta.title}</h1>
      <p className="wiz-lede">{meta.lede}</p>

      {topics && (
        <div className="wiz-chips" role="group" aria-label="Topic">
          {topics.map(label => (
            <button
              key={label}
              type="button"
              aria-pressed={topic === label}
              onClick={() => setTopic(label)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {kind === 'podcasts' && (
        <WizardPodcastSearch
          onAdded={async () => { await onChanged(); }}
          onRemoved={async () => { await onChanged(); }}
        />
      )}

      {entries.length > 0 && (
        <div className="wiz-tiles">
          {entries.map(entry => {
            const on = Boolean(wizardCatalogSources[entry.id] || entry.added);
            const preExisting = Boolean(entry.added && !wizardCatalogSources[entry.id]);
            const busy = busyId === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                className="wiz-tile"
                aria-pressed={on}
                disabled={busy || preExisting}
                onClick={() => void toggleTile(entry)}
              >
                <WizardTileAvatar entry={entry} />
                <span>
                  <b>{entry.name}</b>
                  <small>{entry.description}</small>
                </span>
                <span className="wiz-plus">
                  {busy ? <i className="wiz-spin" aria-hidden="true" /> : <WizardIcon name={on ? 'check' : 'plus'} size={15} />}
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="wiz-more">
        {kind === 'websites' && (
          <>
            <details>
              <summary>Moving from another reader app? Bring your list</summary>
              <div className="wiz-body">
                <p>Most reader apps can save your list as a file. Look for Export in that app&apos;s settings.</p>
                <WizardFeedFileImport id="wiz-websites-file" kind="websites" onChanged={onChanged} onImporting={onImporting} />
              </div>
            </details>
            <details>
              <summary>Add a site by its address</summary>
              <div className="wiz-body">
                <WizardAddressLookup
                  kind="rss"
                  placeholder="example.com"
                  ariaLabel="Website address"
                  connectors={connectors}
                  onAdded={async () => { await onChanged(); }}
                />
              </div>
            </details>
          </>
        )}

        {kind === 'podcasts' && (
          <>
            <details>
              <summary>Moving from another podcast app? Bring your list</summary>
              <div className="wiz-body">
                <p>Overcast, Pocket Casts, and most other apps can save your shows as a file. Look for Export in that app&apos;s settings.</p>
                <WizardFeedFileImport id="wiz-podcasts-file" kind="podcasts" onChanged={onChanged} onImporting={onImporting} />
              </div>
            </details>
            <details>
              <summary>Add a show by its address</summary>
              <div className="wiz-body">
                <WizardAddressLookup
                  kind="podcast"
                  placeholder="https://example.com/podcast.xml"
                  ariaLabel="Podcast feed address"
                  connectors={connectors}
                  onAdded={async () => { await onChanged(); }}
                />
              </div>
            </details>
          </>
        )}

        {kind === 'youtube' && (
          <>
            <details>
              <summary>Bring all your YouTube subscriptions</summary>
              <div className="wiz-body">
                <p>Google usually takes a few minutes to email your download link. You can start the export now, finish setup, and drop the Takeout <code>.zip</code> (or <code>subscriptions.csv</code>) later in Settings &rarr; YouTube once the email arrives.</p>
                <div className="wiz-steps3">
                  <div>
                    <b>1</b>
                    <span>Open Google Takeout (YouTube only). Sign in to your Google account if asked.</span>
                    <TakeoutOpenButtons />
                  </div>
                  <div>
                    <b>2</b>
                    <span>Click <strong>All YouTube data included</strong>, click <strong>Deselect all</strong>, check only <strong>subscriptions</strong>, then click <strong>Next step</strong> and <strong>Create export</strong>.</span>
                  </div>
                  <div>
                    <b>3</b>
                    <span>Wait a few minutes for Google&apos;s email, download the <code>.zip</code>, and drop it right below (no need to unzip).</span>
                  </div>
                </div>
                <WizardYouTubeFileImport onChanged={onChanged} onImporting={onImporting} />
              </div>
            </details>
            <details>
              <summary>Add a channel by its link</summary>
              <div className="wiz-body">
                <WizardAddressLookup
                  kind="youtube"
                  placeholder="youtube.com/channel/UC..."
                  ariaLabel="Channel link or ID"
                  connectors={connectors}
                  onAdded={async () => { await onChanged(); }}
                />
                <p className="wiz-fine">Paste a channel URL or UC channel ID. Looking up @handles requires connecting YouTube in Settings later.</p>
              </div>
            </details>
          </>
        )}
      </div>
    </div>
  );
}
