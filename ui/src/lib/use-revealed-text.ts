import { useEffect, useRef, useState } from 'react';
import { LAST_WORD_MS, paceStep, PLAY_FROM_START_CHARS, wordEnd, type Pace } from './answer-stream.ts';

/** Words fade in over this long (`.word-in` in app.css), so an answer stays live until its last ones have. */
const FADE_MS = 420;
/** At most this many redraws a second. More of them wouldn't look any smoother, and each one lays the answer out again. */
const FRAME_MS = 30;

const stillness = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * An answer's words, let out at an even pace while it's being written. `live` stays true until the last of them has
 * faded in. Someone who asked their computer for less motion gets the words as they come.
 */
export function useRevealedText(text: string, running: boolean): { shown: string; live: boolean } {
  const [length, setLength] = useState(() => running && text.length <= PLAY_FROM_START_CHARS && !stillness() ? 0 : text.length);
  const [live, setLive] = useState(running && !stillness());
  const pace = useRef<Pace>({ at: length, speed: 0 });
  const now = useRef({ text, running, grewAt: 0 });
  if (now.current.text !== text) now.current.grewAt = performance.now();
  now.current.text = text;
  now.current.running = running;

  useEffect(() => {
    if (stillness()) {
      pace.current = { at: text.length, speed: 0 };
      setLength(text.length);
      setLive(false);
      return;
    }
    if (running) setLive(true);
    else if (pace.current.at >= text.length && !live) { setLength(text.length); return; }
    let frame = 0;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let last = performance.now();
    const step = (time: number) => {
      const elapsed = time - last;
      if (elapsed < FRAME_MS) { frame = requestAnimationFrame(step); return; }
      last = time;
      const { text: whole, running: writing, grewAt } = now.current;
      pace.current = paceStep(pace.current, whole.length, elapsed, !writing);
      const rested = !writing || time - grewAt > LAST_WORD_MS;
      const end = wordEnd(whole, pace.current.at, rested);
      setLength(end);
      if (end < whole.length) { frame = requestAnimationFrame(step); return; }
      if (!writing) settle = setTimeout(() => setLive(false), FADE_MS);
    };
    frame = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(frame); clearTimeout(settle); };
  // `live` only matters at the moment one of the others changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, running]);

  return { shown: text.slice(0, length), live };
}
