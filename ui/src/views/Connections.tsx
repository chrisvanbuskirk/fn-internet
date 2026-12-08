import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Asterisk, AudioLines, Check, ChevronDown, ChevronRight, CircleSlash2, Compass, Flame, Globe, KeyRound, Languages, MonitorPlay, Plus, RefreshCw, Search, Speech, SquareTerminal, X as Close } from 'lucide-react';
import { api, apiBase } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { plainNote } from '../lib/keys.ts';
import { DIRECTORY_SEARCH_EVENT, takeDirectorySearch, windowCountry } from '../lib/directory-search.ts';
import { couldBeAddress } from '../lib/links.ts';
import { dateText, moment, monogram, plural, refreshedText, tone } from '../lib/format.ts';
import { native } from '../lib/native.ts';
import type { Account, AgentCliReport, AgentCliStatus, BlueskyStatus, Catalog, CatalogEntry, ConnectionPlan, ConnectorInfo, DirectoryAddResult, DirectorySearchChange, DirectorySearchResult, DirectoryTopResult, FeedSearchResult, HostSettings, KeyCheck, KeyProvider, MastodonStatus, OnlineDirectory, PublicSource, SyncResult } from '../lib/types.ts';
import { BlueskyGlyph, MastodonGlyph, XGlyph, YouTubeGlyph } from '../components/glyphs.tsx';
import { ActionRow, DisclosureRow, LinkRow, Row, Section, StatusRow } from '../components/form.tsx';
import { FeedSubscriptions } from '../components/FeedSubscriptions.tsx';
import { CopyValue, ExternalLink, Field, SearchBox } from '../components/ui.tsx';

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

/** A connection in the list. Clicking anywhere on it opens its own page. */
function ConnectionRow({ href, tile, name, description, problem, paused }: { href: string; tile: ReactNode; name: string; description: string; problem?: boolean; paused?: boolean }) {
  return (
    <li>
      <a className="dir-row dir-link" href={href}>
        {tile}
        <div className="dir-copy"><strong>{name}</strong><span className={problem ? 'error-text' : undefined}>{description}</span></div>
        <div className="dir-trailing">{paused && <span className="tag">Paused</span>}<ChevronRight size={15} aria-hidden="true" /></div>
      </a>
    </li>
  );
}

function SourceRows({ title, connectorId, section, matches }: { title: string; connectorId: string; section: string; matches(text: string): boolean }) {
  const { sources } = useApp();
  const rows = sources.filter(source => source.connectorId === connectorId && matches(source.name));
  if (!rows.length) return null;
  return (
    <section className="dir-section">
      <h2><a className="dir-more" href={`#connection/${section}`}>{title}<ChevronRight size={16} /></a></h2>
      <ul className="dir-grid">
        {rows.map(source => <ConnectionRow key={source.id} href={`#connection/source/${encodeURIComponent(source.id)}?from=${section}`} tile={<span className={`tile tile-letters tone-${tone(source.name)}`} aria-hidden="true">{monogram(source.name)}</span>} name={source.name} description={source.lastError ? 'Last refresh failed' : refreshedText(source.lastSyncedAt)} problem={Boolean(source.lastError)} paused={!source.enabled} />)}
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
  const { announce, loadStatus, loadSources, navigate, sources } = useApp();
  const [busy, run] = useTask();
  const existing = entry.added ? sources.find(source => source.connectorId === entry.connectorId && source.name === entry.name) : undefined;
  return (
    <DirectoryRow tile={<Tile entry={entry} />} name={entry.name} description={entry.description} onOpen={existing ? () => navigate(`connection/source/${encodeURIComponent(existing.id)}`) : undefined} trailing={entry.added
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
  const { announce, navigate, sources } = useApp();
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
    <DirectoryRow tile={tile} name={feed.name} description={problem ?? details} wrap={problem !== null} onOpen={added && sourceId ? () => navigate(`connection/source/${encodeURIComponent(sourceId)}?from=${kind === 'podcast' ? 'podcasts' : 'youtube'}`) : undefined} trailing={added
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

function toolSummary(tool: AgentCliStatus, apiKeySaved = false): string {
  if (tool.problem === 'not_found') return 'Not installed';
  if (tool.problem === 'configured_missing') return 'The chosen program was not found';
  if (tool.problem === 'not_runnable') return 'Installed, but it would not run';
  if (tool.problem === 'timed_out') return 'Installed, but it did not respond';
  const version = tool.version ? ` · ${tool.version}` : '';
  const update = tool.releases?.update?.reviewed ? ' · update available' : '';
  if (apiKeySaved) return `Using Anthropic API key${version}${update}`;
  if (tool.signedIn === false) return `Not signed in${version}`;
  if (tool.signedIn === null) return `Sign-in could not be read${version}`;
  const how = tool.method === 'apiKey' ? 'API key' : tool.plan ? `${tool.plan[0]!.toUpperCase()}${tool.plan.slice(1)} plan` : tool.method === 'subscription' ? 'Subscription' : '';
  return `Signed in${how ? ` · ${how}` : ''}${version}${update}`;
}

const INSTALLED_BY: Record<NonNullable<AgentCliStatus['installedBy']>, (name: string) => string> = {
  npm: () => 'with npm', native: name => `with ${name}'s installer`, homebrew: () => 'with Homebrew',
};

/** What the app knows about a version: checked is the owner's real-model check, reviewed the review that asks no model. */
const knownText = (state: { reviewed: boolean; checked?: boolean }) => state.checked ? 'checked' : state.reviewed ? 'reviewed' : 'not reviewed';

/** The installed version, the newest release, and the command to update. It decides nothing. */
function ToolVersions({ tool }: { tool: AgentCliStatus }) {
  if (!tool.installed || !tool.version) return null;
  const { releases } = tool;
  const how = tool.installedBy ? `, ${INSTALLED_BY[tool.installedBy](tool.name)}` : '';
  const update = releases?.update;
  const newest = releases?.newest;
  const updateNote = !update ? null
    : !update.command ? `Install ${update.version} the same way you installed ${tool.name}.`
      : !update.pinned ? `Homebrew installs its own newest version of ${tool.name}.`
        : !update.reviewed ? `fn internet hasn't reviewed ${update.version} yet, so the agent may stop before answering until it has.` : null;
  return (
    <>
      {tool.broken && <p className="error-text" role="alert">{tool.name} {tool.version} doesn't work with this version of fn internet. {tool.broken.reason} Update {tool.name} to {tool.broken.below} or newer.</p>}
      <Row label="Installed">{tool.version}{how} · {knownText(tool)}</Row>
      {newest && <Row label="Newest">{newest.version === tool.version ? `${newest.version}, the one you have` : `${newest.version}, released ${dateText(newest.publishedAt)} · ${knownText(newest)}`}</Row>}
      {update?.command && <Row label="Update" stacked hint={updateNote}><CopyValue value={update.command} label={`${tool.name} update command`} /></Row>}
      {update && !update.command && <Row label="Update" hint={updateNote}>{update.version}</Row>}
      {releases?.problem && <p className="hint">{releases.problem}</p>}
      {!releases && <p className="hint">Not checked for newer releases yet. <strong>Check again</strong> looks at npm's public list of {tool.name} releases and installs nothing. When the app refreshes on a schedule, it also looks once a day.</p>}
    </>
  );
}

function ToolTile({ id }: { id: AgentCliStatus['id'] }) {
  if (id === 'claude') return <span className="tile tile-glyph tile-claude" aria-hidden="true"><Asterisk size={22} /></span>;
  if (id === 'grok') return <span className="tile tile-glyph tile-grok" aria-hidden="true"><CircleSlash2 size={20} /></span>;
  return <span className="tile tile-glyph tile-codex" aria-hidden="true"><SquareTerminal size={20} /></span>;
}

const KEY_ICONS: Record<string, ReactNode> = { anthropic: <Asterisk size={22} />, brave: <Search size={19} />, firecrawl: <Flame size={19} />, perplexity: <Compass size={19} />, elevenlabs: <AudioLines size={19} />, openai: <Languages size={19} />, xai: <Speech size={19} /> };

function KeyTile({ id }: { id: string }) {
  return <span className={`tile tile-glyph tile-${id}`} aria-hidden="true">{KEY_ICONS[id] ?? <KeyRound size={19} />}</span>;
}

function Providers({ report, tools, keys, busy, onRefresh, onOpen, onOpenKey }: { report: AgentCliReport; tools: AgentCliStatus[]; keys: KeyProvider[]; busy: boolean; onRefresh(): void; onOpen(id: AgentCliStatus['id']): void; onOpenKey(id: string): void }) {
  return (
    <section className="dir-section">
      <div className="dir-head">
        <h2>Providers</h2>
        <div className="dir-head-tools">
          {report.checkedAt && <span className="hint">Checked {moment(report.checkedAt)}</span>}
          <button type="button" className="icon-btn" disabled={busy} title="Check again" aria-label="Check agent tools again" onClick={onRefresh}><RefreshCw size={14} className={busy ? 'spinning' : ''} /></button>
        </div>
      </div>
      <p className="hint dir-note">Claude Code, Codex, and Grok Build run the on-board agent with their own sign-in (or an Anthropic API key for Claude Code), and fn internet never handles your login. The others use an API key you add.</p>
      <ul className="dir-grid">
        {tools.map(tool => {
          const keyed = tool.id === 'claude' && tool.installed && !tool.problem && Boolean(keys.find(provider => provider.id === 'anthropic')?.configured);
          return <DirectoryRow key={tool.id} tile={<ToolTile id={tool.id} />} name={tool.name} description={toolSummary(tool, keyed)} onOpen={() => onOpen(tool.id)} trailing={keyed
            ? <button type="button" className="dir-added dir-added-button" onClick={() => onOpen(tool.id)}><Check size={14} />API key</button>
            : tool.signedIn
              ? <button type="button" className="dir-added dir-added-button" onClick={() => onOpen(tool.id)}><Check size={14} />Signed in</button>
              : <button type="button" className="btn" onClick={() => onOpen(tool.id)}>Set up</button>} />;
        })}
        {keys.map(provider => <DirectoryRow key={provider.id} tile={<KeyTile id={provider.id} />} name={provider.name} description={provider.unreadable ? 'The saved key can’t be read' : provider.description} onOpen={() => onOpenKey(provider.id)} trailing={provider.configured
          ? <button type="button" className="dir-added dir-added-button" onClick={() => onOpenKey(provider.id)}><Check size={14} />Key saved</button>
          : <button type="button" className="btn" onClick={() => onOpenKey(provider.id)}>{provider.unreadable ? 'Fix key' : 'Add key'}</button>} />)}
      </ul>
    </section>
  );
}

// What each answer means for the dot beside it. A key that may still work, when the company couldn't say, isn't a problem.
const CHECK_STATE: Record<KeyCheck['outcome'], 'on' | 'off' | 'problem'> = { works: 'on', refused: 'problem', no_credit: 'problem', limited: 'off', unavailable: 'off', unclear: 'off' };

function ProviderKey({ provider, onChanged }: { provider: KeyProvider; onChanged(): Promise<void> }) {
  const { announce, keys } = useApp();
  const [secret, setSecret] = useState('');
  const [busy, run] = useTask();
  const [testing, runTest] = useTask();
  // A check answers for the key saved when it ran, so a replaced or removed key doesn't keep its answer.
  const [check, setCheck] = useState<{ result: KeyCheck; key: string | undefined } | null>(null);
  const id = `provider-key-${provider.id}`;
  const path = `/credentials/${encodeURIComponent(provider.credentialId)}`;
  const remove = () => void run(async () => {
    await api(path, { method: 'DELETE' });
    await onChanged();
    announce(`${provider.name} key removed.`);
  });
  const test = () => void runTest(async () => {
    const result = await api<KeyCheck>(`/providers/${encodeURIComponent(provider.id)}/test`, { method: 'POST', body: {} });
    setCheck({ result, key: provider.updatedAt });
    announce(result.message);
  });
  const shown = check && provider.configured && !provider.unreadable && check.key === provider.updatedAt ? check.result : null;
  return (
    <>
      <Section footer={`${provider.description}. ${provider.use} ${provider.price}`}>
        <StatusRow state={provider.unreadable ? 'problem' : provider.configured ? 'on' : 'off'}>{provider.unreadable ? 'The saved key can’t be read. Remove it, then add it again.' : provider.configured ? `Key saved${provider.updatedAt ? ` ${moment(provider.updatedAt)}` : ''}` : 'No key yet'}</StatusRow>
        {shown && <StatusRow state={CHECK_STATE[shown.outcome]} hint={`Tested ${moment(shown.checkedAt)}`}>{shown.message}</StatusRow>}
        {provider.configured && !provider.unreadable && <ActionRow disabled={busy || testing} onClick={test} detail="Free">{testing ? 'Testing…' : shown ? 'Test again' : 'Test key'}</ActionRow>}
        {provider.unreadable && <ActionRow danger disabled={busy} onClick={remove}>Remove key</ActionRow>}
      </Section>
      {!provider.unreadable && <Section onSubmit={() => {
        const value = secret.trim();
        if (!value) return;
        void run(async () => {
          await api(path, { method: 'PUT', body: { secret: value } });
          setSecret('');
          await onChanged();
          announce(`${provider.name} key saved.`);
        });
      }}>
        <Field id={id} label={provider.configured ? 'Replacement key' : 'API key'} hint={`Saved on this computer. Never displayed again.${plainNote(keys)}`}><input id={id} type="password" value={secret} required minLength={8} maxLength={8192} autoComplete="new-password" onChange={event => setSecret(event.currentTarget.value)} /></Field>
        <ActionRow submit disabled={busy}>Save key</ActionRow>
        <LinkRow url={provider.setupUrl}>Get a key</LinkRow>
      </Section>}
      {!provider.unreadable && provider.configured && <Section><ActionRow danger disabled={busy} onClick={remove}>Remove key</ActionRow></Section>}
    </>
  );
}

function ToolSetup({ tool, checkedAt, busy, onRefresh, anthropicKey, onOpenAnthropicKey }: { tool: AgentCliStatus; checkedAt: string | null; busy: boolean; onRefresh(): void; anthropicKey?: KeyProvider | undefined; onOpenAnthropicKey?: (() => void) | undefined }) {
  const { announce } = useApp();
  const [settings, setSettings] = useState<HostSettings | null>(null);
  const [path, setPath] = useState('');
  const [saving, save] = useTask();
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { void native.getSettings().then(next => { setSettings(next); setPath(next.agentCliPaths[tool.id] ?? ''); }); }, [tool.id]);
  const chosen = settings?.agentCliPaths[tool.id] ?? '';
  const apply = (value: string) => save(async () => {
    setProblem(null);
    try {
      const next = await native.updateSettings({ agentCliPaths: { ...settings!.agentCliPaths, [tool.id]: value.trim() || null } });
      setSettings(next);
      setPath(next.agentCliPaths[tool.id] ?? '');
      announce(`${tool.name} program saved. The server is restarting.`);
    } catch (error) { setProblem(typeof error === 'string' ? error : 'That program could not be saved.'); }
  });
  return (
    <>
      <Section>
        <StatusRow state={tool.signedIn || (tool.id === 'claude' && tool.installed && !tool.problem && anthropicKey?.configured) ? 'on' : tool.problem ? 'problem' : 'off'}>{toolSummary(tool, tool.id === 'claude' && tool.installed && !tool.problem && Boolean(anthropicKey?.configured))}</StatusRow>
        {tool.problem === 'not_found' && <p className="hint">Install {tool.name}, sign in from a terminal, and come back. If it is already installed somewhere unusual, choose the program below.</p>}
        {tool.problem === 'not_found' && <LinkRow url={tool.installUrl}>Install {tool.name}</LinkRow>}
        {tool.installed && !tool.signedIn && !tool.problem && <p className="hint">Run this in a terminal, then come back. fn internet never sees your login.</p>}
        {!tool.signedIn && <Row label="Sign in" stacked><CopyValue value={tool.loginCommand} label={`${tool.name} sign-in command`} /></Row>}
        {tool.id === 'claude' && onOpenAnthropicKey && (
          <ActionRow icon={KeyRound} onClick={onOpenAnthropicKey} detail={anthropicKey?.configured ? 'Key saved' : 'Optional'}>
            {anthropicKey?.configured ? 'Manage Anthropic API key' : 'Use an Anthropic API key instead'}
          </ActionRow>
        )}
        <ToolVersions tool={tool} />
        {tool.path && <Row label={tool.pathSource === 'configured' ? 'Chosen program' : 'Found program'} stacked><code className="path">{tool.path}</code></Row>}
        <ActionRow disabled={busy} onClick={onRefresh} detail={checkedAt && `Checked ${moment(checkedAt)}`}>{busy ? 'Checking…' : 'Check again'}</ActionRow>
      </Section>
      <Section>
        <DisclosureRow summary="Choose the program yourself" open={Boolean(chosen) || tool.problem === 'configured_missing'}>
          <form className="form-sub" onSubmit={event => {
            event.preventDefault();
            // A button that ignores a click looks broken, so it always answers.
            const needed = !path.trim() ? `Enter the full path to ${tool.name}.` : path.trim() === chosen ? 'That is already the chosen program.' : null;
            setProblem(needed);
            if (!needed) void apply(path);
          }}>
            <Field id={`tool-path-${tool.id}`} label="Full path" hint={`For example, /usr/local/bin/${tool.id}. Saving restarts the server, which cancels an account sign-in in progress.`}><input id={`tool-path-${tool.id}`} value={path} maxLength={4096} autoComplete="off" spellCheck={false} onChange={event => { setPath(event.currentTarget.value); setProblem(null); }} /></Field>
            {problem && <p className="error-text" role="alert">{problem}</p>}
            <ActionRow submit disabled={saving || !settings}>{saving ? 'Saving…' : 'Save'}</ActionRow>
            {chosen && <ActionRow disabled={saving} onClick={() => void apply('')}>Find it automatically</ActionRow>}
          </form>
        </DisclosureRow>
      </Section>
    </>
  );
}

const PREVIEW_ROWS = 6;
type Modal = { type: 'feeds' } | { type: 'add'; kind: string; input: string } | { type: 'tool'; id: AgentCliStatus['id'] } | { type: 'provider'; id: string };

export function Connections() {
  const { epoch, fail, sources, navigate, loadStatus, loadSources } = useApp();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [bluesky, setBluesky] = useState<BlueskyStatus | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [mastodon, setMastodon] = useState<MastodonStatus | null>(null);
  const [keyProviders, setKeyProviders] = useState<KeyProvider[]>([]);
  // Someone with connections mostly comes here to look after them.
  const [tab, setTab] = useState<'discover' | 'connected'>(() => sources.length ? 'connected' : 'discover');
  const [chip, setChip] = useState('all');
  const [query, setQuery] = useState('');
  const [modal, setModal] = useState<Modal | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [agents, setAgents] = useState<AgentCliReport | null>(null);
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
  const [checkingAgents, checkAgents] = useTask();
  const refreshAgents = useCallback(() => checkAgents(async () => setAgents(await api<AgentCliReport>('/agent-clis/refresh', { method: 'POST', body: {} }))), [checkAgents]);
  const load = useCallback(async () => {
    // Trouble with one key shouldn't stop the rest of the page.
    const providers = api<{ items: KeyProvider[] }>('/providers').then(rows => setKeyProviders(rows.items)).catch(fail);
    // On its own, so that trouble with an account doesn't take the directory and its search away.
    const directory = api<Catalog>('/catalog').then(setCatalog).catch(fail);
    try {
      const [accountRows, known, blue, toot] = await Promise.all([
        api<{ items: Account[] }>('/accounts'), api<{ items: ConnectorInfo[] }>('/connectors'), api<BlueskyStatus>('/bluesky/connection'), api<MastodonStatus>('/mastodon/connection'),
      ]);
      setAccounts(accountRows.items); setConnectors(known.items); setBluesky(blue); setMastodon(toot);
    } catch (error) { fail(error); }
    await Promise.all([providers, directory]);
  }, [fail]);
  useEffect(() => {
    void load();
    // Detection can take a few seconds, so it never holds up the directory.
    void api<AgentCliReport>('/agent-clis').then(setAgents).catch(fail);
    // Account consent finishes in the browser and tool sign-in in a terminal, so catch up on return.
    const onFocus = () => {
      void load();
      setAgents(current => {
        if (current?.items.some(tool => !tool.signedIn)) void api<AgentCliReport>('/agent-clis/refresh', { method: 'POST', body: {} }).then(setAgents).catch(() => {});
        return current;
      });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [fail, load, epoch]);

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
  const xAccount = accounts?.find(row => row.provider === 'x');
  const youtubeAccount = accounts?.find(row => row.provider === 'youtube');
  const count = (connectorId: string, noun: string) => plural(sources.filter(source => source.connectorId === connectorId).length, noun);
  const has = (connectorId: string) => sources.some(source => source.connectorId === connectorId);
  const allAccounts = [
    { id: 'x', name: 'X', description: 'The people you follow', status: xAccount?.connected ? `@${xAccount.account?.username ?? 'connected'} · ${count('x', 'person').replace('persons', 'people')}` : 'Not connected', tile: <span className="tile tile-glyph tile-x"><XGlyph size={18} /></span>, connected: Boolean(xAccount?.connected) },
    { id: 'youtube', name: 'YouTube', description: 'Your channel subscriptions', status: youtubeAccount?.connected ? `${youtubeAccount.account?.name ?? 'Connected'} · ${count('youtube', 'channel')}` : count('youtube', 'channel'), tile: <span className="tile tile-glyph tile-youtube"><YouTubeGlyph size={20} /></span>, connected: Boolean(youtubeAccount?.connected) },
    { id: 'bluesky', name: 'Bluesky', description: 'Public follows, no password needed', status: bluesky?.connected ? `@${bluesky.account?.username} · ${count('bluesky', 'person').replace('persons', 'people')}` : 'Not connected', tile: <span className="tile tile-glyph tile-bluesky"><BlueskyGlyph size={19} /></span>, connected: Boolean(bluesky?.connected) },
    { id: 'mastodon', name: 'Mastodon', description: 'The people you follow, with your own access token', status: mastodon?.connected ? `@${mastodon.account?.username} · ${count('mastodon', 'person').replace('persons', 'people')}` : 'Not connected', tile: <span className="tile tile-glyph tile-mastodon"><MastodonGlyph size={18} /></span>, connected: Boolean(mastodon?.connected) },
  ];
  const accountRows = allAccounts.filter(row => matches(`${row.name} ${row.description}`));
  // Connected means it's connected, or something was added there by hand. The rest is in Discover.
  const isActive = (row: { id: string; connected: boolean }) => row.connected || has(row.id);
  const sections = useMemo(() => (catalog?.sections ?? []).map(section => ({ ...section, items: section.items.filter(item => matches(`${item.name} ${item.description}`)) })).filter(section => section.items.length), [catalog, needle]);
  const chips = [['all', 'All'], ['accounts', 'Accounts'], ['providers', 'Providers'], ...(catalog?.sections ?? []).map(section => [section.id, section.title])] as [string, string][];
  const showAccounts = (chip === 'all' || chip === 'accounts') && accountRows.length > 0;
  // Providers are looked after on the computer running the app, like the programs they sit beside.
  const shownTools = agents?.available ? agents.items.filter(tool => matches(tool.name)) : [];
  const shownKeys = agents?.available ? keyProviders.filter(provider => matches(`${provider.name} ${provider.description}`)) : [];
  const savedKeys = agents?.available ? keyProviders.filter(provider => provider.configured || provider.unreadable) : [];
  const providerMatches = shownTools.length > 0 || shownKeys.length > 0;
  const showProviders = (chip === 'all' || chip === 'providers') && providerMatches;
  const openTool = agents?.items.find(tool => modal?.type === 'tool' && tool.id === modal.id);
  const openKey = keyProviders.find(provider => modal?.type === 'provider' && provider.id === modal.id);
  const shownSections = chip === 'all' ? sections : sections.filter(section => section.id === chip);
  // Each account counts once, however many people it follows, and so does each show, website, and key.
  const connectedCount = allAccounts.filter(isActive).length + savedKeys.length + sources.filter(source => source.connectorId === 'podcast' || source.connectorId === 'rss').length;
  const activeRows = accountRows.filter(isActive);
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
          <p>Add the websites, shows, channels, and people you want to read.</p>
        </div>
        <div className="directory-tools">
          <SearchBox value={query} onChange={setQuery} onSubmit={() => { if (query.trim() && !sections.length && !accountRows.length && !providerMatches) startAdd('', query.trim()); }} placeholder="Search or paste an address" />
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
            {showAccounts && (
              <section className="dir-section">
                <h2>Accounts</h2>
                <ul className="dir-grid">
                  {accountRows.map(row => <DirectoryRow key={row.id} tile={row.tile} name={row.name} description={row.description} onOpen={() => navigate(`connection/${row.id}`)} trailing={row.connected
                    ? <button type="button" className="dir-added dir-added-button" onClick={() => navigate(`connection/${row.id}`)}><Check size={14} />Connected</button>
                    : <button type="button" className="btn" onClick={() => navigate(`connection/${row.id}`)}>Connect</button>} />)}
                </ul>
              </section>
            )}
            {showProviders && agents && <Providers report={agents} tools={shownTools} keys={shownKeys} busy={checkingAgents} onRefresh={() => void refreshAgents()} onOpen={id => setModal({ type: 'tool', id })} onOpenKey={id => setModal({ type: 'provider', id })} />}
            {topShows && <TopShows directory={topShows} chart={chart} onChoose={genre => void chooseChart(topShows.kind, genre)} sourceFor={sourceFor} onAdded={feedAdded} />}
            {chip !== 'accounts' && shownSections.map(section => (
              <section key={section.id} className="dir-section">
                {chip === 'all' && section.items.length > PREVIEW_ROWS && !needle
                  ? <h2><button type="button" className="dir-more" onClick={() => setChip(section.id)}>{section.title}<ChevronRight size={16} /></button></h2>
                  : <h2>{section.title}</h2>}
                <ul className="dir-grid">
                  {(chip === 'all' && !needle ? section.items.slice(0, PREVIEW_ROWS) : section.items).map(entry => <CatalogRow key={entry.id} entry={entry} onAdded={load} />)}
                </ul>
              </section>
            ))}
            {chip !== 'accounts' && chip !== 'providers' && needle && !shownFound && !shownSections.length && !accountRows.length && !providerMatches && <p className="hint dir-none">{couldBeAddress(words) ? 'Nothing in the directory matches. Look it up above to add it by address.' : onlineSearches.length ? 'Nothing in the directory matches. Search online above, or paste its address.' : 'Nothing in the directory matches. Paste its address to add it.'}</p>}
          </>}

          {tab === 'connected' && <div className="connected">
            {accounts && !connectedCount && <p className="hint">Nothing is connected yet. Find something to add in Discover.</p>}
            {accounts && activeRows.length > 0 && (
              <section className="dir-section">
                <h2>Accounts</h2>
                <ul className="dir-grid">
                  {activeRows.map(row => <ConnectionRow key={row.id} href={`#connection/${row.id}`} tile={row.tile} name={row.name} description={row.status} />)}
                </ul>
              </section>
            )}
            <SourceRows title="Podcasts" connectorId="podcast" section="podcasts" matches={matches} />
            <SourceRows title="Websites" connectorId="rss" section="websites" matches={matches} />
            {agents?.available && (shownTools.length > 0 || savedKeys.some(provider => matches(provider.name))) && <Providers report={agents} tools={shownTools} keys={savedKeys.filter(provider => matches(provider.name))} busy={checkingAgents} onRefresh={() => void refreshAgents()} onOpen={id => setModal({ type: 'tool', id })} onOpenKey={id => setModal({ type: 'provider', id })} />}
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
      {modal?.type === 'tool' && openTool && <Sheet title={openTool.name} icon={<SquareTerminal size={16} />} form onClose={() => setModal(null)}><ToolSetup tool={openTool} checkedAt={agents?.checkedAt ?? null} busy={checkingAgents} onRefresh={() => void refreshAgents()} anthropicKey={keyProviders.find(provider => provider.id === 'anthropic')} onOpenAnthropicKey={openTool.id === 'claude' ? () => setModal({ type: 'provider', id: 'anthropic' }) : undefined} /></Sheet>}
      {modal?.type === 'provider' && openKey && <Sheet title={openKey.name} icon={<KeyRound size={16} />} form onClose={() => setModal(null)}><ProviderKey provider={openKey} onChanged={load} /></Sheet>}
    </div>
  );
}
