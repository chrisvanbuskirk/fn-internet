import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, CircleCheck, Download, Ellipsis, ListMusic, ListPlus, Pause, Pin, Play, Scissors, Settings2, Trash2 } from 'lucide-react';
import { api } from '../lib/api.ts';
import { Menu, SEPARATOR, type MenuEntry, type MenuPlace } from './Menu.tsx';
import { useApp, useTask } from '../lib/context.ts';
import { episodePath, usePodcastPlayback } from '../lib/podcast-playback.tsx';
import { sizeText } from '../lib/format.ts';
import { RelatedPodcasts } from './RelatedPodcasts.tsx';
import { QuotePassage } from './PodcastExcerpt.tsx';
import { PodcastAdBreaks } from './PodcastAdBreaks.tsx';
import { PodcastJobStatus } from './PodcastJobStatus.tsx';
import { audioTime, chapterCredit, elevenLabsEstimate, speakerLabel, transcriptOriginLabel, transcriptSpeakerIds, transcriptTiming, usesPublisher, type PodcastEpisode } from '../lib/podcasts.ts';
import type { Item } from '../lib/types.ts';

/** A length in words for a button, such as "42 min" or "1 hr 5 min". */
function spoken(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} hr${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
}

function SpeakerNamesEditor({ ids, saved, busy, onSave }: {
  ids: string[];
  saved?: Record<string, string>;
  busy: boolean;
  onSave(next: Record<string, string>): void;
}) {
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(ids.map(id => [id, saved?.[id] ?? ''])));
  const signature = `${ids.join(',')}::${JSON.stringify(saved ?? {})}`;
  useEffect(() => {
    setDraft(Object.fromEntries(ids.map(id => [id, saved?.[id] ?? ''])));
  }, [signature]); // Reset draft when saved names or detected speakers change.
  const changed = ids.some(id => (draft[id] ?? '').trim() !== (saved?.[id] ?? '').trim());
  return <details className="podcast-speakers">
    <summary>Speakers ({ids.length})</summary>
    <form className="podcast-speaker-form" onSubmit={event => { event.preventDefault(); onSave(draft); }}>
      <div className="podcast-speaker-grid">
        {ids.map(id => <label key={id} className="podcast-speaker-field">
          <span>{speakerLabel(id)}</span>
          <input
            type="text"
            maxLength={80}
            placeholder={speakerLabel(id)}
            value={draft[id] ?? ''}
            onChange={event => setDraft(current => ({ ...current, [id]: event.currentTarget.value }))}
          />
        </label>)}
      </div>
      <div className="actions">
        <button type="submit" className="btn btn-small btn-primary" disabled={busy || !changed}>Save names</button>
        {changed && <button type="button" className="btn btn-small" disabled={busy} onClick={() => setDraft(Object.fromEntries(ids.map(id => [id, saved?.[id] ?? ''])))}>Reset</button>}
      </div>
    </form>
  </details>;
}

export function PodcastPlayer({ item, startAt }: { item: Item; startAt?: number }) {
  const { fail, announce, openSourceSettings, epoch, server } = useApp();
  const [state, setState] = useState<PodcastEpisode | null>(null);
  const [busy, run] = useTask();
  const [remove, setRemove] = useState<'download' | 'transcript' | null>(null);
  const [confirmElevenLabs, setConfirmElevenLabs] = useState(false);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(60);
  const [menu, setMenu] = useState<MenuPlace | null>(null);
  const player = usePodcastPlayback();
  const { updateDetail } = player;
  const path = episodePath(item.id);
  const reload = useCallback(() => api<PodcastEpisode>(path).then(next => { setState(next); updateDetail(next); }), [path, updateDetail]);
  useEffect(() => {
    if (server.state !== 'running') return;
    const read = () => { void reload().catch(fail); };
    read();
    window.addEventListener('podcast-playback-changed', read);
    return () => window.removeEventListener('podcast-playback-changed', read);
  }, [reload, fail, epoch, server.state]);
  const saved = player.savedProgress;
  useEffect(() => {
    if (saved?.itemId === item.id) setState(current => current && { ...current, ...saved });
  }, [saved, item.id]);
  const activeJobs = useMemo(() => state?.jobs.filter(job => ['queued', 'running'].includes(job.state)) ?? [], [state?.jobs]);
  const runningJobs = useMemo(() => activeJobs.filter(job => !job.paused), [activeJobs]);
  const working = runningJobs.length > 0;
  const activeDownload = activeJobs.find(job => job.kind === 'download');
  const pending = working || state?.chapterScanPending || state?.chapterGenerating || state?.playback?.silenceState === 'pending';
  useEffect(() => { if (!pending || server.state !== 'running') return; const timer = setInterval(() => void reload().catch(fail), 1500); return () => clearInterval(timer); }, [pending, reload, fail, server.state]);
  const action = (name: string, body: unknown = {}) => run(async () => {
    const next = await api<PodcastEpisode>(`${path}/${name}`, { method: 'POST', body });
    setState(next); updateDetail(next); setRemove(null); setConfirmElevenLabs(false);
    if (name === 'remove-download' && player.track?.item.id === item.id) player.stop();
    if (name === 'remove-download') await player.refreshQueue();
  });
  const saveSpeakers = (speakers: Record<string, string>) => void run(async () => {
    const next = await api<PodcastEpisode>(`${path}/transcript-speakers`, { method: 'PATCH', body: { speakers } });
    setState(next); updateDetail(next); announce('Speaker names saved.');
  });
  const jump = (time: number) => void player.play(item, time).catch(fail);
  const speakerIds = useMemo(() => transcriptSpeakerIds(state?.transcript), [state?.transcript]);
  const passages = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const speakers = state?.transcript?.speakers;
    return state?.transcript?.segments.map((segment, index) => ({ segment, index })).filter(({ segment }) => {
      if (!needle) return true;
      if (segment.text.toLocaleLowerCase().includes(needle)) return true;
      if (segment.speaker && speakerLabel(segment.speaker, speakers).toLocaleLowerCase().includes(needle)) return true;
      return false;
    }) ?? [];
  }, [state?.transcript, query]);
  if (!state) return <p className="hint" role="status">Loading episode controls…</p>;
  const active = player.track?.item.id === item.id;
  const excerpt = (first?: number) => player.setExcerpt({ item, detail: state, at: active ? player.currentTime() : state.position,
    duration: (active ? player.currentDuration() : 0) || state.duration || state.details?.duration || 0, ...(first === undefined ? {} : { first }) });
  const queued = player.queue?.items.some(row => row.id === item.id);
  const length = (active ? player.currentDuration() : 0) || state.duration || state.details?.duration || 0;
  const position = active ? player.currentTime() : state.completed ? 0 : state.position;
  const left = Math.max(0, length - position);
  const playing = active && player.playing;
  const primary = startAt !== undefined ? `Play from ${audioTime(startAt)}`
    : playing ? 'Pause'
      : (active || position > 0) && length ? `Resume · ${spoken(left)} left`
        : state.completed ? 'Play again' : length ? `Play · ${spoken(length)}` : 'Play';
  const canElevenLabs = Boolean(state.transcription.elevenlabs && (state.downloaded || state.available));
  const canUpgradeElevenLabs = Boolean(canElevenLabs && state.transcript && (state.transcript.origin !== 'elevenlabs' || state.transcript.audioMatch === 'different'));
  const elevenCost = elevenLabsEstimate(length);
  const entries: (MenuEntry | typeof SEPARATOR)[] = [
    ...(state.downloaded ? [
      { label: state.pinned ? 'Stop keeping offline' : 'Keep offline', icon: <Pin size={14} />, disabled: busy, onSelect: () => void action('pin', { pinned: !state.pinned }) },
      ...(state.audioRevision ? [{ label: 'Export audio clip…', icon: <Scissors size={14} />, onSelect: () => excerpt() }] : []),
      SEPARATOR,
    ] : []),
    { label: state.completed ? 'Mark unfinished' : 'Mark finished', icon: <CircleCheck size={14} />, disabled: busy, onSelect: () => void run(async () => setState(await player.markCompleted(item.id, state, !state.completed))) },
    ...(state.downloaded ? [SEPARATOR, { label: 'Remove download…', icon: <Trash2 size={14} />, danger: true, disabled: busy, onSelect: () => setRemove('download') }] : []),
  ];
  const queueCount = player.queue?.items.length ?? 0;
  const downloadLabel = activeDownload && !activeDownload.paused
    ? (activeDownload.state === 'running' ? 'Downloading…' : 'Queued…')
    : activeDownload?.paused ? 'Download now' : 'Download to listen';
  return <section className="podcast-player stack" aria-label="Podcast player">
    <div className="episode-actions">
      {state.downloaded
        ? <button type="button" className="btn btn-primary episode-play" onClick={() => startAt !== undefined ? void player.openPassage(item, startAt).catch(fail) : active ? player.toggle() : void player.play(item).catch(fail)}>
          {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}{primary}</button>
        : <button type="button" className="btn btn-primary" disabled={busy || working || !state.available} onClick={() => void action('download')}><Download size={14} />{downloadLabel}</button>}
      <button type="button" className="btn" aria-pressed={Boolean(queued)} disabled={busy || !player.queue || (!queued && !state.available && !state.downloaded)}
        title={queued ? 'Remove from Up Next' : state.downloaded ? 'Add to Up Next' : 'Download it and add it to Up Next'} onClick={() => void run(async () => {
          await player.change({ id: item.id, action: queued ? 'remove' : 'add' }); await reload();
          announce(queued ? 'Removed from Up Next.' : 'Added to Up Next.');
        })}>{queued ? <><Check size={14} />In Up Next</> : <><ListPlus size={14} />Up Next</>}</button>
      <button type="button" className="btn" aria-expanded={player.panel === 'queue'} title="Show Up Next and download queue"
        onClick={() => player.setPanel(player.panel === 'queue' ? null : 'queue')}>
        <ListMusic size={14} />Queue{queueCount > 0 && <span className="btn-count">{queueCount}</span>}
      </button>
      <button type="button" className="btn" title="Show settings" onClick={() => openSourceSettings(item.sourceId)}>
        <Settings2 size={14} />Show settings
      </button>
      <button type="button" className="icon-btn" title="More" aria-label="More episode actions" aria-haspopup="menu" aria-expanded={Boolean(menu)}
        onClick={event => setMenu({ x: 0, y: 0, under: event.currentTarget.getBoundingClientRect() })}><Ellipsis size={16} /></button>
    </div>
    {menu && <Menu label="Episode actions" place={menu} entries={entries} onClose={() => setMenu(null)} />}
    <p className="hint">{state.downloaded
      ? <>{sizeText(state.bytes)} downloaded{state.completed ? ' · Finished listening' : ''}{state.pinned ? ' · Kept offline, so automatic cleanup leaves the audio. Save the episode to keep its record too.' : ''}</>
      : state.available ? 'Downloads the episode to this computer for playback and offline listening.' : 'No audio link stored. Use Collect now on this show’s settings page to update older episodes.'}</p>
    {state.playback?.silenceState === 'pending' && <p className="hint" role="status">Finding pauses in this download…</p>}
    {state.playback?.silenceState === 'failed' && <p className="hint">This download could not be analyzed for silences. It plays at the selected speed.</p>}
    {activeJobs.map(job => (
      <PodcastJobStatus
        key={job.kind}
        job={job}
        busy={busy}
        onStartNow={job.paused ? () => void action(job.kind === 'download' ? 'download' : 'transcribe') : undefined}
        onCancel={() => void action('cancel')}
      />
    ))}
    {state.jobs.filter(job => job.state === 'error').map(job => <p className="error-text" role="alert" key={job.kind}>{job.error}</p>)}
    {remove && <div className="keep-warning" role="alert"><p>{remove === 'download' ? `Remove this ${sizeText(state.bytes)} audio file, including its offline protection? Your episode, transcript, and listening position stay. Automatic downloads will not bring this file back.` : 'Remove this transcript? A library backup is made first. Audio and listening position stay.'}</p><div className="actions"><button className="btn btn-remove" disabled={busy} onClick={() => { void action(`remove-${remove}`); }}>Remove {remove}</button><button className="btn" onClick={() => setRemove(null)}>Cancel</button></div></div>}
    {state.chapterGenerating && !state.chapters.length && <p className="hint job-status-text" role="status"><span className="job-spinner" aria-hidden="true" />Creating chapters with the agent…</p>}
    {!state.chapterGenerating && state.chapterScanPending && !state.chapters.length && <p className="hint" role="status">{chapterCredit(null, true)}</p>}
    {!state.chapters.length && !state.chapterScanPending && !state.chapterGenerating && state.canGenerateChapters && state.transcript?.segments.some(segment => segment.start !== null) && <div className="actions"><button type="button" className="btn btn-small" disabled={busy || working} onClick={() => void action('generate-chapters')}>Create chapters with agent</button></div>}
    {state.chapters.length > 0 && <details><summary>Chapters</summary>{state.chapterSource && <p className="hint">{chapterCredit(state.chapterSource)}</p>}<ol className="podcast-passages">{state.chapters.map((chapter, index) => <li key={index}><button className="text-btn" disabled={!state.downloaded} onClick={() => jump(chapter.startTime)}>{audioTime(chapter.startTime)} · {chapter.title}</button></li>)}</ol></details>}
    <PodcastAdBreaks key={item.id} id={item.id} batches={state.reviewedMarkers} breaks={state.adBreaks} seek={state.downloaded ? jump : undefined} />
    <section className="podcast-transcript stack"><div className="group-head"><h2>Transcript</h2><div className="actions">{canUpgradeElevenLabs && <button className="text-btn" disabled={busy || working} onClick={() => setConfirmElevenLabs(true)} title={`Sends audio to ElevenLabs Scribe v3 with speaker names (${elevenCost})`}>Upgrade with ElevenLabs ({elevenCost})</button>}{state.transcript && <button className="text-btn" onClick={() => { setConfirmElevenLabs(false); setRemove('transcript'); }}>Remove transcript</button>}</div></div>
      {confirmElevenLabs && <div className="keep-warning" role="alert"><p>Replace this transcript with ElevenLabs Scribe v3 ({elevenCost})? Sends this episode’s audio to ElevenLabs with speaker names.</p><div className="actions"><button className="btn btn-primary" disabled={busy || working} onClick={() => void action('transcribe', { provider: 'elevenlabs' })}>Transcribe with ElevenLabs</button><button className="btn" onClick={() => setConfirmElevenLabs(false)}>Cancel</button></div></div>}
      {state.transcript ? <>
        <p className="hint">{transcriptOriginLabel(state.transcript.origin)} {transcriptTiming(state.transcript)} {state.downloaded ? 'Choose a timestamp to listen.' : 'Download the audio to listen at a timestamp.'}</p>
        {speakerIds.length > 0 && <SpeakerNamesEditor ids={speakerIds} saved={state.transcript.speakers} busy={busy} onSave={saveSpeakers} />}
        <input type="search" aria-label="Search transcript" placeholder="Find in this episode" value={query} onChange={event => { setQuery(event.currentTarget.value); setShown(60); }} />
        <ol className="podcast-passages">{passages.slice(0, shown).map(({ segment, index }) => <li key={index}>
          <div className="passage-meta">
            {segment.start !== null && <button className="text-btn" disabled={!state.downloaded} onClick={() => jump(segment.start!)}>{audioTime(segment.start)}</button>}
            {segment.speaker && <strong className="transcript-speaker">{speakerLabel(segment.speaker, state.transcript?.speakers)}</strong>}
          </div>
          <QuotePassage start={segment.start} index={index} onClick={() => excerpt(index)} />
          <p>{segment.text}</p>
        </li>)}</ol>
        {!passages.length && <p className="hint">No matching passages.</p>}{passages.length > shown && <button className="btn" onClick={() => setShown(count => count + 60)}>Show more passages</button>}
      </> : <>
        <p className="hint">{usesPublisher(state)
          ? 'A publisher transcript is available.'
          : state.transcription.available
            ? (state.downloaded ? 'Transcribe this downloaded episode on this computer.' : 'Downloads a temporary copy to transcribe on this computer. Download the episode first if you also plan to listen offline so it is only transcribed once.')
            : canElevenLabs
              ? 'Transcribe with ElevenLabs, or set up local transcription in Settings.'
              : 'Set up local transcription in Settings → Podcasts, or add an ElevenLabs key in Settings → API Providers.'}</p>
        <div className="actions">
          {(usesPublisher(state) || state.transcription.available || !canElevenLabs) && <button className="btn" disabled={busy || working || (!usesPublisher(state) && !state.transcription.available)} onClick={() => void action('transcribe')}>{usesPublisher(state) ? 'Get transcript' : 'Transcribe on this computer'}</button>}
          {canElevenLabs && !confirmElevenLabs && <button className="btn" disabled={busy || working} onClick={() => setConfirmElevenLabs(true)}>Transcribe with ElevenLabs ({elevenCost})</button>}
          {canElevenLabs && confirmElevenLabs && <>
            <button className="btn btn-primary" disabled={busy || working} onClick={() => { setConfirmElevenLabs(false); void action('transcribe', { provider: 'elevenlabs' }); }}>Confirm ElevenLabs ({elevenCost})</button>
            <button className="btn" disabled={busy || working} onClick={() => setConfirmElevenLabs(false)}>Cancel</button>
          </>}
        </div>
        {canElevenLabs && <p className="hint">ElevenLabs Scribe v3 identifies speakers and names from the audio, and sends this episode’s audio to ElevenLabs ({elevenCost}).</p>}
      </>}
    </section>
    <RelatedPodcasts key={item.sourceId} sourceId={item.sourceId} />
    {state.details?.notes && <details><summary>Episode notes</summary><p className="detail-text">{state.details.notes}</p></details>}
  </section>;
}
