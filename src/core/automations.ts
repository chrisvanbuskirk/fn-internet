import { z } from 'zod';
import { MAX_DIGEST_SHOWS } from './podcast-digest.js';

/**
 * Automations: a request a person wrote once, in their own words, and the hours and days it runs. Each run is a new chat
 * in those words, so a run that read strangers' words can't mark the next one. Nobody is there when one runs, so the gate
 * treats a run like a program's message for anything it would do at once, except changing Home before it has read
 * strangers' words, which is what typing the same request into Home's field would do. See docs/prompt-injection.html.
 */

export const AUTOMATION_TARGETS = ['chat', 'home'] as const;
export type AutomationTarget = typeof AUTOMATION_TARGETS[number];
/** Every day of the week, Sunday first, as `Date.getDay()` counts them. */
export const EVERY_DAY: readonly number[] = [0, 1, 2, 3, 4, 5, 6];
/** Each run is a model request on the person's own plan, so a library can only hold so many. */
export const MAX_AUTOMATIONS = 25;
export const MAX_AUTOMATION_NAME = 80;
/** The same as a question typed into the Ask field. */
export const MAX_AUTOMATION_WORDS = 4_000;
const TICK_MS = 60_000;
// A week and a day, so a weekly automation's last and next runs are always found.
const DAYS_TO_LOOK = 8;

export interface Automation {
  id: string;
  name: string;
  /** The person's own words, sent as the run's message. */
  instruction: string;
  /** `home` runs as though typed into Home's field, so it can change the page. */
  target: AutomationTarget;
  /** Present on a podcast digest. Feed names can change or coincide, so keep the source IDs. */
  podcastShows?: string[];
  hours: number[];
  days: number[];
  enabled: boolean;
  /** Which agent CLI runs it. Null uses the first one that's ready. */
  runtime: string | null;
  /** Slots at or before this don't count, so creating, rescheduling, or turning one on doesn't run it at once. */
  armedAt: string;
  lastRunAt: string | null;
  lastChatId: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AutomationView extends Automation {
  nextRunAt: string | null;
  running: boolean;
  /** Cards its runs made that are still waiting for the person. */
  waiting: number;
  runs: number;
}

const hourList = z.array(z.number().int().min(0).max(23)).min(1).max(24)
  .refine(values => new Set(values).size === values.length, 'Hours must not repeat.')
  .transform(values => [...values].sort((a, b) => a - b));
const dayList = z.array(z.number().int().min(0).max(6)).min(1).max(7)
  .refine(values => new Set(values).size === values.length, 'Days must not repeat.')
  .transform(values => [...values].sort((a, b) => a - b));
const fields = {
  name: z.string().trim().min(1).max(MAX_AUTOMATION_NAME),
  instruction: z.string().trim().min(1).max(MAX_AUTOMATION_WORDS),
  target: z.enum(AUTOMATION_TARGETS),
  podcastShows: z.array(z.string().min(1).max(200)).min(1).max(MAX_DIGEST_SHOWS)
    .refine(ids => new Set(ids).size === ids.length, 'Choose each show only once.').optional(),
  hours: hourList,
  days: dayList,
  enabled: z.boolean(),
  runtime: z.string().min(1).max(40).nullable(),
};

export const automationInput = z.strictObject({
  ...fields,
  target: fields.target.default('chat'),
  days: dayList.default([...EVERY_DAY]),
  enabled: fields.enabled.default(true),
  runtime: fields.runtime.default(null),
});
export const automationChange = z.strictObject({
  name: fields.name.optional(), instruction: fields.instruction.optional(), target: fields.target.optional(),
  podcastShows: fields.podcastShows,
  hours: fields.hours.optional(), days: fields.days.optional(), enabled: fields.enabled.optional(), runtime: fields.runtime.optional(),
}).refine(change => Object.keys(change).length > 0, 'Nothing to change.');

/** The local time of one of the hours on the day `back` days before `now`, or after it when `back` is negative. */
function slotOn(now: number, back: number, hour: number): Date {
  const date = new Date(now);
  date.setDate(date.getDate() - back);
  date.setHours(hour, 0, 0, 0);
  return date;
}

/** The latest scheduled time at or before `now`, in the host's time zone, or null when none falls in the last week. */
export function lastAutomationSlot(hours: readonly number[], days: readonly number[], now: number): number | null {
  const latestFirst = [...hours].sort((a, b) => b - a);
  for (let back = 0; back < DAYS_TO_LOOK; back++) {
    for (const hour of latestFirst) {
      const slot = slotOn(now, back, hour);
      if (days.includes(slot.getDay()) && slot.getTime() <= now) return slot.getTime();
    }
  }
  return null;
}

/** The first scheduled time after `now`. */
export function nextAutomationSlot(hours: readonly number[], days: readonly number[], now: number): number | null {
  const earliestFirst = [...hours].sort((a, b) => a - b);
  for (let ahead = 0; ahead < DAYS_TO_LOOK; ahead++) {
    for (const hour of earliestFirst) {
      const slot = slotOn(now, -ahead, hour);
      if (days.includes(slot.getDay()) && slot.getTime() > now) return slot.getTime();
    }
  }
  return null;
}

/**
 * Whether a slot has passed since it was armed and since it last ran. Only the latest slot counts, so one missed while the
 * computer was asleep or off runs once when it wakes, however many went by.
 */
export function automationDue(automation: Pick<Automation, 'enabled' | 'hours' | 'days' | 'armedAt' | 'lastRunAt'>, now: number): boolean {
  if (!automation.enabled) return false;
  const slot = lastAutomationSlot(automation.hours, automation.days, now);
  if (slot === null) return false;
  return slot > Math.max(Date.parse(automation.armedAt), automation.lastRunAt ? Date.parse(automation.lastRunAt) : 0);
}

export interface AutomationSchedulerOptions {
  /** Runs whatever is due, one at a time, and resolves when it's done. It's handed a signal that stopping aborts. */
  runDue(signal: AbortSignal): Promise<void>;
  /** Lets the owner include a run when waiting for a graceful close. */
  track?(work: Promise<void>): void;
}

/**
 * Looks each minute for an automation that's due. It runs only where the app's own schedule is on, so a development
 * library, a test, or a server started with refresh off never makes a model request by itself.
 */
export class AutomationScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = true;
  private controller: AbortController | null = null;

  constructor(private readonly options: AutomationSchedulerOptions) {}

  start(): void {
    this.stopped = false;
    void this.tick();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.controller?.abort('stopped');
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    const controller = new AbortController();
    this.controller = controller;
    const work = this.options.runDue(controller.signal).catch(() => undefined);
    this.options.track?.(work);
    await work;
    this.controller = null;
    if (this.stopped) return;
    // Wall-clock polling notices a slot that passed during sleep; a long timer would not.
    this.timer = setTimeout(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }
}
