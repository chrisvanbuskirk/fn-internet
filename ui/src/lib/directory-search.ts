import type { DirectorySearchChange } from './types.ts';

export const DIRECTORY_SEARCH_EVENT = 'fn-internet-directory-search';
let asked: DirectorySearchChange | null = null;

/** A person clicked a card asking for this search. Connections runs it, whether it's on screen yet or not. */
export function openDirectorySearch(change: DirectorySearchChange): void {
  asked = change;
  location.hash = 'connections';
  window.dispatchEvent(new Event(DIRECTORY_SEARCH_EVENT));
}

export function takeDirectorySearch(): DirectorySearchChange | null {
  const next = asked;
  asked = null;
  return next;
}

/** The country set on this computer. The window knows it better than a server started from the Finder, which often sees none. It's only a suggestion, so the core can use the US if Apple doesn't cover it. */
export function windowCountry(): string | undefined {
  try {
    const region = new Intl.Locale(navigator.language).region;
    return region && /^[A-Z]{2}$/.test(region) ? region : undefined;
  } catch { return undefined; }
}
