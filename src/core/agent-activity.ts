/**
 * What an answer is doing while it's written, and how it went once it ends, from what the runtime reports.
 *
 * A step starts when the runtime says something new: it is thinking, it is writing, it is trying again, or one of the
 * app's tools started or finished. Between a tool's end and the runtime's next word the model is working on what the
 * tool gave it, which the runtime doesn't report, so that is shown as waiting for it. Nothing a model writes goes into a
 * step: every label here is the app's own words, and reasoning is only ever counted, never kept.
 */

export type ActivityStep = 'waiting' | 'thinking' | 'tool' | 'retrying' | 'writing';

/** The step an answer is on now. `since` is the server's clock. */
export interface ActivityNow {
  step: ActivityStep;
  label: string;
  since: string;
  attempt?: number;
  of?: number;
}

export interface TimingStep {
  step: ActivityStep;
  label: string;
  ms: number;
}

/** How long an answer took and where the time went. Stored with the answer; tokens only where the runtime counts them. */
export interface AnswerTiming {
  ms: number;
  /** Time the runtime reported as reasoning. Zero when it never said, which is not the same as not thinking. */
  thinkingMs: number;
  steps: TimingStep[];
  inputTokens?: number;
  outputTokens?: number;
  /** Only while the answer is still being written: the step it is on. */
  now?: ActivityNow;
}

/** A very long turn keeps its first steps and folds the rest into the last one, so a stored answer stays small. */
export const MAX_TIMING_STEPS = 40;

interface Current { step: ActivityStep; label: string; startedAt: number; attempt?: number; of?: number }

export class TurnActivity {
  private readonly startedAt: number;
  private current: Current;
  private readonly steps: TimingStep[] = [];
  private tools = 0;
  private inputTokens: number | undefined;
  private outputTokens: number | undefined;
  private ended = false;
  private endedAt = 0;

  constructor(
    private readonly clock: () => number,
    private readonly words: { waiting: string; writing: string },
    private readonly onChange: (now: ActivityNow) => void = () => {},
  ) {
    this.startedAt = clock();
    this.current = { step: 'waiting', label: words.waiting, startedAt: this.startedAt };
    this.onChange(this.now());
  }

  /** The runtime said its model is reasoning. While one of the app's tools runs, the tool is what the answer waits on. */
  thinking(): void {
    if (this.tools) return;
    this.enter({ step: 'thinking', label: 'Thinking' });
  }

  writing(): void {
    if (this.tools) return;
    this.enter({ step: 'writing', label: this.words.writing });
  }

  /** The provider turned a request away for now, and the runtime will send it again. */
  retrying(attempt?: number, of?: number): void {
    const counted = Number.isInteger(attempt) && attempt! > 0 ? attempt : undefined;
    const outOf = counted !== undefined && Number.isInteger(of) && of! >= counted ? of : undefined;
    this.enter({ step: 'retrying', label: counted === undefined ? 'Trying again' : outOf === undefined ? `Trying again, attempt ${counted}` : `Trying again, ${counted} of ${outOf}`, ...(counted === undefined ? {} : { attempt: counted }), ...(outOf === undefined ? {} : { of: outOf }) });
  }

  toolStarted(label: string | null): void {
    this.tools += 1;
    this.enter({ step: 'tool', label: label ?? 'Working' });
  }

  toolEnded(): void {
    if (!this.tools) return;
    this.tools -= 1;
    if (!this.tools) this.enter({ step: 'waiting', label: this.words.waiting });
  }

  /** Totals for this answer so far. A count that isn't a whole, sane number is left out. */
  usage(inputTokens?: number, outputTokens?: number): void {
    const sane = (value: number | undefined) => Number.isSafeInteger(value) && value! >= 0 && value! < 1e10 ? value : undefined;
    this.inputTokens = sane(inputTokens) ?? this.inputTokens;
    this.outputTokens = sane(outputTokens) ?? this.outputTokens;
  }

  now(): ActivityNow {
    const { step, label, startedAt, attempt, of } = this.current;
    return { step, label, since: new Date(startedAt).toISOString(), ...(attempt === undefined ? {} : { attempt }), ...(of === undefined ? {} : { of }) };
  }

  /** What's stored while the answer is still being written. */
  snapshot(): AnswerTiming {
    const at = this.clock();
    const steps = this.steps.map(step => ({ ...step }));
    if (!this.ended) fold(steps, this.closing(at));
    return this.summary(this.ended ? this.endedAt : at, steps, this.ended ? undefined : this.now());
  }

  /** Ends the last step and returns the answer's timing. Calling it again returns the same. */
  finish(): AnswerTiming {
    if (!this.ended) {
      const at = this.clock();
      fold(this.steps, this.closing(at));
      this.ended = true;
      this.endedAt = at;
    }
    return this.summary(this.endedAt, this.steps);
  }

  private enter(next: Omit<Current, 'startedAt'>): void {
    if (this.ended) return;
    const { current } = this;
    if (current.step === next.step && current.label === next.label && current.attempt === next.attempt) return;
    const at = this.clock();
    fold(this.steps, this.closing(at));
    this.current = { ...next, startedAt: at };
    this.onChange(this.now());
  }

  private closing(at: number): TimingStep[] {
    const ms = Math.max(0, at - this.current.startedAt);
    return ms > 0 ? [{ step: this.current.step, label: this.current.label, ms }] : [];
  }

  private summary(at: number, steps: TimingStep[], now?: ActivityNow): AnswerTiming {
    const thinkingMs = steps.reduce((sum, step) => step.step === 'thinking' ? sum + step.ms : sum, 0);
    return {
      ms: Math.max(0, at - this.startedAt),
      thinkingMs,
      steps: steps.map(step => ({ ...step })),
      ...(this.inputTokens === undefined ? {} : { inputTokens: this.inputTokens }),
      ...(this.outputTokens === undefined ? {} : { outputTokens: this.outputTokens }),
      ...(now ? { now } : {}),
    };
  }
}

/** Adds steps to a list: one like the last is part of it, and past the limit time goes to the last. */
function fold(into: TimingStep[], steps: TimingStep[]): void {
  for (const step of steps) {
    const last = into.at(-1);
    // Retries in a row are one stretch of trying again, whatever attempt each was.
    if (last && last.step === step.step && (last.label === step.label || step.step === 'retrying')) {
      last.ms += step.ms;
      if (last.label !== step.label) last.label = 'Trying again';
    }
    else if (last && into.length >= MAX_TIMING_STEPS) last.ms += step.ms;
    else into.push({ ...step });
  }
}

/** The words a step is shown with while this runtime answers. */
export function activityWords(runtimeName: string, continuation = false): { waiting: string; writing: string } {
  return {
    waiting: runtimeName === 'Local model' ? 'Waiting for the local model' : `Waiting for ${runtimeName}`,
    writing: continuation ? 'Writing the summary' : 'Writing the answer',
  };
}
