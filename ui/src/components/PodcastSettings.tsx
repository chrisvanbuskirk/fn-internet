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
import { SavedInput, Switch } from './ui.tsx';

/** The rules that remove audio. These wait for Save, beside what they would remove. Everything else applies at once. */
type Cleanup = Partial<Pick<Settings, 'keepDays' | 'maxMiB' | 'removePlayed'>>;
const GiB = 1024;

export function PodcastSettings({ sourceId, includeExtras = true }: { sourceId: string; includeExtras?: boolean }) {
  const { fail, announce, epoch, openSettings, server } = useApp();
  const [status, setStatus] = useState<PodcastStatus | null>(null);
  const [draft, setDraft] = useState<Partial<Settings>>({});
  const [limit, setLimit] = useState<string | null>(null);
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
  // Only what differs from what's saved, so a switch that saves meanwhile leaves it alone.
  const changes = Object.fromEntries(Object.entries(draft).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(status?.settings[key as keyof Settings]))) as Partial<Settings>;
  const proposed = JSON.stringify(changes);
  const changed = proposed !== '{}';
  const complete = changes.keepDays === undefined || changes.keepDays === null || (Number.isInteger(changes.keepDays) && changes.keepDays >= 1 && changes.keepDays <= 36500);
  const fits = changes.maxMiB === undefined || (Number.isInteger(changes.maxMiB) && changes.maxMiB >= 100 && changes.maxMiB <= 102400);
  const valid = complete && fits;
  const saved = JSON.stringify(status?.settings);
  useEffect(() => {
    setPreview(null);
    if (!changed || !valid) return;
    const controller = new AbortController();
    void api<DownloadPreview>(`${path}/preview`, { method: 'POST', body: { settings: JSON.parse(proposed) as Partial<Settings> }, signal: controller.signal }).then(setPreview).catch(error => { if (error.name !== 'AbortError') fail(error); });
    return () => controller.abort();
  }, [proposed, saved, path, changed, valid, fail]);
  const working = status?.jobs.some(job => ['queued', 'running'].includes(job.state));
  useEffect(() => { if (!working || server.state !== 'running') return; const timer = setInterval(() => void load().catch(fail), 2000); return () => clearInterval(timer); }, [working, load, fail, server.state]);
  const put = async (settings: Partial<Settings>, token?: string) => {
    setStatus(await api<PodcastStatus>(path, { method: 'PUT', body: { settings, token } }));
    announce('Podcast settings saved.');
  };
  const forget = () => { setDraft({}); setLimit(null); };
  const edit = (next: Cleanup) => setDraft(now => ({ ...now, ...next }));
  const saveCleanup = async (token: string) => {
    try { await put(changes, token); forget(); }
    catch (error) { setPreview(await api<DownloadPreview>(`${path}/preview`, { method: 'POST', body: { settings: changes } })); throw error; }
  };
  /** Saving any of these also runs cleanup, so if that would remove audio now, the change waits below with what it removes. */
  const apply = async (settings: Partial<Settings>) => {
    const check = await api<DownloadPreview>(`${path}/preview`, { method: 'POST', body: { settings } });
    if (!check.removes) { await put(settings, check.token); return; }
    setDraft(now => ({ ...now, ...settings }));
    announce(`Saving this also removes ${plural(check.removes, 'download')}. Check it under Audio storage and transcripts.`);
  };
  /** A show whose choices are the same as the defaults follows them, so this only has to make them the same. */
  const useDefaults = async () => apply((await api<PodcastLibrary>('/podcasts/library')).defaults);
  if (!status) return <Section title="Downloads"><p className="hint">Loading podcast settings…</p></Section>;
  const shown = { ...status.settings, ...draft };
  return <>
    <Section title="Release alerts" footer="This computer shows one notification per refresh for the shows you select. Select the notification to open Podcasts.">
      <Switch label="Notify me about new episodes" disabled={busy} checked={status.settings.notify} onChange={next => void run(async () => {
        setStatus(await api<PodcastStatus>(path, { method: 'PUT', body: { settings: { notify: next } } }));
        announce(next ? 'Release alerts on.' : 'Release alerts off.');
      })} />
    </Section>
    <Section title="Download schedule" footer={<>
      <p>A refresh finds episodes. This schedule downloads their audio separately, while this computer is awake. Times follow this computer’s time zone.</p>
      <p>{status.lastRunAt ? `Last download check ${moment(status.lastRunAt)}.` : 'No scheduled downloads yet.'} Manually removed audio stays removed until you download that episode again.</p>
      <p>{status.followsDefaults ? 'Download times, new episodes, how many, and transcripts follow the defaults in ' : 'This show has its own download times, new episodes, how many, and transcripts, in place of the defaults in '}<a href="#settings/podcasts" onClick={event => { event.preventDefault(); openSettings('podcasts'); }}>Settings → Podcasts</a>{status.followsDefaults ? ', until you change one here.' : '.'}</p>
    </>}>
      {(!scheduler || status.paused) && <p className="keep-warning">{status.paused ? 'This show is paused. Automatic downloads wait until you resume it.' : 'Run scheduled work is off in Settings. Scheduled downloads wait until it’s on.'}</p>}
      <fieldset className="podcast-schedule form-sub" disabled={busy}><ScheduleEditor id={`downloads-${sourceId}`} label="Check for downloads" hours={status.settings.hours} inherited={[7]} canTurnOff nextAt={scheduler ? status.nextAt : null} onSave={hours => apply({ hours: hours ?? [] })} /></fieldset>
      <Switch label="Download new episodes when a refresh finds them" hint="The first refresh downloads the newest playable episode. Turning this on later applies to new releases." disabled={busy} checked={status.settings.newEpisodes} onChange={next => void run(() => apply({ newEpisodes: next }))} />
      <Switch label="Add new episodes to Up Next and download them" disabled={busy} checked={status.settings.queueNewEpisodes} onChange={next => void run(() => apply({ queueNewEpisodes: next }))} />
      {(status.settings.newEpisodes || status.settings.queueNewEpisodes) && <p className="hint">Up to {status.settings.latest} at a time, newest first. Apart from the newest one on the first refresh, episodes from before you added the show don’t download by themselves.</p>}
      {!status.followsDefaults && <ActionRow disabled={busy} onClick={() => void run(useDefaults)}>Use podcast defaults</ActionRow>}
    </Section>
    <Section title="Audio storage and transcripts" footer="Saved episodes, episodes in Up Next, today’s selection, and audio marked Keep offline are protected from automatic audio cleanup. Episode records, transcripts, and listening position follow Episode retention, under Refresh & Storage. Cleanup runs with scheduled work, or when you save these rules. Library backups keep transcripts and listening position, but exclude downloaded audio.">
      <Row label="Audio">{plural(status.storage.downloads, 'download')} · {sizeText(status.storage.bytes)}</Row>
      <Row label="Keep offline">{status.storage.pinned}</Row>
      <Row label="Transcripts">{status.storage.transcripts}</Row>
      {Boolean(status.storage.readyToTranscribe) && <ActionRow disabled={busy || !status.transcription.available} onClick={() => void run(async () => {
        const result = await api<{ queued: number }>(`${path}/transcribe-downloads`, { method: 'POST', body: {} });
        announce(`Queued ${plural(result.queued, 'episode')} for local transcription.`);
        await load();
      })}>Transcribe {plural(status.storage.readyToTranscribe!, 'downloaded episode')} on this computer</ActionRow>}
      <Row label="Episodes to download" htmlFor={`latest-${sourceId}`} hint="At each download check, consider only this many newest episodes. Already downloaded and manually removed audio is skipped."><SavedInput id={`latest-${sourceId}`} type="number" min={1} max={20} step={1} required value={String(shown.latest)} onSave={next => apply({ latest: Number(next) })} /></Row>
      <Row label="After downloading" htmlFor={`transcripts-${sourceId}`}><select id={`transcripts-${sourceId}`} disabled={busy} value={shown.transcripts} onChange={event => { const transcripts = event.currentTarget.value as Settings['transcripts']; void run(() => apply({ transcripts })); }}><option value="prefer-local">Prefer local transcripts when set up</option><option value="manual">Get transcripts only when I ask</option><option value="publisher">Get publisher transcripts when available</option><option value="local" disabled={!status.transcription.available}>Get publisher transcripts, otherwise transcribe locally</option><option value="local-only" disabled={!status.transcription.available}>Transcribe every download on this computer</option></select></Row>
      {!status.transcription.available && <p className="hint">Local transcription needs setup in <a href="#settings/podcasts" onClick={event => { event.preventDefault(); openSettings('podcasts', 'settings-podcasts-tools'); }}>Settings → Podcasts</a>. Publisher transcripts work without it.</p>}
      <form className="form-sub" onSubmit={event => { event.preventDefault(); if (preview) void run(() => saveCleanup(preview.token)); }}>
        <Row label="Keep downloaded audio" htmlFor={`audio-keep-${sourceId}`}><select id={`audio-keep-${sourceId}`} value={shown.keepDays === null ? 'all' : 'days'} onChange={event => edit({ keepDays: event.currentTarget.value === 'all' ? null : 30 })}><option value="all">Until I remove it or reach the storage limit</option><option value="days">For a number of days after downloading</option></select></Row>
        {shown.keepDays !== null && <Row label="Days" htmlFor={`audio-days-${sourceId}`}><input id={`audio-days-${sourceId}`} type="number" min={1} max={36500} required value={Number.isNaN(shown.keepDays) ? '' : shown.keepDays} onChange={event => edit({ keepDays: event.currentTarget.valueAsNumber })} /></Row>}
        <Row label="Maximum audio storage for this show (GiB)" htmlFor={`audio-cap-${sourceId}`} hint="Oldest unprotected downloads are removed when cleanup runs above this limit. A new download waits if there is not enough room. A single file can be at most half a GiB."><input id={`audio-cap-${sourceId}`} type="number" min={0.1} max={100} step="any" required value={limit ?? String(Math.round(status.settings.maxMiB / GiB * 100) / 100)} onChange={event => { setLimit(event.currentTarget.value); edit({ maxMiB: Math.round(event.currentTarget.valueAsNumber * GiB) }); }} /></Row>
        <Switch label="Remove finished audio during cleanup" checked={shown.removePlayed} onChange={next => edit({ removePlayed: next })} />
        {changed && <div className="keep-warning" role="status"><p>{preview ? preview.removes ? `${plural(preview.removes, 'download')} (${sizeText(preview.bytes)}) will be removed now.` : 'Nothing is removed now.' : valid ? 'Checking what would be removed…' : 'Enter a number in range to see what would be removed.'} Future cleanup follows these rules. Removing audio does not remove its episode or transcript.</p></div>}
        {changed && <div className="form-buttons"><button className="btn" type="button" onClick={forget}>Cancel</button><button className={`btn ${preview?.removes ? 'btn-remove' : 'btn-primary'}`} disabled={busy || !preview} type="submit">{preview?.removes ? `Save and remove ${preview.removes}` : 'Save audio rules'}</button></div>}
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
