import type { FeedSearchResult } from './types.ts';

import type { SuggestedShow } from './types.ts';

/** Who gets a show's name when its add button is clicked, by the kind the agent gave. The core's directory names them too. */
export const SHOW_LOOKUP: Record<'podcast' | 'youtube', string> = { podcast: 'Apple', youtube: 'YouTube' };

/** What each kind of suggestion is called under its name. */
export const SUGGESTED_NAMES: Record<SuggestedShow['kind'], string> = { podcast: 'Podcast', youtube: 'YouTube channel', website: 'Website', bluesky: 'Bluesky' };

/** What a click on one sends, and to whom, said once for each kind an answer offers. */
export function suggestionNote(kinds: readonly SuggestedShow['kind'][]): string {
  const said = {
    podcast: 'a podcast looks its name up at Apple',
    youtube: 'a channel looks its name up at YouTube',
    website: 'a website reads the address shown to find its feed',
    bluesky: 'a Bluesky person reads the profile shown from Bluesky',
  } as const;
  const parts = (['website', 'podcast', 'youtube', 'bluesky'] as const).filter(kind => kinds.includes(kind)).map(kind => said[kind]);
  const joined = parts.length > 1 ? `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}` : parts[0] ?? '';
  return `Adding ${joined}.`;
}

/** The add button's tooltip, which says what clicking it sends where. */
export function addTitle(show: SuggestedShow): string {
  if (show.kind === 'website') return `Find the feed at ${show.address} and add it`;
  if (show.kind === 'bluesky') return `Add @${show.address} from Bluesky`;
  return `Look up ${show.name} at ${SHOW_LOOKUP[show.kind]} and add it`;
}

/** A name as a person would compare it: case, punctuation, and spacing don't matter. */
export const sameName = (a: string, b: string): boolean => {
  const plain = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return plain(a) === plain(b);
};

/**
 * What a click on a show's add button should do with what the directory found. The result with the button's id and its
 * very name is added at once: the core gave the button that id only from a search or chart that found it. Otherwise one
 * result with the very name is added, because that's what the person clicked. Anything else, including two shows with
 * that name, is offered as a short list, so the person chooses, never the model's spelling or the directory's order.
 */
export function showMatch(name: string, found: readonly FeedSearchResult[], id?: string): { add: FeedSearchResult } | { choose: FeedSearchResult[] } {
  const usable = found.filter(result => result.feedUrl !== null || result.added);
  const exact = usable.filter(result => sameName(result.name, name));
  const named = id === undefined ? undefined : exact.find(result => result.id === id);
  if (named) return { add: named };
  if (exact.length === 1) return { add: exact[0]! };
  return { choose: (exact.length ? exact : usable).slice(0, 4) };
}
