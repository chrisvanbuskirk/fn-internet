import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';
import { fetchApiJson, ProviderBusyError, ProviderRefusedError, ProviderUnavailableError, type ApiFetcher } from '../connectors/api-http.js';
import { appleCoversCountry, APPLE_MAX_ROWS, searchApplePodcasts, topApplePodcasts } from '../connectors/apple-podcasts.js';
import type { FeedResponse } from '../connectors/http.js';
import { createPodcastConnector } from '../connectors/podcast.js';
import { searchYoutubeChannels, YOUTUBE_MAX_ROWS, type YoutubeAuth } from '../connectors/youtube-search.js';
import { PODCAST_GENRES } from './catalog.js';
import type { Connector, FoundFeed } from './types.js';

const SEARCH_CACHE_MS = 60 * 60_000;
const TOP_CACHE_MS = 24 * 60 * 60_000;
const CACHE_ENTRIES = 50;
// Apple states about 20 calls a minute. Browsing and searching each have a share, so one can't use up the other.
// Each company's searches have their own share too.
const SEARCH_CALLS_PER_MINUTE = 12;
const TOP_CALLS_PER_MINUTE = 8;
const MINUTE_MS = 60_000;
const RETRY_MS = 500;
const UNCOVERED_MS = 24 * 60 * 60_000;
// Where a search goes when the company has no catalog for this computer's country, and nobody chose one.
const FALLBACK_COUNTRY = 'US';

interface OnlineDirectory {
  provider: string;
  connectorId: string;
  noun: string;
  /** The directory section whose chip offers this. */
  section: string;
  maxRows: number;
  /** What a person can paste instead, said when a search can't help. */
  paste: string;
  /** Said when the company is turning searches away, where the person may be the one who can fix it. */
  refused?: string;
  /** Needs the person's own account or key, and says what to set up without one. */
  signIn?: string;
  search(input: { term: string; country: string; auth?: YoutubeAuth; signal: AbortSignal; fetcher: ApiFetcher }): Promise<FoundFeed[]>;
  /** Category names, and what the company calls each one, for its charts. */
  categories: Readonly<Record<string, string>>;
  /** How many requests a chart can take, which has to fit before it starts. */
  topCalls?: number;
  top?(input: { country: string; genreId?: string; signal: AbortSignal; fetcher: ApiFetcher }): Promise<{ feeds: FoundFeed[]; complete: boolean }>;
  /** Whether the company has a catalog for a country, asked in a way that sends no one's words. Without it, no country is sent. */
  covers?(input: { country: string; signal: AbortSignal; fetcher: ApiFetcher }): Promise<boolean>;
}

/** Each kind goes to one named company, so one click sends someone's words to one place, and never a second without asking. */
export const ONLINE_DIRECTORIES: Readonly<Record<'podcast' | 'youtube', OnlineDirectory>> = {
  podcast: {
    provider: 'Apple', connectorId: 'podcast', noun: 'podcasts', section: 'podcasts', maxRows: APPLE_MAX_ROWS, categories: PODCAST_GENRES, paste: 'paste the feed address',
    search: searchApplePodcasts, topCalls: 2, top: topApplePodcasts, covers: appleCoversCountry,
  },
  youtube: {
    provider: 'YouTube', connectorId: 'youtube', noun: 'channels', section: 'youtube', maxRows: YOUTUBE_MAX_ROWS, categories: {}, paste: 'paste the channel\'s address',
    refused: 'YouTube is refusing searches right now. Your key may have used up today\'s searches, or may not have the YouTube Data API turned on. Try again tomorrow, or paste the channel\'s address.',
    signIn: 'Connect your YouTube account or add a YouTube Data API key in Connections to search YouTube.',
    search: ({ term, auth, signal, fetcher }) => {
      if (!auth) throw new DirectorySearchError(400, ONLINE_DIRECTORIES.youtube.signIn!);
      return searchYoutubeChannels({ term, auth, signal, fetcher });
    },
  },
};

/** Reads a podcast feed that has already been fetched, the way a refresh would. */
export const podcastReader = (response: FeedResponse): Connector => createPodcastConnector(async () => response, { readKind: 'check' });

export const DIRECTORY_KINDS = ['podcast', 'youtube'] as const;
export type DirectoryKind = (typeof DIRECTORY_KINDS)[number];

/** What can be searched here, for showing without asking anyone. */
export function onlineDirectories(usable: (connectorId: string) => boolean) {
  return DIRECTORY_KINDS.filter(kind => usable(ONLINE_DIRECTORIES[kind].connectorId)).map(kind => {
    const { provider, noun, section, categories, top } = ONLINE_DIRECTORIES[kind];
    return { kind, provider, noun, section, categories: Object.keys(categories), charts: Boolean(top) };
  });
}

const ADDRESS_ENDINGS = /\.(?:com|org|net|edu|gov|io|fm|co|app|dev|local|internal|lan|home|corp|test)$/i;

/** An address or handle isn't a search, and a mistaken paste could send a private one to someone else. A name with a period in it, like 99.9, still is. */
export function addressShaped(query: string): boolean {
  if (query.includes('://') || query.startsWith('@')) return true;
  if (/\s/.test(query)) return false;
  return /^[^@]+@[^@]+$/.test(query) // someone@example.org
    || /^(?:localhost|www\.)/i.test(query)
    || /^\d{1,3}(?:\.\d{1,3}){3}(?:[/:]|$)/.test(query) // an IP address
    || /^[a-z][^/:]*:\d{2,5}(?:\/|$)/i.test(query) // a host and port
    || /^[^/]+\.[^/]+\//.test(query) // a host and path
    || ADDRESS_ENDINGS.test(query);
}

/** Why these words can't be sent, or null. Joiners stay, because Persian words and many emoji need them. */
export function directorySearchRefusal(query: string): string | null {
  if (query.length < 2) return 'Type at least two characters to search.';
  if (query.length > 200) return 'That is too long to search for.';
  if (/(?![‌‍])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(query)) return 'Those words hold characters that cannot be sent.';
  if (addressShaped(query)) return 'That looks like an address. Look it up to add it directly.';
  return null;
}

const country = z.string().regex(/^[A-Za-z]{2}$/).transform(value => value.toUpperCase());
const limit = z.number().int().min(1).max(APPLE_MAX_ROWS);
const directorySearchInput = z.strictObject({
  query: z.string().trim(),
  kind: z.enum(DIRECTORY_KINDS),
  country: country.optional(),
  suggestedCountry: country.optional(),
  limit: limit.optional(),
});
export type DirectorySearchInput = z.input<typeof directorySearchInput>;
const directoryTopInput = z.strictObject({ kind: z.enum(DIRECTORY_KINDS), genre: z.string().min(1).max(60).optional(), country: country.optional(), suggestedCountry: country.optional(), limit: limit.optional() });
export type DirectoryTopInput = z.input<typeof directoryTopInput>;
export const directoryAddInput = z.strictObject({ kind: z.enum(DIRECTORY_KINDS), feedUrl: z.string().min(1).max(2048) });

/** Says plainly why a search didn't happen. Nothing in it comes from the provider, or repeats the words. */
export class DirectorySearchError extends Error {
  constructor(readonly status: 400 | 429 | 502, message: string) { super(message); }
}

function hostCountry(): string {
  try {
    const region = new Intl.Locale(new Intl.DateTimeFormat().resolvedOptions().locale).region;
    return region && /^[A-Z]{2}$/.test(region) ? region : 'US';
  } catch { return 'US'; }
}

/** The company is turning requests away, as opposed to this one request failing. */
const beingRefused = (error: unknown) => error instanceof ProviderBusyError || (error instanceof ProviderRefusedError && error.status === 403);

/** Requests in the last minute, counted when they're made, so one that never happened costs nothing. */
class CallBudget {
  private calls: number[] = [];
  constructor(private readonly perMinute: number, private readonly now: () => number) {}

  fits(calls: number): boolean {
    this.calls = this.calls.filter(at => at > this.now() - MINUTE_MS);
    return this.calls.length + calls <= this.perMinute;
  }

  spend(): void { this.calls.push(this.now()); }
}

/** Reaches out only when asked. Words and results stay in memory, for repeats, and never reach the library, a log, or a backup. */
export class DirectorySearch {
  private readonly cache = new Map<string, { feeds: FoundFeed[]; expires: number; timer: NodeJS.Timeout }>();
  private readonly fetcher: ApiFetcher;
  private readonly now: () => number;
  private readonly retryMs: number;
  private readonly searches = new Map<DirectoryKind, CallBudget>();
  private readonly charts: CallBudget;
  private readonly auth: (connectorId: string) => Promise<YoutubeAuth | undefined>;
  /** Countries shown to have no catalog, until when, so the next asking doesn't spend requests finding out again. */
  private readonly uncovered = new Map<string, number>();

  constructor(options: { fetcher?: ApiFetcher; now?: () => number; retryMs?: number; auth?: (connectorId: string) => Promise<YoutubeAuth | undefined> } = {}) {
    this.fetcher = options.fetcher ?? fetchApiJson;
    this.now = options.now ?? Date.now;
    this.retryMs = options.retryMs ?? RETRY_MS;
    this.charts = new CallBudget(TOP_CALLS_PER_MINUTE, this.now);
    this.auth = options.auth ?? (async () => undefined);
  }

  /** How many answers are being kept. */
  get kept(): number { return this.cache.size; }

  async search(input: DirectorySearchInput, usable: (connectorId: string) => boolean) {
    const { query, kind, country: chosen, suggestedCountry, limit: rows } = directorySearchInput.parse(input);
    const refusal = directorySearchRefusal(query);
    if (refusal) throw new DirectorySearchError(400, refusal);
    const directory = this.directory(kind, usable);
    const budget = this.searches.get(kind) ?? new CallBudget(SEARCH_CALLS_PER_MINUTE, this.now);
    this.searches.set(kind, budget);
    try {
      const { answer: feeds, fallbackCountry } = await this.covering(directory, budget, chosen, suggestedCountry, async place => {
        const key = `search ${kind} ${place} ${query.toLowerCase()}`;
        const remembered = this.remembered(key);
        if (remembered) return remembered;
        if (!budget.fits(1)) throw new DirectorySearchError(429, 'Too many searches. Try again in a minute.');
        // Only asked for when a search is really going out, because it can mean renewing a sign-in.
        const auth = directory.signIn ? await this.auth(directory.connectorId) : undefined;
        if (directory.signIn && !auth) throw new DirectorySearchError(400, directory.signIn);
        const found = await directory.search({ term: query, country: place, ...(auth ? { auth } : {}), signal: AbortSignal.timeout(15_000), fetcher: this.asking(budget) });
        this.remember(key, found, SEARCH_CACHE_MS);
        return found;
      });
      return { provider: directory.provider, kind, noun: directory.noun, connectorId: directory.connectorId, feeds: feeds.slice(0, rows ?? directory.maxRows), ...(fallbackCountry ? { fallbackCountry } : {}) };
    } catch (error) {
      if (error instanceof DirectorySearchError) throw error;
      throw beingRefused(error)
        ? new DirectorySearchError(429, directory.refused ?? `${directory.provider} is refusing searches right now. Try again later, or ${directory.paste}.`)
        : new DirectorySearchError(502, `${directory.provider}'s search didn't answer. Try again, or ${directory.paste}.`);
    }
  }

  /** The feed behind this has no current documentation, so when it fails it says so. A failure is never kept, or shown as an empty chart. */
  async top(input: DirectoryTopInput, usable: (connectorId: string) => boolean) {
    const { kind, genre, country: chosen, suggestedCountry, limit: rows } = directoryTopInput.parse(input);
    const directory = this.directory(kind, usable);
    const { top, topCalls = 1 } = directory;
    if (!top) throw new DirectorySearchError(400, `${directory.provider} has no top ${directory.noun} to show here.`);
    const genreId = genre === undefined ? undefined : Object.hasOwn(directory.categories, genre) ? (directory.categories as Record<string, string>)[genre] : null;
    if (genreId === null) throw new DirectorySearchError(400, `That category does not exist. Choose one of: ${Object.keys(directory.categories).join(', ')}.`);
    try {
      const { answer: feeds, fallbackCountry } = await this.covering(directory, this.charts, chosen, suggestedCountry, async place => {
        const key = `top ${kind} ${place} ${genreId ?? ''}`;
        const remembered = this.remembered(key);
        if (remembered) return remembered;
        if (!this.charts.fits(topCalls)) throw new DirectorySearchError(429, 'Too many requests for top shows. Try again in a minute.');
        const chart = await top({ country: place, ...(genreId ? { genreId } : {}), signal: AbortSignal.timeout(30_000), fetcher: this.asking(this.charts) });
        // A chart missing some of its shows can be shown, but the next asking should try for the rest.
        if (chart.complete) this.remember(key, chart.feeds, TOP_CACHE_MS);
        return chart.feeds;
      });
      return { provider: directory.provider, kind, noun: directory.noun, genre: genre ?? null, connectorId: directory.connectorId, feeds: feeds.slice(0, rows ?? directory.maxRows), ...(fallbackCountry ? { fallbackCountry } : {}) };
    } catch (error) {
      if (error instanceof DirectorySearchError) throw error;
      // Being refused may well mean searches are refused too, so this doesn't promise they aren't.
      throw beingRefused(error)
        ? new DirectorySearchError(429, `${directory.provider} is refusing requests right now. Try again later, or paste a feed address.`)
        : new DirectorySearchError(502, `${directory.provider}'s top ${directory.noun} aren't available right now. Search still works, or paste a feed address.`);
    }
  }

  private directory(kind: DirectoryKind, usable: (connectorId: string) => boolean): OnlineDirectory {
    const directory = ONLINE_DIRECTORIES[kind];
    // Nothing goes out for results that couldn't be added, or for a search that needs a sign-in nobody has set up.
    if (!usable(directory.connectorId)) throw new DirectorySearchError(400, directory.signIn ?? 'This kind of source is not available here.');
    return directory;
  }

  /**
   * Asks for a country. A company answers 400 for one it doesn't cover, but one odd request can get a 400 too, so a
   * fixed request settles which this is. If the country really has no catalog, one that's only this computer's moves
   * to the US and says so, and one someone chose gets an error. Otherwise only this request failed, and nothing moves.
   * A company with no catalogs by country gets none.
   */
  private async covering<T>(directory: OnlineDirectory, budget: CallBudget, chosen: string | undefined, suggested: string | undefined, ask: (place: string) => Promise<T>): Promise<{ answer: T; fallbackCountry?: string }> {
    if (!directory.covers) return { answer: await ask('') };
    const guess = suggested ?? hostCountry();
    const moved = chosen === undefined && this.knownUncovered(guess);
    const place = chosen ?? (moved ? FALLBACK_COUNTRY : guess);
    try {
      const answer = await ask(place);
      return { answer, ...(moved ? { fallbackCountry: FALLBACK_COUNTRY } : {}) };
    } catch (error) {
      if (!(error instanceof ProviderRefusedError && error.status === 400) || place === FALLBACK_COUNTRY) throw error;
      if (!await this.showsUncovered(directory, budget, place)) throw error;
      if (chosen !== undefined) throw new DirectorySearchError(400, `${directory.provider} has no catalog for that country.`);
      return { answer: await ask(FALLBACK_COUNTRY), fallbackCountry: FALLBACK_COUNTRY };
    }
  }

  private knownUncovered(country: string): boolean {
    const until = this.uncovered.get(country);
    if (until === undefined) return false;
    if (until > this.now()) return true;
    this.uncovered.delete(country);
    return false;
  }

  /** Anything short of the company saying no to the fixed request isn't proof. */
  private async showsUncovered(directory: OnlineDirectory, budget: CallBudget, country: string): Promise<boolean> {
    if (this.knownUncovered(country)) return true;
    if (!budget.fits(1) || !directory.covers) return false;
    try {
      if (await directory.covers({ country, signal: AbortSignal.timeout(15_000), fetcher: this.asking(budget) })) return false;
    } catch { return false; }
    this.uncovered.set(country, this.now() + UNCOVERED_MS);
    return true;
  }

  /** Counts each request, and asks once more after a brief failure, which Apple's service often has. Nothing else would be different a second time. */
  private asking(budget: CallBudget): ApiFetcher {
    return async (url, options) => {
      budget.spend();
      try { return await this.fetcher(url, options); }
      catch (error) {
        if (!(error instanceof ProviderUnavailableError) || options.signal.aborted || !budget.fits(1)) throw error;
      }
      await wait(this.retryMs, undefined, { signal: options.signal });
      budget.spend();
      return this.fetcher(url, options);
    };
  }

  private remembered(key: string): FoundFeed[] | undefined {
    const cached = this.cache.get(key);
    return cached && cached.expires > this.now() ? cached.feeds : undefined;
  }

  private remember(key: string, feeds: FoundFeed[], keepMs: number): void {
    this.forget(key);
    // The privacy notice says how long this stays, so it has to really go, even if no one asks again.
    const timer = setTimeout(() => this.forget(key), keepMs);
    timer.unref();
    this.cache.set(key, { feeds, expires: this.now() + keepMs, timer });
    while (this.cache.size > CACHE_ENTRIES) this.forget(this.cache.keys().next().value!);
  }

  private forget(key: string): void {
    const entry = this.cache.get(key);
    if (entry) clearTimeout(entry.timer);
    this.cache.delete(key);
  }
}
