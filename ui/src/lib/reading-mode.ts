/**
 * Reading mode for the page pane: the person's setting to open pages in it, the window's look it follows, and what to
 * do with each answer the shell gives. The shell reads the page and shows its article in a view of its own, so nothing
 * here ever sees a page's words, only whether reading mode is showing. Nothing here touches the shell either, so this
 * can be tested.
 */
import type { FontId } from './palettes.ts';

export type ReaderAction = 'show' | 'hide' | 'check';
export type ReaderOutcome = 'shown' | 'hidden' | 'noArticle' | 'notReady' | 'asksFirst';

/** What `browser_reader` in `src-tauri/src/browser.rs` takes: plain colors, one of the window's fonts, and its text size. */
export interface ReaderLook {
  background: string;
  text: string;
  muted: string;
  link: string;
  sunk: string;
  font: FontId;
  size: number;
  dark: boolean;
}

/** How often to ask again while a page is still loading, how long the pane stays covered while asking, and when to stop. */
export const READER_POLL_MS = 250;
export const READER_COVER_MS = 2_500;
export const READER_GIVE_UP_MS = 15_000;

export const NO_ARTICLE = 'Reading mode found no article on this page.';
export const STILL_LOADING = 'This page is still loading. Try reading mode again in a moment.';
export const ASKS_FIRST = 'This page is asking you something before it shows its article, such as to allow ads or accept cookies, so reading mode left it as it is. Once you have answered it, press the book button.';

const KEY = 'fn-reading-mode';
let on = storedReadingMode();
const listeners = new Set<(on: boolean) => void>();

export function storedReadingMode(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(KEY) === 'on';
  } catch { return false; }
}

/** Whether pages open in reading mode. Off unless the person turned it on. */
export const readingModeOn = (): boolean => on;

export function chooseReadingMode(next: boolean): void {
  on = next;
  try {
    if (next) localStorage.setItem(KEY, 'on');
    else localStorage.removeItem(KEY);
  } catch { /* A remembered choice is only a convenience. */ }
  for (const listener of listeners) listener(next);
}

export function onReadingModeChange(listener: (on: boolean) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const HEX = /^#[0-9a-f]{6}$/i;
/** The app's own colors, as `app.css` writes them, for anything a color theme or the stylesheet didn't give as a plain color. */
export const READER_FALLBACK: Record<'light' | 'dark', Omit<ReaderLook, 'font' | 'size' | 'dark'>> = {
  light: { background: '#ffffff', text: '#0d0d0d', muted: '#5d5d5d', link: '#1a6ce0', sunk: '#f2f2f2' },
  dark: { background: '#1a1a1a', text: '#ececec', muted: '#a3a3a3', link: '#6aa6ff', sunk: '#101010' },
};

/**
 * The look in force, from the window's own tokens: `token('--bg')` gives what the stylesheet or a color theme set. Only
 * plain six-digit colors go to the shell, which refuses anything else, so anything else falls back to the app's own.
 */
export function readerLook(token: (name: string) => string, font: FontId, size: number, dark: boolean): ReaderLook {
  const fallback = READER_FALLBACK[dark ? 'dark' : 'light'];
  const pick = (name: string, otherwise: string) => {
    const value = token(name).trim();
    return HEX.test(value) ? value.toLowerCase() : otherwise;
  };
  return {
    background: pick('--bg', fallback.background),
    text: pick('--text', fallback.text),
    muted: pick('--text-2', fallback.muted),
    link: pick('--tint', fallback.link),
    sunk: pick('--sunk', fallback.sunk),
    font,
    size: Math.min(300, Math.max(50, Math.round(size))),
    dark,
  };
}

/**
 * What to do after asking for reading mode because the setting is on, as a page loads: stop, ask again shortly, or ask
 * once more when the page has finished, because a page built by its scripts may only have its article by then.
 */
export function afterAutoAnswer(outcome: ReaderOutcome, loading: boolean, elapsedMs: number): 'done' | 'again' | 'whenLoaded' {
  if (outcome === 'shown' || outcome === 'hidden' || outcome === 'asksFirst') return 'done';
  if (outcome === 'noArticle') return loading ? 'whenLoaded' : 'done';
  return elapsedMs < READER_GIVE_UP_MS ? 'again' : 'done';
}

/** A page without its fragment, so moving to an anchor on it is still the same page. */
const pageKey = (url: string): string => url.split('#')[0]!;

/** Pages the person switched back to while the pane was open, which the setting then leaves as they are. */
const declined = new Set<string>();
export const declinePage = (url: string): void => { declined.add(pageKey(url)); };
export const acceptPage = (url: string): void => { declined.delete(pageKey(url)); };
export const pageDeclined = (url: string): boolean => declined.has(pageKey(url));
/** Closing the page ends all of that, as it ends the page's sign-ins. */
export const forgetDeclined = (): void => { declined.clear(); };
