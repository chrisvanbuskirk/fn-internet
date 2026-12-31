import { createHash } from 'node:crypto';
import { postWords } from './posts.js';
import { z } from 'zod';
import type { EditionItem, Item } from './types.js';

/** The person pays for this, so they choose the limit. This only stops a typo from meaning something absurd. */
export const MAX_DAILY_BUDGET_CENTS = 10_000;
export const xFeedSettings = z.object({
  enabled: z.boolean().default(false),
  dailyBudgetCents: z.number().int().min(0).max(MAX_DAILY_BUDGET_CENTS).default(100),
  favorites: z.array(z.string().min(1).max(100)).max(500).default([]),
  interests: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  mutedWords: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
}).strict();
export type XFeedSettings = z.infer<typeof xFeedSettings>;
/** Stable account-bound revision hash for optimistic concurrency checks on X settings updates. */
export function xFeedSettingsRevision(accountId: string, settings: XFeedSettings): string {
  return createHash('sha256').update(JSON.stringify({
    accountId,
    enabled: settings.enabled,
    dailyBudgetCents: settings.dailyBudgetCents,
    favorites: [...settings.favorites].sort(),
    interests: settings.interests,
    mutedWords: settings.mutedWords,
  })).digest('hex');
}
const settingsRevision = z.string().regex(/^[a-f0-9]{64}$/).optional();
/** Scoped atomic update to X settings so editing topics, hidden words, or a favorite never resubmits stale collection or budget state. */
export const xFeedSettingsPatch = z.object({
  enabled: z.boolean().optional(),
  dailyBudgetCents: z.number().int().min(0).max(MAX_DAILY_BUDGET_CENTS).optional(),
  favorites: z.array(z.string().min(1).max(100)).max(500).optional(),
  favorite: z.object({ id: z.string().min(1).max(100), value: z.boolean() }).strict().optional(),
  interests: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  mutedWords: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  activateFollows: z.boolean().optional(),
  expectedRevision: settingsRevision,
}).strict().refine(
  value => Object.keys(value).some(key => key !== 'activateFollows' && key !== 'expectedRevision') && !(value.favorites !== undefined && value.favorite !== undefined),
  'Provide a setting to change, and use either favorites or favorite.',
);
export type XFeedSettingsPatch = z.infer<typeof xFeedSettingsPatch>;
export const POST_COST_MICROS = 5000; // $0.005 per returned post; checked against X pricing November 1, 2026.
export const FOLLOW_COST_MICROS = 10_000; // $0.010 per returned follow, as listed in the account setup guide.
export const OWNED_FOLLOW_COST_MICROS = 1000; // $0.001 for an eligible read of the developer app owner's own follows.
export const POSTS_PER_CHECK = 50;
/** What X charges for a picture a read includes, and for a person, both read from X's pricing page on December 31, 2026. */
export const MEDIA_COST_MICROS = 5000;
export const USER_COST_MICROS = 10_000;
/** X lets a post carry at most four pictures, and bills each one a read includes. */
export const PICTURES_PER_POST = 4;
/**
 * The most one collected post can cost: itself and its pictures. X's bill for pictures isn't known until it answers, so a
 * collection reserves this for each post it asks for and gives back what X didn't charge, which keeps a day within its allowance.
 */
export const X_POST_MOST_MICROS = POST_COST_MICROS + PICTURES_PER_POST * MEDIA_COST_MICROS;
/** The most one quoted post can cost: itself, its pictures, and who wrote it. */
export const QUOTE_MOST_MICROS = X_POST_MOST_MICROS + USER_COST_MICROS;
/** Most quoted posts read after one collection, in one lookup. */
export const QUOTES_PER_CHECK = 100;
/** How long X's shared request waits after its last try before a refresh may make it again. Collect now on X's own page doesn't wait. */
export const X_COOLDOWN_MS = 30 * 60_000;
// No follow check reads more than this, whatever is known: 100 pages of 50.
export const MAX_FOLLOWS_PER_CHECK = 5000;
/**
 * What checking someone's follows costs. X bills for each person it returns, so `expectedMicros` is the price for who is known
 * about now, and someone newly followed adds to it. `mostMicros` is the most any check can cost, however many that turns out to be.
 */
export function xFollowCheck(people: number | null) {
  const mostPeople = followCheckLimit(people);
  return { people, perPersonMicros: FOLLOW_COST_MICROS, ownedPerPersonMicros: OWNED_FOLLOW_COST_MICROS, expectedMicros: people === null ? null : Math.min(people, MAX_FOLLOWS_PER_CHECK) * FOLLOW_COST_MICROS, mostPeople, mostMicros: mostPeople * FOLLOW_COST_MICROS };
}
/**
 * How many people one check may read before it stops. From who is known now: half again, and at least 200 more, so following
 * more people in a week doesn't fail it, and a list that turns out far longer than expected can't run up the full bill. With
 * nobody known yet, only the hard limit applies.
 */
export function followCheckLimit(people: number | null): number {
  return people === null ? MAX_FOLLOWS_PER_CHECK : Math.min(MAX_FOLLOWS_PER_CHECK, Math.max(Math.ceil(people * 1.5), people + 200));
}
export function budgetDay(now: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now));
  return ['year','month','day'].map(type => parts.find(part => part.type === type)!.value).join('-');
}
const wordPattern = (term: string) => new RegExp(`(?:^|[^\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^\\p{L}\\p{N}])`, 'iu');
const matches = (text: string, term: string) => wordPattern(term).test(text);
/**
 * Whether a post's words hold one of X's hidden words, whole. The one rule for what X's hidden words leave out, for X's own
 * list and for People, where posts from every network show together.
 */
export function hidesWords(words: readonly string[]): (text: string) => boolean {
  const patterns = words.map(wordPattern);
  return text => patterns.some(pattern => pattern.test(text));
}

/** Local, explainable ranking. No engagement metrics, model calls or provider recommendations. */
export function rankXItems(candidates: { item: Item; weight: number }[], settings: XFeedSettings, savedSources: Set<string>, now: number, latest = false): EditionItem[] {
  const hidden = hidesWords(settings.mutedWords);
  const ranked = candidates.flatMap(({ item, weight }) => {
    const text = `${item.title} ${item.summary ?? ''} ${item.post ? postWords(item.post) : ''}`;
    if (hidden(text)) return [];
    const age = Math.max(0, (now - Date.parse(item.publishedAt ?? item.fetchedAt)) / 3_600_000);
    const freshness = 20 * Math.pow(0.5, age / 18);
    const topics = settings.interests.filter(term => matches(text, term));
    const favorite = settings.favorites.includes(item.sourceId);
    const saved = savedSources.has(item.sourceId);
    const score = freshness + weight * 2 + (favorite ? 12 : 0) + Math.min(12, topics.length * 6) + (saved ? 4 : 0) - (item.read ? 15 : 0);
    return [{ ...item, score: Math.round(score * 100) / 100,
      reasons: latest ? ['Newest first'] : [`Freshness: ${freshness.toFixed(1)}/20 (18-hour half-life)`, ...(favorite ? ['Favorite person'] : []), ...(topics.length ? [`Matches your interests: ${topics.join(', ')}`] : []), ...(saved ? ['You have saved posts from this person'] : []), `Source priority: ${weight}/10`, ...(item.read ? ['Already seen: lower priority'] : [])] }];
  });
  if (latest) return ranked.sort((a,b) => Date.parse(b.publishedAt ?? b.fetchedAt) - Date.parse(a.publishedAt ?? a.fetchedAt) || a.id.localeCompare(b.id));
  const result: EditionItem[] = [], counts = new Map<string,number>(), seen = new Set<string>();
  // All posts from an author share the same diversity penalty; only its best remaining post can win.
  const groups = new Map<string,EditionItem[]>();
  for (const item of ranked) { const group = groups.get(item.sourceId) ?? []; group.push(item); groups.set(item.sourceId,group); }
  for (const group of groups.values()) group.sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id));
  while (groups.size) {
    let best: EditionItem | undefined, bestScore = -Infinity;
    for (const [sourceId,group] of groups) {
      const candidate = group[0]!, adjusted = candidate.score - (counts.get(sourceId) ?? 0) * 8;
      if (adjusted > bestScore || (adjusted === bestScore && candidate.id.localeCompare(best!.id)<0)) { best=candidate;bestScore=adjusted; }
    }
    const item = best!, group = groups.get(item.sourceId)!;
    group.shift(); if (!group.length) groups.delete(item.sourceId);
    const signature = (item.summary ?? item.title).replace(/https:\/\/t\.co\/\S+/g, '').replace(/\s+/g,' ').trim().toLowerCase();
    if (signature.length > 20 && seen.has(signature)) continue;
    if (signature.length > 20) seen.add(signature);
    const count = counts.get(item.sourceId) ?? 0;
    if (count) { item.score = Math.round(bestScore * 100) / 100; item.reasons.push('Balanced with other voices'); }
    counts.set(item.sourceId, count + 1); result.push(item);
  }
  return result;
}
