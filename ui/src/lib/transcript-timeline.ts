import type { PodcastTranscript } from './podcasts.ts';

/** Index the cue boundaries once. The latest starting active cue wins where speakers overlap. */
export function transcriptTimeline(segments: PodcastTranscript['segments']) {
  const timed = segments.flatMap(({ start, end }, index) => start === null ? [] : [{ start, end, index }])
    .sort((a, b) => a.start - b.start || a.index - b.index);
  const starts = timed.map((cue, i) => ({ ...cue, end: cue.end ?? timed[i + 1]?.start ?? Infinity }));
  const times = [...new Set(starts.flatMap(cue => [cue.start, cue.end]))].sort((a, b) => a - b);
  const stack: typeof starts = [];
  let next = 0;
  return times.map(time => {
    while (next < starts.length && starts[next]!.start === time) stack.push(starts[next++]!);
    while (stack.length && stack.at(-1)!.end <= time) stack.pop();
    return { time, index: stack.at(-1)?.index ?? -1 };
  });
}

export function currentPassage(timeline: ReturnType<typeof transcriptTimeline>, time: number) {
  let low = 0, high = timeline.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (timeline[mid]!.time <= time) low = mid + 1;
    else high = mid;
  }
  return timeline[low - 1]?.index ?? -1;
}

/** Current passage, or the most recent passage started before `time` so brief gaps between sentences never lose the page. */
export function followPassage(timeline: ReturnType<typeof transcriptTimeline>, time: number) {
  let low = 0, high = timeline.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (timeline[mid]!.time <= time) low = mid + 1;
    else high = mid;
  }
  for (let i = low - 1; i >= 0; i--) {
    if (timeline[i]!.index >= 0) return timeline[i]!.index;
  }
  return -1;
}

/** Converts a DOM WheelEvent vertical delta across pixel (0), line (1), and page (2) modes into pixels. */
export function wheelDeltaPx(deltaY: number, deltaMode: number, pageHeight: number): number {
  if (deltaMode === 1) return deltaY * 20;
  if (deltaMode === 2) return deltaY * Math.max(1, pageHeight);
  return deltaY;
}

export interface WheelPauseState {
  accumulated: number;
  lastAt: number;
}

/**
 * Accumulates vertical wheel movement within a short window so intentional slow trackpad scrolls and line/page-mode
 * mouse wheels disengage auto-follow while tiny single-tick grazes do not.
 */
export function accumulateWheelPause(
  state: WheelPauseState,
  deltaPx: number,
  now: number,
  threshold = 12,
  windowMs = 300,
): { pause: boolean; next: WheelPauseState } {
  if (!Number.isFinite(deltaPx) || deltaPx === 0) return { pause: false, next: state };
  const expired = now - state.lastAt > windowMs;
  const flipped = state.accumulated !== 0 && Math.sign(state.accumulated) !== Math.sign(deltaPx);
  const total = (expired || flipped ? 0 : state.accumulated) + deltaPx;
  if (Math.abs(total) >= threshold) {
    return { pause: true, next: { accumulated: 0, lastAt: now } };
  }
  return { pause: false, next: { accumulated: total, lastAt: now } };
}
