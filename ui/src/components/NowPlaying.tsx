import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, ListPlus, Pause, Play, X } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { ago } from '../lib/format.ts';
import { episodePath, usePodcastPlayback, usePodcastTime } from '../lib/podcast-playback.tsx';
import { audioTime, chapterCredit, elevenLabsEstimate, transcriptTiming, usesPublisher, type PodcastEpisode, type PodcastJob } from '../lib/podcasts.ts';
import { currentPassage, followPassage, transcriptTimeline } from '../lib/transcript-timeline.ts';
import { PlayingPassages } from './PlayingPassages.tsx';
import { PodcastAdBreaks } from './PodcastAdBreaks.tsx';
import { PodcastJobStatus } from './PodcastJobStatus.tsx';
import { PodcastPlayer } from './PodcastPlayer.tsx';

type Tab = 'queue' | 'transcript' | 'chapters';
const TABS: readonly [Tab, string][] = [['queue', 'Up Next'], ['transcript', 'Transcript'], ['chapters', 'Chapters']];

// The tab the column last showed, so opening it again from the bar goes back there.
let remembered: Tab = 'queue';
export const nowPlayingTab = (): Tab => remembered;

/**
 * Up Next, the transcript, and chapters, in a column of its own on the window's right edge, like the refresh and runs
 * panels. Only one of those columns shows at a time, so opening one closes the other.
 */
export function NowPlaying() {
  const p = usePodcastPlayback();
  const { panel: side, showPanel } = useApp();
  const { panel, setPanel } = p;
  const last = useRef({ side, panel });
  useEffect(() => {
    const before = last.current;
    last.current = { side, panel };
    if (side && panel && !before.panel) showPanel(null);
    else if (side && panel && !before.side) setPanel(null);
  }, [side, panel, showPanel, setPanel]);
  if (!panel) return null;
  if (panel !== 'passage') remembered = panel;
  const close = () => setPanel(null);

  if (panel === 'passage') return <aside className="now-playing" aria-label="Podcast passage">
    <div className="now-playing-top" data-tauri-drag-region><h2>Passage</h2><button type="button" className="icon-btn" aria-label="Close passage" onClick={close}><X size={15} /></button></div>
    {p.passage && <div className="now-playing-body now-playing-passage">
      <p className="now-playing-episode"><strong>{p.passage.item.title}</strong><small>{p.passage.item.sourceName}{p.passage.seconds !== null && ` · ${audioTime(p.passage.seconds)}`}</small></p>
      <PodcastPlayer key={p.passage.item.id} item={p.passage.item} startAt={p.passage.seconds ?? undefined} />
    </div>}
  </aside>;

  const count = p.queue?.items.length ?? 0;
  return <aside className="now-playing" aria-label={p.track ? 'Now Playing' : 'Up Next'}>
    <div className="now-playing-top" data-tauri-drag-region><h2>{p.track ? 'Now Playing' : 'Up Next'}</h2><button type="button" className="icon-btn" title="Close" aria-label="Close" onClick={close}><X size={15} /></button></div>
    <div className="segmented now-playing-tabs" role="group" aria-label="Show">
      {TABS.map(([id, label]) => <button key={id} type="button" aria-pressed={panel === id} disabled={id !== 'queue' && !p.track} onClick={() => setPanel(id)}>
        {label}{id === 'queue' && count > 0 && <span className="tab-count">{count}</span>}</button>)}
    </div>
    <div className="now-playing-body">
      {panel === 'queue' && <UpNext />}
      {panel === 'transcript' && <Transcript />}
      {panel === 'chapters' && <Chapters />}
    </div>
  </aside>;
}

function UpNext() {
  const p = usePodcastPlayback();
  const { announce, epoch, fail } = useApp();
  const [busy, run] = useTask();
  const [jobs, setJobs] = useState<PodcastJob[]>([]);
  const loadJobs = useCallback(() => api<{ items: PodcastJob[] }>('/podcasts/jobs').then(res => setJobs(res.items)), []);
  useEffect(() => { void loadJobs().catch(() => {}); }, [loadJobs, epoch, p.queue?.revision]);
  const activeRunning = jobs.some(job => !job.paused && (job.state === 'queued' || job.state === 'running'));
  const { refreshQueue } = p;
  useEffect(() => {
    if (!activeRunning) return;
    const timer = setInterval(() => {
      void loadJobs().catch(() => {});
      void refreshQueue().catch(() => {});
    }, 2000);
    return () => clearInterval(timer);
  }, [activeRunning, loadJobs, refreshQueue]);

  const rows = p.queue?.items ?? [];
  const queuedIds = useMemo(() => new Set(rows.map(row => row.id)), [rows]);
  const edit = (id: string, position?: number) => void run(() => p.change(position === undefined ? { action: 'remove', id } : { action: 'move', id, position }));
  const addToUpNext = (id: string, title: string) => void run(async () => {
    await p.change({ action: 'add', id });
    announce(`Added ${title} to Up Next.`);
  });
  const startJob = (job: PodcastJob) => void run(async () => {
    const endpoint = job.kind === 'download' ? 'download' : 'transcribe';
    const body = job.kind === 'transcript' && (job.provider === 'local' || job.provider === 'elevenlabs') ? { provider: job.provider } : {};
    await api(`${episodePath(job.itemId)}/${endpoint}`, { method: 'POST', body });
    await Promise.all([loadJobs(), p.refreshQueue()]);
    window.dispatchEvent(new Event('podcast-playback-changed'));
  });
  const cancelJob = (job: PodcastJob) => void run(async () => {
    await api(`${episodePath(job.itemId)}/cancel`, { method: 'POST', body: {} });
    await Promise.all([loadJobs(), p.refreshQueue()]);
    window.dispatchEvent(new Event('podcast-playback-changed'));
  });

  return <div className="now-playing-scroll">
    {p.waiting && <p className="hint" role="status">Waiting for the next download.</p>}
    {rows.length ? <ol className="playing-queue">{rows.map((row, i) => <li key={row.id}>
      <button type="button" className="queue-episode" disabled={!row.downloaded} onClick={() => void p.play(row).catch(fail)} aria-label={`Play ${row.title}`}>
        <Play size={13} /><span><strong>{row.title}</strong><small>{row.sourceName}{!row.downloaded && row.downloading ? ' · Downloading…' : ''}</small></span></button>
      {!row.downloaded && !row.downloading && <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(async () => {
        await api(`${episodePath(row.id)}/download`, { method: 'POST', body: {} });
        await Promise.all([p.refreshQueue(), loadJobs()]);
      })}>Download</button>}
      <span className="queue-moves">
        <button type="button" className="icon-btn" disabled={busy || !i} aria-label={`Move ${row.title} up`} onClick={() => edit(row.id, i)}><ArrowUp size={14} /></button>
        <button type="button" className="icon-btn" disabled={busy || i + 1 === rows.length} aria-label={`Move ${row.title} down`} onClick={() => edit(row.id, i + 2)}><ArrowDown size={14} /></button>
        <button type="button" className="icon-btn" disabled={busy} aria-label={`Remove ${row.title} from Up Next`} onClick={() => edit(row.id)}><X size={14} /></button>
      </span>
    </li>)}</ol> : <p className="hint">Up Next is empty. Add an episode from its page.</p>}
    {p.recent.length > 0 && (
      <section className="queue-jobs" aria-label="Recently played podcasts">
        <h3 className="queue-jobs-heading">Recently played</h3>
        <ol className="playing-queue">
          {p.recent.map(row => {
            const isCurrent = p.track?.item.id === row.id;
            const isPlaying = isCurrent && p.playing;
            const left = row.duration > 0 ? Math.max(0, row.duration - row.position) : 0;
            const stateText = isPlaying
              ? 'Playing'
              : row.completed
                ? 'Finished'
                : left > 0
                  ? `${audioTime(left)} left`
                  : audioTime(row.position);
            const meta = [row.sourceName, stateText, !row.downloaded ? 'Not downloaded' : null, ago(row.playedAt)].filter(Boolean).join(' · ');
            return (
              <li key={row.id} className={isCurrent ? 'is-current-track' : undefined}>
                <button
                  type="button"
                  className="queue-episode"
                  onClick={() => {
                    if (isCurrent) p.toggle();
                    else if (row.downloaded) void p.play(row).catch(fail);
                    else void p.openPassage(row, null).catch(fail);
                  }}
                  aria-label={isPlaying ? `Pause ${row.title}` : row.downloaded ? `Resume ${row.title}` : `Open ${row.title}`}
                >
                  {isPlaying ? <Pause size={13} /> : row.completed ? <Check size={13} /> : <Play size={13} />}
                  <span>
                    <strong>{row.title}</strong>
                    <small>{meta}</small>
                  </span>
                </button>
                {!queuedIds.has(row.id) && !isCurrent && (
                  <button
                    type="button"
                    className="icon-btn"
                    disabled={busy}
                    title="Add to Up Next"
                    aria-label={`Add ${row.title} to Up Next`}
                    onClick={() => addToUpNext(row.id, row.title)}
                  >
                    <ListPlus size={14} />
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      </section>
    )}
    {jobs.length > 0 && (
      <section className="queue-jobs" aria-label="Downloads and transcription queue">
        <h3 className="queue-jobs-heading">Downloads &amp; jobs ({jobs.length})</h3>
        <ul className="queue-jobs-list">
          {jobs.map(job => (
            <li key={`${job.itemId}-${job.kind}`} className="queue-job-item">
              <strong className="queue-job-title">{job.title}</strong>
              {job.state === 'error' ? (
                <>
                  <p className="error-text">{job.error || 'Job failed.'}</p>
                  <div className="actions">
                    {!job.localDownloadOnly && <button type="button" className="btn btn-small" disabled={busy} onClick={() => startJob(job)}>Retry</button>}
                    <button type="button" className="btn btn-small" disabled={busy} onClick={() => cancelJob(job)}>Dismiss</button>
                  </div>
                </>
              ) : (
                <PodcastJobStatus
                  job={job}
                  compact
                  busy={busy}
                  onStartNow={job.paused ? () => startJob(job) : undefined}
                  onCancel={() => cancelJob(job)}
                />
              )}
            </li>
          ))}
        </ul>
      </section>
    )}
  </div>;
}

function Transcript() {
  const p = usePodcastPlayback();
  const { time, duration } = usePodcastTime();
  const { fail } = useApp();
  const [busy, run] = useTask();
  const [confirmEleven, setConfirmEleven] = useState(false);
  const track = p.track;
  const transcript = track?.detail.transcript;
  const activeJob = track?.detail.jobs.find(job => job.kind === 'transcript' && ['queued', 'running'].includes(job.state));
  const trackId = track?.item.id;
  const { updateDetail } = p;
  useEffect(() => {
    if (!trackId || !activeJob) return;
    const poll = () => { void api<PodcastEpisode>(episodePath(trackId)).then(updateDetail).catch(fail); };
    const timer = setInterval(poll, 1500);
    return () => clearInterval(timer);
  }, [trackId, Boolean(activeJob), updateDetail, fail]);
  const times = useMemo(() => transcript ? transcriptTimeline(transcript.segments) : [], [transcript]);
  if (!track) return null;
  const seek = (at: number) => void p.play(track.item, at).catch(fail);
  const cancel = () => void run(async () => p.updateDetail(await api<PodcastEpisode>(`${episodePath(track.item.id)}/cancel`, { method: 'POST', body: {} })));
  const startTranscript = (body: Record<string, unknown> = {}) => void run(async () =>
    p.updateDetail(await api<PodcastEpisode>(`${episodePath(track.item.id)}/transcribe`, { method: 'POST', body })));
  const length = duration || track.detail.duration || track.detail.details?.duration || 0;
  const canElevenLabs = Boolean(track.detail.transcription.elevenlabs && (track.detail.downloaded || track.detail.available));
  const elevenCost = elevenLabsEstimate(length);
  const failed = track.detail.jobs.find(job => job.kind === 'transcript' && job.state === 'error');
  if (transcript) return <>
    {activeJob && <PodcastJobStatus job={activeJob} busy={busy} onCancel={cancel} />}
    <PlayingPassages key={track.item.id} kind="transcript" note={transcriptTiming(transcript)} segments={transcript.segments} speakers={transcript.speakers}
      active={currentPassage(times, time)} followIndex={followPassage(times, time)} timed={times.length > 0} seek={seek}
      quote={first => p.setExcerpt({ ...track, first, at: time, duration })} />
  </>;
  if (activeJob) return <PodcastJobStatus job={activeJob} busy={busy} onCancel={cancel} />;
  if (!usesPublisher(track.detail) && !track.detail.transcription.available && !canElevenLabs) {
    return <p className="hint">Set up local transcription in Settings → Podcasts, or add an ElevenLabs key in Settings → API Providers.</p>;
  }
  return <div className="stack">
    {failed?.error && <p className="error-text" role="alert">{failed.error}</p>}
    <p className="hint">{usesPublisher(track.detail)
      ? 'A publisher transcript is available.'
      : track.detail.transcription.available
        ? 'This episode can be transcribed on this computer.'
        : 'Transcribe with ElevenLabs Scribe v3 with speaker names.'}</p>
    <div className="actions">
      {(usesPublisher(track.detail) || track.detail.transcription.available) && <button type="button" className="btn" disabled={busy} onClick={() => startTranscript()}>
        {usesPublisher(track.detail) ? 'Get transcript' : 'Transcribe on this computer'}</button>}
      {canElevenLabs && !confirmEleven && <button type="button" className="btn" disabled={busy} onClick={() => setConfirmEleven(true)}>
        Transcribe with ElevenLabs ({elevenCost})</button>}
      {canElevenLabs && confirmEleven && <>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => { setConfirmEleven(false); startTranscript({ provider: 'elevenlabs' }); }}>
          Confirm ElevenLabs ({elevenCost})</button>
        <button type="button" className="btn" disabled={busy} onClick={() => setConfirmEleven(false)}>Cancel</button>
      </>}
    </div>
    {canElevenLabs && <p className="hint">Sends this episode’s audio to ElevenLabs ({elevenCost}).</p>}
  </div>;
}

function Chapters() {
  const p = usePodcastPlayback();
  const { time } = usePodcastTime();
  const { fail } = useApp();
  const [busy, run] = useTask();
  const track = p.track;
  const generating = Boolean(track?.detail.chapterGenerating);
  const trackId = track?.item.id;
  const { updateDetail } = p;
  useEffect(() => {
    if (!trackId || !generating) return;
    const poll = () => { void api<PodcastEpisode>(episodePath(trackId)).then(updateDetail).catch(fail); };
    const timer = setInterval(poll, 1500);
    return () => clearInterval(timer);
  }, [trackId, generating, updateDetail, fail]);
  const chapters = useMemo(() => (track?.detail.chapters ?? []).map(({ startTime, title }) => ({ start: startTime, end: null, text: title })), [track?.detail.chapters]);
  const times = useMemo(() => chapters.map(({ start }, index) => ({ time: start, index })), [chapters]);
  if (!track) return null;
  const index = currentPassage(times, time);
  const chapter = track.detail.chapters[index];
  const inside = chapter && (chapter.endTime === undefined || time < chapter.endTime);
  const seek = (at: number) => void p.play(track.item, at).catch(fail);
  const canGenerate = !chapters.length && !track.detail.chapterScanPending && !generating && Boolean(track.detail.canGenerateChapters) && Boolean(track.detail.transcript?.segments.some(segment => segment.start !== null));
  return <PlayingPassages key={track.item.id} kind="chapters" note={chapterCredit(track.detail.chapterSource, track.detail.chapterScanPending, generating)} segments={chapters}
    active={inside ? index : -1} timed={chapters.length > 0} seek={seek}>
    {canGenerate && <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(async () => updateDetail(await api<PodcastEpisode>(`${episodePath(track.item.id)}/generate-chapters`, { method: 'POST', body: {} })))}>Create chapters with agent</button>}
    <PodcastAdBreaks id={track.item.id} batches={track.detail.reviewedMarkers} breaks={track.detail.adBreaks} seek={seek} />
  </PlayingPassages>;
}
