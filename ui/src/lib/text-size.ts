/**
 * How large the app's window draws everything, as a percentage. It's the window's own zoom, as ⌘+ is in a browser, so
 * text, pictures, and spacing grow together and the layout folds as it would in a narrower window. A page open in the
 * page pane is someone else's, and keeps its own size. Nothing here reaches the window itself: whatever applies a size
 * listens, so this can be tested without one.
 */
export const TEXT_SIZES = [80, 90, 100, 110, 125, 150, 175, 200] as const;
export type TextSize = typeof TEXT_SIZES[number];
export const DEFAULT_TEXT_SIZE: TextSize = 100;

const KEY = 'fn-text-size';
const known = (value: unknown): value is TextSize => (TEXT_SIZES as readonly unknown[]).includes(value);
let current: TextSize = DEFAULT_TEXT_SIZE;
const listeners = new Set<(size: TextSize) => void>();

export function storedTextSize(): TextSize {
  if (typeof window === 'undefined') return DEFAULT_TEXT_SIZE;
  try {
    const value = Number(localStorage.getItem(KEY));
    return known(value) ? value : DEFAULT_TEXT_SIZE;
  } catch { return DEFAULT_TEXT_SIZE; }
}

/** The size in force, which anything placing a native view over the window has to multiply by. */
export const textSize = (): TextSize => current;

/** The next size up or down, or the same one at either end. */
export function stepTextSize(from: TextSize, direction: 1 | -1): TextSize {
  const index = TEXT_SIZES.indexOf(from) + direction;
  return TEXT_SIZES[Math.min(Math.max(index, 0), TEXT_SIZES.length - 1)]!;
}

export function applyTextSize(size: TextSize): void {
  current = size;
  for (const listener of listeners) listener(size);
}

export function chooseTextSize(size: TextSize): void {
  applyTextSize(size);
  if (typeof window === 'undefined') return;
  try { localStorage.setItem(KEY, String(size)); } catch { /* A remembered size is only a convenience. */ }
}

export function onTextSize(listener: (size: TextSize) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** What ⌘+, ⌘=, and ⌘− mean. Null for any other key. */
export function textSizeKey(key: string): 1 | -1 | null {
  return key === '+' || key === '=' ? 1 : key === '-' || key === '_' ? -1 : null;
}
