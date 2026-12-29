import type { XRefreshResult } from './types.ts';

const SKIPPED: Readonly<Record<string, string>> = {
  paused: 'Collection is paused.',
  not_connected: 'Authorize your X account in Settings.',
  busy: 'A refresh is already running.',
  cooldown: 'The next check is not due yet.',
  no_people: 'Include at least one person first.',
  budget_exhausted: 'Today’s post allowance is used. Stored posts are still here.',
};

/** What a refresh of X did, in a sentence. */
export function refreshMessage(result: XRefreshResult): string {
  if (result.status === 'ok') return `${result.inserted} new posts from ${result.fetched} returned.`;
  if (result.status === 'error') return result.error ?? 'The refresh did not finish.';
  const reason = result.reason ?? '';
  return Object.hasOwn(SKIPPED, reason) ? SKIPPED[reason]! : 'Nothing was refreshed.';
}
