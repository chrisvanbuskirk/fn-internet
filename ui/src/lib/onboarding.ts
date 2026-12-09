import type { AgentCliStatus, Catalog, OnboardingSocial, OnboardingState, OnboardingStepId } from './types.ts';

/**
 * The agent runtime each detected CLI runs as, by the core's runtime IDs (`readonly id` in `src/core/agent-*.ts`).
 * `test/ui-onboarding.test.mjs` checks these against the core, because choosing an ID no runtime has falls back to
 * another agent without saying so.
 */
export const RUNTIME_FOR_CLI: Readonly<Record<AgentCliStatus['id'], string>> = {
  claude: 'claude-code',
  codex: 'codex',
  grok: 'grok-build',
};

export type OnboardingPatch = Partial<Pick<OnboardingState, 'status' | 'step' | 'selectedSocial'>>;

/**
 * Saves setup progress one request at a time, in the order it was made. Changes made while a request is out are
 * merged and sent next, a failed request is sent again with the newer changes on top, and a server that restarts,
 * as turning scheduled refresh on or off makes it, gets the change once it's back. Without this, a later write
 * could land first, or a lost `completed` or `skipped` would bring setup back on the next launch.
 */
export interface OnboardingSaverOptions {
  /** The server's answer, given only when nothing newer is waiting, so it never undoes a later change. */
  onSaved?(state: OnboardingState): void;
  /** Called once when a change still hasn't been saved after every retry. */
  onGiveUp?(error: unknown): void;
  wait?(ms: number): Promise<void>;
  retries?: number;
}

export class OnboardingSaver {
  private pending: OnboardingPatch | null = null;
  private running = false;
  private failures = 0;
  private readonly send: (patch: OnboardingPatch) => Promise<OnboardingState>;
  private readonly options: OnboardingSaverOptions;

  constructor(send: (patch: OnboardingPatch) => Promise<OnboardingState>, options: OnboardingSaverOptions = {}) {
    this.send = send;
    this.options = options;
  }

  /** Whether a change hasn't reached the server yet. */
  get busy(): boolean {
    return this.running || this.pending !== null;
  }

  save(patch: OnboardingPatch): Promise<void> {
    this.pending = { ...this.pending, ...patch };
    return this.drain();
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const wait = this.options.wait ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const retries = this.options.retries ?? 8;
    try {
      while (this.pending) {
        const patch = this.pending;
        this.pending = null;
        try {
          const state = await this.send(patch);
          this.failures = 0;
          if (!(this.pending as OnboardingPatch | null)) this.options.onSaved?.(state);
        } catch (error) {
          // Changes made while this one was out are newer, so they go on top. The cast undoes TypeScript's
          // narrowing from the line above, which doesn't see `save` running during the await.
          this.pending = { ...patch, ...(this.pending as OnboardingPatch | null) };
          this.failures += 1;
          if (this.failures > retries) {
            this.pending = null;
            this.failures = 0;
            this.options.onGiveUp?.(error);
            return;
          }
          await wait(Math.min(30_000, 500 * 2 ** (this.failures - 1)));
        }
      }
    } finally {
      this.running = false;
    }
  }
}

export interface OnboardingStepMeta {
  id: OnboardingStepId;
  label: string;
  description: string;
}

export const ONBOARDING_SOCIAL_ORDER: readonly OnboardingSocial[] = ['bluesky', 'mastodon', 'x'];

const STEP_META: Record<OnboardingStepId, OnboardingStepMeta> = {
  agent: {
    id: 'agent',
    label: 'Agent',
    description: 'Check installed agent CLIs or continue without an agent.',
  },
  websites: {
    id: 'websites',
    label: 'Websites & RSS',
    description: 'Import an OPML file, browse the directory, or add a website address.',
  },
  podcasts: {
    id: 'podcasts',
    label: 'Podcasts',
    description: 'Import an OPML export from another podcast app, browse shows, or add a feed.',
  },
  youtube: {
    id: 'youtube',
    label: 'YouTube',
    description: 'Import Google Takeout subscriptions.csv, add starter channels, or connect Google Cloud in Settings.',
  },
  'social-pick': {
    id: 'social-pick',
    label: 'Social',
    description: 'Choose which social networks you want to read here.',
  },
  'social-bluesky': {
    id: 'social-bluesky',
    label: 'Bluesky',
    description: 'Connect your public Bluesky handle or add people from starter packs.',
  },
  'social-mastodon': {
    id: 'social-mastodon',
    label: 'Mastodon',
    description: 'Connect your Mastodon server with an application access token.',
  },
  'social-x': {
    id: 'social-x',
    label: 'X',
    description: 'Configure your X API connection in Settings.',
  },
  'agent-chat': {
    id: 'agent-chat',
    label: 'Agent discovery',
    description: 'Tell the agent what topics you follow to find more feeds and shows.',
  },
  launch: {
    id: 'launch',
    label: 'Launch',
    description: 'Review your library, choose a starting Home theme, and open fn internet.',
  },
};

export interface OnboardingFlowContext {
  selectedSocial: readonly OnboardingSocial[];
  agentReady: boolean;
}

const SOCIAL_TO_STEP: Record<OnboardingSocial, OnboardingStepId> = {
  bluesky: 'social-bluesky',
  mastodon: 'social-mastodon',
  x: 'social-x',
};

/** Returns the ordered steps for the current selections and agent availability. */
export function onboardingSteps(context: OnboardingFlowContext): OnboardingStepMeta[] {
  const chosen = new Set(context.selectedSocial);
  const ids: OnboardingStepId[] = ['agent', 'websites', 'podcasts', 'youtube', 'social-pick'];
  for (const network of ONBOARDING_SOCIAL_ORDER) {
    if (chosen.has(network)) ids.push(SOCIAL_TO_STEP[network]);
  }
  if (context.agentReady) ids.push('agent-chat');
  ids.push('launch');
  return ids.map(id => STEP_META[id]);
}

export function stepMeta(id: OnboardingStepId): OnboardingStepMeta {
  return STEP_META[id];
}

export function clampOnboardingStep(saved: OnboardingStepId | null | undefined, context: OnboardingFlowContext): OnboardingStepId {
  const steps = onboardingSteps(context);
  if (saved && steps.some(step => step.id === saved)) return saved;
  return steps[0]!.id;
}

export function nextOnboardingStep(current: OnboardingStepId, context: OnboardingFlowContext): OnboardingStepId | null {
  const steps = onboardingSteps(context);
  const index = steps.findIndex(step => step.id === current);
  if (index < 0 || index + 1 >= steps.length) return null;
  return steps[index + 1]!.id;
}

export function prevOnboardingStep(current: OnboardingStepId, context: OnboardingFlowContext): OnboardingStepId | null {
  const steps = onboardingSteps(context);
  const index = steps.findIndex(step => step.id === current);
  if (index <= 0) return null;
  return steps[index - 1]!.id;
}

/**
 * Deduplicated plain-word topic labels derived from the server's catalog sections
 * and Apple's fixed podcast genres (from `/catalog`), excluding connector names.
 */
export function onboardingTopicsFromCatalog(catalog: Catalog | null | undefined): string[] {
  if (!catalog) return [];
  const skip = new Set(['podcasts', 'youtube']);
  const seen = new Set<string>();
  const topics: string[] = [];
  const add = (label: string) => {
    const clean = label.trim();
    const key = clean.toLowerCase();
    if (!clean || skip.has(key) || seen.has(key)) return;
    seen.add(key);
    topics.push(clean);
  };
  for (const section of catalog.sections) {
    if (!skip.has(section.id.toLowerCase())) add(section.title);
  }
  const podcasts = catalog.online.find(entry => entry.kind === 'podcast');
  for (const genre of podcasts?.categories ?? []) add(genre);
  return topics;
}

/**
 * Appends a clicked topic to the composer draft as plain words. A topic already clicked is left alone, judged by the
 * list of clicked topics rather than by searching the draft, so "Culture" still goes in after "Society & Culture", and
 * what the person typed is never taken for a click. A draft that ends a sentence gets the topic as a list item rather
 * than after a stray comma.
 */
export function appendTopicWord(draft: string, topic: string, prefix: string, picked: readonly string[] = []): string {
  const word = topic.trim();
  if (!word) return draft;
  if (picked.some(entry => entry.trim().toLowerCase() === word.toLowerCase())) return draft;
  const trimmed = draft.trimEnd();
  if (!trimmed) return `${prefix}${word}`;
  if (trimmed.toLowerCase() === prefix.trimEnd().toLowerCase()) return `${trimmed} ${word}`;
  if (/[,:;]$/.test(trimmed)) return `${trimmed} ${word}`;
  return `${trimmed.replace(/[.!?]+$/, '')}, ${word}`;
}
