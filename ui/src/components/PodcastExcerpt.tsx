import { useEffect, useRef, useState } from 'react';
import { Quote, X } from 'lucide-react';
import { excerptTime, MAX_CLIP_SECONDS, parseExcerptTime, podcastQuote } from '../../../src/core/podcast-excerpts.ts';
import { api } from '../lib/api.ts';
import { copyToClipboard } from '../lib/chat-copy.ts';
import { native } from '../lib/native.ts';
import { usePodcastPlayback, type ExcerptTarget } from '../lib/podcast-playback.tsx';
import { transcriptTiming } from '../lib/podcasts.ts';

export function QuotePassage({ start, index, onClick }: { start: number | null; index: number; onClick(): void }) {
  const label = start === null ? `Quote passage ${index + 1}` : `Quote passage at ${excerptTime(start)}`;
  return <button type="button" className="icon-btn quote-passage" title={label} aria-label={label} onClick={onClick}><Quote size={14} /></button>;
}

export function PodcastExcerpt() {
  const { excerpt, setExcerpt } = usePodcastPlayback();
  return excerpt && <ExcerptSheet key={`${excerpt.item.id}/${excerpt.first ?? 'audio'}`} target={excerpt} close={() => setExcerpt(null)} />;
}

function ExcerptSheet({ target, close }: { target: ExcerptTarget; close(): void }) {
  const { item, detail, first, at, duration } = target;
  const passages = detail.transcript?.segments ?? [];
  const [last, setLast] = useState(first ?? 0);
  const quoteAt = (index: number) => first === undefined ? null : podcastQuote(item, passages, first, index, duration);
  const quote = quoteAt(last);
  const start = quote?.start ?? (duration && at >= duration ? Math.max(0, duration - 30) : at);
  const defaultEnd = (from: number) => Math.min(from + 30, duration || from + 30);
  const selectedEnd = (selection: typeof quote) => selection?.start != null && selection.end !== null && selection.end > selection.start ? selection.end : defaultEnd(start);
  const [from, setFrom] = useState(() => excerptTime(start));
  const [to, setTo] = useState(() => excerptTime(selectedEnd(quote)));
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, inform] = useState('');
  const key = useRef(''), dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { const el = dialog.current!; el.showModal(); return () => el.close(); }, []);
  const extend = (index: number) => {
    setLast(index); setSaved(false); key.current = ''; inform('');
    const next = quoteAt(index);
    setTo(excerptTime(selectedEnd(next)));
  };
  const work = async (action: () => Promise<string>) => {
    setBusy(true); inform('');
    try { inform(await action()); }
    catch (error) { inform(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  const begin = parseExcerptTime(from), end = parseExcerptTime(to);
  const validRange = begin !== null && end !== null && end > begin && end - begin <= MAX_CLIP_SECONDS && (!duration || end <= duration + 0.05);
  const revision = detail.audioRevision;
  const title = quote ? 'Clips and quotes' : 'Export audio clip';
  return <dialog ref={dialog} className="sheet excerpt-sheet" aria-label={title} onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header className="sheet-head"><h2>{title}</h2><button className="icon-btn" aria-label="Close" disabled={busy} onClick={close}><X size={16} /></button></header>
    <div className="sheet-body stack"><p className="row-meta">{item.sourceName} · {item.title}</p>
      {quote && <>
        <blockquote>{quote.words}</blockquote>
        <div className="actions">{quote.start !== null && <time>{excerptTime(quote.start)}</time>}
          {last + 1 < passages.length && <button className="text-btn" disabled={busy} onClick={() => extend(last + 1)}>Include next passage</button>}
          {last !== first && <button className="text-btn" disabled={busy} onClick={() => extend(last - 1)}>Remove last passage</button>}
        </div>
        <div className="actions"><button className="btn" disabled={busy} onClick={() => void work(async () => { await copyToClipboard(quote.copy); return 'Quote copied.'; })}>Copy quote</button>
          <button className="btn" disabled={busy || saved || quote.note.body.length > 12000} onClick={() => void work(async () => {
            key.current ||= crypto.randomUUID();
            await api('/notes', { method: 'POST', body: quote.note, idempotencyKey: key.current }); setSaved(true); return 'Saved in Agent → Notes.';
          })}>{saved ? 'Note saved' : 'Save as cited note'}</button></div>
        {quote.note.body.length > 12000 && <p className="hint">Choose fewer passages to fit this quote in a note.</p>}
      </>}
      {revision && <fieldset className="clip-range"><legend>Audio clip</legend>
        {quote && detail.transcript && <p className="hint">{transcriptTiming(detail.transcript) ?? 'Publisher timestamps can differ from downloaded audio.'}</p>}
        <div className="clip-times"><label>Start<input disabled={busy} value={from} onChange={e => setFrom(e.currentTarget.value)} /></label>
          <label>End<input disabled={busy} value={to} onChange={e => setTo(e.currentTarget.value)} /></label></div>
        <p className="hint">Use minutes and seconds. Choose up to 10 minutes{duration ? ` within ${excerptTime(duration)}` : ''}.</p>
        <button className="btn btn-primary" disabled={busy || !validRange || !detail.transcription.ffmpeg} onClick={() => void work(async () =>
          await native.exportPodcastClip(item.id, revision, begin!, end!) ? 'Audio clip exported.' : 'Export canceled.')}>Export audio clip…</button>
        {!detail.transcription.ffmpeg && <p className="hint">Set up FFmpeg in Settings → Podcasts to export a clip.</p>}
      </fieldset>}
      {quote && !revision && <p className="hint">Download this episode to export an audio clip.</p>}
      <p className="hint excerpt-status" role="status">{busy ? 'Working…' : message}</p>
    </div>
  </dialog>;
}
