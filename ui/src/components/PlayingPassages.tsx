import { useEffect, useRef, useState, type ReactNode } from 'react';
import { QuotePassage } from './PodcastExcerpt.tsx';
import { audioTime, speakerLabel, type PodcastTranscript } from '../lib/podcasts.ts';

const PAGE = 40;

export function PlayingPassages({ kind, segments, speakers, active, timed, seek, note, children, quote }: {
  quote?: (index: number) => void; children?: ReactNode; note?: string | undefined; kind: 'transcript' | 'chapters';
  segments: PodcastTranscript['segments']; speakers?: Record<string, string>; active: number; timed: boolean; seek(time: number): void;
}) {
  const chapters = kind === 'chapters';
  const [follow, setFollow] = useState(true);
  const [page, setPage] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  const visiblePage = Math.min(Math.max(0, Math.floor((segments.length - 1) / PAGE)), follow && active >= 0 ? Math.floor(active / PAGE) : page);
  const start = visiblePage * PAGE;

  useEffect(() => {
    if (!follow || active < 0) return;
    setPage(Math.floor(active / PAGE));
    const view = list.current, cue = view?.querySelector<HTMLElement>('[aria-current="time"]');
    if (!view || !cue) return;
    const row = cue.getBoundingClientRect(), bounds = view.getBoundingClientRect();
    if (row.top < bounds.top || row.bottom > bounds.bottom) view.scrollTop += row.top - bounds.top - view.clientHeight / 3;
  }, [active, follow]);
  const browse = (next: number) => { setFollow(false); setPage(next); if (list.current) list.current.scrollTop = 0; };
  // The Now Playing column's tab names it, so this has only its controls.
  return <section className="playing-panel" aria-label={chapters ? 'Playing chapters' : 'Playing transcript'}>
    {(timed || segments.length > PAGE) && <div className="playing-panel-head">
      {timed && <button className="btn btn-small" aria-pressed={follow} onClick={() => setFollow(!follow)}>Follow playback</button>}
      {segments.length > PAGE && <><button className="btn btn-small" disabled={!visiblePage} onClick={() => browse(visiblePage - 1)}>{chapters ? 'Previous' : 'Previous passages'}</button>
        <button className="btn btn-small" disabled={start + PAGE >= segments.length} onClick={() => browse(visiblePage + 1)}>{chapters ? 'More' : 'More passages'}</button></>}
    </div>}
    {note && <p className="hint">{note}</p>}
    {chapters && segments.length === 0 && !note && <p className="hint">No chapters are available for this episode.</p>}
    {segments.length > 0 && <ol className="playing-cues" ref={list} tabIndex={0} aria-label={chapters ? 'Episode chapters' : 'Transcript passages'} onWheel={() => setFollow(false)} onTouchMove={() => setFollow(false)}
      onKeyDown={event => { if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].includes(event.key)) setFollow(false); }}>
      {segments.slice(start, start + PAGE).map((cue, i) => {
        const speaker = cue.speaker ? speakerLabel(cue.speaker, speakers) : null;
        return <li key={start + i} aria-current={start + i === active ? 'time' : undefined}>
          {cue.start === null
            ? <p>{speaker && <strong className="transcript-speaker">{speaker}</strong>}{cue.text}</p>
            : <button onClick={() => seek(cue.start!)}><time>{audioTime(cue.start)}</time><span>{speaker && <strong className="transcript-speaker">{speaker}</strong>}{cue.text}</span></button>}
          {quote && <QuotePassage index={start + i} start={cue.start} onClick={() => quote(start + i)} />}
        </li>;
      })}
    </ol>}
    {children}
  </section>;
}
