import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { sizeText } from '../lib/format.ts';
import type { PodcastDefaults, PodcastLibrary } from '../lib/podcasts.ts';
import { ScheduleEditor } from './ScheduleEditor.tsx';
import { Row, Section } from './form.tsx';
import { PlaybackSettings } from './PlaybackSettings.tsx';
import { SavedInput, Switch } from './ui.tsx';

const GiB = 1024;

/**
 * The Podcasts defaults, which every show without download or transcript choices of its own follows, and one storage ceiling for all podcast
 * audio. The core decides what each means. This only shows them and saves what the person changes.
 */
export function PodcastLibrarySettings({ part, idPrefix = '' }: { part?: 'defaults' | 'storage'; idPrefix?: string } = {}) {
  const { fail, announce, epoch, openSettings, server } = useApp();
  const [library, setLibrary] = useState<PodcastLibrary | null>(null);
  const [busy, run] = useTask();
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const readSeq = useRef(0);
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    const seq = ++readSeq.current;
    void api<PodcastLibrary>('/podcasts/library')
      .then(next => { if (active && seq === readSeq.current) setLibrary(next); })
      .catch(error => { if (active && seq === readSeq.current) fail(error); });
    return () => { active = false; };
  }, [fail, epoch, server.state]);
  if (!library) return <Section id={part ? undefined : 'settings-podcasts-defaults'} title={part ? undefined : 'Defaults for every show'}><p className="hint">{server.state !== 'running' ? 'Waiting for the local server…' : 'Loading podcast defaults…'}</p></Section>;
  const apply = (body: { defaults?: Partial<PodcastDefaults>; limitMiB?: number; autoChapters?: boolean }) => {
    const next = queue.current.catch(() => {}).then(async () => {
      readSeq.current += 1;
      const saved = await api<PodcastLibrary>('/podcasts/library', { method: 'PUT', body });
      readSeq.current += 1;
      setLibrary(saved);
      announce('Podcasts settings saved.');
    });
    queue.current = next;
    return next;
  };
  const save = (body: Parameters<typeof apply>[0]) => run(() => apply(body));
  const d = library.defaults;
  const limitGiB = Math.round(library.limitMiB / GiB * 10) / 10;
  const defaults = (
    <Section id={part ? undefined : 'settings-podcasts-defaults'} title={part ? undefined : 'Defaults for every show'} footer={<>
      <p>{library.following} of {library.shows} {library.shows === 1 ? 'show follows' : 'shows follow'} these. A show with its own choices keeps them until you choose Use podcast defaults in its settings. How long audio stays is set on each show.</p>
      {part === 'defaults' && <p>Podcast audio uses {sizeText(library.bytes)} of the {limitGiB} GiB limit for all shows. At the limit, automatic downloads wait, and nothing is removed to make room.</p>}
    </>}>
      <fieldset className="podcast-schedule form-sub" disabled={busy}><ScheduleEditor id={`${idPrefix}downloads-default`} label="Check for downloads" hours={d.hours} inherited={[7]} canTurnOff nextAt={null} onSave={hours => save({ defaults: { hours: hours ?? [] } })} /></fieldset>
      <Switch label="Download new episodes when a refresh finds them" hint="A newly added show starts with its newest playable episode." disabled={busy} checked={d.newEpisodes} onChange={next => void save({ defaults: { newEpisodes: next } })} />
      <Row label="Episodes to download" htmlFor={`${idPrefix}latest-default`} hint="At each download, consider only this many newest episodes.">
        <SavedInput id={`${idPrefix}latest-default`} type="number" min={1} max={20} step={1} required value={String(d.latest)} onSave={next => apply({ defaults: { latest: Number(next) } })} />
      </Row>
      <Row label="After downloading" htmlFor={`${idPrefix}transcripts-default`} hint="Where each episode's transcript comes from.">
        <select id={`${idPrefix}transcripts-default`} disabled={busy} value={d.transcripts} onChange={event => void save({ defaults: { transcripts: event.currentTarget.value as PodcastDefaults['transcripts'] } })}>
          <option value="prefer-local">Prefer local transcripts when set up</option>
          <option value="manual">Get transcripts only when I ask</option>
          <option value="publisher">Get publisher transcripts when available</option>
          <option value="local" disabled={!library.transcription.available}>Get publisher transcripts, otherwise transcribe locally</option>
          <option value="local-only" disabled={!library.transcription.available}>Transcribe every download on this computer</option>
        </select>
      </Row>
      {!library.transcription.available && <p className="hint">Transcribing here needs FFmpeg, whisper-cli, and a Whisper model under <a href="#settings/podcasts" onClick={event => { event.preventDefault(); openSettings('podcasts', 'settings-podcasts-tools'); }}>{part ? 'Local transcription & audio tools in Settings' : 'Local transcription & audio tools below'}</a>. Publisher transcripts work without them.</p>}
      <Switch
        label="Create chapters with the agent after transcription"
        hint="For episodes with no chapters of their own. About $0.01 to $0.03 an episode on an API key."
        more="It uses your agent's model, so it's off until you turn it on. An episode with chapters from its publisher or in its file keeps those."
        disabled={busy}
        checked={Boolean(library.autoChapters)}
        onChange={next => void save({ autoChapters: next })}
      />
    </Section>
  );
  const storage = (
    <Section id={part ? undefined : 'settings-podcasts-storage'} title={part ? undefined : 'Storage for all podcasts'}>
      <Row label="Podcast audio">{sizeText(library.bytes)} of {limitGiB} GiB</Row>
      {library.full && <p className="keep-warning" role="status">Automatic downloads are waiting. Remove some downloads from a show, or raise the limit.</p>}
      <Row label="Limit for all shows (GiB)" htmlFor={`${idPrefix}podcast-library-limit`} hint="At the limit, automatic downloads wait. Nothing is removed to make room." more="Each waiting show says so, and a download you ask for still runs.">
        <SavedInput id={`${idPrefix}podcast-library-limit`} type="number" min={1} max={1024} step={1} required value={String(Math.round(library.limitMiB / GiB))} onSave={next => apply({ limitMiB: Number(next) * GiB })} />
      </Row>
    </Section>
  );
  if (part === 'defaults') return defaults;
  if (part === 'storage') return storage;
  return <>
    {defaults}
    {storage}
    <div id="settings-podcasts-playback">
      <PlaybackSettings />
    </div>
  </>;
}
