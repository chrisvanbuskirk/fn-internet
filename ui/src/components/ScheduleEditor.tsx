import { useEffect, useRef, useState } from 'react';
import { useTask } from '../lib/context.ts';
import { hourLabel, hoursText, moment } from '../lib/format.ts';
import { Row, type RowIcon } from './form.tsx';

const PRESETS: Record<string, { label: string; hours: number[] }> = {
  once: { label: 'Once a day', hours: [7] },
  twice: { label: 'Twice a day', hours: [7, 19] },
  three: { label: 'Three times a day', hours: [7, 12, 19] },
  four: { label: 'Four times a day', hours: [7, 12, 17, 22] },
};

const same = (a: number[] | null, b: number[] | null) => JSON.stringify(a) === JSON.stringify(b);

function choiceFor(hours: number[] | null): string {
  if (hours === null) return 'same';
  if (!hours.length) return 'off';
  return Object.entries(PRESETS).find(([, preset]) => same(preset.hours, hours))?.[0] ?? 'custom';
}

/**
 * Shared 24-hour pill selector used across Refresh schedules (default, X, websites, podcasts, YouTube,
 * Bluesky, Mastodon, downloads) and Automations so every hour picker shares one legible, consistent style.
 */
export function HourPicker({
  hours,
  disabled = false,
  label = 'Hours',
  onToggle,
}: {
  hours: readonly number[];
  disabled?: boolean;
  label?: string;
  onToggle(hour: number): void;
}) {
  return (
    <div className="hour-grid" role="group" aria-label={label}>
      {Array.from({ length: 24 }, (_, hour) => (
        <button
          key={hour}
          type="button"
          aria-pressed={hours.includes(hour)}
          aria-label={hourLabel(hour)}
          title={hourLabel(hour)}
          disabled={disabled}
          onClick={() => onToggle(hour)}
        >
          {hourLabel(hour)}
        </button>
      ))}
    </div>
  );
}

/** Picks hours of the day, as rows of a grouped form. The hours of a ready-made choice are in its line of text, so the clock only opens for choosing them by hand. `sameLabel` offers following the level above, and `canTurnOff` offers only when asked. */
export function ScheduleEditor({ id, label = 'How often', hours, inherited, sameLabel, canTurnOff, nextAt, icon, extraHint, onSave }: { id: string; label?: string; hours: number[] | null; inherited: number[]; sameLabel?: string; canTurnOff?: boolean; nextAt: string | null; icon?: RowIcon; extraHint?: ((hours: readonly number[]) => string | null) | undefined; onSave(hours: number[] | null): Promise<void> }) {
  const [draft, setDraft] = useState(hours);
  const [custom, setCustom] = useState(false);
  const [busy, run] = useTask();
  const hoursKey = hours === null ? 'null' : [...hours].sort((a, b) => a - b).join(',');
  const prevHours = useRef(hours);
  const prevKey = useRef(hoursKey);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => {
    if (hoursKey !== prevKey.current) {
      const wasDirty = !same(draftRef.current, prevHours.current);
      prevKey.current = hoursKey;
      prevHours.current = hours;
      if (!wasDirty) {
        setDraft(hours);
        setCustom(false);
      }
    }
  }, [hours, hoursKey]);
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
  const liveExtra = extraHint?.(choice === 'off' ? [] : shown) ?? null;
  const summary = [
    choice === 'off' ? 'Only when you ask.' : shown.length ? hoursText(shown) : 'Choose at least one hour.',
    liveExtra,
    !changed && nextAt ? `next ${moment(nextAt)}` : null,
  ].filter(Boolean).join(' · ');
  return (
    <>
      <Row label={label} htmlFor={id} icon={icon} hint={summary}>
        <select id={id} value={choice} onChange={event => pick(event.currentTarget.value)}>
          {sameLabel && <option value="same">{sameLabel} ({hoursText(inherited)})</option>}
          {Object.entries(PRESETS).map(([value, preset]) => <option key={value} value={value}>{preset.label}</option>)}
          <option value="custom">Choose the times</option>
          {canTurnOff && <option value="off">Only when I ask</option>}
        </select>
      </Row>
      {choice === 'custom' && (
        <div className="hour-grid-row">
          <HourPicker hours={shown} disabled={busy} label="Refresh hours" onToggle={toggle} />
        </div>
      )}
      {changed && <div className="form-buttons"><button type="button" className="btn" disabled={busy} onClick={() => { setDraft(hours); setCustom(false); }}>Cancel</button><button type="button" className="btn btn-primary" disabled={busy || incomplete} onClick={() => void run(() => onSave(draft))}>Save</button></div>}
    </>
  );
}
