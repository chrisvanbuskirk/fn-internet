import { useEffect, useId, useState } from 'react';
import { PLAYBACK_SPEEDS, type PlaybackPatch, type PlaybackPreferences, type ShowPlayback } from '../../../src/core/podcast-playback.ts';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { onTurnEnded } from '../lib/live-turn.ts';
import { playbackChanged, playbackPath } from '../lib/podcast-playback.tsx';
import { ActionRow, Row, Section } from './form.tsx';
import { Switch } from './ui.tsx';

type Draft = Partial<{ speed: string; introSeconds: string; outroSeconds: string; shortenSilences: boolean; voiceBoost: boolean; skipSponsors: boolean | null }>;

const sponsorHint = 'Skip sponsor chapters from the downloaded file and ad breaks you’ve approved.';

export function PlaybackSettings({ sourceId }: { sourceId?: string }) {
  const path = playbackPath(sourceId), id = useId();
  const { fail, announce, epoch, openSettings, server } = useApp();
  const [state, setState] = useState<ShowPlayback | null>(null);
  const [draft, setDraft] = useState<Draft>({});
  const [busy, run] = useTask();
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
  const current = sourceId ? { ...state.settings, skipSponsors: state.overrides.skipSponsors ?? null } : state.settings;
  const patch = Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, typeof value === 'string' ? Number(value) : value])
    .filter(([key, value]) => current[key as keyof PlaybackPreferences] !== value));
  const changed = Object.keys(patch).length > 0;
  const save = (settings: PlaybackPatch | null) => run(async () => {
    const value = await api<ShowPlayback>(path, { method: 'PATCH', body: { settings } });
    setState(value); setDraft({}); playbackChanged(); announce('Playback preferences saved.');
  });
  const speed = Number(draft.speed ?? state.settings.speed);
  const sponsorOverride = draft.skipSponsors === undefined ? state.overrides.skipSponsors : draft.skipSponsors;
  return <Section title={title} onSubmit={() => { if (changed && !busy) void save(patch); }} footer={<>
    <p>{sourceId ? 'This show inherits each playback default until you change it here.' : 'These preferences apply to shows that follow the defaults.'}</p>
    {!state.ffmpeg && (sourceId
      ? <p>Choose FFmpeg in <a href="#settings/podcasts" onClick={event => { event.preventDefault(); openSettings('podcasts', 'settings-podcasts-tools'); }}>Settings → Podcasts</a> to find silences in downloaded audio.</p>
      : <p>Choose FFmpeg under <a href="#settings/podcasts" onClick={event => { event.preventDefault(); document.getElementById('settings-podcasts-tools')?.scrollIntoView({ behavior: 'smooth' }); }}>Local transcription &amp; audio tools below</a> to find silences in downloaded audio.</p>)}
  </>}>
    <Row label="Playback speed" htmlFor={id + '-speed'}><select id={id + '-speed'} disabled={busy} value={speed} onChange={e => setDraft({ ...draft, speed: e.currentTarget.value })}>
      {[...new Set([...PLAYBACK_SPEEDS, state.settings.speed])].sort((a, b) => a - b).map(rate => <option key={rate} value={rate}>{rate}×</option>)}
    </select></Row>
    {(['introSeconds', 'outroSeconds'] as const).map(key => <Row key={key} label={key === 'introSeconds' ? 'Skip intro (seconds)' : 'Skip outro (seconds)'} htmlFor={id + key}>
      <input id={id + key} type="number" required min={0} max={3600} step={1} disabled={busy} value={draft[key] ?? state.settings[key]} onChange={e => setDraft({ ...draft, [key]: e.currentTarget.value })} />
    </Row>)}
    {sourceId ? <Row label="Automatically skip sponsors" htmlFor={id + '-sponsors'} hint={sponsorHint}>
      <select id={id + '-sponsors'} disabled={busy} value={sponsorOverride == null ? 'inherit' : sponsorOverride ? 'on' : 'off'}
        onChange={e => setDraft({ ...draft, skipSponsors: e.currentTarget.value === 'inherit' ? null : e.currentTarget.value === 'on' })}>
        <option value="inherit">Use podcast default</option><option value="on">On for this show</option><option value="off">Off for this show</option>
      </select>
    </Row> : <Switch label="Automatically skip sponsors" hint={sponsorHint} disabled={busy}
      checked={draft.skipSponsors ?? state.settings.skipSponsors} onChange={value => {
        if (changed) setDraft({ ...draft, skipSponsors: value });
        else void save({ skipSponsors: value });
      }} />}
    <Switch label="Shorten silences" hint="Keep a short breath in pauses of a second or more." disabled={busy} checked={draft.shortenSilences ?? state.settings.shortenSilences} onChange={value => setDraft({ ...draft, shortenSilences: value })} />
    <Switch label="Voice boost" hint="Lift quiet speech and compress loud peaks." disabled={busy} checked={draft.voiceBoost ?? state.settings.voiceBoost} onChange={value => setDraft({ ...draft, voiceBoost: value })} />
    {(changed || Object.keys(draft).length > 0) && <div className="form-buttons"><button type="button" className="btn" disabled={busy} onClick={() => setDraft({})}>Cancel</button>
      <button type="submit" className="btn btn-primary" disabled={busy || !changed}>Save playback preferences</button></div>}
    {sourceId && Object.keys(state.overrides).length > 0 && <ActionRow disabled={busy} onClick={() => void save(null)}>Use playback defaults</ActionRow>}
  </Section>;
}
