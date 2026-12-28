import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { moment, plural, sizeText } from '../lib/format.ts';
import { native } from '../lib/native.ts';
import type { DownloadPreview, PodcastLibrary, PodcastSettings as Settings, PodcastStatus } from '../lib/podcasts.ts';
import { PodcastJobStatus } from './PodcastJobStatus.tsx';
import { ScheduleEditor } from './ScheduleEditor.tsx';
import { ActionRow, Row, Section } from './form.tsx';
import { RelatedPodcasts } from './RelatedPodcasts.tsx';
import { PlaybackSettings } from './PlaybackSettings.tsx';
import { Switch } from './ui.tsx';

export function PodcastSettings({ sourceId, includeExtras = true }: { sourceId: string; includeExtras?: boolean }) {
  const { fail, announce, epoch, openSettings, server } = useApp();
  const [status, setStatus] = useState<PodcastStatus | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [preview, setPreview] = useState<DownloadPreview | null>(null);
  const [removal, setRemoval] = useState<DownloadPreview | null>(null);
  const [scheduler, setScheduler] = useState(true);
  const [busy, run] = useTask();
  const path = `/podcasts/sources/${encodeURIComponent(sourceId)}`;
  const load = useCallback(() => api<PodcastStatus>(path).then(setStatus), [path]);
  useEffect(() => {
    if (server.state !== 'running') return;
    void load().catch(fail);
    void native.getSettings().then(settings => setScheduler(settings.refreshEnabled)).catch(fail);
  }, [load, fail, epoch, server.state]);
  const saved = JSON.stringify(status?.settings);
  useEffect(() => { if (saved) setDraft(JSON.parse(saved) as Settings); }, [saved]);
  const proposed = JSON.stringify(draft);
  const changed = proposed !== saved;
  useEffect(() => {
    setPreview(null);
    if (!changed || !draft || !Number.isInteger(draft.latest) || draft.latest < 1 || draft.latest > 20 || !Number.isInteger(draft.maxMiB) || draft.maxMiB < 100 || draft.maxMiB > 102400 || (draft.keepDays !== null && (!Number.isInteger(draft.keepDays) || draft.keepDays < 1 || draft.keepDays > 36500))) return;
    const controller = new AbortController();
    void api<DownloadPreview>(`${path}/preview`, { method: 'POST', body: { settings: draft }, signal: controller.signal }).then(setPreview).catch(error => { if (error.name !== 'AbortError') fail(error); });
    return () => controller.abort();
  }, [proposed, saved, path, changed, fail]); // The serialized draft is the request identity.
  const working = status?.jobs.some(job => ['queued', 'running'].includes(job.state));
  useEffect(() => { if (!working || server.state !== 'running') return; const timer = setInterval(() => void load().catch(fail), 2000); return () => clearInterval(timer); }, [working, load, fail, server.state]);
  const save = async (settings: Settings, token?: string) => {
    try { setStatus(await api<PodcastStatus>(path, { method: 'PUT', body: { settings, token } })); announce('Podcast settings saved.'); }
    catch (error) { setPreview(await api<DownloadPreview>(`${path}/preview`, { method: 'POST', body: { settings } })); throw error; }
  };
  /** A show whose choices are the same as the defaults follows them, so this only has to make them the same. */
  const useDefaults = async () => {
    const { defaults } = await api<PodcastLibrary>('/podcasts/library');
    await save({ ...status!.settings, ...defaults });
  };
  if (!status || !draft) return <Section title="Downloads"><p className="hint">Loading podcast settings…</p></Section>;
  return <>
    <Section title="Release alerts" footer="This computer shows one notification per refresh for the shows you select. Select the notification to open Podcasts.">
      <Switch label="Notify me about new episodes" disabled={changed || busy} checked={status.settings.notify} onChange={next => void run(async () => {
        setStatus(await api<PodcastStatus>(path, { method: 'PUT', body: { settings: { notify: next } } }));
        announce(next ? 'Release alerts on.' : 'Release alerts off.');
      })} />
    </Section>
    <Section title="Download schedule" footer={<>
      <p>Checking the feed above finds episodes. This schedule downloads their audio separately, while this computer is awake. Times follow this computer’s time zone.</p>
      <p>{status.lastRunAt ? `Last download check ${moment(status.lastRunAt)}.` : 'No scheduled downloads yet.'} Manually removed audio stays removed until you download that episode again.</p>
      <p>{status.followsDefaults ? 'Download times, new episodes, how many, and transcripts follow the defaults in ' : 'This show has its own download times, new episodes, how many, and transcripts, in place of the defaults in '}<a href="#settings/podcasts" onClick={event => { event.preventDefault(); openSettings('podcasts'); }}>Settings → Podcasts</a>{status.followsDefaults ? ', until you change one here.' : '.'}</p>
    </>}>
      {(!scheduler || status.paused) && <p className="keep-warning">{status.paused ? 'This show is paused. Automatic downloads wait until you resume it.' : 'Run scheduled work is off in Settings. Scheduled downloads wait until it’s on.'}</p>}
      <fieldset className="podcast-schedule form-sub" disabled={changed || busy}><ScheduleEditor id={`downloads-${sourceId}`} label="Check for downloads" hours={status.settings.hours} inherited={[7]} canTurnOff nextAt={scheduler ? status.nextAt : null} onSave={hours => save({ ...status.settings, hours: hours ?? [] })} /></fieldset>
      <Switch label="Download new episodes when a refresh finds them" hint="The first refresh downloads the newest playable episode. Turning this on later applies to new releases." disabled={changed || busy} checked={status.settings.newEpisodes} onChange={next => void run(() => save({ ...status.settings, newEpisodes: next }))} />
      <Switch label="Add new episodes to Up Next and download them" disabled={changed || busy} checked={status.settings.queueNewEpisodes} onChange={next => void run(() => save({ ...status.settings, queueNewEpisodes: next }))} />
      {(status.settings.newEpisodes || status.settings.queueNewEpisodes) && <p className="hint">Up to {status.settings.latest} at a time, newest first. Apart from the newest one on the first refresh, episodes from before you added the show don’t download by themselves.</p>}
      {!status.followsDefaults && <ActionRow disabled={changed || busy} onClick={() => void run(useDefaults)}>Use podcast defaults</ActionRow>}
      {changed && <p className="hint">Save or cancel the audio settings below before changing the download schedule.</p>}
    </Section>
    <Section title="Audio storage and transcripts" footer="Saved episodes, episodes in Up Next, today’s selection, and audio marked Keep offline are protected from automatic audio cleanup. Episode records, transcripts, and listening position follow the separate episode retention setting below. Cleanup runs with scheduled work, or when you save these rules. Library backups keep transcripts and listening position, but exclude downloaded audio.">
      <Row label="Audio">{plural(status.storage.downloads, 'download')} · {sizeText(status.storage.bytes)}</Row>
      <Row label="Keep offline">{status.storage.pinned}</Row>
      <Row label="Transcripts">{status.storage.transcripts}</Row>
      {Boolean(status.storage.readyToTranscribe) && <ActionRow disabled={busy || !status.transcription.available} onClick={() => void run(async () => {
        const result = await api<{ queued: number }>(`${path}/transcribe-downloads`, { method: 'POST', body: {} });
        announce(`Queued ${plural(result.queued, 'episode')} for local transcription.`);
        await load();
      })}>Transcribe {plural(status.storage.readyToTranscribe!, 'downloaded episode')} on this computer</ActionRow>}
      <form className="form-sub" onSubmit={event => { event.preventDefault(); if (preview) void run(() => save(draft, preview.token)); }}>
        <Row label="Episodes to download" htmlFor={`latest-${sourceId}`} hint="At each download check, consider only this many newest episodes. Already downloaded and manually removed audio is skipped."><input id={`latest-${sourceId}`} type="number" min={1} max={20} required value={Number.isNaN(draft.latest) ? '' : draft.latest} onChange={event => setDraft({ ...draft, latest: event.currentTarget.valueAsNumber })} /></Row>
        <Row label="Keep downloaded audio" htmlFor={`audio-keep-${sourceId}`}><select id={`audio-keep-${sourceId}`} value={draft.keepDays === null ? 'all' : 'days'} onChange={event => setDraft({ ...draft, keepDays: event.currentTarget.value === 'all' ? null : 30 })}><option value="all">Until I remove it or reach the storage limit</option><option value="days">For a number of days after downloading</option></select></Row>
        {draft.keepDays !== null && <Row label="Days" htmlFor={`audio-days-${sourceId}`}><input id={`audio-days-${sourceId}`} type="number" min={1} max={36500} required value={Number.isNaN(draft.keepDays) ? '' : draft.keepDays} onChange={event => setDraft({ ...draft, keepDays: event.currentTarget.valueAsNumber })} /></Row>}
        <Row label="Maximum audio storage for this show (MiB)" htmlFor={`audio-cap-${sourceId}`} hint="Oldest unprotected downloads are removed when cleanup runs above this limit. A new download waits if there is not enough room. A single file can be at most 512 MiB."><input id={`audio-cap-${sourceId}`} type="number" min={100} max={102400} required value={Number.isNaN(draft.maxMiB) ? '' : draft.maxMiB} onChange={event => setDraft({ ...draft, maxMiB: event.currentTarget.valueAsNumber })} /></Row>
        <Switch label="Remove finished audio during cleanup" checked={draft.removePlayed} onChange={next => setDraft({ ...draft, removePlayed: next })} />
        <Row label="After downloading" htmlFor={`transcripts-${sourceId}`}><select id={`transcripts-${sourceId}`} value={draft.transcripts} onChange={event => setDraft({ ...draft, transcripts: event.currentTarget.value as Settings['transcripts'] })}><option value="prefer-local">Prefer local transcripts when set up</option><option value="manual">Get transcripts only when I ask</option><option value="publisher">Get publisher transcripts when available</option><option value="local" disabled={!status.transcription.available}>Get publisher transcripts, otherwise transcribe locally</option><option value="local-only" disabled={!status.transcription.available}>Transcribe every download on this computer</option></select></Row>
        {!status.transcription.available && <p className="hint">Local transcription needs setup in <a href="#settings/podcasts" onClick={event => { event.preventDefault(); openSettings('podcasts', 'settings-podcasts-tools'); }}>Settings → Podcasts</a>. Publisher transcripts work without it.</p>}
        {changed && <div className="keep-warning" role="status"><p>{preview ? `${plural(preview.removes, 'download')} (${sizeText(preview.bytes)}) will be removed now.` : 'Checking what would be removed…'} Future cleanup follows these rules. Removing audio does not remove its episode or transcript.</p></div>}
        {changed && <div className="form-buttons"><button className="btn" type="button" onClick={() => setDraft(status.settings)}>Cancel</button><button className={`btn ${preview?.removes ? 'btn-remove' : 'btn-primary'}`} disabled={busy || !preview} type="submit">{preview?.removes ? `Save and remove ${preview.removes}` : 'Save audio settings'}</button></div>}
      </form>
      <ActionRow danger disabled={busy || !status.storage.downloads} onClick={() => void run(async () => setRemoval(await api<DownloadPreview>(`${path}/preview`, { method: 'POST', body: { all: true } })))}>Remove unprotected downloads…</ActionRow>
      {removal && <div className="keep-warning" role="alert"><p>Remove {plural(removal.removes, 'download')} and free {sizeText(removal.bytes)}? Saved, offline, and today’s episodes stay. Transcripts and listening position stay.</p></div>}
      {removal && <div className="form-buttons"><button type="button" className="btn" onClick={() => setRemoval(null)}>Cancel</button><button type="button" className="btn btn-remove" disabled={busy || !removal.removes} onClick={() => void run(async () => { try { await api(`${path}/remove-downloads`, { method: 'POST', body: { token: removal.token } }); setRemoval(null); await load(); announce('Downloads removed.'); } catch (error) { setRemoval(await api<DownloadPreview>(`${path}/preview`, { method: 'POST', body: { all: true } })); throw error; } })}>Remove {plural(removal.removes, 'download')}</button></div>}
      {status.jobs.some(job => ['queued', 'running', 'error'].includes(job.state)) && <div className="podcast-jobs"><h3>Downloads and transcription</h3><ul>{status.jobs.filter(job => ['queued', 'running', 'error'].includes(job.state)).map(job => <li key={`${job.itemId}-${job.kind}`}><div className="podcast-job-info"><span><strong>{job.title}</strong> · {job.kind === 'download' ? 'Audio download' : job.provider === 'elevenlabs' ? 'ElevenLabs transcript' : job.localDownloadOnly ? 'Local transcript' : 'Transcript'}{job.state === 'error' ? ` · error${job.error ? ` · ${job.error}` : ''}` : ''}</span>{['queued', 'running'].includes(job.state) && <PodcastJobStatus job={job} compact />}</div><div className="actions">{job.state === 'error' && !job.localDownloadOnly && <button className="btn btn-small" disabled={busy} onClick={() => void run(async () => { await api(`/podcasts/episodes/${encodeURIComponent(job.itemId)}/${job.kind === 'download' ? 'download' : 'transcribe'}`, { method: 'POST', body: job.kind === 'transcript' && (job.provider === 'local' || job.provider === 'elevenlabs') ? { provider: job.provider } : {} }); await load(); })}>Retry</button>}<button className="btn btn-small" disabled={busy || job.state === 'error'} onClick={() => void run(async () => { await api(`/podcasts/episodes/${encodeURIComponent(job.itemId)}/cancel`, { method: 'POST', body: {} }); await load(); })}>Cancel</button></div></li>)}</ul></div>}
    </Section>
    {includeExtras && <PlaybackSettings key={sourceId} sourceId={sourceId} />}
    {includeExtras && <RelatedPodcasts key={`related-${sourceId}`} sourceId={sourceId} showEmpty />}
  </>;
}
