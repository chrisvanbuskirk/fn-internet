export type SleepTimerOption =
  | 'off'
  | '5m'
  | '10m'
  | '15m'
  | '30m'
  | '45m'
  | '60m'
  | 'end_of_chapter'
  | 'end_of_episode';

export type SleepTimerPreset = Exclude<SleepTimerOption, 'off' | 'end_of_chapter' | 'end_of_episode'>;

export interface SleepTimerChapter {
  startTime: number;
  endTime?: number;
}

export interface SleepTimerState {
  option: SleepTimerOption;
  remainingSeconds: number | null;
  chapterEndTime: number | null;
  lastTickMs: number | null;
}

export const SLEEP_FADE_SECONDS = 10;

export const SLEEP_TIMED_PRESETS: ReadonlyArray<{ option: SleepTimerPreset; label: string; seconds: number }> = [
  { option: '5m', label: '5 minutes', seconds: 5 * 60 },
  { option: '10m', label: '10 minutes', seconds: 10 * 60 },
  { option: '15m', label: '15 minutes', seconds: 15 * 60 },
  { option: '30m', label: '30 minutes', seconds: 30 * 60 },
  { option: '45m', label: '45 minutes', seconds: 45 * 60 },
  { option: '60m', label: '1 hour', seconds: 60 * 60 },
];

export const IDLE_SLEEP_TIMER: SleepTimerState = {
  option: 'off',
  remainingSeconds: null,
  chapterEndTime: null,
  lastTickMs: null,
};

export function sleepTimerDurationSeconds(option: SleepTimerOption): number | null {
  return SLEEP_TIMED_PRESETS.find(preset => preset.option === option)?.seconds ?? null;
}

export function isTimedSleepOption(option: SleepTimerOption): boolean {
  return sleepTimerDurationSeconds(option) !== null;
}

export function sleepFadeFactor(remainingSeconds: number): number {
  if (!Number.isFinite(remainingSeconds)) return 1;
  if (remainingSeconds >= SLEEP_FADE_SECONDS) return 1;
  if (remainingSeconds <= 0) return 0;
  return remainingSeconds / SLEEP_FADE_SECONDS;
}

export function formatSleepCountdown(remainingSeconds: number): string {
  if (!Number.isFinite(remainingSeconds) || remainingSeconds <= 0) return '0:00';
  const total = Math.max(1, Math.ceil(remainingSeconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

export function sleepTimerShortLabel(state: SleepTimerState): string | null {
  if (state.option === 'off') return null;
  if (state.option === 'end_of_chapter') return 'End ch.';
  if (state.option === 'end_of_episode') return 'End';
  return state.remainingSeconds === null ? null : formatSleepCountdown(state.remainingSeconds);
}

export function chapterEndTime(currentTime: number, chapters: ReadonlyArray<SleepTimerChapter>): number | null {
  if (chapters.length === 0) return null;
  const sorted = [...chapters].sort((a, b) => a.startTime - b.startTime);
  let activeIndex = -1;
  for (let i = 0; i < sorted.length; i += 1) {
    const chapter = sorted[i];
    if (chapter && chapter.startTime <= currentTime + 0.25) activeIndex = i;
    else break;
  }
  if (activeIndex >= 0) {
    const active = sorted[activeIndex];
    const explicitEnd = active?.endTime;
    if (explicitEnd !== undefined && explicitEnd > currentTime + 0.25) return explicitEnd;
    const next = sorted[activeIndex + 1];
    if (next && next.startTime > currentTime + 0.25) return next.startTime;
    return null;
  }
  const first = sorted[0];
  return first && first.startTime > currentTime + 0.25 ? first.startTime : null;
}

export function chooseSleepTimer(
  option: SleepTimerOption,
  context: { playing: boolean; nowMs: number; currentTime: number; chapters: ReadonlyArray<SleepTimerChapter> },
): SleepTimerState {
  const duration = sleepTimerDurationSeconds(option);
  if (duration !== null) {
    return {
      option,
      remainingSeconds: duration,
      chapterEndTime: null,
      lastTickMs: context.playing ? context.nowMs : null,
    };
  }
  if (option === 'end_of_chapter') {
    return {
      option,
      remainingSeconds: null,
      chapterEndTime: chapterEndTime(context.currentTime, context.chapters),
      lastTickMs: null,
    };
  }
  return {
    option,
    remainingSeconds: null,
    chapterEndTime: null,
    lastTickMs: null,
  };
}

export function extendSleepTimer(
  state: SleepTimerState,
  extraSeconds: number,
  context: { playing: boolean; nowMs: number },
): SleepTimerState {
  if (!Number.isFinite(extraSeconds) || extraSeconds <= 0) return state;
  if (isTimedSleepOption(state.option)) {
    return {
      ...state,
      remainingSeconds: Math.max(0, state.remainingSeconds ?? 0) + extraSeconds,
      lastTickMs: context.playing ? (state.lastTickMs ?? context.nowMs) : null,
    };
  }
  return {
    option: '5m',
    remainingSeconds: extraSeconds,
    chapterEndTime: null,
    lastTickMs: context.playing ? context.nowMs : null,
  };
}

export function pauseSleepTimer(state: SleepTimerState, nowMs: number): SleepTimerState {
  if (!isTimedSleepOption(state.option)) return { ...state, lastTickMs: null };
  if (state.lastTickMs === null) return state;
  const elapsed = Math.max(0, (nowMs - state.lastTickMs) / 1000);
  return {
    ...state,
    remainingSeconds: Math.max(0, (state.remainingSeconds ?? 0) - elapsed),
    lastTickMs: null,
  };
}

export function resumeSleepTimer(state: SleepTimerState, nowMs: number): SleepTimerState {
  if (!isTimedSleepOption(state.option)) return state;
  return { ...state, lastTickMs: nowMs };
}

export function seekSleepTimer(
  state: SleepTimerState,
  currentTime: number,
  chapters: ReadonlyArray<SleepTimerChapter>,
): SleepTimerState {
  if (state.option !== 'end_of_chapter') return state;
  return { ...state, chapterEndTime: chapterEndTime(currentTime, chapters) };
}

export function effectiveSleepVolume(state: SleepTimerState, baseVolume: number, playing: boolean): number {
  const clampedBase = Math.min(1, Math.max(0, Number.isFinite(baseVolume) ? baseVolume : 1));
  if (playing && isTimedSleepOption(state.option) && state.remainingSeconds !== null) {
    return clampedBase * sleepFadeFactor(state.remainingSeconds);
  }
  return clampedBase;
}

export function tickSleepTimer(
  state: SleepTimerState,
  context: { playing: boolean; nowMs: number; currentTime: number },
): { next: SleepTimerState; triggeredNotice: string | null } {
  if (state.option === 'end_of_chapter') {
    if (context.playing && state.chapterEndTime !== null && context.currentTime >= state.chapterEndTime - 0.15) {
      return { next: IDLE_SLEEP_TIMER, triggeredNotice: 'Sleep timer paused at end of chapter.' };
    }
    return { next: state, triggeredNotice: null };
  }
  if (!isTimedSleepOption(state.option)) return { next: state, triggeredNotice: null };
  if (!context.playing) return { next: { ...state, lastTickMs: null }, triggeredNotice: null };
  if (state.remainingSeconds === null) return { next: IDLE_SLEEP_TIMER, triggeredNotice: null };
  const elapsed = state.lastTickMs === null ? 0 : Math.max(0, (context.nowMs - state.lastTickMs) / 1000);
  const remaining = Math.max(0, state.remainingSeconds - elapsed);
  if (remaining <= 0) {
    return { next: IDLE_SLEEP_TIMER, triggeredNotice: 'Sleep timer paused playback.' };
  }
  return {
    next: { ...state, remainingSeconds: remaining, lastTickMs: context.nowMs },
    triggeredNotice: null,
  };
}
