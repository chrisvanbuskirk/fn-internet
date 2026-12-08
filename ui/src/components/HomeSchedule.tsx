import { useCallback, useEffect, useId, useState } from 'react';
import { X } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { clockOf } from '../lib/home-schedule.ts';
import type { HomeDesignList, HomeSchedule as Schedule, HomeView } from '../lib/types.ts';
import { ActionRow, Row, Section } from './form.tsx';

type Time = { at: string; design: string };
const same = (a: readonly Time[], b: readonly Time[]) => JSON.stringify(a) === JSON.stringify(b);

function showingLine({ showing, shownBy, changesAt, times }: Schedule): string {
  const until = changesAt && times.length > 1 ? ` until ${clockOf(changesAt)}` : '';
  if (!times.length || shownBy === 'only') return `Showing ${showing.name}. There's no schedule.`;
  if (shownBy === 'chosen') return `Showing ${showing.name}${until}, because you chose it. Then the schedule goes on.`;
  return `Showing ${showing.name}${until}, by the schedule.`;
}

/**
 * Home's designs and which one shows from when, as grouped rows. The core decides what shows: this only asks it to change
 * the schedule or the designs, and `onChanged` loads Home again.
 */
export function HomeSchedule({ starters, onChanged }: { starters: HomeView['starters']; onChanged?(): void }) {
  const { epoch, fail, announce } = useApp();
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [designs, setDesigns] = useState<HomeDesignList | null>(null);
  const [draft, setDraft] = useState<Time[]>([]);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [from, setFrom] = useState('');
  const [busy, run] = useTask();
  const nameId = useId();
  const fromId = useId();

  const load = useCallback(async () => {
    const [nextSchedule, nextDesigns] = await Promise.all([api<Schedule>('/home/schedule'), api<HomeDesignList>('/home/designs')]);
    setSchedule(nextSchedule);
    setDesigns(nextDesigns);
    setDraft(nextSchedule.times.map(({ at, design }) => ({ at, design })));
  }, []);
  useEffect(() => { void load().catch(fail); }, [epoch, fail, load]);
  const changed = useCallback(async (said?: string) => {
    await load();
    onChanged?.();
    if (said) announce(said);
  }, [announce, load, onChanged]);

  if (!schedule || !designs) return null;
  const saved = schedule.times.map(({ at, design }) => ({ at, design }));
  const edited = !same(draft, saved);
  const nameOf = (id: string) => designs.items.find(design => design.id === id)?.name ?? '';
  const setTime = (index: number, change: Partial<Time>) => setDraft(times => times.map((time, at) => at === index ? { ...time, ...change } : time));
  const addTime = () => setDraft(times => [...times, { at: times.length ? '' : '07:00', design: schedule.showing.id }]);
  const save = () => run(async () => {
    setSchedule(await api<Schedule>('/home/schedule', { method: 'PUT', body: { times: draft.filter(time => time.at) } }));
    await changed('Home\'s schedule changed.');
  });
  const showing = designs.items.find(design => design.showing);

  return (
    <>
      <Section title="Home schedule" footer={<>
        <p>Each design shows from its time until the next one, so the last one of the day runs on past midnight. Times are this computer's.</p>
        <p>{showingLine(schedule)}</p>
      </>}>
        {draft.map((time, index) => (
          <div className="form-row home-time" key={index}>
            <input type="time" aria-label="From" value={time.at} disabled={busy} onChange={event => setTime(index, { at: event.currentTarget.value })} />
            <div className="form-value">
              <select aria-label={`Design from ${time.at || 'this time'}`} value={time.design} disabled={busy} onChange={event => setTime(index, { design: event.currentTarget.value })}>
                {designs.items.map(design => <option key={design.id} value={design.id}>{design.name}</option>)}
              </select>
              <button type="button" className="icon-btn" title="Take out this time" aria-label="Take out this time" disabled={busy} onClick={() => setDraft(times => times.filter((_, at) => at !== index))}><X size={14} /></button>
            </div>
          </div>
        ))}
        {draft.length < schedule.max && <ActionRow disabled={busy} onClick={addTime}>Add a time</ActionRow>}
        {edited ? (
          <div className="form-buttons">
            <button type="button" className="btn" disabled={busy} onClick={() => setDraft(saved)}>Cancel</button>
            <button type="button" className="btn btn-primary" disabled={busy || draft.some(time => !time.at)} onClick={() => void save()}>Save</button>
          </div>
        ) : schedule.canUndo ? <ActionRow disabled={busy} onClick={() => void run(async () => { await api('/home/schedule/undo', { method: 'POST', body: {} }); await changed('Home\'s schedule went back.'); })}>Undo the last change</ActionRow> : null}
      </Section>

      <Section title="Home designs" list footer={`Each design is a page of its own, with its own versions and Undo. Home has at most ${designs.max}.`}>
        {designs.items.map(design => (
          <li className="form-row" key={design.id}>
            {renaming?.id === design.id ? (
              <form className="home-rename" onSubmit={event => {
                event.preventDefault();
                void run(async () => { await api(`/home/designs/${encodeURIComponent(design.id)}`, { method: 'PATCH', body: { name: renaming.name } }); setRenaming(null); await changed(); });
              }}>
                <input aria-label="Name" value={renaming.name} maxLength={40} autoFocus disabled={busy} onChange={event => setRenaming({ id: design.id, name: event.currentTarget.value })} />
                <button type="button" className="btn btn-small" disabled={busy} onClick={() => setRenaming(null)}>Cancel</button>
                <button type="submit" className="btn btn-small btn-primary" disabled={busy || !renaming.name.trim()}>Save</button>
              </form>
            ) : removing === design.id ? (
              <>
                <div className="form-label"><span>Remove {design.name}?</span><span className="hint">Its versions go too, and this can't be undone. Library items aren't touched.</span></div>
                <div className="form-value">
                  <button type="button" className="btn btn-small" disabled={busy} onClick={() => setRemoving(null)}>Cancel</button>
                  <button type="button" className="btn btn-small is-danger" disabled={busy} onClick={() => void run(async () => { await api(`/home/designs/${encodeURIComponent(design.id)}/remove`, { method: 'POST', body: {} }); setRemoving(null); await changed(`Removed ${design.name}.`); })}>Remove</button>
                </div>
              </>
            ) : (
              <>
                <div className="form-label">
                  <span>{design.name}</span>
                  <span className="hint">{design.label}{design.showing ? ' · Showing' : ''}{design.scheduled ? ' · In the schedule' : ''}</span>
                </div>
                <div className="form-value">
                  {!design.showing && <button type="button" className="btn btn-small" disabled={busy} title="Show it now, until the schedule's next time" onClick={() => void run(async () => { await api('/home/choose', { method: 'POST', body: { design: design.id } }); await changed(`Home shows ${design.name} now.`); })}>Show now</button>}
                  <button type="button" className="btn btn-small" disabled={busy} onClick={() => setRenaming({ id: design.id, name: design.name })}>Rename</button>
                  {design.id !== designs.items[0]?.id && !design.scheduled && <button type="button" className="btn btn-small" disabled={busy} onClick={() => setRemoving(design.id)}>Remove</button>}
                </div>
              </>
            )}
          </li>
        ))}
      </Section>

      {designs.items.length < designs.max && (
        <Section title="New design" footer="A new design shows once it's in the schedule, or you show it now. Then ask on Home for any change to it." onSubmit={() => void run(async () => {
          await api('/home/designs', { method: 'POST', body: { name: name.trim(), ...(from ? { starter: from } : {}) } });
          setName('');
          await changed(`Made ${name.trim()}.`);
        })}>
          <Row label="Name" htmlFor={nameId}><input id={nameId} value={name} maxLength={40} placeholder="Weekend" disabled={busy} onChange={event => setName(event.currentTarget.value)} /></Row>
          <Row label="Start from" htmlFor={fromId}>
            <select id={fromId} value={from} disabled={busy} onChange={event => setFrom(event.currentTarget.value)}>
              <option value="">A copy of {showing?.name ?? nameOf(schedule.showing.id)}</option>
              {starters.map(starter => <option key={starter.id} value={starter.id}>The {starter.name} theme</option>)}
            </select>
          </Row>
          <ActionRow submit disabled={busy || !name.trim()}>Make design</ActionRow>
        </Section>
      )}
    </>
  );
}
