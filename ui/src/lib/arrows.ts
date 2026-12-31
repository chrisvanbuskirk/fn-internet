import type { View } from './context.ts';
import { routeFromHash } from './routes.ts';

/**
 * What holds the page while one shows: the Browser view, or a page beside an item. While one does, the window's one
 * pair of arrows moves the page first. `leave` is where Back goes from the first page of the visit when that isn't the
 * place before, as with closing a page beside an item to show the item again, and `leaveTo` names it.
 */
export interface PageArrows { leave?: () => void; leaveTo?: string }

/** What the shell says of the page, for the arrows. */
export interface PageHistory { url: string | null; error: unknown; canGoBack: boolean; canGoForward: boolean }

const NAMES: Partial<Record<View, string>> = {
  home: 'Home', today: 'Today', everything: 'Everything', saved: 'Saved', agent: 'Agent', automations: 'Automations', browser: 'Browser',
  connections: 'Connections', connection: 'Connections', settings: 'Settings', people: 'People', mentions: 'Mentions', youtube: 'YouTube', podcasts: 'Podcasts',
};

/** A place's name as the sidebar shows it, so an arrow can say where it goes. */
export function placeName(hash: string, sources: readonly { id: string; name: string }[]): string {
  const route = routeFromHash(hash);
  if (route.view === 'folder' && route.folder) return route.folder;
  if (route.view === 'source') return sources.find(source => source.id === route.sourceId)?.name ?? 'Websites';
  return NAMES[route.view] ?? 'Today';
}

export interface Arrow { on: boolean; title: string }

/**
 * What the arrows do now, and what they say. A page that's showing comes first: Back goes to the page before it in this
 * visit, then to where the page was opened. `backTo` and `forwardTo` name the places before and after this one.
 */
export function arrowsNow(page: PageHistory | null, owner: PageArrows | null, backTo: string | null, forwardTo: string | null): { back: Arrow; forward: Arrow } {
  const held = owner && page?.url ? page : null;
  const back = held?.canGoBack ? 'the previous page' : held && owner?.leave ? `the ${owner.leaveTo ?? 'item'}` : backTo;
  const forward = held?.canGoForward ? 'the next page' : forwardTo;
  return {
    // A page that couldn't load can still go back to the one before it, which the shell keeps behind the message.
    back: { on: back !== null || Boolean(held?.error), title: back ? `Back to ${back} (⌘[)` : 'Back (⌘[)' },
    forward: { on: forward !== null, title: forward ? `Forward to ${forward} (⌘])` : 'Forward (⌘])' },
  };
}

/** Where an arrow goes: the page, out of the page to its item, or the places. */
export type ArrowStep = 'page' | 'leave' | 'place';

/**
 * The page goes first, and only the shell knows for sure whether it can move, so this asks it, and says what to do when
 * it couldn't. `movePage` answers whether the page moved.
 */
export async function arrowStep(by: -1 | 1, owner: PageArrows | null, movePage: (by: -1 | 1) => Promise<boolean>): Promise<ArrowStep> {
  if (!owner) return 'place';
  if (await movePage(by).catch(() => false)) return 'page';
  return by < 0 && owner.leave ? 'leave' : 'place';
}

/**
 * The Go menu has ⌘[ and ⌘] even while the page has the keyboard. While the window has it, the window's own keys answer
 * first, and a menu press that follows straight after is the same press.
 */
export const SAME_PRESS_MS = 400;
export const samePress = (keyAt: number, menuAt: number) => menuAt >= keyAt && menuAt - keyAt < SAME_PRESS_MS;
