import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import {
  Activity, AudioLines, BookOpen, Check, ChevronRight, Clock, Compass, Download,
  Pause, Play, RefreshCw, Settings, SlidersHorizontal, Trash2,
} from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { monogram, refreshedText, tone } from '../lib/format.ts';
import { stopWords } from '../lib/people.ts';
import type { SettingsSection } from '../lib/settings-nav.ts';
import type { FullTextMode, PublicSource, SourceFetchTextResult } from '../lib/types.ts';
import { CollectionHistory } from './CollectionHistory.tsx';
import { PlaybackSettings } from './PlaybackSettings.tsx';
import { PodcastSettings } from './PodcastSettings.tsx';
import { RelatedPodcasts } from './RelatedPodcasts.tsx';
import { ActionRow, Row, Section, StatusRow } from './form.tsx';
import { TwoPaneModal } from './TwoPaneModal.tsx';
import { Field } from './ui.tsx';
import { Latest, SourceKeep, SourceOverview, SourceRefresh, SourceRemove } from '../views/ConnectionDetail.tsx';

type SourceTab = 'overview' | 'details' | 'schedule' | 'downloads' | 'playback' | 'related' | 'remove';

const CONNECTOR_LABELS: Record<string, string> = {
  rss: 'Website',
  podcast: 'Podcast',
  youtube: 'YouTube',
  x: 'X',
  bluesky: 'Bluesky',
  mastodon: 'Mastodon',
};

const SECTION_LINK: Record<string, { label: string; settings?: SettingsSection; connections?: 'connected' }> = {
  podcast: { label: 'Podcast settings', settings: 'podcasts' },
  youtube: { label: 'YouTube settings', settings: 'account-youtube' },
  x: { label: 'X settings', settings: 'account-x' },
  bluesky: { label: 'Bluesky settings', settings: 'account-bluesky' },
  mastodon: { label: 'Mastodon settings', settings: 'account-mastodon' },
  rss: { label: 'Connected websites', connections: 'connected' },
};

const TAB_META: Record<SourceTab, { title: string; description: string }> = {
  overview: { title: 'Overview', description: 'Status, recent items, and collection history' },
  details: { title: 'Details', description: 'Display name, sidebar folder, and daily selection priority' },
  schedule: { title: 'Refresh & Storage', description: 'Per-source refresh schedule and item retention rules' },
  downloads: { title: 'Downloads & Transcripts', description: 'Release alerts, download schedule, audio storage, and transcripts' },
  playback: { title: 'Playback', description: 'Speed, intro/outro skips, silence shortening, voice boost, and sponsors' },
  related: { title: 'Related shows', description: 'Publisher recommendations and shared hosts' },
  remove: { title: 'Remove', description: 'Remove this source from your library' },
};

const PAUSE_REASON_LABEL: Record<string, string> = {
  paywalled: 'Paused automatically: recent pages appear to require a subscription or sign-in.',
  blocked: 'Paused automatically: this site refused plain HTTP article requests.',
  no_text: 'Paused automatically: recent pages did not have readable article text beyond the feed summary.',
};

/**
 * Unified two-pane per-source settings modal matching SettingsModal and ConnectionsModal.
 * Stacks cleanly over the reader, Settings, or Connections without losing the view underneath.
 */
export function SourceSettingsSheet({ sourceId, error, onDismissError, onClose }: { sourceId: string; error: string | null; onDismissError(): void; onClose(): void }) {
  const { announce, bumpEpoch, loadSources, loadStatus, navigate, openConnections, openSettings, refreshSource, route, sources } = useApp();
  const titleId = useId();
  const [tab, setTab] = useState<SourceTab>('overview');
  const [busy, run] = useTask();
  const [refreshing, refresh] = useTask();
  const [fetchingFull, runFetchFull] = useTask();

  const source = sources.find(row => row.id === sourceId) ?? null;
  const isPodcast = source?.connectorId === 'podcast';

  const [name, setName] = useState(source?.name ?? '');
  const [weight, setWeight] = useState(source?.weight ?? 1);
  const [folder, setFolder] = useState(source?.folder ?? '');

  useEffect(() => {
    setTab('overview');
  }, [sourceId]);

  useEffect(() => {
    if (!source) return;
    setName(source.name);
    setWeight(source.weight);
    setFolder(source.folder ?? '');
  }, [source?.id, source?.name, source?.weight, source?.folder]);

  const folders = useMemo(
    () => [...new Set(sources.map(row => row.folder?.trim() ?? '').filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
    [sources],
  );

  const activeTab: SourceTab = !isPodcast && (tab === 'downloads' || tab === 'playback' || tab === 'related') ? 'overview' : tab;
  const meta = TAB_META[activeTab];

  const words = stopWords(source?.connectorId ?? '');
  const update = (changes: Partial<Pick<PublicSource, 'enabled' | 'name' | 'weight' | 'folder'>> & { fullTextMode?: FullTextMode }) => run(async () => {
    if (!source) return;
    await api(`/sources/${encodeURIComponent(source.id)}`, { method: 'PATCH', body: changes });
    await Promise.all([loadSources(), loadStatus()]);
    announce(changes.enabled === undefined ? 'Source updated.' : words.said(source.name, changes.enabled));
  });

  const fetchRecentFullText = () => runFetchFull(async () => {
    if (!source) return;
    const result = await api<SourceFetchTextResult>(`/sources/${encodeURIComponent(source.id)}/fetch-text`, { method: 'POST', body: {} });
    await Promise.all([loadSources(), loadStatus()]);
    bumpEpoch();
    if (result.attempted === 0) announce('Recent articles from this website already have full text.');
    else if (result.fetched > 0) announce(`Fetched full text for ${result.fetched} of ${result.attempted} recent articles.`);
    else announce('No full article text could be fetched for recent items on this site.');
  });

  const handleRemoved = () => {
    onClose();
    if (route.view === 'source' && route.sourceId === sourceId) {
      navigate('today', { replace: true });
    }
  };

  const navItem = (id: SourceTab, label: string, icon: ReactNode, danger = false) => {
    const active = activeTab === id;
    return (
      <button
        key={id}
        type="button"
        className={`settings-nav-item${active ? ' is-active' : ''}${danger ? ' is-danger' : ''}`}
        aria-current={active ? 'page' : undefined}
        onClick={() => setTab(id)}
      >
        <span className="settings-nav-icon" aria-hidden="true">{icon}</span>
        <span className="settings-nav-text">{label}</span>
      </button>
    );
  };

  const sectionLink = source ? SECTION_LINK[source.connectorId] : undefined;
  const alreadyReadingSource = route.view === 'source' && route.sourceId === sourceId;
  const sourceKind = source ? (CONNECTOR_LABELS[source.connectorId] ?? source.connectorId) : 'Source';
  const sourceState = !source ? 'Unavailable' : source.lastError ? 'Error' : source.enabled ? 'Active' : words.stopped;

  return (
    <TwoPaneModal
      titleId={titleId}
      className="settings-source-sheet"
      navLabel="Source settings sections"
      paneTitle={source ? meta.title : 'Source settings'}
      paneSubtitle={source ? (activeTab === 'overview' ? `${source.enabled ? '' : `${words.stopped} · `}${refreshedText(source.lastSyncedAt)}` : meta.description) : 'This source is no longer in your library.'}
      paneActions={source ? (
        <>
          {source.connectorId !== 'x' && (
            <button
              type="button"
              className="btn btn-small"
              disabled={refreshing}
              onClick={() => void refresh(async () => {
                await refreshSource(source.id, source.name);
                await loadSources();
              })}
            >
              <RefreshCw size={13} className={refreshing ? 'spinning' : ''} />Collect now
            </button>
          )}
          <button
            type="button"
            className="btn btn-small"
            disabled={busy}
            aria-pressed={words.person ? !source.enabled : undefined}
            onClick={() => void update({ enabled: !source.enabled })}
          >
            {words.person ? (source.enabled ? words.stop : <><Check size={13} />{words.resume}</>) : source.enabled ? <><Pause size={13} />{words.stop}</> : <><Play size={13} />{words.resume}</>}
          </button>
        </>
      ) : undefined}
      restoreFocus
      scrollResetKey={`${sourceId}:${activeTab}`}
      error={error}
      onClearError={onDismissError}
      onClose={onClose}
      nav={
        <>
          <div className="settings-nav-head">
            <div className="source-modal-identity">
              <span className={`tile tile-letters tone-${tone(source?.name ?? 'S')}`} aria-hidden="true">
                {monogram(source?.name ?? 'S')}
              </span>
              <div className="source-modal-copy">
                <h1 id={titleId} title={source?.name ?? 'Source settings'}>{source?.name ?? 'Source settings'}</h1>
                <p className={source?.lastError ? 'error-text' : 'hint'}>{sourceKind} · {sourceState}</p>
              </div>
            </div>
          </div>

          {source && (
            <div className="settings-nav-scroll">
              <div className="settings-nav-group">
                <p className="settings-nav-label">Source</p>
                {navItem('overview', 'Overview', <Activity size={15} />)}
                {navItem('details', 'Details', <SlidersHorizontal size={15} />)}
                {navItem('schedule', 'Refresh & Storage', <Clock size={15} />)}
              </div>

              {isPodcast && (
                <div className="settings-nav-group">
                  <p className="settings-nav-label">Podcast</p>
                  {navItem('downloads', 'Downloads & Transcripts', <Download size={15} />)}
                  {navItem('playback', 'Playback', <AudioLines size={15} />)}
                  {navItem('related', 'Related shows', <Compass size={15} />)}
                </div>
              )}

              <div className="settings-nav-group">
                <p className="settings-nav-label">Manage</p>
                {navItem('remove', 'Remove', <Trash2 size={15} />, true)}
              </div>

              {(!alreadyReadingSource || sectionLink) && (
                <div className="settings-nav-group">
                  <p className="settings-nav-label">Quick links</p>
                  {!alreadyReadingSource && (
                    <button type="button" className="settings-nav-item" onClick={() => { onClose(); navigate(`source/${encodeURIComponent(source.id)}`); }}>
                      <span className="settings-nav-icon" aria-hidden="true"><BookOpen size={15} /></span>
                      <span className="settings-nav-text">Open items</span>
                      <ChevronRight size={14} className="settings-nav-chevron" aria-hidden="true" />
                    </button>
                  )}
                  {sectionLink && (
                    <button
                      type="button"
                      className="settings-nav-item"
                      onClick={() => {
                        if (sectionLink.settings) openSettings(sectionLink.settings);
                        else if (sectionLink.connections) openConnections(sectionLink.connections);
                      }}
                    >
                      <span className="settings-nav-icon" aria-hidden="true"><Settings size={15} /></span>
                      <span className="settings-nav-text">{sectionLink.label}</span>
                      <ChevronRight size={14} className="settings-nav-chevron" aria-hidden="true" />
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      }
    >
      {!source ? (
        <p className="hint">This source is no longer in your library.</p>
      ) : activeTab === 'overview' ? (
        <>
          <SourceOverview source={source} />
          <Latest path={`/items?sourceId=${encodeURIComponent(source.id)}&limit=3`} read={`source/${encodeURIComponent(source.id)}`} onNavigate={onClose} />
          <CollectionHistory sourceId={source.id} collecting={refreshing} />
        </>
      ) : activeTab === 'details' ? (
        <>
          <Section
            title="Details"
            onSubmit={() => {
              const trimmed = name.trim();
              const cleanedFolder = folder.replace(/\s+/g, ' ').trim() || null;
              if (trimmed) {
                setName(trimmed);
                setFolder(cleanedFolder ?? '');
                void update({ name: trimmed, weight, folder: cleanedFolder });
              }
            }}
          >
            <Field id={`name-${source.id}`} label="Name">
              <input id={`name-${source.id}`} value={name} required maxLength={200} onChange={event => setName(event.currentTarget.value)} />
            </Field>
            {source.connectorId === 'rss' && (
              <Field id={`folder-${source.id}`} label="Folder" hint="Group websites together in the sidebar.">
                <input id={`folder-${source.id}`} list={`folders-${source.id}`} value={folder} maxLength={60} placeholder="None" onChange={event => setFolder(event.currentTarget.value)} />
                <datalist id={`folders-${source.id}`}>{folders.map(existing => <option key={existing} value={existing} />)}</datalist>
              </Field>
            )}
            <Row label="Priority (0–10)" htmlFor={`weight-${source.id}`}>
              <input id={`weight-${source.id}`} type="number" min={0} max={10} step={0.5} value={weight} required onChange={event => setWeight(Number(event.currentTarget.value))} />
            </Row>
            <ActionRow submit disabled={busy}>Save</ActionRow>
          </Section>
          {source.connectorId === 'rss' && (
            <Section
              title="Full articles"
              footer="When a public feed only includes a short summary, fn internet can politely fetch the article page over plain HTTP so you can read and listen without leaving the app. Paywalled or blocked sites are skipped automatically."
            >
              {source.fullText?.pausedReason && (
                <StatusRow state="problem" hint={PAUSE_REASON_LABEL[source.fullText.pausedReason]}>
                  Auto-fetch paused
                </StatusRow>
              )}
              <Row
                label="Fetch full text"
                htmlFor={`full-text-mode-${source.id}`}
                hint={source.fullText?.mode === 'off' ? 'Keep only what the RSS feed provides.' : source.fullText?.mode === 'on' ? 'Always try to fetch excerpt articles on refresh.' : 'Fetch excerpt articles automatically and pause if the site blocks or paywalls.'}
              >
                <select
                  id={`full-text-mode-${source.id}`}
                  value={source.fullText?.mode ?? 'auto'}
                  disabled={busy}
                  onChange={event => void update({ fullTextMode: event.currentTarget.value as FullTextMode })}
                >
                  <option value="auto">Automatic</option>
                  <option value="on">Always try</option>
                  <option value="off">Feed only</option>
                </select>
              </Row>
              <ActionRow disabled={fetchingFull || busy} onClick={() => void fetchRecentFullText()}>
                {fetchingFull ? 'Fetching recent articles…' : 'Fetch recent articles now'}
              </ActionRow>
            </Section>
          )}
        </>
      ) : activeTab === 'schedule' ? (
        <>
          <SourceRefresh sourceId={source.id} onNavigate={onClose} />
          <SourceKeep sourceId={source.id} onNavigate={onClose} />
        </>
      ) : activeTab === 'downloads' ? (
        <PodcastSettings key={source.id} sourceId={source.id} includeExtras={false} />
      ) : activeTab === 'playback' ? (
        <PlaybackSettings key={source.id} sourceId={source.id} />
      ) : activeTab === 'related' ? (
        <RelatedPodcasts key={`related-${source.id}`} sourceId={source.id} showEmpty />
      ) : (
        <SourceRemove sourceId={source.id} name={source.name} back="connections" onRemoved={handleRemoved} />
      )}
    </TwoPaneModal>
  );
}
