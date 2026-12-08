import { z } from 'zod';
import type { Item, ItemPosition } from './types.js';

/**
 * Where to continue a list of items after this one, as an opaque value. Lists go newest first, then by ID, so a position
 * in that order still holds when items before it are marked read and leave an unread list, where an offset would skip.
 */
export function itemPosition(item: Pick<Item, 'id' | 'publishedAt' | 'fetchedAt'>): string {
  return Buffer.from(JSON.stringify([item.publishedAt ?? item.fetchedAt, item.id]), 'utf8').toString('base64url');
}

/** Where to continue any other list kept newest first, then by ID, in the same form as an item's position. */
export function listPosition(at: string, id: string): string {
  return Buffer.from(JSON.stringify([at, id]), 'utf8').toString('base64url');
}

const positionShape = z.tuple([z.string().min(1).max(64), z.string().min(1).max(200)]);

/** A position a list returned, or null for anything else. It's only ever compared, as bound values. */
export function readItemPosition(text: string): ItemPosition | null {
  if (text.length > 400 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const parsed = positionShape.safeParse(JSON.parse(Buffer.from(text, 'base64url').toString('utf8')));
    return parsed.success ? { at: parsed.data[0], id: parsed.data[1] } : null;
  } catch {
    return null;
  }
}

/** `after` on a list: a position that list returned, or a refusal that names it. */
export const afterField = z.string().min(1).max(400).transform((text, context) => {
  const position = readItemPosition(text);
  if (!position) context.addIssue({ code: 'custom', message: 'That after value isn\'t one this list returned. Start again without it.' });
  return position ?? z.NEVER;
}).optional();
