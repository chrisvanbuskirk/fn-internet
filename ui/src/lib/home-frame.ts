import type { HomePageNode } from './types.ts';

export type FrameAction =
  | { kind: 'open'; id: string }
  | { kind: 'save'; id: string }
  | { kind: 'read'; id: string }
  | { kind: 'queue'; id: string }
  | { kind: 'ask'; id: string }
  | { kind: 'open_note'; id: string }
  | { kind: 'key'; key: string; command: boolean }
  | { kind: 'rendered'; refused: 'hidden-source' | 'build-failed' | null; turn: number | null; added: boolean }
  | { kind: 'more'; turn: number | null };

/**
 * What a message from Home's frame is allowed to do, which is the only thing the window ever takes from it. Only items
 * and notes on the page count. A page can put an invisible button over anything and a person would click it without
 * knowing, so clicks can only save (never unsave), mark read (never unread), queue a podcast, or open an item/note.
 */
export function readFrameMessage(
  data: unknown,
  items: readonly { id: string; read?: boolean; saved: boolean }[],
  notes: readonly string[] = [],
): FrameAction | null {
  if (!data || typeof data !== 'object') return null;
  const { type, item, note, key, command, hiddenSources, noStyles, turn: told, added } = data as Record<string, unknown>;
  const turn = typeof told === 'number' && Number.isSafeInteger(told) ? told : null;
  const onPage = typeof item === 'string' ? items.find(entry => entry.id === item) : undefined;
  if (type === 'open' && onPage) return { kind: 'open', id: onPage.id };
  if (type === 'save' && onPage) return onPage.saved ? { kind: 'open', id: onPage.id } : { kind: 'save', id: onPage.id };
  if (type === 'read' && onPage) return onPage.read ? { kind: 'open', id: onPage.id } : { kind: 'read', id: onPage.id };
  if (type === 'queue' && onPage) return { kind: 'queue', id: onPage.id };
  if (type === 'ask' && onPage) return { kind: 'ask', id: onPage.id };
  if (type === 'open_note' && typeof note === 'string' && notes.includes(note)) return { kind: 'open_note', id: note };
  if (type === 'key' && typeof key === 'string') return { kind: 'key', key, command: command === true };
  if (type === 'rendered') {
    const refused = noStyles === true ? 'build-failed' : typeof hiddenSources === 'number' && hiddenSources > 0 ? 'hidden-source' : null;
    return { kind: 'rendered', refused, turn, added: added === true };
  }
  // It carries nothing but which draw asked. What comes back is the core's, and how much and how often is moreWait's.
  if (type === 'more') return { kind: 'more', turn };
  return null;
}

/** Most a page gets to add each time it's drawn, which is MORE_LIMIT in the core, and how far apart. */
export const MORE_BATCHES = 5;
export const MORE_GAP_MS = 1_000;

/** Where a page that keeps going has got to since it was drawn. */
export interface MoreState { next: number; last: boolean; inFlight: boolean; batches: number; at: number }

/**
 * How long to wait before asking the core for more, or null for not now. A page can be short enough to be asked at once,
 * every time, so there's one batch at a time, a second between them, and an end. Asking for more is never the person
 * reading, so nothing here holds Home up.
 */
export function moreWait(state: MoreState | null, now: number): number | null {
  if (!state || state.last || state.inFlight || state.batches >= MORE_BATCHES) return null;
  return Math.max(0, state.at + MORE_GAP_MS - now);
}

/** Which items have pictures, in the page's own order, so a site learns nothing from the order they're asked for in. */
export function picturesIn(nodes: readonly HomePageNode[], found: Set<string> = new Set()): Set<string> {
  for (const node of nodes) {
    if (typeof node === 'string') continue;
    if (node.image) found.add(node.image);
    if (node.c) picturesIn(node.c, found);
  }
  return found;
}

// Remix in Settings uses a theme and then opens Home ready for a request, so this waits there to be picked up once.
export const HOME_ASK_EVENT = 'fn-home-ask';
let askWhenHomeOpens = false;
export const askOnHome = () => {
  askWhenHomeOpens = true;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(HOME_ASK_EVENT));
};
export const takeAskOnHome = () => {
  const asked = askWhenHomeOpens;
  askWhenHomeOpens = false;
  return asked;
};
