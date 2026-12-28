import { useEffect, useRef, useState, type ReactNode, type WheelEvent } from 'react';
import { QuotePassage } from './PodcastExcerpt.tsx';
import { audioTime, speakerLabel, type PodcastTranscript } from '../lib/podcasts.ts';
import { accumulateWheelPause, wheelDeltaPx, type WheelPauseState } from '../lib/transcript-timeline.ts';

const PAGE = 80;

export function PlayingPassages({ kind, segments, speakers, active, followIndex, timed, seek, note, children, quote }: {
  quote?: (index: number) => void; children?: ReactNode; note?: string | undefined; kind: 'transcript' | 'chapters';
  segments: PodcastTranscript['segments']; speakers?: Record<string, string>; active: number; followIndex?: number; timed: boolean; seek(time: number): void;
}) {
  const chapters = kind === 'chapters';
  const [follow, setFollow] = useState(true);
  const [page, setPage] = useState(0);
  const list = useRef<HTMLOListElement>(null);
  const wheelState = useRef<WheelPauseState>({ accumulated: 0, lastAt: 0 });
  const target = active >= 0 ? active : (followIndex ?? -1);
  const totalPages = Math.max(1, Math.ceil(segments.length / PAGE));
  const maxPage = totalPages - 1;
  const visiblePage = Math.min(maxPage, follow && target >= 0 ? Math.floor(target / PAGE) : page);
  const start = visiblePage * PAGE;

  useEffect(() => {
    if (!follow || target < 0) return;
    setPage(Math.min(maxPage, Math.floor(target / PAGE)));
    const view = list.current;
    const cue = view?.querySelector<HTMLElement>('[aria-current="time"], [data-follow-target="true"]');
    if (!view || !cue) return;
    const row = cue.getBoundingClientRect(), bounds = view.getBoundingClientRect();
    if (row.top < bounds.top || row.bottom > bounds.bottom) view.scrollTop += row.top - bounds.top - view.clientHeight / 3;
  }, [target, follow, maxPage]);

  const browse = (next: number) => {
    setFollow(false);
    setPage(Math.max(0, Math.min(maxPage, next)));
    if (list.current) list.current.scrollTop = 0;
  };
  const onWheel = (event: WheelEvent<HTMLOListElement>) => {
    if (!follow) return;
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const view = list.current;
    if (!view || view.scrollHeight <= view.clientHeight) return;
    const deltaPx = wheelDeltaPx(event.deltaY, event.deltaMode, view.clientHeight);
    const atTop = view.scrollTop <= 0 && deltaPx < 0;
    const atBottom = view.scrollTop + view.clientHeight >= view.scrollHeight - 1 && deltaPx > 0;
    if (atTop || atBottom) {
      wheelState.current = { accumulated: 0, lastAt: 0 };
      return;
    }
    const { pause, next } = accumulateWheelPause(wheelState.current, deltaPx, Date.now());
    wheelState.current = next;
    if (pause) setFollow(false);
  };
  const jumpTo = (seconds: number) => {
    if (timed) setFollow(true);
    seek(seconds);
  };
  // The Now Playing column's tab names it, so this has only its controls.
  return <section className="playing-panel" aria-label={chapters ? 'Playing chapters' : 'Playing transcript'}>
    {(timed || segments.length > PAGE) && <div className="playing-panel-head">
      {timed && <button type="button" className="btn btn-small" aria-pressed={follow} onClick={() => setFollow(current => !current)}>{follow ? 'Following' : 'Follow playback'}</button>}
      {segments.length > PAGE && <>
        <button type="button" className="btn btn-small" disabled={!visiblePage} onClick={() => browse(visiblePage - 1)}>Previous</button>
        <button type="button" className="btn btn-small" disabled={start + PAGE >= segments.length} onClick={() => browse(visiblePage + 1)}>Next</button>
        <span className="playing-page-count" aria-label={`Page ${visiblePage + 1} of ${totalPages}`}>{visiblePage + 1} / {totalPages}</span>
      </>}
    </div>}
    {note && <p className="hint">{note}</p>}
    {chapters && segments.length === 0 && !note && <p className="hint">No chapters are available for this episode.</p>}
    {segments.length > 0 && <ol className="playing-cues" ref={list} tabIndex={0} aria-label={chapters ? 'Episode chapters' : 'Transcript passages'} onWheel={onWheel} onTouchMove={() => setFollow(false)}
      onKeyDown={event => { if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].includes(event.key)) setFollow(false); }}>
      {segments.slice(start, start + PAGE).map((cue, i) => {
        const index = start + i;
        const speaker = cue.speaker ? speakerLabel(cue.speaker, speakers) : null;
        return <li key={index} aria-current={index === active ? 'time' : undefined} data-follow-target={index === target ? 'true' : undefined}>
          {cue.start === null
            ? <p>{speaker && <strong className="transcript-speaker">{speaker}</strong>}{cue.text}</p>
            : <button type="button" onClick={() => jumpTo(cue.start!)}><time>{audioTime(cue.start)}</time><span>{speaker && <strong className="transcript-speaker">{speaker}</strong>}{cue.text}</span></button>}
          {quote && <QuotePassage index={index} start={cue.start} onClick={() => quote(index)} />}
        </li>;
      })}
    </ol>}
    {children}
  </section>;
}
