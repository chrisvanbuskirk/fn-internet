import { citationKey, citationParts } from '../../../src/core/citations.ts';
import { collectRenderedVerifiedUrls, verifiedInlineOptions, type ParseInlineOptions } from './answer-markdown.ts';
import { safeLink } from './links.ts';

const READS_LIBRARY = new Set(['items_list', 'item_read', 'today_read', 'edition', 'sources_list', 'sources_find', 'catalog_search', 'chat_list', 'chat_read', 'chat_search', 'notes_list', 'note_read', 'library_status', 'collection_log', 'schedule_read', 'retention_read', 'app_settings_read', 'x_feed_status']);

/** What the agent is doing, from the last tool it used. A model writing a page streams nothing for a minute, so this is all there is to go on. */
export function workingLabel(tool: string | null): string {
  if (!tool) return 'Working';
  if (tool === 'home_publish' || tool === 'home_patch' || tool === 'home_undo') return 'Changing the page';
  if (tool.startsWith('home_')) return 'Working on the page';
  if (tool === 'library_research') return 'Researching your library';
  if (tool === 'podcast_search' || tool === 'podcast_top') return 'Searching podcasts';
  if (tool === 'podcast_transcript') return 'Reading a transcript';
  if (tool.startsWith('podcast_')) return 'Checking podcasts';
  if (tool === 'page_read' || tool === 'item_article' || tool === 'firecrawl_read') return 'Reading a page';
  if (tool === 'web_search') return 'Searching the web';
  if (tool === 'youtube_search') return 'Searching YouTube';
  if (tool === 'suggest_sources') return 'Preparing source suggestions';
  if (tool === 'people_list' || tool === 'people_set' || tool === 'x_words') return 'Checking people';
  if (tool.startsWith('channel_')) return 'Checking your account';
  if (tool.startsWith('ui_')) return 'Opening in the app';
  if (tool === 'items_mark_read') return 'Marking items read';
  if (tool === 'item_save_url') return 'Saving a link';
  if (tool === 'note_save') return 'Saving a note';
  if (tool === 'sources_update') return 'Updating a source';
  if (READS_LIBRARY.has(tool)) return 'Reading your library';
  return 'Working';
}

/**
 * Accurate progress label for an in-progress stored message (such as a post-approval web search continuation
 * or a reloaded turn). Never shows "Searching the web" after web_search has succeeded, or when pending/refused/failed.
 */
export function storedWorkingLabel(message: {
  text: string;
  tools?: readonly { name: string; status: string }[] | undefined;
  links?: readonly { url: string }[] | undefined;
}): string {
  const tools = message.tools ?? [];
  const searched = tools.some(tool => tool.name === 'web_search' && tool.status === 'ok');
  if (message.text.trim().length > 0) {
    return searched ? 'Writing summary' : 'Writing answer';
  }
  const last = tools.at(-1);
  if (last?.name === 'web_search') {
    // The card is up and usable. What's left of the turn is the model's last words.
    if (last.status === 'pending') return 'Finishing the answer';
    if (last.status === 'refused' || last.status === 'error') return 'Working';
  }
  if (searched) {
    if (last?.name === 'suggest_sources') return 'Preparing source suggestions';
    const count = message.links?.length ?? 0;
    return count > 0
      ? `Found ${count} ${count === 1 ? 'result' : 'results'}, summarizing`
      : 'Summarizing search results';
  }
  if (last?.name === 'web_search') return 'Searching the web';
  return workingLabel(last?.name ?? null);
}

/** Returns the normalized citation key when `value` contains exactly one `item:ID[@seconds]` reference. */
export function singleCitationKey(value: string): string | null {
  const nonEmpty = citationParts(value.trim()).filter(part => part !== '');
  const first = nonEmpty.length === 1 ? nonEmpty[0] : undefined;
  return first && typeof first !== 'string' ? citationKey(first) : null;
}

/** Matches a link target only when it parses as one exact verified citation in `known`. */
function verifiedCitationMatcher(known: { readonly size: number; has(key: string): boolean } | null | undefined): ((target: string) => string | null) | undefined {
  if (!known?.size) return undefined;
  return target => {
    const key = singleCitationKey(target);
    return key && known.has(key) ? key : null;
  };
}

/** Shared ParseInlineOptions matcher accepting one verified citation or a safeLink-normalized verified web URL. */
export function verifiedAnswerInlineOptions(
  verifiedUrls: { readonly size: number; has(url: string): boolean },
  knownCitations?: { readonly size: number; has(key: string): boolean } | null,
): ParseInlineOptions {
  return verifiedInlineOptions(verifiedUrls, safeLink, verifiedCitationMatcher(knownCitations));
}

/**
 * Returns only verified web search links that are not already shown as feed rows or rendered as
 * interactive inline links inside the answer text (using AnswerText's exact parser and safeLink
 * normalization), so every result is clickable once and never duplicated or silently lost.
 */
export function unlinkedSearchLinks<Link extends { title: string; url: string }>(
  links: readonly Link[],
  feeds: readonly { url: string }[] | undefined,
  text: string | undefined,
  cited?: readonly { id: string; seconds?: number }[] | undefined,
): { items: Link[]; inlineCount: number } {
  const feedUrls = new Set<string>();
  for (const feed of feeds ?? []) {
    const safe = safeLink(feed.url);
    if (safe) feedUrls.add(safe);
    feedUrls.add(feed.url);
  }
  const verifiedSet = new Set<string>();
  for (const link of links) {
    const safe = safeLink(link.url);
    if (safe) verifiedSet.add(safe);
  }
  const knownCitations = cited?.length ? new Set(cited.map(item => citationKey(item))) : null;
  const citedInText = text ? collectRenderedVerifiedUrls(text, verifiedSet, safeLink, verifiedCitationMatcher(knownCitations)) : new Set<string>();
  const seen = new Set<string>();
  const items: Link[] = [];
  let inlineCount = 0;
  for (const link of links) {
    const safe = safeLink(link.url);
    if (!safe || seen.has(safe) || feedUrls.has(safe) || feedUrls.has(link.url)) continue;
    seen.add(safe);
    if (citedInText.has(safe)) {
      inlineCount += 1;
      continue;
    }
    items.push(link);
  }
  return { items, inlineCount };
}

export interface LiveTurn { question: string; running: boolean; started: boolean }

/**
 * A chat's stored record, without the turn that's still showing live. The server stores a question as soon as it starts
 * answering, so reloading the chat during a turn brings it back beside the copy being streamed. Once the turn ends and
 * the live copy goes, this hands back the whole record.
 */
export function settledMessages<Message extends { role: string; text: string }>(messages: readonly Message[], turns: readonly LiveTurn[]): readonly Message[] {
  let end = messages.length;
  for (const turn of [...turns].reverse()) {
    if (!turn.running && !turn.started) continue;
    let index = end - 1;
    while (index >= 0 && messages[index]!.role !== 'user') index -= 1;
    if (index < 0 || messages[index]!.text.trim() !== turn.question.trim()) break;
    // Not started yet means the server may not have stored it, so one with an answer is an earlier time they asked this.
    if (!turn.started && index !== end - 1) break;
    end = index;
  }
  return end === messages.length ? messages : messages.slice(0, end);
}

/** Something the window's views listen for. Listening returns how to stop, and one that throws doesn't stop the rest. */
function signal(): { on(listener: () => void): () => void; tell(): void } {
  const listeners = new Set<() => void>();
  return {
    on: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    tell: () => {
      for (const listener of [...listeners]) {
        try { listener(); } catch { /* The next one still runs. */ }
      }
    },
  };
}

const ended = signal();
/** Runs after each of the agent's turns, because it can add, change, or remove sources without a card. Returns how to stop. */
export const onTurnEnded = ended.on;
/** Tells each listener that a turn ended. */
export const turnEnded = ended.tell;

const changed = signal();
/** Runs when the agent may have changed items that are on screen, or a person took such a change back. Returns how to stop. */
export const onItemsChanged = changed.on;
/** Tells each listener that items may have changed. */
export const itemsChanged = changed.tell;

const decided = signal();
/** Runs once a card has been answered, whichever way. Returns how to stop. */
export const onCardDecided = decided.on;
/** Tells each listener that a card was answered. */
export const cardDecided = decided.tell;
