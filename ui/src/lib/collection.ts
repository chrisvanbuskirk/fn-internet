import type { CollectionEvent, CollectionReason } from '../../../src/core/types.ts';
import { plural } from './format.ts';

const descriptions: Record<CollectionReason, string> = {
  planned: 'Queued. No start was recorded.',
  started: 'Started. No result was recorded.',
  checked: 'Checked',
  empty: 'The check returned no entries.',
  shared_empty: 'The shared X request contained no posts for this person.',
  unchanged: 'The feed reported no changes.',
  partial_read: 'A later page could not be read.',
  partial_rate_limit: 'The provider asked the app to stop before it finished.',
  stopped: 'The refresh was stopped before this source started.',
  service_wait: 'Waited after repeated failures from this service.',
  rate_limit_wait: 'Waited because the service asked the app to slow down.',
  credentials_locked: 'The credential store was locked.',
  credentials_required: 'The required sign-in or key was unavailable.',
  busy: 'Another collection held the lease.',
  paused: 'Collection was paused.',
  timeout: 'The check timed out.',
  invalid_response: 'The connector returned an invalid response.',
  rate_limited: 'The service asked the app to slow down.',
  failed: 'The check failed.',
  not_found: 'The provider reported that this source could not be found.',
  access_denied: 'The provider refused access.',
  service_unavailable: 'The service was unavailable.',
  not_connected: 'The account was disconnected.',
  no_people: 'No one was enabled for shared X collection.',
  cooldown: 'X was checked too recently.',
  budget_exhausted: 'The remaining X allowance was too small for a request.',
  outside_shared_feed: 'This source was outside the enabled X following feed.',
  challenge: 'The site showed a challenge or turned the browser away, so nothing more was opened.',
  sign_in_needed: 'The site asked for a sign-in.',
  teaser: 'Several paid articles in a row came back short, as their openings only, so the sign-in has likely ended.',
  sent_elsewhere: 'The site kept answering with some other page than the article, which usually means it wants a sign-in.',
  no_browser: 'Google Chrome isn’t installed on this computer.',
  browser_busy: 'The app’s browser was already in use.',
  offline: 'Waited because this computer lost its connection.',
};

export function collectionOutcome(event: CollectionEvent): { title: string; detail: string } {
  // A site that stopped a run partway still kept what it had read, so its counts are worth showing.
  const counted = ['checked', 'partial_read', 'partial_rate_limit', 'challenge', 'sign_in_needed', 'teaser', 'sent_elsewhere'].includes(event.reason);
  const title = event.reason === 'checked' ? plural(event.inserted, 'new item') : descriptions[event.reason];
  const detail = counted ? [
    `${event.found.toLocaleString()} examined`,
    event.reason !== 'checked' && plural(event.inserted, 'new item'),
    event.existing && `${event.existing.toLocaleString()} already in the library`,
    event.passed && `${event.passed.toLocaleString()} passed over by the first-collection limit`,
    event.removed && `${event.removed.toLocaleString()} previously removed`,
    event.outsideRetention && `${event.outsideRetention.toLocaleString()} outside the retention period`,
    event.excluded && `${event.excluded.toLocaleString()} excluded by collection filters`,
  ].filter(value => typeof value === 'string').join(' · ') : '';
  return { title, detail };
}
