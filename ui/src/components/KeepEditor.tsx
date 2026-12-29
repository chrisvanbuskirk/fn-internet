import { useEffect, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { api } from '../lib/api.ts';
import { useApp, useTask } from '../lib/context.ts';
import { KEEP_PRESETS, keepText, plural, sizeText } from '../lib/format.ts';
import type { ItemTotals, Keep, RetentionPreview } from '../lib/types.ts';
import { Row, type RowIcon } from './form.tsx';

const MAX_DAYS = 36_500;

export function storedText({ items, saved, bytes }: ItemTotals): string {
  if (!items) return 'Nothing stored yet.';
  return `${plural(items, 'item')} stored · ${saved.toLocaleString()} saved · about ${sizeText(bytes)}`;
}

export type KeepTarget = { scope: 'default' } | { scope: 'section'; section: string } | { scope: 'source'; sourceId: string };

/** Picks how long something stays, as rows of a grouped form. `sameLabel` offers following the level above. Keeping less shows what would go before anything does. */
export function KeepEditor({ id, target, keep, inherited, sameLabel, icon, onSave }: { id: string; target: KeepTarget; keep: Keep | null; inherited: Keep; sameLabel?: string; icon?: RowIcon; onSave(keep: Keep | null, removes: number, expectedAfter: Keep, allowKeepsLess: boolean): Promise<void> }) {
  const { bumpEpoch, epoch, fail } = useApp();
  const [draft, setDraft] = useState(keep);
  // A refused save means the count on the button is out of date, so it asks again.
  const [attempts, setAttempts] = useState(0);
  const [custom, setCustom] = useState(false);
  const [preview, setPreview] = useState<RetentionPreview | null>(null);
  const [busy, run] = useTask();
  const changed = draft !== keep;
  const complete = draft === null || draft === 'all' || (Number.isInteger(draft) && draft >= 1 && draft <= MAX_DAYS);
  const body = JSON.stringify({ ...target, keep: draft });
  useEffect(() => { setDraft(keep); setCustom(false); }, [keep]);
  useEffect(() => {
    setPreview(null);
    if (!changed || !complete) return;
    let current = true;
    void api<RetentionPreview>('/retention/preview', { method: 'POST', body: JSON.parse(body) as unknown })
      .then(next => { if (current) setPreview(next); }).catch(fail);
    return () => { current = false; };
  }, [attempts, body, changed, complete, epoch, fail]);
  const choice = custom ? 'custom' : draft === null ? 'same' : draft === 'all' ? 'all' : KEEP_PRESETS[draft] ? String(draft) : 'custom';
  const pick = (next: string) => {
    setCustom(next === 'custom');
    if (next === 'same') setDraft(null);
    else if (next === 'all') setDraft('all');
    else if (next === 'custom') setDraft(typeof draft === 'number' ? draft : 30);
    else setDraft(Number(next));
  };
  const removes = preview?.removes ?? 0;
  return (
    <>
      <Row label="How long" htmlFor={id} icon={icon}>
        <select id={id} value={choice} disabled={busy} onChange={event => pick(event.currentTarget.value)}>
          {sameLabel && <option value="same">{sameLabel} ({keepText(inherited).toLowerCase()})</option>}
          <option value="all">Everything</option>
          {Object.entries(KEEP_PRESETS).map(([days, label]) => <option key={days} value={days}>{label}</option>)}
          <option value="custom">A number of days</option>
        </select>
      </Row>
      {choice === 'custom' && (
        <Row label="Days" htmlFor={`${id}-days`} icon={icon && CalendarDays}>
          <input id={`${id}-days`} type="number" min={1} max={MAX_DAYS} step={1} value={typeof draft === 'number' && Number.isFinite(draft) ? draft : ''} disabled={busy} onChange={event => setDraft(event.currentTarget.valueAsNumber)} />
        </Row>
      )}
      {preview?.keepsLess && (
        <div className="keep-warning" role="status">
          <p>{removes
            ? `Removes ${plural(removes, 'stored item')} from this library now${preview.after !== 'all' ? `, and removes items older than ${keepText(preview.after).toLowerCase()} going forward.` : ', and more as they get older.'}`
            : preview.after !== 'all'
              ? `Removes nothing now, and removes items older than ${keepText(preview.after).toLowerCase()} going forward.`
              : 'Removes nothing now, and removes things as they get older than this.'} Saved items and today's selection stay.</p>
          <p>Removed items don't come back on a refresh, and this can't be undone here.{preview.backupFirst ? ' A backup of the whole library is made first.' : ''}{preview.paidPosts ? ' X posts cost money to collect.' : ''}</p>
        </div>
      )}
      {changed && (
        <div className="form-buttons">
          <button type="button" className="btn" disabled={busy} onClick={() => { setDraft(keep); setCustom(false); }}>Cancel</button>
          <button type="button" className={removes ? 'btn btn-remove' : 'btn btn-primary'} disabled={busy || !preview} onClick={() => void run(async () => { if (!preview) return; try { await onSave(draft, removes, preview.after, preview.keepsLess); } catch (error) { setAttempts(count => count + 1); bumpEpoch(); throw error; } })}>{removes ? `Remove ${removes.toLocaleString()}` : 'Save'}</button>
        </div>
      )}
    </>
  );
}
