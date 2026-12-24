import { z } from 'zod/v4';
import { postWords } from './posts.js';
import { searchTerms, type ResearchFilter, type SearchTerm, type Store } from './store.js';
import type { TranscriptSegment } from './podcast-types.js';
import type { Item, PodcastTranscriptSearch } from './types.js';
import { afterField, itemPosition } from './item-position.js';

/**
 * Research across the library on this computer: items, podcast transcripts, notes, and past chats, in one call. Each kind is
 * ranked by its own full-text index, the lists are merged by rank, and what comes back is short passages, each saying what it
 * came from. It reads nothing from the network. Everything it returns counts as strangers' words, because feed text is, and
 * notes and chats can quote it. See docs/prompt-injection.html.
 */

export const RESEARCH_KINDS = ['items', 'transcripts', 'notes', 'chats'] as const;
export type ResearchKind = typeof RESEARCH_KINDS[number];

// How many of each kind are ranked, and so the most passages one question can page through.
const CANDIDATES: Record<ResearchKind, number> = { items: 60, transcripts: 12, notes: 20, chats: 40 };
const PER_EPISODE = 2;
export const MAX_RESEARCH_PASSAGES = CANDIDATES.items + CANDIDATES.transcripts * PER_EPISODE + CANDIDATES.notes + CANDIDATES.chats;
const PASSAGE_CHARS = 600;
const TITLE_CHARS = 200;
// A passage starts this far before the first word it found, so the words around it come too.
const LEAD_CHARS = 120;
const MAX_MATCHES = 400;
const MAX_CITED = 5;
// Under the gate's 25,000 bytes, with room for the rest of the result.
const RESULT_BYTES = 22_000;
// Merged by rank, so each kind gets places near the top. Chats are what was said about the library, so they come a little after it.
const RANK_OFFSET = 10;
const WEIGHT: Record<ResearchKind, number> = { items: 1, transcripts: 1, notes: 1.1, chats: 0.7 };
const SAVED_BOOST = 1.25;
// Each further passage from the same source or chat counts for less, so one busy source can't fill the page.
const SAME_GROUP = 0.75;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/** True when a YYYY-MM-DD (or full ISO timestamp) is a real calendar date, rejecting values like 2026-02-31. */
export function isValidIsoDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const [, y, m, d, hh, mm, ss] = match;
  const year = Number(y), month = Number(m), day = Number(d);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) return false;
  if (hh !== undefined && (Number(hh) > 23 || Number(mm) > 59 || (ss !== undefined && Number(ss) > 59))) return false;
  const normalized = value.includes('T') ? (/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : `${value}Z`) : `${value}T00:00:00.000Z`;
  return !Number.isNaN(Date.parse(normalized));
}

export const isoDateValue = z.string().trim()
  .refine(value => ISO_DATE_RE.test(value), 'Use a date like 2026-11-02, or a full timestamp.')
  .refine(isValidIsoDate, 'That date does not exist.');

/** Turns a validated ISO date or timestamp into an exact UTC ISO instant (inclusive end-of-day for date-only upper bounds). */
export function normalizeIsoBound(value: string, endOfDay: boolean): string {
  const trimmed = value.trim();
  if (!trimmed.includes('T')) return `${trimmed}${endOfDay ? 'T23:59:59.999Z' : 'T00:00:00.000Z'}`;
  const withZone = /(?:Z|[+-]\d{2}:\d{2})$/.test(trimmed) ? trimmed : `${trimmed}Z`;
  return new Date(withZone).toISOString();
}

/** Single-line folder filter with collapsed whitespace, rejecting control characters and empty values. */
export const folderFilterValue = z.string()
  .refine(value => !/[\p{Cc}]/u.test(value), 'Folder name cannot contain control characters.')
  .transform(value => value.replace(/\s+/g, ' ').trim())
  .refine(value => value.length >= 1 && value.length <= 60, 'Folder name must be between 1 and 60 characters.');

export const researchInput = z.strictObject({
  query: z.string().trim().min(2).max(200).describe('What to look for. Words match by stem, and "quoted words" as a phrase. Common words like "the" are left out.'),
  kinds: z.array(z.enum(RESEARCH_KINDS)).min(1).max(RESEARCH_KINDS.length).optional().describe('Which to search. All four unless you say, or items and transcripts when connectorId, sourceId, folder, author, saved, or unread narrows them.'),
  connectorId: z.string().min(1).max(100).optional().describe('Only items and transcripts from this section, such as rss or podcast. Notes and chats are then left out unless kinds names them.'),
  sourceId: z.string().min(1).max(200).optional().describe('Only items and transcripts from this source. Notes and chats are then left out unless kinds names them.'),
  folder: folderFilterValue.optional().describe('Only items and transcripts from sources in this folder. Notes and chats are then left out unless kinds names them.'),
  author: z.string().trim().min(1).max(120).optional().describe('Only items and transcripts whose author includes these words. Notes and chats are then left out unless kinds names them.'),
  saved: z.boolean().optional().describe('true for only saved items and their transcripts. Notes and chats are then left out unless kinds names them.'),
  unread: z.boolean().optional().describe('true for only unread items and their transcripts. Notes and chats are then left out unless kinds names them.'),
  since: isoDateValue.optional().describe('Only what is dated from then on: an item\'s publication, a note\'s last change, or a chat message.'),
  until: isoDateValue.optional().describe('Only what is dated up through then: an item\'s publication, a note\'s last change, or a chat message.'),
  limit: z.number().int().min(1).max(20).default(10),
  offset: z.number().int().min(0).max(MAX_RESEARCH_PASSAGES).default(0),
});
export type ResearchInput = z.output<typeof researchInput>;

interface ItemPassage { kind: 'item'; itemId: string; title: string; source: string; section: string; author?: string; date: string | null; saved: boolean; text?: string }
interface TranscriptPassage { kind: 'transcript'; itemId: string; title: string; source: string; date: string | null; saved: boolean; origin: 'publisher' | 'local' | 'elevenlabs'; start: number | null; end: number | null; matchStart: number | null; text: string }
interface NotePassage { kind: 'note'; noteId: string; title: string; by: 'person' | 'agent'; date: string; text: string }
interface ChatPassage { kind: 'chat'; chatId: string; chat: string; messageId: string; role: 'user' | 'assistant'; date: string; cites: string[]; text: string }
export type ResearchPassage = ItemPassage | TranscriptPassage | NotePassage | ChatPassage;

export interface LibraryResearch {
  /** The words that were looked for, after common ones were left out. */
  terms: string[];
  passages: ResearchPassage[];
  /** How many ranked passages there are to page through. */
  total: number;
  nextOffset: number | null;
  omittedForSize: number;
  /** How many items, episodes, notes, and messages matched, which can be more than were ranked. */
  matched: Partial<Record<ResearchKind, number>>;
}

export interface ResearchOptions {
  /** The connectors shared with a model. Undefined means every one. */
  readable?: readonly string[] | undefined;
  /** Signed-in site section source IDs explicitly shared with the on-board agent. */
  siteSourceIds?: readonly string[] | undefined;
  /** A chat to leave out, such as the one asking, whose words the model already has. */
  excludeChat?: string | undefined;
  /**
   * A program is asking. An item's whole text is then neither quoted nor what finds it: the index holds it, so an item
   * found only by words in its whole text is left out, as if the library had kept its summary alone.
   */
  summariesOnly?: boolean | undefined;
}

const STOP_WORDS = new Set(('a about above after again all also am an and any anything are as at be because been before being both but by can could did do does doing '
  + 'during each either everything few for from had has have having he her here hers him his how i if in into is it its just me more most my no nor not of off on once '
  + 'only or other our ours out over own same she should so some something such than that the their theirs them then there these they this those through to too under '
  + 'until up very was we were what when where which while who whom why will with would you your yours').split(' '));

const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const fold = (text: string) => text.normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();

/** A light stem, so "panels" finds "panel" without a full stemmer. */
function stem(word: string): string {
  for (const ending of ['ings', 'ing', 'edly', 'ed', 'ies', 'es', 's', 'ly']) {
    if (word.length - ending.length >= 3 && word.endsWith(ending)) return ending === 'ies' ? `${word.slice(0, -3)}y` : word.slice(0, -ending.length);
  }
  return word;
}

/** The words to look for. Common words go, unless that would leave nothing. Search syntax never comes from the text. */
export function researchTerms(text: string): SearchTerm[] {
  const terms = searchTerms(text);
  const kept = terms.filter(({ value, quoted }) => quoted || !STOP_WORDS.has(fold(value)));
  return kept.length ? kept : terms;
}

/** Any of the words, for an index that stems them itself. Quoting makes every word literal. */
const stemmedMatch = (terms: SearchTerm[]) => terms.map(({ value }) => `"${value}"`).join(' OR ');

/** Transcripts are indexed without stemming, so a longer word is looked for by its stem and anything that starts with it. */
const plainMatch = (terms: SearchTerm[]) => terms.map(({ value, quoted }) => {
  const root = stem(fold(value));
  return !quoted && /^[\p{L}\p{N}]{4,}$/u.test(root) ? `"${root}" *` : `"${value}"`;
}).join(' OR ');

interface Needle { tokens: string[] }
interface Word { at: number; end: number; word: string }
interface Match { at: number; end: number; needle: number }

const needlesOf = (terms: SearchTerm[]): Needle[] => terms.map(({ value }) => ({ tokens: [...fold(value).matchAll(WORD)].map(match => match[0]) }));
const wordsOf = (text: string): Word[] => [...text.matchAll(WORD)].map(match => ({ at: match.index, end: match.index + match[0].length, word: fold(match[0]) }));

function sameWord(word: string, token: string): boolean {
  if (word === token) return true;
  const root = stem(token);
  return stem(word) === root || (root.length >= 4 && word.startsWith(root));
}

/** Where the words are. One pass over the text for each word looked for, and no pattern is built from what was asked. */
function matchesIn(words: Word[], needles: Needle[]): Match[] {
  const found: Match[] = [];
  for (let index = 0; index < words.length && found.length < MAX_MATCHES; index += 1) {
    needles.forEach(({ tokens }, needle) => {
      if (!tokens.length || index + tokens.length > words.length) return;
      if (tokens.every((token, offset) => sameWord(words[index + offset]!.word, token))) found.push({ at: words[index]!.at, end: words[index + tokens.length - 1]!.end, needle });
    });
  }
  return found;
}

const covered = (matches: Match[]) => new Set(matches.map(match => match.needle)).size;
const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();
const clipped = (text: string, length: number) => text.length <= length ? text : `${text.slice(0, length).trimEnd()}…`;

/** The part of a text with the most of the words in it, cut at whole words. */
function window(text: string, needles: Needle[]): { text: string; matches: Match[] } {
  const words = wordsOf(text);
  const matches = matchesIn(words, needles);
  if (text.length <= PASSAGE_CHARS) return { text: tidy(text), matches };
  let best = { start: 0, distinct: -1, hits: -1 };
  for (const anchor of matches) {
    const start = Math.max(0, anchor.at - LEAD_CHARS);
    const inside = matches.filter(match => match.at >= start && match.end <= start + PASSAGE_CHARS);
    const distinct = covered(inside);
    if (distinct > best.distinct || (distinct === best.distinct && inside.length > best.hits)) best = { start, distinct, hits: inside.length };
  }
  const first = best.start === 0 ? 0 : words.find(word => word.at >= best.start)?.at ?? best.start;
  const last = words.filter(word => word.end <= first + PASSAGE_CHARS).at(-1)?.end ?? Math.min(text.length, first + PASSAGE_CHARS);
  const inside = matches.filter(match => match.at >= first && match.end <= last);
  return { text: `${first > 0 ? '…' : ''}${tidy(text.slice(first, last))}${last < text.length ? '…' : ''}`, matches: inside };
}

/** Up to two stretches of a transcript around the segments with the most of the words, each with its start and end. */
function transcriptStretches(segments: TranscriptSegment[], needles: Needle[]) {
  const scored = segments.map((segment, index) => {
    const matches = matchesIn(wordsOf(segment.text), needles);
    return { index, distinct: covered(matches), hits: matches.length };
  }).filter(entry => entry.hits > 0).sort((a, b) => b.distinct - a.distinct || b.hits - a.hits || a.index - b.index);
  const used = new Set<number>();
  const stretches: { matchStart: number | null; start: number | null; end: number | null; text: string; matches: Match[] }[] = [];
  for (const { index } of scored) {
    if (stretches.length >= PER_EPISODE) break;
    if (used.has(index)) continue;
    let low = index;
    let high = index;
    let length = segments[index]!.text.length;
    // A segment on either side, if it fits, so a passage reads as more than a fragment.
    for (const next of [index + 1, index - 1]) {
      const segment = segments[next];
      if (!segment || used.has(next) || length + segment.text.length + 1 > PASSAGE_CHARS) continue;
      length += segment.text.length + 1;
      if (next > high) high = next; else low = next;
    }
    for (let at = low; at <= high; at += 1) used.add(at);
    const shown = window(segments.slice(low, high + 1).map(segment => segment.text).join(' '), needles);
    stretches.push({ matchStart: segments[index]!.start, start: segments[low]!.start, end: segments[high]!.end, ...shown });
  }
  // An indexed phrase can straddle two captions even when neither caption contains it on its own.
  if (!stretches.length && segments.length) {
    const text = segments.map(segment => segment.text).join(' ');
    const shown = window(text, needles);
    const at = shown.matches[0]?.at;
    let offset = 0;
    const first = at === undefined ? undefined : segments.find(segment => {
      offset += segment.text.length + 1;
      return offset > at;
    });
    stretches.push({ start: first?.start ?? null, end: null, matchStart: first?.start ?? null, ...shown });
  }
  return stretches;
}

const transcriptSearchInput = researchInput.pick({ limit: true }).extend({
  query: researchInput.shape.query.transform(researchTerms).refine(terms => terms.length > 0, 'Search for at least one word.'),
  offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  after: afterField,
});

/**
 * The reader can page through every matched episode, newest first, and carry on from `nextAfter` as transcripts arrive
 * without skipping or repeating one. The agent uses the same index and passage selection, best first, with a fixed
 * candidate budget.
 */
export function searchPodcastTranscripts(store: Store, input: unknown): PodcastTranscriptSearch {
  const { query: terms, limit, offset, after } = transcriptSearchInput.parse(input);
  const needles = needlesOf(terms);
  const { matched, rows, last, more } = store.transcriptMatches(plainMatch(terms), limit, offset, after);
  const items = rows.map(({ item, transcript }) => ({
    id: item.id, title: item.title, sourceName: item.sourceName, origin: transcript.origin,
    passages: transcriptStretches(transcript.segments, needles).map(({ matchStart, text }) => ({ seconds: matchStart, text })),
  }));
  return { items, total: matched, limit, offset, nextOffset: !after && more ? offset + limit : null, nextAfter: more && last ? itemPosition(last) : null };
}

interface Ranked { passage: ResearchPassage; kind: ResearchKind; rank: number; covered: number; saved: boolean; group: string; date: string; key: string }

const dateOf = (item: Item) => (item.publishedAt ?? item.fetchedAt).slice(0, 10) || null;
const itemText = (item: Item) => item.post ? postWords(item.post) : item.summary ?? '';
const fitsResult = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8') <= RESULT_BYTES;

/** Best first, merged by rank across kinds, with each further passage from one source or chat counting for less. */
function ordered(candidates: Ranked[], needles: number): Ranked[] {
  const score = (entry: Ranked) => WEIGHT[entry.kind] / (RANK_OFFSET + entry.rank) * (0.4 + 0.6 * entry.covered / needles) * (entry.saved ? SAVED_BOOST : 1);
  const left = candidates.map(entry => ({ entry, score: score(entry) }));
  const taken = new Map<string, number>();
  const result: Ranked[] = [];
  while (left.length) {
    let best = 0;
    const worth = (index: number) => left[index]!.score * SAME_GROUP ** (taken.get(left[index]!.entry.group) ?? 0);
    for (let index = 1; index < left.length; index += 1) {
      const a = worth(index);
      const b = worth(best);
      const [x, y] = [left[index]!.entry, left[best]!.entry];
      if (a > b || (a === b && (x.date > y.date || (x.date === y.date && x.key < y.key)))) best = index;
    }
    const { entry } = left.splice(best, 1)[0]!;
    taken.set(entry.group, (taken.get(entry.group) ?? 0) + 1);
    result.push(entry);
  }
  return result;
}

export function researchLibrary(store: Store, input: ResearchInput, options: ResearchOptions = {}): LibraryResearch {
  const terms = researchTerms(input.query);
  if (!terms.length) throw new Error('Search for at least one word.');
  const needles = needlesOf(terms);
  // Narrowing to a section, source, folder, author, saved, or unread state is a question about items, so notes and chats only come when asked for.
  const narrowed = input.connectorId !== undefined || input.sourceId !== undefined || input.folder !== undefined || input.author !== undefined || input.saved !== undefined || input.unread !== undefined;
  const kinds = new Set<ResearchKind>(input.kinds ?? (narrowed ? ['items', 'transcripts'] : RESEARCH_KINDS));
  // A time of day is compared as stored, which is always in UTC.
  const since = input.since === undefined ? undefined : normalizeIsoBound(input.since, false);
  const until = input.until === undefined ? undefined : normalizeIsoBound(input.until, true);
  const filter: ResearchFilter = { connectorIds: options.readable, siteSourceIds: options.siteSourceIds, connectorId: input.connectorId, sourceId: input.sourceId, folder: input.folder, author: input.author, saved: input.saved, unread: input.unread, since, until };
  const matched: LibraryResearch['matched'] = {};
  const candidates: Ranked[] = [];

  if (kinds.has('items')) {
    // A program's candidates are read past the usual number, because some are about to be left out.
    const { matched: count, rows } = store.researchItems(stemmedMatch(terms), filter, CANDIDATES.items * (options.summariesOnly ? 3 : 1));
    const ranked: { item: Item; shown: ReturnType<typeof window>; found: number }[] = [];
    let unseen = 0;
    for (const item of rows) {
      // The passage comes from the whole article when the library has it, since that is what the index found the words in.
      const whole = item.hasText && !options.summariesOnly ? store.itemText(item.id)?.text : undefined;
      const shown = window(whole ?? itemText(item), needles);
      const found = covered([...matchesIn(wordsOf(item.title), needles), ...shown.matches]);
      if (options.summariesOnly && item.hasText && found === 0) { unseen += 1; continue; }
      if (ranked.length < CANDIDATES.items) ranked.push({ item, shown, found });
    }
    matched.items = count - unseen;
    ranked.forEach(({ item, shown, found }, rank) => {
      const title = clipped(item.title, TITLE_CHARS);
      candidates.push({ kind: 'items', rank, covered: found, saved: item.saved, group: `source:${item.sourceId}`, date: dateOf(item) ?? '', key: `item:${item.id}`, passage: {
        kind: 'item', itemId: item.id, title, source: item.sourceName, section: item.connectorId, ...(item.author ? { author: clipped(item.author, 100) } : {}),
        date: dateOf(item), saved: item.saved, ...(shown.text ? { text: shown.text } : {}),
      } });
    });
  }

  if (kinds.has('transcripts')) {
    const { matched: count, rows } = store.researchTranscripts(plainMatch(terms), filter, CANDIDATES.transcripts);
    matched.transcripts = count;
    rows.forEach(({ item, transcript }, rank) => {
      transcriptStretches(transcript.segments, needles).forEach((stretch, place) => candidates.push({
        // A second stretch of the same episode ranks as if it came a little later.
        kind: 'transcripts', rank: rank + place * 2, covered: covered(stretch.matches), saved: item.saved, group: `source:${item.sourceId}`, date: dateOf(item) ?? '', key: `transcript:${item.id}:${place}`,
        passage: { kind: 'transcript', itemId: item.id, title: clipped(item.title, TITLE_CHARS), source: item.sourceName, date: dateOf(item), saved: item.saved, origin: transcript.origin, matchStart: stretch.matchStart, start: stretch.start, end: stretch.end, text: stretch.text },
      }));
    });
  }

  if (kinds.has('notes')) {
    const { matched: count, rows } = store.researchNotes(stemmedMatch(terms), since, CANDIDATES.notes, until);
    matched.notes = count;
    rows.forEach((note, rank) => {
      const shown = window(note.body, needles);
      candidates.push({ kind: 'notes', rank, covered: covered([...matchesIn(wordsOf(note.title), needles), ...shown.matches]), saved: false, group: `note:${note.id}`, date: note.updatedAt, key: `note:${note.id}`,
        passage: { kind: 'note', noteId: note.id, title: clipped(note.title, TITLE_CHARS), by: note.createdBy, date: note.updatedAt.slice(0, 10), text: shown.text } });
    });
  }

  if (kinds.has('chats')) {
    const { matched: count, rows } = store.researchChats(stemmedMatch(terms), { since, until, excludeChat: options.excludeChat }, CANDIDATES.chats);
    matched.chats = count;
    let rank = 0;
    for (const message of rows) {
      // A message that cites what isn't shared now was about it, so it stays out. Only what can still be opened is cited.
      const cites: string[] = [];
      let hidden = false;
      for (const id of new Set(message.cited)) {
        let item: Item;
        try { item = store.itemGet(id); } catch { continue; }
        const allowed = item.connectorId === 'site'
          ? (options.readable === undefined ? true : Boolean(options.siteSourceIds?.includes(item.sourceId)))
          : (!options.readable || options.readable.includes(item.connectorId));
        if (!allowed) { hidden = true; break; }
        if (cites.length < MAX_CITED) cites.push(id);
      }
      if (hidden) { matched.chats = Math.max(0, matched.chats - 1); continue; }
      const shown = window(message.text, needles);
      candidates.push({ kind: 'chats', rank: rank++, covered: covered(shown.matches), saved: false, group: `chat:${message.chatId}`, date: message.createdAt, key: `chat:${message.messageId}`,
        passage: { kind: 'chat', chatId: message.chatId, chat: clipped(message.chatTitle, TITLE_CHARS), messageId: message.messageId, role: message.role, date: message.createdAt.slice(0, 10), cites, text: shown.text } });
    }
  }

  const ranked = ordered(candidates, needles.length).map(entry => entry.passage);
  const page = ranked.slice(input.offset, input.offset + input.limit);
  const result: LibraryResearch = { terms: terms.map(({ value }) => value), passages: [], total: ranked.length, nextOffset: null, omittedForSize: 0, matched };
  for (const passage of page) {
    if (!fitsResult({ ...result, passages: [...result.passages, passage], omittedForSize: page.length, nextOffset: MAX_RESEARCH_PASSAGES })) break;
    result.passages.push(passage);
  }
  result.omittedForSize = page.length - result.passages.length;
  const next = input.offset + result.passages.length;
  result.nextOffset = next < ranked.length ? next : null;
  return result;
}
