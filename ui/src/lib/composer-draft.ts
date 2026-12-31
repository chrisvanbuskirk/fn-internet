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

