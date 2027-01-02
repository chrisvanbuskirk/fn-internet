import { SECTION_NAMES, SECTION_ORDER } from './refresh.ts';
import type { Item } from './types.ts';

export type Show = 'all' | 'unread';
export const SHOW_CHOICES = [['all', 'All'], ['unread', 'Unread']] as const;

/** The sections a list can narrow to: the ones it has, in the sidebar's order, and the one chosen even once it has none. */
export function sectionChoices(present: Iterable<string>, chosen: string): [string, string][] {
  const have = new Set(present);
  if (chosen !== 'all') have.add(chosen);
  return [['all', 'All sections'], ...SECTION_ORDER.filter(id => have.has(id)).map(id => [id, SECTION_NAMES[id]!] as [string, string])];
}

/**
 * Whether an item of today's selection shows under these choices. This only hides: it never changes the selection.
 * One read while it was open stays in an unread list until the choices change, so nothing vanishes mid-read.
 */
export function todayShows(item: Pick<Item, 'id' | 'connectorId' | 'read'>, section: string, show: Show, kept: ReadonlySet<string>): boolean {
  if (section !== 'all' && item.connectorId !== section) return false;
  return show === 'all' || !item.read || kept.has(item.id);
}

/** What an unread list keeps after a change: an item read while open stays, and one marked from a button goes. */
export function keepAfter(kept: ReadonlySet<string>, updated: Pick<Item, 'id' | 'read'>, stay: boolean): ReadonlySet<string> {
  if (stay && updated.read) return kept.has(updated.id) ? kept : new Set(kept).add(updated.id);
  if (!kept.has(updated.id)) return kept;
  const next = new Set(kept);
  next.delete(updated.id);
  return next;
}

/**
 * The open item, when a list was picked again without the person asking and no longer holds it. It stays open beside the
 * new list, so a refresh never takes away what's being read.
 */
export function leftByNewPick<T extends { id: string }>(open: T | null, picks: { before: number | undefined; now: number | undefined }, items: readonly { id: string }[]): T | null {
  if (!open || picks.before === picks.now) return null;
  return items.some(item => item.id === open.id) ? null : open;
}
