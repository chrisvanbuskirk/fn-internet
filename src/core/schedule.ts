export interface RefreshOutcome { ok: boolean; /** Nothing could be reached, so whatever was due still is. */ offline?: boolean }
export interface ScheduleStatus {
  hours: number[];
  running: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastOk: boolean | null;
  /** Since when this computer has looked offline, while a refresh waits for it to be back. */
  offlineSince: string | null;
}
export interface RefreshSchedulerOptions {
  /** Every hour anything is due at. It is read again each minute, because a person can change a schedule at any time. */
  hours(): number[];
  /** Runs one refresh. Resolve to null when another refresh already holds the lock. */
  run(): Promise<RefreshOutcome | null>;
  /** Whether a slot was missed while the host was asleep or off. */
  anyDue(): boolean;
  /** Lets the owner include scheduled work when waiting for a graceful close. */
  track?(work: Promise<void>): void;
  now?: () => number;
}

const TICK_MS = 60_000;
/**
 * How soon a refresh that found this computer offline tries again. The first few come a minute apart, because a computer
 * that just woke is often back on its network within one.
 */
const OFFLINE_RETRY_MS = 5 * 60_000;
const QUICK_RETRIES = 3;
const SLOT_MARGIN_MS = 15 * 60_000;
export const DEFAULT_REFRESH_HOURS: readonly number[] = [7, 12, 19];
/** A section is what one connector collects. X is one shared request, so it can only be scheduled here. */
export const SCHEDULE_SECTIONS = ['rss', 'podcast', 'youtube', 'x', 'bluesky', 'mastodon'] as const;
export type ScheduleSection = typeof SCHEDULE_SECTIONS[number];

/** Whether a slot has passed since this was last tried. A failed try waits for the next slot, too. */
export function isDue(hours: readonly number[], since: number, now: number): boolean {
  return hours.length > 0 && previousSlot([...hours], now) > since;
}

/** Whether a run starting now is a slot's own, allowing for one that starts a little late. */
export function atSlot(hours: readonly number[], now: number): boolean {
  return isDue(hours, now - SLOT_MARGIN_MS, now);
}

/** When a schedule next runs, or null when it only runs if asked. */
export function nextRun(hours: readonly number[], now: number): number | null {
  return hours.length ? nextSlot([...hours], now) : null;
}

export function parseRefreshHours(value: string): number[] {
  const hours = value.split(',').map(entry => {
    if (!/^\d{1,2}$/.test(entry) || Number(entry) > 23) throw new Error('Refresh hours must be comma-separated integers from 0 to 23.');
    return Number(entry);
  });
  if (!hours.length || new Set(hours).size !== hours.length) throw new Error('Refresh hours must not be empty or repeat.');
  return hours.sort((a, b) => a - b);
}

/** The first scheduled local time after `now`. Follows the host's clock and time zone. */
export function nextSlot(hours: number[], now: number): number {
  for (let days = 0; days < 3; days++) {
    for (const hour of hours) {
      const date = new Date(now);
      date.setDate(date.getDate() + days);
      date.setHours(hour, 0, 0, 0);
      if (date.getTime() > now) return date.getTime();
    }
  }
  throw new Error('No refresh hours are configured.');
}

/** The latest scheduled local time at or before `now`. */
export function previousSlot(hours: number[], now: number): number {
  for (let days = 0; days < 3; days++) {
    for (const hour of [...hours].reverse()) {
      const date = new Date(now);
      date.setDate(date.getDate() - days);
      date.setHours(hour, 0, 0, 0);
      if (date.getTime() <= now) return date.getTime();
    }
  }
  throw new Error('No refresh hours are configured.');
}

/** One time in Home's schedule: from `at` minutes after local midnight, `design` shows until the next time. */
export interface HomeTime { at: number; design: string }
export const HOME_TIMES_MAX = 8;
/** Minutes between two times, so a design shows long enough to be read, and a schedule can't make the window reload all day. */
export const HOME_TIMES_GAP = 30;
const DAY_MINUTES = 24 * 60;
// A morning design starts Home's day. One that starts later than this isn't a morning, so the day starts at midnight.
const HOME_DAY_STARTS_BY = 12 * 60;

/** "07:30" as minutes after midnight. */
export function parseClock(value: string): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error('A time is written as 07:30, from 00:00 to 23:59.');
  return Number(match[1]) * 60 + Number(match[2]);
}

export function clockLabel(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Why these times can't be a schedule, or null. They have to be in order already. */
export function homeTimesRefusal(times: readonly HomeTime[]): string | null {
  if (times.length > HOME_TIMES_MAX) return `A schedule has at most ${HOME_TIMES_MAX} times.`;
  for (let index = 0; index < times.length; index++) {
    const time = times[index]!;
    if (!Number.isInteger(time.at) || time.at < 0 || time.at >= DAY_MINUTES) return 'A time is from 00:00 to 23:59.';
    if (index === 0) continue;
    const gap = time.at - times[index - 1]!.at;
    if (gap <= 0) return `${clockLabel(time.at)} is in the schedule twice.`;
    if (gap < HOME_TIMES_GAP) return `${clockLabel(times[index - 1]!.at)} and ${clockLabel(time.at)} are less than ${HOME_TIMES_GAP} minutes apart.`;
  }
  // The last time of the day runs on into the first one of the next.
  if (times.length > 1 && times[0]!.at + DAY_MINUTES - times.at(-1)!.at < HOME_TIMES_GAP) return `${clockLabel(times.at(-1)!.at)} and ${clockLabel(times[0]!.at)} are less than ${HOME_TIMES_GAP} minutes apart.`;
  return null;
}

/** The local time `minutes` after midnight, `days` from `now`'s day. Follows the host's clock and time zone, like refresh hours. */
function localAt(now: number, days: number, minutes: number): number {
  const date = new Date(now);
  date.setDate(date.getDate() + days);
  date.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return date.getTime();
}

/**
 * Which time is in force at `now`, when it began, and when the next one starts, or null with no schedule. The times are in
 * order. A design that starts in the evening runs on past midnight, until the first time of the next day.
 */
export function homeSlot(times: readonly HomeTime[], now: number): { index: number; startedAt: number; nextAt: number } | null {
  if (!times.length) return null;
  let found: { index: number; startedAt: number } | null = null;
  for (let days = 0; days > -3 && !found; days--) {
    for (let index = times.length - 1; index >= 0; index--) {
      const startedAt = localAt(now, days, times[index]!.at);
      if (startedAt <= now) { found = { index, startedAt }; break; }
    }
  }
  for (let days = 0; days < 3; days++) {
    for (const time of times) {
      const nextAt = localAt(now, days, time.at);
      if (nextAt > now) return { ...found!, nextAt };
    }
  }
  throw new Error('No time comes next.');
}

/** The next time it's `minutes` after midnight, after `now`, on the host's clock. */
export function nextClock(minutes: number, now: number): number {
  for (let days = 0; days < 3; days++) {
    const at = localAt(now, days, minutes);
    if (at > now) return at;
  }
  throw new Error('No time comes next.');
}

/**
 * The day whose items Home shows: the local date, except that until the first design of the morning starts, it's still
 * yesterday's. So a page read after midnight keeps the evening's items, and doesn't change under the reader at 00:00.
 */
export function homeDay(times: readonly HomeTime[], now: number): string {
  const first = times[0]?.at ?? 0;
  const startsAt = first < HOME_DAY_STARTS_BY ? first : 0;
  const date = new Date(now);
  if (date.getHours() * 60 + date.getMinutes() < startsAt) date.setDate(date.getDate() - 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * Runs the shared refresh at every hour something is scheduled for, while the host is awake.
 * The refresh itself decides what is due. A slot missed during sleep runs once on wake; opening
 * the app only collects when a slot was missed, so reopening it cannot repeatedly spend provider credits.
 */
export class RefreshScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private due: number | null = null;
  /** When to try again before the next scheduled hour, after a refresh that couldn't run. */
  private retryAt: number | null = null;
  private offlineSince: string | null = null;
  private offlineTries = 0;
  private lastTickAt: number;
  private running = false;
  private ticking = false;
  /** Something changed that lets work through which a refresh would have left. */
  private again = false;
  private stopped = true;
  private lastRunAt: string | null = null;
  private lastOk: boolean | null = null;
  private readonly now: () => number;

  constructor(private readonly options: RefreshSchedulerOptions) {
    this.now = options.now ?? Date.now;
    this.lastTickAt = this.now();
  }

  start(): void {
    this.stopped = false;
    const now = this.now();
    this.lastTickAt = now;
    this.due = this.options.anyDue() ? now : nextRun(this.options.hours(), now);
    void this.tick();
  }

  stop(): void {
    this.stopped = true;
    this.due = null;
    this.retryAt = null;
    clearTimeout(this.timer);
  }

  /** Clears offline backoff immediately after a manual refresh succeeds online. */
  markOnline(): void {
    this.online();
    if (!this.options.anyDue()) this.retryAt = null;
  }

  /**
   * Collects what's still due now rather than at the next hour, once what kept it from being collected has gone, such as
   * saved keys being locked. With nothing due it does nothing.
   */
  catchUp(): void {
    if (this.stopped) return;
    if (this.running) { this.again = true; return; }
    if (!this.options.anyDue()) return;
    this.retryAt = this.now();
    if (this.ticking) return;
    clearTimeout(this.timer);
    void this.tick();
  }

  /**
   * Whether a refresh is about to run: its hour has come, or it's to be tried again shortly. This isn't the same as
   * something being due. What a refresh leaves for the next hour, such as X once the day's allowance is spent or a
   * service that's down, stays due without another refresh coming for it.
   */
  waiting(): boolean {
    return this.retryAt !== null || (this.due !== null && this.due <= this.now());
  }

  status(): ScheduleStatus {
    return {
      hours: this.options.hours(), running: this.running,
      nextRunAt: this.next() === null ? null : new Date(this.next()!).toISOString(),
      lastRunAt: this.lastRunAt, lastOk: this.lastOk, offlineSince: this.offlineSince,
    };
  }

  private next(): number | null {
    return this.due === null || this.retryAt === null ? this.due ?? this.retryAt : Math.min(this.due, this.retryAt);
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    this.ticking = true;
    const now = this.now();
    // A wall-clock jump much larger than one tick means the machine woke from sleep: give Wi-Fi fresh 1-minute retries.
    if (now - this.lastTickAt > TICK_MS * 2) this.offlineTries = 0;
    this.lastTickAt = now;
    // Follow schedule changes in either direction: earlier, later, or turned off.
    const soonest = nextRun(this.options.hours(), now);
    if (soonest === null) {
      if (this.due !== null && this.due > now) this.due = null;
      this.retryAt = null;
      this.online();
    } else if (this.due === null || (this.due > now && soonest !== this.due)) {
      this.due = soonest;
    }
    const next = this.next();
    if (next !== null && this.now() >= next) {
      const work = this.fire();
      this.options.track?.(work);
      await work;
    }
    this.ticking = false;
    if (this.stopped) return;
    // Wall-clock polling notices a slot that passed during sleep; a long timer would not.
    const after = this.next();
    const wait = after === null ? TICK_MS : Math.max(0, Math.min(TICK_MS, after - this.now()));
    this.timer = setTimeout(() => void this.tick(), wait);
    this.timer.unref?.();
  }

  private async fire(): Promise<void> {
    this.running = true;
    const startedAt = this.now();
    const nextWhileRunning = nextRun(this.options.hours(), startedAt);
    let retryIn: number | null = null;
    try {
      const outcome = await this.options.run();
      if (outcome?.offline) {
        this.offlineSince ??= new Date(this.now()).toISOString();
        retryIn = this.offlineTries++ < QUICK_RETRIES ? TICK_MS : OFFLINE_RETRY_MS;
      } else if (outcome) {
        this.online();
        this.lastRunAt = new Date(this.now()).toISOString();
        this.lastOk = outcome.ok;
      } else {
        // Another refresh held the lock; retry on the next tick instead of skipping until the next scheduled hour.
        retryIn = TICK_MS;
      }
    } catch {
      this.online();
      this.lastRunAt = new Date(this.now()).toISOString();
      this.lastOk = false;
    } finally {
      this.running = false;
      if (!this.stopped) {
        const after = this.now();
        this.due = nextRun(this.options.hours(), after);
        // If a scheduled slot passed while a sleep-interrupted refresh was unwinding, catch up on the next tick instead of skipping it.
        if (retryIn === null && nextWhileRunning !== null && nextWhileRunning <= after && this.options.anyDue()) retryIn = TICK_MS;
        if (retryIn === null && this.again && this.options.anyDue()) retryIn = 0;
        this.again = false;
        this.retryAt = retryIn === null ? null : after + retryIn;
      }
    }
  }

  private online(): void {
    this.offlineSince = null;
    this.offlineTries = 0;
  }
}
