import { useEffect, useId, useRef, useState } from 'react';
import { PLAYBACK_SPEEDS, type PlaybackPatch, type ShowPlayback } from '../../../src/core/podcast-playback.ts';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { onTurnEnded } from '../lib/live-turn.ts';
import { playbackChanged, playbackPath } from '../lib/podcast-playback.tsx';
import { ActionRow, Row, Section } from './form.tsx';
import { SavedInput, Switch } from './ui.tsx';

const sponsorHint = 'Skip sponsor chapters from the downloaded file and ad breaks you’ve approved.';

export function PlaybackSettings({ sourceId }: { sourceId?: string }) {
  const path = playbackPath(sourceId), id = useId();
  const { fail, announce, epoch, openSettings, server } = useApp();
  const [state, setState] = useState<ShowPlayback | null>(null);
  const [busy, run] = useTask();
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (server.state !== 'running') return;
    let current = true, request = 0;
    const read = () => {
      const serial = ++request;
      void api<ShowPlayback>(path).then(value => { if (current && request === serial) setState(value); }).catch(error => { if (current) fail(error); });
    };
    read();
    window.addEventListener('podcast-playback-changed', read);
    window.addEventListener('focus', read);
    const off = onTurnEnded(read);
    return () => { current = false; window.removeEventListener('podcast-playback-changed', read); window.removeEventListener('focus', read); off(); };
  }, [path, epoch, fail, server.state]);
  const title = sourceId ? 'Playback preferences' : 'Playback defaults';
  if (!state) return <Section title={title}><p className="hint">Loading playback preferences…</p></Section>;
  const apply = (settings: PlaybackPatch | null) => {
    const next = queue.current.catch(() => {}).then(async () => {
      setState(await api<ShowPlayback>(path, { method: 'PATCH', body: { settings } }));
      playbackChanged();
      announce('Playback preferences saved.');
    });
    queue.current = next;
    return next;
  };
  const save = (settings: PlaybackPatch | null) => void run(() => apply(settings));
  // Shows start and end at different points, so a skip for all of them is only listed where one was set.
  const skips = (['introSeconds', 'outroSeconds'] as const).filter(key => sourceId || state.settings[key] > 0);
  return <Section title={title} footer={<>
    <p>{sourceId ? 'This show inherits each playback default until you change it here.' : 'These preferences apply to shows that follow the defaults.'}</p>
    {!state.ffmpeg && (sourceId
      ? <p>Choose FFmpeg in <a href="#settings/podcasts" onClick={event => { event.preventDefault(); openSettings('podcasts', 'settings-podcasts-tools'); }}>Settings → Podcasts</a> to find silences in downloaded audio.</p>
      : <p>Choose FFmpeg under <a href="#settings/podcasts" onClick={event => { event.preventDefault(); openSettings('podcasts', 'settings-podcasts-tools'); }}>Local transcription &amp; audio tools below</a> to find silences in downloaded audio.</p>)}
  </>}>
    <Row label="Playback speed" htmlFor={id + '-speed'}><select id={id + '-speed'} disabled={busy} value={state.settings.speed} onChange={e => save({ speed: Number(e.currentTarget.value) })}>
      {[...new Set([...PLAYBACK_SPEEDS, state.settings.speed])].sort((a, b) => a - b).map(rate => <option key={rate} value={rate}>{rate}×</option>)}
    </select></Row>
    {skips.map(key => <Row key={key} label={key === 'introSeconds' ? 'Skip intro (seconds)' : 'Skip outro (seconds)'} htmlFor={id + key}>
      <SavedInput id={id + key} type="number" required min={0} max={3600} step={1} value={String(state.settings[key])} onSave={next => apply({ [key]: Number(next) })} />
    </Row>)}
    {sourceId ? <Row label="Automatically skip sponsors" htmlFor={id + '-sponsors'} hint={sponsorHint}>
      <select id={id + '-sponsors'} disabled={busy} value={state.overrides.skipSponsors == null ? 'inherit' : state.overrides.skipSponsors ? 'on' : 'off'}
        onChange={e => save({ skipSponsors: e.currentTarget.value === 'inherit' ? null : e.currentTarget.value === 'on' })}>
        <option value="inherit">Use podcast default</option><option value="on">On for this show</option><option value="off">Off for this show</option>
      </select>
    </Row> : <Switch label="Automatically skip sponsors" hint={sponsorHint} disabled={busy} checked={state.settings.skipSponsors} onChange={value => save({ skipSponsors: value })} />}
    <Switch label="Shorten silences" hint="Keep a short breath in pauses of a second or more." disabled={busy} checked={state.settings.shortenSilences} onChange={value => save({ shortenSilences: value })} />
    <Switch label="Voice boost" hint="Lift quiet speech and compress loud peaks." disabled={busy} checked={state.settings.voiceBoost} onChange={value => save({ voiceBoost: value })} />
    {sourceId && Object.keys(state.overrides).length > 0 && <ActionRow disabled={busy} onClick={() => save(null)}>Use playback defaults</ActionRow>}
  </Section>;
}
