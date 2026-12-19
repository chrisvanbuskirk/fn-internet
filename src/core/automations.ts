import { z } from 'zod';
import { MAX_DIGEST_SHOWS } from './podcast-digest.js';

const automationFolderName = z.string().trim().min(1).max(60);

/**
 * Automations: a request a person wrote once, in their own words, and the hours and days it runs. Each run is a new chat
 * in those words, so a run that read strangers' words can't mark the next one. Nobody is there when one runs, so the gate
 * treats a run like a program's message for anything it would do at once, except changing Home before it has read
 * strangers' words, which is what typing the same request into Home's field would do. For `target: 'note'`, the host
 * itself writes the run's final text into a dated briefing note or appends it to a chosen living dossier note.
 * See docs/prompt-injection.html.
 */

export const AUTOMATION_TARGETS = ['chat', 'home', 'note'] as const;
export type AutomationTarget = typeof AUTOMATION_TARGETS[number];

export const AUTOMATION_WINDOWS = ['sinceLastRun', 'today', 'yesterday', 'past7Days'] as const;
export type AutomationWindow = typeof AUTOMATION_WINDOWS[number];

export const AUTOMATION_CONNECTORS = ['rss', 'podcast', 'youtube', 'x', 'bluesky', 'mastodon', 'saved-page'] as const;

export interface AutomationScope {
  folders?: string[];
  sourceIds?: string[];
  connectors?: (typeof AUTOMATION_CONNECTORS)[number][];
  savedOnly?: boolean;
  unreadOnly?: boolean;
  window?: AutomationWindow;
  /** When true, skip running the model if zero library items match this scope in the window. */
  skipIfEmpty?: boolean;
}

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
  /** `home` runs as though typed into Home's field; `note` saves the answer to Notes; `chat` keeps it as a run chat. */
  target: AutomationTarget;
  /** Present on a podcast digest. Feed names can change or coincide, so keep the source IDs. */
  podcastShows?: string[];
  /** Optional model ID pinned for this automation. Null uses the runtime's default. */
  model?: string | null;
  /** Optional structured scope that bounds what the automation focuses on and enables skip-when-empty. */
  scope?: AutomationScope | null;
  /** When target is 'note', optional existing note ID to append dated sections into (living dossier). Null creates a new dated note each run. */
  destinationNoteId?: string | null;
  /** Most recent note created or updated by this automation, for Home widgets and quick links. */
  lastNoteId?: string | null;
  hours: number[];
  days: number[];
  enabled: boolean;
  /** Which agent CLI runs it. Null uses the first one that's ready. */
  runtime: string | null;
  /** Slots at or before this don't count, so creating, rescheduling, or turning one on doesn't run it at once. */
  armedAt: string;
  lastRunAt: string | null;
  lastSuccessAt?: string | null;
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

export interface AutomationStarter {
  id: string;
  name: string;
  summary: string;
  instruction: string;
  target: AutomationTarget;
  hours: number[];
  days: number[];
  scope: AutomationScope;
}

export const AUTOMATION_STARTERS: readonly AutomationStarter[] = [
  {
    id: 'morning-briefing',
    name: 'Morning Cross-Medium Briefing',
    summary: 'Group the last 24 hours of articles, podcasts, and posts into 3 to 5 themes with clickable citations.',
    instruction: 'Review the last 24 hours across my shared library (websites, podcasts, Saved links, and people I follow). Group the most important developments into 3 to 5 concise themes, call out any stories being discussed across more than one source, and cite every referenced item with item:ID (or item:ID@seconds for podcast passages).',
    target: 'note',
    hours: [7],
    days: [...EVERY_DAY],
    scope: { window: 'yesterday', skipIfEmpty: true },
  },
  {
    id: 'topic-watchlist',
    name: 'Topic Watchlist',
    summary: 'Track new mentions of a topic since the last run and append findings to a living dossier note.',
    instruction: 'Search my library for new items, transcripts, and posts since the last run about [replace with your topic]. Summarize only genuinely new developments, quote key facts, and cite every item with item:ID. If nothing substantive arrived, say so briefly.',
    target: 'note',
    hours: [8],
    days: [1, 2, 3, 4, 5],
    scope: { window: 'sinceLastRun', skipIfEmpty: true },
  },
  {
    id: 'contrasting-viewpoints',
    name: 'Contrasting Viewpoints Digest',
    summary: 'Surface disagreements and different angles across your sources over the past week.',
    instruction: 'Look across the past 7 days of my shared library for topics where two or more sources or people take different perspectives or reach conflicting conclusions. Present each topic with the competing arguments fairly summarized and cite every source with item:ID.',
    target: 'note',
    hours: [9],
    days: [6],
    scope: { window: 'past7Days', skipIfEmpty: true },
  },
  {
    id: 'people-links',
    name: "People's Shared Links Digest",
    summary: 'Collect the best links and discussions from people you follow over the past day.',
    instruction: 'Review posts from the people I follow over the last 24 hours. Highlight the most interesting linked essays, papers, and discussions they shared, note who shared each one, and cite every post with item:ID.',
    target: 'note',
    hours: [18],
    days: [...EVERY_DAY],
    scope: { connectors: ['x', 'bluesky', 'mastodon'], window: 'yesterday', skipIfEmpty: true },
  },
  {
    id: 'sunday-triage',
    name: 'Sunday Saved & Unread Triage',
    summary: 'Review your Saved items and suggest what to read now, keep, or clear.',
    instruction: 'Look at my Saved items and unread articles. Group them into: (1) Quick reads under 5 minutes, (2) Deep dives worth setting time aside for, and (3) Older or time-sensitive items I might want to mark read or unsave. Cite each item with item:ID.',
    target: 'chat',
    hours: [9],
    days: [0],
    scope: { savedOnly: true, skipIfEmpty: true },
  },
  {
    id: 'folder-digest',
    name: 'Weekly Folder Dossier',
    summary: 'Distill a week of reading from one or more website folders into a clean briefing note.',
    instruction: 'Synthesize the key essays and updates published over the past 7 days in my scoped folder(s). Highlight recurring trends, standout pieces worth reading in full, and cite every article with item:ID.',
    target: 'note',
    hours: [8],
    days: [1],
    scope: { connectors: ['rss'], window: 'past7Days', skipIfEmpty: true },
  },
];

const hourList = z.array(z.number().int().min(0).max(23)).min(1).max(24)
  .refine(values => new Set(values).size === values.length, 'Hours must not repeat.')
  .transform(values => [...values].sort((a, b) => a - b));
const dayList = z.array(z.number().int().min(0).max(6)).min(1).max(7)
  .refine(values => new Set(values).size === values.length, 'Days must not repeat.')
  .transform(values => [...values].sort((a, b) => a - b));
const modelId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,99}$/);
export const automationScopeSchema = z.strictObject({
  folders: z.array(automationFolderName).min(1).max(20).optional(),
  sourceIds: z.array(z.string().min(1).max(200)).min(1).max(50).optional(),
  connectors: z.array(z.enum(AUTOMATION_CONNECTORS)).min(1).max(AUTOMATION_CONNECTORS.length).optional(),
  savedOnly: z.boolean().optional(),
  unreadOnly: z.boolean().optional(),
  window: z.enum(AUTOMATION_WINDOWS).optional(),
  skipIfEmpty: z.boolean().optional(),
});

const fields = {
  name: z.string().trim().min(1).max(MAX_AUTOMATION_NAME),
  instruction: z.string().trim().min(1).max(MAX_AUTOMATION_WORDS),
  target: z.enum(AUTOMATION_TARGETS),
  podcastShows: z.array(z.string().min(1).max(200)).min(1).max(MAX_DIGEST_SHOWS)
    .refine(ids => new Set(ids).size === ids.length, 'Choose each show only once.').optional(),
  model: modelId.nullable().optional(),
  scope: automationScopeSchema.nullable().optional(),
  destinationNoteId: z.string().min(1).max(200).nullable().optional(),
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
  model: fields.model.default(null),
  scope: fields.scope.default(null),
  destinationNoteId: fields.destinationNoteId.default(null),
});
export const automationChange = z.strictObject({
  name: fields.name.optional(), instruction: fields.instruction.optional(), target: fields.target.optional(),
  podcastShows: fields.podcastShows,
  model: fields.model,
  scope: fields.scope,
  destinationNoteId: fields.destinationNoteId,
  hours: fields.hours.optional(), days: fields.days.optional(), enabled: fields.enabled.optional(), runtime: fields.runtime.optional(),
}).refine(change => Object.keys(change).length > 0, 'Nothing to change.');

/** Computes the UTC ISO `since` bound for a research automation's time window. */
export function automationWindowSince(window: AutomationWindow | undefined, lastRunAt: string | null, now: number): string | undefined {
  if (!window) return undefined;
  if (window === 'sinceLastRun') return lastRunAt ?? new Date(now - 24 * 60 * 60_000).toISOString();
  if (window === 'today') {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return start.toISOString();
  }
  if (window === 'yesterday') return new Date(now - 24 * 60 * 60_000).toISOString();
  if (window === 'past7Days') return new Date(now - 7 * 24 * 60 * 60_000).toISOString();
  return undefined;
}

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
    if (this.controller === controller) this.controller = null;
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }
}
