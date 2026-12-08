import { routeFromHash } from './routes.ts';

/**
 * A place a person has been, and the item they last chose there. Moving between items isn't a step, so it can't bury the
 * place. `opened` says the item was clicked somewhere else to get here, so it counts as chosen when the place opens.
 */
export interface TrailEntry { hash: string; item: string | null; opened?: true }
export interface Trail { entries: readonly TrailEntry[]; index: number }

// The window can stay open for weeks. Nobody steps back this far, so the oldest go.
const LIMIT = 100;

const bare = (hash: string) => hash.startsWith('#') ? hash.slice(1) : hash;
// Two spellings can be one page, like an empty address and Today, and an arrow that changes nothing isn't a step.
const samePlace = (a: string, b: string) => JSON.stringify(routeFromHash(a)) === JSON.stringify(routeFromHash(b));

export const startTrail = (hash: string): Trail => ({ entries: [{ hash: bare(hash), item: null }], index: 0 });
export const currentEntry = (trail: Trail): TrailEntry => trail.entries[trail.index]!;
export const canStep = (trail: Trail, by: -1 | 1) => trail.entries[trail.index + by] !== undefined;

/** The address changed. Anything new drops what was ahead, and an arrow's own change is already where the trail is. */
export function visit(trail: Trail, hash: string): Trail {
  const place = bare(hash);
  if (samePlace(currentEntry(trail).hash, place)) return trail;
  const entries = [...trail.entries.slice(0, trail.index + 1), { hash: place, item: null }].slice(-LIMIT);
  return { entries, index: entries.length - 1 };
}

/** Moves along the trail, or stays put at either end. */
export function stepTrail(trail: Trail, by: -1 | 1): Trail {
  return canStep(trail, by) ? { ...trail, index: trail.index + by } : trail;
}

/** For a place that's gone, so stepping back can't land on it and be sent forward again, over and over. */
export function replaceVisit(trail: Trail, hash: string): Trail {
  const place = bare(hash);
  const before = trail.entries.slice(0, trail.index);
  const after = trail.entries.slice(trail.index + 1);
  const ahead = after[0] && samePlace(after[0].hash, place) ? after.slice(1) : after;
  const previous = before.at(-1);
  if (previous && samePlace(previous.hash, place)) return { entries: [...before, ...ahead], index: before.length - 1 };
  return { entries: [...before, { hash: place, item: null }, ...ahead], index: before.length };
}

/** Keeps which item was chosen here, for coming back. It adds no step. */
export function rememberItem(trail: Trail, item: string): Trail {
  return { ...trail, entries: trail.entries.map((entry, index) => index === trail.index ? { hash: entry.hash, item } : entry) };
}

/** Goes to a place with one of its items open, as a link to an item does. The address change that follows is already here. */
export function openAt(trail: Trail, hash: string, item: string): Trail {
  const next = visit(trail, hash);
  return { ...next, entries: next.entries.map((entry, index) => index === next.index ? { hash: entry.hash, item, opened: true } : entry) };
}

/** The item a link opened here, until it has been seen. */
export const openedItem = (trail: Trail): string | null => {
  const entry = currentEntry(trail);
  return entry.opened ? entry.item : null;
};
