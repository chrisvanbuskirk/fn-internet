/** How long the library keeps something: everything, or a number of days. */
export type Keep = 'all' | number;

export const DEFAULT_KEEP: Keep = 'all';
export const MAX_KEEP_DAYS = 36_500;
export const DAY_MS = 86_400_000;

/** Whether anything could go sooner under `after` than under `before`. */
export function keepsLess(before: Keep, after: Keep): boolean {
  return after !== 'all' && (before === 'all' || after < before);
}

/** The date a rule removes things older than. */
export function keepCutoff(days: number, now: number): string {
  return new Date(now - days * DAY_MS).toISOString();
}

/** A new item a rule would remove anyway isn't worth storing. One with no date counts as new. */
export function withinKeep(keep: Keep, publishedAt: string | undefined, now: number): boolean {
  if (keep === 'all' || publishedAt === undefined) return true;
  const date = Date.parse(publishedAt);
  return !Number.isFinite(date) || date >= now - keep * DAY_MS;
}
