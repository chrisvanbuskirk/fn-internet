import { useEffect, useRef } from 'react';
import { onItemsChanged } from './live-turn.ts';
import type { Item } from './types.ts';

/** The most items read again after one change, the open one first. A list can hold thousands. */
export const MOST_READ_AGAIN = 200;
const AT_ONCE = 8;
type Marks = Pick<Item, 'id' | 'read' | 'saved'> & Partial<Pick<Item, 'hasText' | 'textWhole' | 'textTruncated'>>;
const MARKS = ['read', 'saved', 'hasText', 'textWhole', 'textTruncated'] as const;

/** Whether the library now says something else about an item than what's on screen. One that isn't given isn't compared. */
function differs(shown: Marks, stored: Marks): boolean {
  return MARKS.some(mark => shown[mark] !== undefined && shown[mark] !== stored[mark]);
}

/**
 * Reads items on screen again and hands over each one that changed. One that can't be read is left as it is, because
 * the views that remove an item already do so themselves. `wanted` stops it once the view has gone.
 */
export async function readAgain<Stored extends Marks>(shown: readonly Marks[], load: (id: string) => Promise<Stored>, changed: (stored: Stored) => void, wanted: () => boolean = () => true): Promise<void> {
  const queue = [...new Map(shown.map(item => [item.id, item])).values()].slice(0, MOST_READ_AGAIN);
  const worker = async () => {
    for (let item = queue.shift(); item && wanted(); item = queue.shift()) {
      const stored = await load(item.id).catch(() => null);
      if (stored && wanted() && differs(item, stored)) changed(stored);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
}

/**
 * Keeps what's on screen true after the agent saves or marks something, or a person takes that back. `shown` gives the
 * open item first, then the list. It's asked when something changes, so it can be a new function on every render.
 */
export function useReadAgain(shown: () => readonly Marks[], load: (id: string) => Promise<Item>, changed: (stored: Item) => void): void {
  const latest = useRef({ shown, load, changed });
  latest.current = { shown, load, changed };
  useEffect(() => {
    let wanted = true;
    const stop = onItemsChanged(() => {
      void readAgain(latest.current.shown(), id => latest.current.load(id), stored => latest.current.changed(stored), () => wanted);
    });
    return () => { wanted = false; stop(); };
  }, []);
}
