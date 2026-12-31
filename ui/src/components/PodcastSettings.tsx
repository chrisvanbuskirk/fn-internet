import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { moment, plural, sizeText } from '../lib/format.ts';
import { native } from '../lib/native.ts';
import { hasEffectivePodcastEdit, samePodcastSetting, type DownloadPreview, type PodcastDefaults, type PodcastSettings as Settings, type PodcastStatus } from '../lib/podcasts.ts';
import { PodcastJobStatus } from './PodcastJobStatus.tsx';
import { ScheduleEditor } from './ScheduleEditor.tsx';
import { ActionRow, Row, Section } from './form.tsx';
import { SavedInput, Switch } from './ui.tsx';

/** The rules that remove audio. These wait for Save, beside what they would remove. Everything else applies at once. */
type Cleanup = Partial<Pick<Settings, 'keepDays' | 'maxMiB' | 'removePlayed'>>;
const GiB = 1024;
const DEFAULT_CONTROLLED_KEYS: readonly (keyof PodcastDefaults)[] = ['hours', 'latest', 'newEpisodes', 'transcripts'];
const sameSetting = samePodcastSetting;

const STAGED_LABELS: Partial<Record<keyof Settings, string>> = {
  hours: 'download schedule',
  newEpisodes: 'download new episodes',
  queueNewEpisodes: 'add new episodes to Up Next',
  latest: 'episodes to download',
  transcripts: 'transcripts after downloading',
};

/** One show's podcast settings. Under an answer they keep to the settings: transcribing now and removing downloads stay on the show's page. */
export function PodcastSettings({ sourceId, inChat = false }: { sourceId: string; inChat?: boolean }) {
  const ids = inChat ? `chat-${sourceId}` : sourceId;
  const { fail, announce, bumpEpoch, epoch, openSettings, server } = useApp();
  const [status, setStatus] = useState<PodcastStatus | null>(null);
  const [draft, setDraft] = useState<Partial<Settings>>({});
  const [pendingDefaults, setPendingDefaults] = useState<PodcastDefaults | null>(null);
  const [defaultsChanged, setDefaultsChanged] = useState(false);
  const [limit, setLimit] = useState<string | null>(null);
  const [preview, setPreview] = useState<DownloadPreview | null>(null);
  const [stageNonce, setStageNonce] = useState(0);
  const [removal, setRemoval] = useState<DownloadPreview | null>(null);
  const [scheduler, setScheduler] = useState(true);
  const [queuedWrites, setQueuedWrites] = useState(0);
  const [busy, run] = useTask();
  const statusSeq = useRef(0);
  const previewSeq = useRef(0);
  const draftGen = useRef(0);
  const pendingDefaultsRef = useRef<PodcastDefaults | null>(null);
  pendingDefaultsRef.current = pendingDefaults;
  const stagedPreviewRef = useRef<{ proposed: string; saved: string; preview: DownloadPreview } | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const enqueue = <T,>(fn: () => Promise<T>): Promise<T> => {
    setQueuedWrites(n => n + 1);
    const next = queue.current.catch(() => {}).then(fn);
    queue.current = next;
    const done = () => setQueuedWrites(n => Math.max(0, n - 1));
    next.then(done, done);
    return next;
  };
  const path = `/podcasts/sources/${encodeURIComponent(sourceId)}`;
  const load = useCallback(async () => {
    const seq = ++statusSeq.current;
    const next = await api<PodcastStatus>(path);
    if (seq === statusSeq.current) setStatus(next);
  }, [path]);
  useEffect(() => {
    if (server.state !== 'running') return;
    void load().catch(fail);
    void native.getSettings().then(settings => setScheduler(settings.refreshEnabled)).catch(fail);
  }, [load, fail, epoch, server.state]);
  useEffect(() => {
    if (draft.maxMiB === undefined) setLimit(null);
  }, [status?.settings.maxMiB, draft.maxMiB]);
  const shown = status ? { ...status.settings, ...draft } : null;
  const shownRef = useRef<Settings | null>(null);
  shownRef.current = shown;
  // Only what differs from what's saved, so a switch that saves meanwhile leaves it alone.
  const changes = Object.fromEntries(
    Object.entries(draft).filter(([key, value]) => !sameSetting(value, status?.settings[key as keyof Settings])),
  ) as Partial<Settings>;
  const hasFieldChanges = Object.keys(changes).length > 0;
  // Never submit followDefaults unless every displayed default-controlled field still matches the previewed defaults.
  const switchingToDefaults = Boolean(
    pendingDefaults
    && status
    && shown
    && !status.followsDefaults
    && DEFAULT_CONTROLLED_KEYS.every(key => sameSetting(shown[key], pendingDefaults[key])),
  );
  // When following defaults, omit default-controlled fields from settings so the server always resolves live defaults atomically.
  const nonDefaultChanges = Object.fromEntries(
    Object.entries(changes).filter(([key]) => !DEFAULT_CONTROLLED_KEYS.includes(key as keyof PodcastDefaults)),
  ) as Partial<Settings>;
  const submitSettings: Partial<Settings> = switchingToDefaults ? nonDefaultChanges : changes;
  const changed = hasFieldChanges || switchingToDefaults;
  const complete = changes.keepDays === undefined || changes.keepDays === null || (Number.isInteger(changes.keepDays) && changes.keepDays >= 1 && changes.keepDays <= 36500);
  const fits = changes.maxMiB === undefined || (Number.isInteger(changes.maxMiB) && changes.maxMiB >= 100 && changes.maxMiB <= 102400);
  const valid = complete && fits;
  const proposed = valid ? JSON.stringify({ settings: submitSettings, followDefaults: switchingToDefaults }) : '';
  const proposedRef = useRef(proposed);
  proposedRef.current = proposed;
  const saved = JSON.stringify(status?.settings);
  const savedRef = useRef(saved);
  savedRef.current = saved;
  useEffect(() => {
    const seq = ++previewSeq.current;
    setPreview(null);
    if (!changed || !valid || !proposed) return;
    const cached = stagedPreviewRef.current;
    if (cached && cached.proposed === proposed && cached.saved === saved) {
      stagedPreviewRef.current = null;
      setPreview(cached.preview);
      return;
    }
    stagedPreviewRef.current = null;
    const payload = JSON.parse(proposed) as { settings: Partial<Settings>; followDefaults: boolean };
    if (!payload.followDefaults && Object.keys(payload.settings).length === 0) return;
    const controller = new AbortController();
    void api<DownloadPreview>(`${path}/preview`, {
      method: 'POST',
      body: { settings: payload.settings, ...(payload.followDefaults ? { followDefaults: true } : {}) },
      signal: controller.signal,
    }).then(next => {
      if (seq !== previewSeq.current || proposedRef.current !== proposed || savedRef.current !== saved) return;
      if (payload.followDefaults && next.defaults) {
        const changedDefaults = !pendingDefaultsRef.current || !sameSetting(pendingDefaultsRef.current, next.defaults);
        if (changedDefaults) {
          setPendingDefaults(next.defaults);
          setDraft(now => ({ ...now, ...next.defaults }));
          setDefaultsChanged(true);
        }
      }
      setPreview(next);
    }).catch(error => {
      if (error.name !== 'AbortError' && seq === previewSeq.current && proposedRef.current === proposed && savedRef.current === saved) fail(error);
    });
    return () => controller.abort();
  }, [proposed, saved, path, changed, valid, fail, stageNonce]);
  const working = status?.jobs.some(job => ['queued', 'running'].includes(job.state));
  useEffect(() => { if (!working || server.state !== 'running') return; const timer = setInterval(() => void load().catch(fail), 2000); return () => clearInterval(timer); }, [working, load, fail, server.state]);
  const put = async (settings: Partial<Settings>, token?: string, followDefaults = false) => {
    statusSeq.current += 1;
    const updated = await api<PodcastStatus>(path, {
      method: 'PUT',
      body: { settings, token, ...(followDefaults ? { followDefaults: true } : {}) },
    });
    statusSeq.current += 1;
    setStatus(updated);
    bumpEpoch();
    announce('Podcast settings saved.');
  };
  const forget = () => {
    draftGen.current += 1;
    previewSeq.current += 1;
    stagedPreviewRef.current = null;
    setPreview(null);
    setDraft({});
    setPendingDefaults(null);
    setDefaultsChanged(false);
    setLimit(null);
  };
  const edit = (next: Cleanup) => {
    // Do not invalidate an in-flight preview when a numeric edit normalizes to the exact same effective setting.
    if (!hasEffectivePodcastEdit(shownRef.current, next)) {
      return;
    }
    draftGen.current += 1;
    stagedPreviewRef.current = null;
    setDraft(now => ({ ...now, ...next }));
  };
  const clearCommittedKeys = (committed: Partial<Settings>, clearedDefaults = false) => {
    setDraft(now => {
      const remaining: Partial<Settings> = {};
      for (const [key, value] of Object.entries(now)) {
        const typedKey = key as keyof Settings;
        if (clearedDefaults && DEFAULT_CONTROLLED_KEYS.includes(typedKey as keyof PodcastDefaults)) continue;
        if (!(typedKey in committed) || !sameSetting(value, committed[typedKey])) {
          (remaining as Record<string, unknown>)[key] = value;
        }
      }
      if (remaining.maxMiB === undefined) setLimit(null);
      return remaining;
    });
  };
  const saveCleanup = (token: string, snapshot: Partial<Settings>, followDefaults: boolean, expectedProposed: string) => enqueue(async () => {
    const startGen = draftGen.current;
    try {
      await put(snapshot, token, followDefaults);
      clearCommittedKeys(snapshot, followDefaults);
      if (followDefaults) {
        setPendingDefaults(null);
        setDefaultsChanged(false);
      }
    } catch (error) {
      if (draftGen.current === startGen && proposedRef.current === expectedProposed) {
        const seq = ++previewSeq.current;
        stagedPreviewRef.current = null;
        setPreview(null);
        try {
          const refreshed = await api<DownloadPreview>(`${path}/preview`, {
            method: 'POST',
            body: { settings: snapshot, ...(followDefaults ? { followDefaults: true } : {}) },
          });
          if (seq === previewSeq.current && draftGen.current === startGen && proposedRef.current === expectedProposed) {
            if (followDefaults && refreshed.defaults) {
              const changedDefaults = !pendingDefaultsRef.current || !sameSetting(pendingDefaultsRef.current, refreshed.defaults);
              setPendingDefaults(refreshed.defaults);
              setDraft(now => ({ ...now, ...refreshed.defaults }));
              if (changedDefaults) setDefaultsChanged(true);
            }
            setPreview(refreshed);
          }
        } catch {
          // Leave preview cleared so an obsolete token can never be resubmitted.
        }
      }
      throw error;
    }
  });
  /** Saving any of these also runs cleanup, so if that would remove audio now, the change waits below with what it removes. */
  const apply = (settings: Partial<Settings>, followDefaults = false) => enqueue(async () => {
    const startGen = ++draftGen.current;
    stagedPreviewRef.current = null;
    // Manually overriding any default-controlled field cancels a pending "Use podcast defaults" intent.
    if (!followDefaults && DEFAULT_CONTROLLED_KEYS.some(key => key in settings)) {
      setPendingDefaults(null);
      setDefaultsChanged(false);
    }
    const attempt = async (tries: number): Promise<void> => {
      const payload = followDefaults ? {} : settings;
      const check = await api<DownloadPreview>(`${path}/preview`, {
        method: 'POST',
        body: { settings: payload, ...(followDefaults ? { followDefaults: true } : {}) },
      });
      if (draftGen.current !== startGen) return;
      if (check.removes > 0) {
        const stagedDefaults = followDefaults ? check.defaults ?? null : null;
        if (followDefaults && !stagedDefaults) throw new Error('Could not read the current podcast defaults. Try again.');
        const stagedFields = followDefaults ? stagedDefaults! : settings;
        previewSeq.current += 1;
        stagedPreviewRef.current = {
          proposed: JSON.stringify({ settings: payload, followDefaults }),
          saved: savedRef.current,
          preview: check,
        };
        setDraft(now => ({ ...now, ...stagedFields }));
        if (followDefaults) {
          setPendingDefaults(stagedDefaults);
          setDefaultsChanged(false);
        }
        setPreview(check);
        setStageNonce(n => n + 1);
        announce(`Saving this also removes ${plural(check.removes, 'download')}. Check it under Audio storage and transcripts.`);
        return;
      }
      try {
        await put(payload, check.token, followDefaults);
        clearCommittedKeys(payload, followDefaults);
        if (followDefaults) {
          setPendingDefaults(null);
          setDefaultsChanged(false);
        }
      } catch (error) {
        // Never auto-retry followDefaults with a potentially changed default; let the user review the current defaults first.
        if (tries === 0 && !followDefaults && draftGen.current === startGen) return attempt(1);
        throw error;
      }
    };
    await attempt(0);
  });
  /** A show whose choices are the same as the defaults follows them, so this asks the server to bind live defaults atomically. */
  const useDefaults = () => apply({}, true);
  if (!status || !shown) return <Section title="Downloads"><p className="hint">Loading podcast settings…</p></Section>;
  const disabled = busy || queuedWrites > 0;
  const stagedExtras = [
    ...(switchingToDefaults ? ['follow podcast defaults'] : []),
    ...Object.keys(changes).flatMap(key => STAGED_LABELS[key as keyof Settings] ? [STAGED_LABELS[key as keyof Settings]!] : []),
  ];
  return <>
    <Section title="Release alerts" footer="This computer shows one notification per refresh for the shows you select. Select the notification to open Podcasts.">
      <Switch label="Notify me about new episodes" disabled={disabled} checked={status.settings.notify} onChange={next => void run(() => enqueue(async () => {
        statusSeq.current += 1;
        const updated = await api<PodcastStatus>(path, { method: 'PUT', body: { settings: { notify: next } } });
        statusSeq.current += 1;
        setStatus(updated);
        bumpEpoch();
        announce(next ? 'Release alerts on.' : 'Release alerts off.');
      }))} />
    </Section>
    <Section title="Download schedule" footer={<>
      <p>A refresh finds episodes. This schedule downloads their audio separately, while this computer is awake. Times follow this computer’s time zone.</p>
      <p>{status.lastRunAt ? `Last download check ${moment(status.lastRunAt)}.` : 'No scheduled downloads yet.'} Manually removed audio stays removed until you download that episode again.</p>
      <p>{status.followsDefaults ? 'Download times, new episodes, how many, and transcripts follow the defaults in ' : 'This show has its own download times, new episodes, how many, and transcripts, in place of the defaults in '}<a href="#settings/podcasts" onClick={event => { event.preventDefault(); openSettings('podcasts'); }}>Settings → Podcasts</a>{status.followsDefaults ? ', until you change one here.' : '.'}</p>
    </>}>
      {(!scheduler || status.paused) && <p className="keep-warning">{status.paused ? 'This show is paused. Automatic downloads wait until you resume it.' : 'Run scheduled work is off in Settings. Scheduled downloads wait until it’s on.'}</p>}
      <fieldset className="podcast-schedule form-sub" disabled={disabled}><ScheduleEditor id={`downloads-${ids}`} label="Check for downloads" hours={shown.hours} inherited={[7]} canTurnOff nextAt={scheduler ? status.nextAt : null} onSave={hours => apply({ hours: hours ?? [] })} /></fieldset>
      <Switch label="Download new episodes when a refresh finds them" hint="The first refresh downloads the newest playable episode. Turning this on later applies to new releases." disabled={disabled} checked={shown.newEpisodes} onChange={next => void run(() => apply({ newEpisodes: next }))} />
      <Switch label="Add new episodes to Up Next and download them" disabled={disabled} checked={shown.queueNewEpisodes} onChange={next => void run(() => apply({ queueNewEpisodes: next }))} />
      {(shown.newEpisodes || shown.queueNewEpisodes) && <p className="hint">Up to {shown.latest} at a time, newest first. Apart from the newest one on the first refresh, episodes from before you added the show don’t download by themselves.</p>}
      {!status.followsDefaults && <ActionRow disabled={disabled} onClick={() => void run(useDefaults)}>Use podcast defaults</ActionRow>}
    </Section>
    <Section title="Audio storage and transcripts" footer="Saved episodes, episodes in Up Next, today’s selection, and audio marked Keep offline are protected from automatic audio cleanup. Episode records, transcripts, and listening position follow Episode retention, under Refresh & Storage. Cleanup runs with scheduled work, or when you save these rules. Library backups keep transcripts and listening position, but exclude downloaded audio.">
      <Row label="Audio">{plural(status.storage.downloads, 'download')} · {sizeText(status.storage.bytes)}</Row>
      <Row label="Keep offline">{status.storage.pinned}</Row>
      <Row label="Transcripts">{status.storage.transcripts}</Row>
      {!inChat && Boolean(status.storage.readyToTranscribe) && <ActionRow disabled={disabled || !status.transcription.available} onClick={() => void run(async () => {
        const result = await api<{ queued: number }>(`${path}/transcribe-downloads`, { method: 'POST', body: {} });
        announce(`Queued ${plural(result.queued, 'episode')} for local transcription.`);
        await load();
      })}>Transcribe {plural(status.storage.readyToTranscribe!, 'downloaded episode')} on this computer</ActionRow>}
      <Row label="Episodes to download" htmlFor={`latest-${ids}`} hint="At each download check, consider only this many newest episodes. Already downloaded and manually removed audio is skipped."><SavedInput id={`latest-${ids}`} type="number" min={1} max={20} step={1} required value={String(shown.latest)} onSave={next => apply({ latest: Number(next) })} /></Row>
      <Row label="After downloading" htmlFor={`transcripts-${ids}`}><select id={`transcripts-${ids}`} disabled={disabled} value={shown.transcripts} onChange={event => { const transcripts = event.currentTarget.value as Settings['transcripts']; void run(() => apply({ transcripts })); }}><option value="prefer-local">Prefer local transcripts when set up</option><option value="manual">Get transcripts only when I ask</option><option value="publisher">Get publisher transcripts when available</option><option value="local" disabled={!status.transcription.available}>Get publisher transcripts, otherwise transcribe locally</option><option value="local-only" disabled={!status.transcription.available}>Transcribe every download on this computer</option></select></Row>
      {!status.transcription.available && <p className="hint">Local transcription needs setup in <a href="#settings/podcasts" onClick={event => { event.preventDefault(); openSettings('podcasts', 'settings-podcasts-tools'); }}>Settings → Podcasts</a>. Publisher transcripts work without it.</p>}
      <form className="form-sub" onSubmit={event => { event.preventDefault(); if (preview && !disabled) void run(() => saveCleanup(preview.token, { ...submitSettings }, switchingToDefaults, proposed)); }}>
        <Row label="Keep downloaded audio" htmlFor={`audio-keep-${ids}`}><select id={`audio-keep-${ids}`} value={shown.keepDays === null ? 'all' : 'days'} onChange={event => edit({ keepDays: event.currentTarget.value === 'all' ? null : 30 })}><option value="all">Until I remove it or reach the storage limit</option><option value="days">For a number of days after downloading</option></select></Row>
        {shown.keepDays !== null && <Row label="Days" htmlFor={`audio-days-${ids}`}><input id={`audio-days-${ids}`} type="number" min={1} max={36500} required value={Number.isNaN(shown.keepDays) ? '' : shown.keepDays} onChange={event => edit({ keepDays: event.currentTarget.valueAsNumber })} /></Row>}
        <Row label="Maximum audio storage for this show (GiB)" htmlFor={`audio-cap-${ids}`} hint="Oldest unprotected downloads are removed when cleanup runs above this limit. A new download waits if there is not enough room. A single file can be at most half a GiB."><input id={`audio-cap-${ids}`} type="number" min={0.1} max={100} step="any" required value={limit ?? String(Math.round(status.settings.maxMiB / GiB * 100) / 100)} onChange={event => { setLimit(event.currentTarget.value); edit({ maxMiB: Math.round(event.currentTarget.valueAsNumber * GiB) }); }} /></Row>
        <Switch label="Remove finished audio during cleanup" checked={shown.removePlayed} onChange={next => edit({ removePlayed: next })} />
        {changed && <div className="keep-warning" role="status"><p>{preview ? preview.removes ? `${plural(preview.removes, 'download')} (${sizeText(preview.bytes)}) will be removed now.` : 'Nothing is removed now.' : valid ? 'Checking what would be removed…' : 'Enter a number in range to see what would be removed.'} Future cleanup follows these rules. Removing audio does not remove its episode or transcript.</p>{defaultsChanged && switchingToDefaults && <p>Library podcast defaults changed while you were reviewing. Check the updated settings above before saving.</p>}{stagedExtras.length > 0 && <p>Also saves: {stagedExtras.join(', ')}.</p>}</div>}
        {changed && <div className="form-buttons"><button className="btn" type="button" onClick={forget}>Cancel</button><button className={`btn ${preview?.removes ? 'btn-remove' : 'btn-primary'}`} disabled={disabled || !preview} type="submit">{preview?.removes ? `Save and remove ${preview.removes}` : 'Save audio rules'}</button></div>}
      </form>
      {!inChat && <ActionRow danger disabled={disabled || !status.storage.downloads} onClick={() => void run(async () => setRemoval(await api<DownloadPreview>(`${path}/preview`, { method: 'POST', body: { all: true } })))}>Remove unprotected downloads…</ActionRow>}
      {removal && <div className="keep-warning" role="alert"><p>Remove {plural(removal.removes, 'download')} and free {sizeText(removal.bytes)}? Saved, offline, and today’s episodes stay. Transcripts and listening position stay.</p></div>}
      {removal && <div className="form-buttons"><button type="button" className="btn" onClick={() => setRemoval(null)}>Cancel</button><button type="button" className="btn btn-remove" disabled={disabled || !removal.removes} onClick={() => void run(async () => { try { await api(`${path}/remove-downloads`, { method: 'POST', body: { token: removal.token } }); setRemoval(null); await load(); bumpEpoch(); announce('Downloads removed.'); } catch (error) { setRemoval(await api<DownloadPreview>(`${path}/preview`, { method: 'POST', body: { all: true } })); throw error; } })}>Remove {plural(removal.removes, 'download')}</button></div>}
      {status.jobs.some(job => ['queued', 'running', 'error'].includes(job.state)) && <div className="podcast-jobs"><h3>Downloads and transcription</h3><ul>{status.jobs.filter(job => ['queued', 'running', 'error'].includes(job.state)).map(job => <li key={`${job.itemId}-${job.kind}`}><div className="podcast-job-info"><span><strong>{job.title}</strong> · {job.kind === 'download' ? 'Audio download' : job.provider === 'elevenlabs' ? 'ElevenLabs transcript' : job.localDownloadOnly ? 'Local transcript' : 'Transcript'}{job.state === 'error' ? ` · error${job.error ? ` · ${job.error}` : ''}` : ''}</span>{['queued', 'running'].includes(job.state) && <PodcastJobStatus job={job} compact />}</div><div className="actions">{job.state === 'error' && !job.localDownloadOnly && <button className="btn btn-small" disabled={disabled} onClick={() => void run(async () => { await api(`/podcasts/episodes/${encodeURIComponent(job.itemId)}/${job.kind === 'download' ? 'download' : 'transcribe'}`, { method: 'POST', body: job.kind === 'transcript' && (job.provider === 'local' || job.provider === 'elevenlabs') ? { provider: job.provider } : {} }); await load(); })}>Retry</button>}<button className="btn btn-small" disabled={disabled || job.state === 'error'} onClick={() => void run(async () => { await api(`/podcasts/episodes/${encodeURIComponent(job.itemId)}/cancel`, { method: 'POST', body: {} }); await load(); })}>Cancel</button></div></li>)}</ul></div>}
    </Section>
  </>;
}
