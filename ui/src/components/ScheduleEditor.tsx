import { useEffect, useState } from 'react';
import { useTask } from '../lib/context.ts';
import { hourLabel, moment } from '../lib/format.ts';
import { Row, type RowIcon } from './form.tsx';

const PRESETS: Record<string, { label: string; hours: number[] }> = {
  once: { label: 'Once a day', hours: [7] },
  twice: { label: 'Twice a day', hours: [7, 19] },
  four: { label: 'Four times a day', hours: [7, 12, 17, 22] },
};

const same = (a: number[] | null, b: number[] | null) => JSON.stringify(a) === JSON.stringify(b);

function choiceFor(hours: number[] | null): string {
  if (hours === null) return 'same';
  if (!hours.length) return 'off';
  return Object.entries(PRESETS).find(([, preset]) => same(preset.hours, hours))?.[0] ?? 'custom';
}

const hoursText = (hours: readonly number[]) => hours.length ? hours.map(hourLabel).join(', ') : 'only when you ask';

/** Picks hours of the day, as rows of a grouped form. `sameLabel` offers following the level above, and `canTurnOff` offers only when asked. */
export function ScheduleEditor({ id, hours, inherited, sameLabel, canTurnOff, nextAt, icon, onSave }: { id: string; hours: number[] | null; inherited: number[]; sameLabel?: string; canTurnOff?: boolean; nextAt: string | null; icon?: RowIcon; onSave(hours: number[] | null): Promise<void> }) {
  const [draft, setDraft] = useState(hours);
  const [custom, setCustom] = useState(false);
  const [busy, run] = useTask();
  useEffect(() => { setDraft(hours); setCustom(false); }, [hours]);
  const choice = custom ? 'custom' : choiceFor(draft);
  const pick = (next: string) => {
    setCustom(next === 'custom');
    if (next === 'same') setDraft(null);
    else if (next === 'off') setDraft([]);
    else if (next === 'custom') setDraft(draft?.length ? draft : inherited);
    else setDraft(PRESETS[next]!.hours);
  };
  const toggle = (hour: number) => {
    const current = draft ?? inherited;
    setCustom(true);
    setDraft(current.includes(hour) ? current.filter(value => value !== hour) : [...current, hour].sort((a, b) => a - b));
  };
  const shown = draft ?? inherited;
  const changed = !same(draft, hours);
  const incomplete = draft !== null && !draft.length && !canTurnOff;
  return (
    <>
      <Row label="How often" htmlFor={id} icon={icon}>
        <select id={id} value={choice} onChange={event => pick(event.currentTarget.value)}>
          {sameLabel && <option value="same">{sameLabel} ({hoursText(inherited)})</option>}
          {Object.entries(PRESETS).map(([value, preset]) => <option key={value} value={value}>{preset.label}</option>)}
          <option value="custom">Choose the times</option>
          {canTurnOff && <option value="off">Only when I ask</option>}
        </select>
      </Row>
      {choice !== 'same' && choice !== 'off' && (
        <div className="hour-grid" role="group" aria-label="Refresh hours">
          {Array.from({ length: 24 }, (_, hour) => (
            <button key={hour} type="button" aria-pressed={shown.includes(hour)} aria-label={hourLabel(hour)} title={hourLabel(hour)} disabled={busy} onClick={() => toggle(hour)}>{hour % 6 === 0 && <span>{hourLabel(hour)}</span>}</button>
          ))}
        </div>
      )}
      <p className="hint">{choice === 'off' ? 'Only when you ask.' : shown.length ? hoursText(shown) : 'Choose at least one hour.'}{!changed && nextAt ? ` · next ${moment(nextAt)}` : ''}</p>
      {changed && <div className="form-buttons"><button type="button" className="btn" disabled={busy} onClick={() => { setDraft(hours); setCustom(false); }}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy || incomplete} onClick={() => void run(() => onSave(draft))}>Save</button></div>}
    </>
  );
}
