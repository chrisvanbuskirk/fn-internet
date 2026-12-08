/**
 * The page opened from an item, shown in that item's pane beside the list. There's one page at a time, and it belongs to
 * the item it was opened from, so the list stays in view and closing it brings back what was being read.
 */
export type Beside = { itemId: string } | null;
export type BesideEvent = { type: 'opened'; itemId: string } | { type: 'chose'; itemId: string } | { type: 'closed' };

/** What shows next, and whether the shell's page has to close because nothing shows it any more. */
export function besideAfter(state: Beside, event: BesideEvent): { state: Beside; closePage: boolean } {
  if (event.type === 'opened') return { state: { itemId: event.itemId }, closePage: false };
  if (event.type === 'closed') return { state: null, closePage: state !== null };
  // Choosing another item shows that item, so the page goes. Choosing the same one leaves it open.
  if (state && state.itemId !== event.itemId) return { state: null, closePage: true };
  return { state, closePage: false };
}

/** Whether the pane shows the page rather than the item. */
export const showsPage = (state: Beside, itemId: string | undefined): boolean => state !== null && state.itemId === itemId;
