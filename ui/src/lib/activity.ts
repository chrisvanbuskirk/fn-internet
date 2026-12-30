import type { ActivityNow, AnswerTiming, TimingStep } from '../../../src/core/agent-activity.ts';

export type { ActivityNow, AnswerTiming, TimingStep };

/** What the window keeps of an answer it is streaming: the step it is on, the steps before it, and when it began. */
export interface LiveActivity {
  now: ActivityNow;
  /** When the first step began, by the server's clock. */
  startedAt: string;
  steps: TimingStep[];
}

const at = (iso: string) => {
  const time = Date.parse(iso);
  return Number.isFinite(time) ? time : 0;
};

/** The answer moved on to another step: the one it was on ends where the new one starts. */
export function nextActivity(previous: LiveActivity | undefined, now: ActivityNow): LiveActivity {
  if (!previous) return { now, startedAt: now.since, steps: [] };
  const ms = Math.max(0, at(now.since) - at(previous.now.since));
  const steps = previous.steps.map(step => ({ ...step }));
  const last = steps.at(-1);
  if (ms > 0) {
    // As the server keeps it: tries in a row are one stretch of trying again.
    if (last && last.step === previous.now.step && (last.label === previous.now.label || last.step === 'retrying')) {
      last.ms += ms;
      if (last.label !== previous.now.label) last.label = 'Trying again';
    } else steps.push({ step: previous.now.step, label: previous.now.label, ms });
  }
  return { now, startedAt: previous.startedAt, steps };
}

/**
 * The same, read from an answer the server is still writing, for a window that polls the chat. Its last step is the one
 * it is on, timed so far, so that one isn't part of what came before.
 */
export function storedActivity(timing: AnswerTiming | undefined): LiveActivity | null {
  const now = timing?.now;
  if (!timing || !now) return null;
  const steps = timing.steps.map(step => ({ ...step }));
  const last = steps.at(-1);
  if (last && last.step === now.step && last.label === now.label) steps.pop();
  const before = steps.reduce((sum, step) => sum + step.ms, 0);
  return { now, startedAt: new Date(at(now.since) - before).toISOString(), steps };
}

/** A step's time, as `4s` or `1m 5s`. Live times count whole seconds; finished ones round, and show tenths under a second. */
export function duration(ms: number, live = false): string {
  const seconds = Math.max(0, ms) / 1000;
  if (!live && seconds < 1) return `${Math.max(0.1, Math.round(seconds * 10) / 10)}s`;
  const whole = live ? Math.floor(seconds) : Math.round(seconds);
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  const rest = whole - minutes * 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

/** The whole answer's time so far, as a clock: `0:07`, `2:15`. */
export function clockText(ms: number): string {
  const whole = Math.floor(Math.max(0, ms) / 1000);
  const minutes = Math.floor(whole / 60);
  const rest = whole - minutes * 60;
  return `${minutes}:${rest < 10 ? '0' : ''}${rest}`;
}

const PAST: Record<string, string> = {
  Waiting: 'Waited', Thinking: 'Thought', Writing: 'Wrote', Trying: 'Tried', Working: 'Worked', Searching: 'Searched',
  Reading: 'Read', Checking: 'Checked', Researching: 'Researched', Preparing: 'Prepared', Opening: 'Opened',
  Marking: 'Marked', Updating: 'Updated', Saving: 'Saved', Reviewing: 'Reviewed', Finishing: 'Finished',
};

/** A step that has ended, said as done: `Waiting for Claude` is `Waited for Claude`. A label it doesn't know stays as it is. */
export function pastLabel(label: string): string {
  const space = label.indexOf(' ');
  const first = space < 0 ? label : label.slice(0, space);
  const past = PAST[first];
  return past ? past + label.slice(first.length) : label;
}

const SHORT: Partial<Record<TimingStep['step'], string>> = { waiting: 'Waited', thinking: 'Thought', retrying: 'Tried again', writing: 'Wrote' };

/** Under half a second is too short to read as it goes by. The list under a finished answer still has it. */
const GLANCE_MS = 500;

/** The steps before this one, under the line: the last four that took a while, in few words, with `…` for any before them. */
export function trailText(steps: readonly TimingStep[]): string {
  const said = steps.filter(step => step.ms >= GLANCE_MS).map(step => `${SHORT[step.step] ?? pastLabel(step.label)} ${duration(step.ms)}`);
  return (said.length > 4 ? ['…', ...said.slice(-4)] : said).join(' · ');
}

/** Tokens as a person reads them: `940 tokens`, `12.4k tokens`. Nothing when the runtime didn't count. */
export function tokenText(timing: AnswerTiming): string | null {
  if (timing.inputTokens === undefined && timing.outputTokens === undefined) return null;
  const total = (timing.inputTokens ?? 0) + (timing.outputTokens ?? 0);
  if (total < 1_000) return `${total} ${total === 1 ? 'token' : 'tokens'}`;
  const thousands = total / 1_000;
  return `${thousands < 100 ? Math.round(thousands * 10) / 10 : Math.round(thousands)}k tokens`;
}

/** What the tokens were, for a tooltip: `5,120 in, 96 out`. */
export function tokenDetail(timing: AnswerTiming): string | null {
  const parts = [
    ...(timing.inputTokens === undefined ? [] : [`${timing.inputTokens.toLocaleString('en-US')} in`]),
    ...(timing.outputTokens === undefined ? [] : [`${timing.outputTokens.toLocaleString('en-US')} out`]),
  ];
  return parts.length ? parts.join(', ') : null;
}

/** The line kept under an answer: `Took 14s · thought 5s · 12.4k tokens`. Thinking shows only where the runtime said so. */
export function timingSummary(timing: AnswerTiming): string {
  const tokens = tokenText(timing);
  return [`Took ${duration(timing.ms)}`, ...(timing.thinkingMs >= 500 ? [`thought ${duration(timing.thinkingMs)}`] : []), ...(tokens ? [tokens] : [])].join(' · ');
}

/** Each step, for the list that opens under that line: `Waited for Claude · 2s`. */
export function stepLines(timing: AnswerTiming): string[] {
  return timing.steps.map(step => `${pastLabel(step.label)} · ${duration(step.ms)}`);
}
