export type ComposerIntent = 'default' | 'automation';

/**
 * What Fill my library puts in the chat box, for the person to finish and send. Only what they send goes out, so the
 * topics any search uses are their own words.
 */
export const FILL_MY_LIBRARY = 'Help me fill my library. I like ';

/**
 * What Create with chat puts in the chat box, for the person to finish and send. Opens a clean chat so
 * `automation_propose` can show the schedule, scope, and instruction on a confirmation card.
 */
export const CREATE_AUTOMATION = 'Create an automation: ';

let pendingDraft = '';
let pendingIntent: ComposerIntent | null = null;

export const composerDraft = (): string => pendingDraft;
export const setComposerDraft = (text: string): void => { pendingDraft = text; };

export const composerIntent = (): ComposerIntent | null => pendingIntent;
export const setComposerIntent = (intent: ComposerIntent | null): void => { pendingIntent = intent; };

export const consumeComposerIntent = (): ComposerIntent | null => {
  const next = pendingIntent;
  pendingIntent = null;
  return next;
};

/** Tailored example prompts shown when creating an automation from a clean chat. */
export function automationStarterPrompts(presentKinds: ReadonlySet<string>, readable: readonly string[], hasSources: boolean): string[] {
  const prompts: string[] = [];
  if (hasSources) prompts.push('Create an automation: Every morning at 7am, brief me on the last 24 hours across my library in a note');
  if (presentKinds.has('rss') && readable.includes('rss')) prompts.push('Create an automation: Every weekday at 8am, summarize new articles from my websites into a note');
  if (['x', 'bluesky', 'mastodon'].some(id => presentKinds.has(id) && readable.includes(id))) prompts.push('Create an automation: Every evening at 6pm, collect the best links from People into a note');
  if (readable.includes('saved-page')) prompts.push('Create an automation: Every Sunday at 9am, triage my Saved links in a chat');
  return prompts.slice(0, 4);
}
