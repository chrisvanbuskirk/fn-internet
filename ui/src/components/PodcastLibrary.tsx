import { useEffect, useState } from 'react';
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
export function PodcastLibrarySettings() {
  const { fail, announce, epoch, server } = useApp();
  const [library, setLibrary] = useState<PodcastLibrary | null>(null);
  const [busy, run] = useTask();
  useEffect(() => {
    if (server.state !== 'running') return;
    let active = true;
    void api<PodcastLibrary>('/podcasts/library').then(next => { if (active) setLibrary(next); }).catch(error => { if (active) fail(error); });
    return () => { active = false; };
  }, [fail, epoch, server.state]);
  if (!library) return <Section id="settings-podcasts-defaults" title="Defaults for every show"><p className="hint">{server.state !== 'running' ? 'Waiting for the local server…' : 'Loading podcast defaults…'}</p></Section>;
  const apply = async (body: { defaults?: Partial<PodcastDefaults>; limitMiB?: number; autoChapters?: boolean }) => {
    setLibrary(await api<PodcastLibrary>('/podcasts/library', { method: 'PUT', body }));
    announce('Podcasts settings saved.');
  };
  const save = (body: Parameters<typeof apply>[0]) => run(() => apply(body));
  const d = library.defaults;
  return <>
    <Section id="settings-podcasts-defaults" title="Defaults for every show" footer={<>
      <p>{library.following} of {library.shows} {library.shows === 1 ? 'show follows' : 'shows follow'} these. A show with its own choices keeps them until you choose Use podcast defaults in its settings. How long audio stays is set on each show, because it removes things.</p>
    </>}>
      <fieldset className="podcast-schedule form-sub" disabled={busy}><ScheduleEditor id="downloads-default" label="Check for downloads" hours={d.hours} inherited={[7]} canTurnOff nextAt={null} onSave={hours => save({ defaults: { hours: hours ?? [] } })} /></fieldset>
      <Switch label="Download new episodes when a refresh finds them" hint="A newly added show starts with its newest playable episode." disabled={busy} checked={d.newEpisodes} onChange={next => void save({ defaults: { newEpisodes: next } })} />
      <Row label="Episodes to download" htmlFor="latest-default" hint="At each download, consider only this many newest episodes.">
        <SavedInput id="latest-default" type="number" min={1} max={20} step={1} required value={String(d.latest)} onSave={next => apply({ defaults: { latest: Number(next) } })} />
      </Row>
      <Row label="After downloading" htmlFor="transcripts-default">
        <select id="transcripts-default" disabled={busy} value={d.transcripts} onChange={event => void save({ defaults: { transcripts: event.currentTarget.value as PodcastDefaults['transcripts'] } })}>
          <option value="prefer-local">Prefer local transcripts when set up</option>
          <option value="manual">Get transcripts only when I ask</option>
          <option value="publisher">Get publisher transcripts when available</option>
          <option value="local" disabled={!library.transcription.available}>Get publisher transcripts, otherwise transcribe locally</option>
          <option value="local-only" disabled={!library.transcription.available}>Transcribe every download on this computer</option>
        </select>
      </Row>
      {!library.transcription.available && <p className="hint">Transcribing here needs FFmpeg, whisper-cli, and a Whisper model under <a href="#settings/podcasts" onClick={event => { event.preventDefault(); document.getElementById('settings-podcasts-tools')?.scrollIntoView({ behavior: 'smooth' }); }}>Local transcription &amp; audio tools below</a>. Publisher transcripts work without them.</p>}
      <Switch
        label="Create chapters with the agent after transcription"
        hint="Runs only when an episode has no publisher or embedded chapters. Off by default because it uses your agent model (~$0.01–$0.03 per episode on an API key)."
        disabled={busy}
        checked={Boolean(library.autoChapters)}
        onChange={next => void save({ autoChapters: next })}
      />
    </Section>
    <Section id="settings-podcasts-storage" title="Storage for all podcasts" footer="At the limit, automatic downloads wait, and each waiting show says so. A download you ask for still runs, and nothing is removed to make room.">
      <Row label="Podcast audio">{sizeText(library.bytes)} of {Math.round(library.limitMiB / GiB * 10) / 10} GiB</Row>
      {library.full && <p className="keep-warning" role="status">Automatic downloads are waiting. Remove some downloads from a show, or raise the limit.</p>}
      <Row label="Limit for all shows (GiB)" htmlFor="podcast-library-limit">
        <SavedInput id="podcast-library-limit" type="number" min={1} max={1024} step={1} required value={String(Math.round(library.limitMiB / GiB))} onSave={next => apply({ limitMiB: Number(next) * GiB })} />
      </Row>
    </Section>
    <div id="settings-podcasts-playback">
      <PlaybackSettings />
    </div>
  </>;
}
