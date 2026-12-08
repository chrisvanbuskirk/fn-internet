import { useState } from 'react';
import { api } from '../lib/api.ts';
import { useTask } from '../lib/context.ts';
import { episodePath, playbackChanged } from '../lib/podcast-playback.tsx';
import type { AdBreak, ReviewedMarkers } from '../../../src/core/types.ts';
import { audioTime } from '../lib/podcasts.ts';

export function UndoAdMarkers({ id, batch }: { id: string; batch: string }) {
  const [busy, run] = useTask();
  const [outcome, setOutcome] = useState('');
  if (outcome) return <span role="status">{outcome}</span>;
  return <button type="button" className="btn btn-small" disabled={busy} onClick={() => void run(async () => {
    const { undone } = await api<{ undone: number }>(`${episodePath(id)}/undo-markers`, { method: 'POST', body: { batch } });
    setOutcome(undone ? 'Ad markers undone.' : 'These markers are no longer on this recording.');
    playbackChanged();
  })}>Undo ad markers</button>;
}

export function PodcastAdBreaks({ id, breaks, batches, seek }: { id: string; breaks?: AdBreak[]; batches?: ReviewedMarkers[]; seek?: (seconds: number) => void }) {
  const [shown, setShown] = useState(20);
  if (!breaks?.length) return null;
  return <details className="podcast-ad-breaks"><summary>Ad breaks ({breaks.length})</summary>
    <ol className="podcast-passages">{breaks.slice(0, shown).map(ad => <li key={ad.start}>
      <button className="text-btn" disabled={!seek} onClick={() => seek?.(ad.start)}>{audioTime(ad.start)}–{audioTime(ad.end)} · {ad.source === 'chapter' ? 'Sponsor chapter' : ad.source === 'reviewed' ? 'Reviewed ad' : 'Possible ad from transcript'}</button>
    </li>)}</ol>
    {breaks.length > shown && <button className="btn btn-small" onClick={() => setShown(n => n + 20)}>More ad breaks</button>}
    {batches?.map(({ batch, ranges }) => <div key={batch} className="actions">
      <UndoAdMarkers id={id} batch={batch} />
      <span className="hint">{ranges.map(r => `${audioTime(r.start)}–${audioTime(r.end)}`).join(', ')}</span>
    </div>)}
  </details>;
}
