import type { Catalog, OnboardingSocial, OnboardingStepId } from './types.ts';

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
 * Appends a clicked topic label into the composer draft as plain words without
 * duplicating topics already present or overwriting what the person typed.
 */
export function appendTopicWord(draft: string, topic: string, prefix: string): string {
  const word = topic.trim();
  if (!word) return draft;
  const trimmed = draft.trimEnd();
  if (!trimmed) return `${prefix}${word}`;
  const lowerBody = trimmed.toLowerCase();
  const escaped = word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`(^|[,\\s])${escaped}($|[,\\s.])`, 'i').test(lowerBody)) return draft;
  const trimmedPrefix = prefix.trimEnd();
  if (lowerBody === trimmedPrefix.toLowerCase()) return `${trimmed} ${word}`;
  const separator = /[,:;]$/.test(trimmed) ? ' ' : ', ';
  return `${trimmed}${separator}${word}`;
}
