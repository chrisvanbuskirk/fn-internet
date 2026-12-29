import { plural } from './format.ts';
import type { RefreshFailure, RefreshRun, RefreshRunDetail, RefreshScope, RefreshStartedBy, SyncResponse } from './types.ts';

export const SECTION_NAMES: Record<string, string> = { rss: 'Websites', podcast: 'Podcasts', youtube: 'YouTube', x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon', site: 'Sites you sign in to', 'saved-page': 'Saved links' };
export const FOLLOW_CHECKS: Record<string, string> = { x: 'X follows', youtube: 'YouTube subscriptions', bluesky: 'Bluesky follows', mastodon: 'Mastodon follows' };
export const STARTED_BY: Record<RefreshStartedBy, string> = { schedule: 'On schedule', app: 'On this computer', device: 'From another device', agent: 'By the agent', cli: 'From the command line' };
export const SCOPES: Record<RefreshScope, string> = { due: 'Whatever was due', all: 'Everything', rss: 'Websites', podcast: 'Podcasts', youtube: 'YouTube', bluesky: 'Bluesky', mastodon: 'Mastodon', site: 'A site you sign in to' };

const NOUNS: Record<string, [string, string]> = {
  rss: ['website', 'websites'], podcast: ['podcast', 'podcasts'], youtube: ['YouTube channel', 'YouTube channels'],
  x: ['person on X', 'people on X'], bluesky: ['person on Bluesky', 'people on Bluesky'], mastodon: ['person on Mastodon', 'people on Mastodon'],
  site: ['section of a site', 'sections of a site'],
};

/** "68 YouTube channels", or "1 website". */
export const sourcesIn = (section: string, count: number) => plural(count, ...(NOUNS[section] ?? ['source', 'sources']));

export const waitingCount = (run: Pick<RefreshRun, 'waited'>) => Object.values(run.waited).reduce((sum, count) => sum + count, 0);

export function refreshCounts(ok: number, failed: number, waiting: number): string {
  return [`${ok.toLocaleString()} refreshed`, failed && `${failed.toLocaleString()} failed`, waiting && `${waiting.toLocaleString()} waiting`].filter(Boolean).join(', ');
}

export const runCounts = (run: RefreshRun) => refreshCounts(run.ok, run.failed, waitingCount(run));

export interface FailureGroup { kind: RefreshFailure['kind']; section: string; error: string; failures: RefreshFailure[] }

/** Failures with the same cause in the same section, together, the biggest group first. */
export function failureGroups(failures: readonly RefreshFailure[]): FailureGroup[] {
  const groups = new Map<string, FailureGroup>();
  for (const failure of failures) {
    const key = JSON.stringify([failure.kind, failure.section, failure.error]);
    const group = groups.get(key) ?? { kind: failure.kind, section: failure.section, error: failure.error, failures: [] };
    group.failures.push(failure);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => b.failures.length - a.failures.length);
}

const sentence = (text: string) => /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;

/** What a group was, in a few words: a source's own name when there's one, or how many of what. */
export function groupTitle(group: FailureGroup): string {
  if (group.kind === 'follows') return `${FOLLOW_CHECKS[group.section] ?? group.section} couldn’t be checked`;
  return `${group.failures.length === 1 ? group.failures[0]!.name : sourcesIn(group.section, group.failures.length)} couldn’t refresh`;
}

/** The order sections show in, the same as the sidebar's. */
export const SECTION_ORDER = ['rss', 'podcast', 'youtube', 'x', 'bluesky', 'mastodon', 'saved-page'] as const;

/** What a finished source says at the end of its row in the refresh panel. */
export function stepNote(step: { status: 'ok' | 'error' | 'waited'; inserted: number; waiting?: { reason: 'cooldown' | 'budget_exhausted' | 'busy'; until?: string } }): string {
  if (step.status === 'error') return 'Failed';
  // X was left out of this refresh though it's on. Say why, so it doesn't look like the refresh did nothing there.
  if (step.waiting) {
    if (step.waiting.reason === 'budget_exhausted') return 'Today’s allowance is used';
    if (step.waiting.reason === 'busy') return 'Already collecting';
    return step.waiting.until ? `Read again after ${new Date(step.waiting.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Read a moment ago';
  }
  if (step.status === 'waited') return 'Waiting';
  return step.inserted ? `+${step.inserted.toLocaleString()}` : '';
}

/** What the window last knew of the library's refreshing, from `/status`. */
export interface Seen {
  syncing: boolean;
  lastSyncedAt: string | null;
  total?: number;
  sourceCount?: number;
}

/**
 * Whether what the window shows is out of date: a refresh has ended, or something was collected or removed since it
 * last looked, by the schedule, the agent, another device, or the CLI. Not while one is still running, because sources
 * finish one at a time and the views would reload over and over.
 */
export function libraryMoved(before: Seen | null, next: Seen): boolean {
  if (!before || next.syncing) return false;
  return before.syncing
    || before.lastSyncedAt !== next.lastSyncedAt
    || (before.total !== undefined && next.total !== undefined && before.total !== next.total)
    || (before.sourceCount !== undefined && next.sourceCount !== undefined && before.sourceCount !== next.sourceCount);
}

/** The refresh a window was waiting on, once its request was lost: the newest one that ended after it asked. */
export function refreshFor<Run extends { finishedAt: string }>(runs: readonly Run[], askedAt: number): Run | null {
  const run = runs[0];
  return run && Date.parse(run.finishedAt) >= askedAt ? run : null;
}

/**
 * The window's message about a refresh that had failures: the two biggest causes, how many more failed, and what waits for
 * the next refresh. The log has the rest, so this stays a line or two however many failed.
 */
export function refreshSummary(run: RefreshRunDetail): string {
  const groups = failureGroups(run.failures);
  const shown = groups.slice(0, 2);
  const parts = shown.map(group => `${groupTitle(group)}: ${sentence(group.error)}`);
  const rest = run.failed - shown.reduce((count, group) => count + group.failures.length, 0);
  if (rest > 0) parts.push(`${plural(rest, 'other')} couldn’t refresh either.`);
  const waiting = Object.entries(run.waited).filter(([, count]) => count > 0);
  const waited = waiting.reduce((count, [, value]) => count + value, 0);
  if (waited) parts.push(`${waiting.map(([section, count]) => sourcesIn(section, count)).join(', ')} ${waited === 1 ? 'waits' : 'wait'} for the next refresh.`);
  return parts.join(' ');
}

/**
 * What the window says when a refresh it asked for comes back: a problem to show, or a line to announce. `label` names the
 * section or source that was asked for, and leads every line, so the person knows which refresh it's about.
 */
export function syncMessage(result: SyncResponse, label?: string): { error: { message: string; details?: string } } | { announce: string } {
  const failed = result.items.filter(item => item.status === 'error');
  const inserted = result.run ? result.run.inserted : result.items.reduce((count, item) => count + item.inserted, 0);
  const named = label ? `${label}: ` : '';
  if (result.run?.failed) return { error: { message: refreshSummary(result.run), details: `automations/refresh/${encodeURIComponent(result.run.id)}` } };
  if (result.offline) return { error: { message: `${named}This computer appears to be offline. Collection will retry when back online.` } };
  if (failed.length) return { error: { message: `${failed[0]!.sourceName}: ${failed[0]!.error || 'Please try again.'}` } };
  if (!result.run && result.outcome === 'idle') return { announce: `${named}Nothing was refreshed.` };
  const skipped = result.items.filter(item => item.status === 'skipped' && item.sourceId !== 'x-home');
  // One source asked for that didn't run, because another refresh had it or its key was locked, is named, with where to see why.
  if (!result.run && skipped.length === 1 && !result.items.some(item => item.status === 'ok')) {
    return { announce: `${skipped[0]!.sourceName} wasn't refreshed this time. Its collection history says why.` };
  }
  const waiting = result.run ? waitingCount(result.run) : skipped.length;
  if (waiting) {
    const refreshed = result.run?.ok ?? result.items.filter(item => item.status === 'ok').length;
    return { announce: `${named}${refreshCounts(refreshed, 0, waiting)} · ${plural(inserted, 'new item')}` };
  }
  return { announce: `${named}${inserted ? `${plural(inserted, 'new item')}.` : 'No new items.'}` };
}
