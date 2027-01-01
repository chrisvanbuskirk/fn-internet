import type { AgentCliStatus, Catalog, OnboardingKind, OnboardingState, OnboardingStepId } from './types.ts';

/**
 * The agent runtime each detected CLI runs as, by the core's runtime IDs (`readonly id` in `src/core/agent-*.ts`).
 * `test/ui-onboarding.test.mjs` checks these against the core, because choosing an ID no runtime has falls back to
 * another agent without saying so.
 */
/** True only when `POST /sources` affirmatively reports that it created or restored this source (never adopting pre-existing or legacy ambiguous responses). */
export function isWizardCreatedSource(source: { created?: boolean }): boolean {
  return source.created === true;
}

/** Identifies the specific creation/restoration event owned by an onboarding tile so undo cannot delete a later replacement source. */
export interface WizardOwnedSource {
  id: string;
  createdAt: string;
}

export const RUNTIME_FOR_CLI: Readonly<Record<AgentCliStatus['id'], string>> = {
  claude: 'claude-code',
  codex: 'codex',
  grok: 'grok-build',
};

export type OnboardingPatch = Partial<Pick<OnboardingState, 'status' | 'step' | 'selectedKinds' | 'selectedSocial'>>;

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

export type WizardStepId = 'welcome' | 'choose' | 'websites' | 'podcasts' | 'youtube' | 'people' | 'helper' | 'server' | 'finish';

export interface OnboardingKindMeta {
  id: OnboardingKind;
  name: string;
  sub: string;
  one: string;
  many: string;
  title?: string;
  lede?: string;
}

export const ONBOARDING_KIND_ORDER: readonly OnboardingKind[] = ['websites', 'podcasts', 'youtube', 'people'];

export const KIND_META: Readonly<Record<OnboardingKind, OnboardingKindMeta>> = {
  websites: {
    id: 'websites',
    name: 'Websites',
    sub: 'News and blogs',
    one: 'website',
    many: 'websites',
    title: 'Pick some websites',
    lede: 'Tap any you like. New articles from them will show up in the app.',
  },
  podcasts: {
    id: 'podcasts',
    name: 'Podcasts',
    sub: 'Shows to listen to',
    one: 'podcast',
    many: 'podcasts',
    title: 'Pick some podcasts',
    lede: 'Tap any you like. New episodes will show up in the app.',
  },
  youtube: {
    id: 'youtube',
    name: 'YouTube',
    sub: 'Channels to watch',
    one: 'channel',
    many: 'channels',
    title: 'Pick some channels',
    lede: 'Tap any you like. New videos will show up in the app. No Google sign-in needed.',
  },
  people: {
    id: 'people',
    name: 'People',
    sub: 'On Bluesky or Mastodon',
    one: 'person',
    many: 'people',
  },
};

export interface OnboardingFlowContext {
  selectedKinds: readonly OnboardingKind[];
}

/** Returns the ordered wizard steps for the chosen content kinds. */
export function onboardingSteps(context: OnboardingFlowContext): WizardStepId[] {
  const chosen = new Set(context.selectedKinds);
  return [
    'welcome',
    'choose',
    ...ONBOARDING_KIND_ORDER.filter(kind => chosen.has(kind)),
    'helper',
    // Before the first posts are collected, because turning the background server on or off restarts the server.
    'server',
    'finish',
  ];
}

function normalizeLegacyStep(saved: OnboardingStepId | null | undefined): WizardStepId {
  switch (saved) {
    case 'welcome':
    case 'choose':
    case 'websites':
    case 'podcasts':
    case 'youtube':
    case 'people':
    case 'helper':
    case 'server':
    case 'finish':
      return saved;
    case 'social-pick':
    case 'social-bluesky':
    case 'social-mastodon':
    case 'social-x':
      return 'people';
    case 'agent-chat':
      return 'helper';
    case 'launch':
      return 'finish';
    case 'agent':
    default:
      return 'welcome';
  }
}

export function clampOnboardingStep(saved: OnboardingStepId | null | undefined, context: OnboardingFlowContext): WizardStepId {
  const steps = onboardingSteps(context);
  const candidate = normalizeLegacyStep(saved);
  if (steps.includes(candidate)) return candidate;
  return 'choose';
}

export function nextOnboardingStep(current: WizardStepId, context: OnboardingFlowContext): WizardStepId | null {
  const steps = onboardingSteps(context);
  const index = steps.indexOf(current);
  if (index < 0 || index + 1 >= steps.length) return null;
  return steps[index + 1]!;
}

export function prevOnboardingStep(current: WizardStepId, context: OnboardingFlowContext): WizardStepId | null {
  const steps = onboardingSteps(context);
  const index = steps.indexOf(current);
  if (index <= 0) return null;
  return steps[index - 1]!;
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
