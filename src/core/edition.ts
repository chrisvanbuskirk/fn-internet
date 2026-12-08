import type { EditionItem, Item } from './types.js';

export interface EditionCandidate {
  item: Item;
  weight: number;
}

export function canonicalUrl(value: string): string {
  const url = new URL(value);
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key) || ['fbclid', 'gclid'].includes(key.toLowerCase())) url.searchParams.delete(key);
  }
  return url.href;
}

/**
 * Freshness half-life in hours, tuned to how each kind of source publishes so weekly podcasts and websites are not
 * outrun by rapid social posts.
 */
export function kindHalfLifeHours(item: Pick<Item, 'connectorId' | 'kind'>): number {
  if (item.connectorId === 'podcast') return 168;
  if (item.kind === 'post') return 18;
  if (item.kind === 'article' || item.kind === 'video') return 72;
  return 48;
}

function freshnessReason(item: Pick<Item, 'connectorId' | 'kind'>, ageHours: number): string {
  if (item.connectorId === 'podcast') {
    if (ageHours < 24) return 'New episode today';
    if (ageHours < 168) return 'Recent episode from this week';
    return 'Unread podcast episode';
  }
  if (item.kind === 'post') {
    if (ageHours < 6) return 'Just posted';
    if (ageHours < 24) return 'Posted today';
    if (ageHours < 72) return 'From the last few days';
    return 'Still unread';
  }
  if (item.kind === 'video') {
    if (ageHours < 24) return 'New video today';
    if (ageHours < 72) return 'Recent video';
    if (ageHours < 168) return 'From this week';
    return 'Still unread';
  }
  if (ageHours < 6) return 'Just published';
  if (ageHours < 24) return 'Published today';
  if (ageHours < 72) return 'From the last few days';
  if (ageHours < 168) return 'From this week';
  return 'Still unread';
}

function priorityReason(weight: number): string | null {
  if (weight >= 8) return 'From a top-priority source';
  if (weight >= 5) return 'From a higher-priority source';
  if (weight <= 0.5) return 'From a lower-priority source';
  return null;
}

/**
 * Scores each candidate on a balanced scale (0–20 freshness by kind + 0–15 source priority) so one step of weight no
 * longer outweighs all of freshness, then selects across active sections in fair round-robin turns while honoring
 * per-source caps and canonical URL deduplication.
 */
export function selectEditionItems(
  candidates: readonly EditionCandidate[],
  readUrls: readonly string[],
  options: { now: number; limit: number; perSource: number },
): EditionItem[] {
  const { now, limit, perSource } = options;
  const scored: EditionItem[] = candidates.map(({ item, weight }) => {
    const published = Date.parse(item.publishedAt ?? item.fetchedAt);
    const ageHours = Number.isFinite(published) ? Math.max(0, (now - published) / 3_600_000) : 0;
    const freshness = 20 * Math.pow(0.5, ageHours / kindHalfLifeHours(item));
    const priority = weight * 1.5;
    const reasons = [freshnessReason(item, ageHours)];
    const weightNote = priorityReason(weight);
    if (weightNote) reasons.push(weightNote);
    return { ...item, score: Math.round((priority + freshness) * 100) / 100, reasons };
  }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  // Reading one publisher's copy also dismisses the same link syndicated elsewhere.
  const seen = new Set(readUrls.map(canonicalUrl));
  const perSourceCount = new Map<string, number>();

  // Group scored items by section while preserving each section's best-first order.
  const queues = new Map<string, { items: EditionItem[]; index: number }>();
  for (const item of scored) {
    let queue = queues.get(item.connectorId);
    if (!queue) {
      queue = { items: [], index: 0 };
      queues.set(item.connectorId, queue);
    }
    queue.items.push(item);
  }

  const peek = (queue: { items: EditionItem[]; index: number }): EditionItem | undefined => {
    while (queue.index < queue.items.length) {
      const candidate = queue.items[queue.index]!;
      const count = perSourceCount.get(candidate.sourceId) ?? 0;
      if (count < perSource && !seen.has(canonicalUrl(candidate.url))) return candidate;
      queue.index += 1;
    }
    return undefined;
  };

  const picked: EditionItem[] = [];
  const multipleSections = queues.size > 1;
  while (picked.length < limit) {
    const round: { section: string; queue: { items: EditionItem[]; index: number }; item: EditionItem }[] = [];
    for (const [section, queue] of queues) {
      const next = peek(queue);
      if (next) round.push({ section, queue, item: next });
    }
    if (!round.length) break;
    round.sort((a, b) => b.item.score - a.item.score || a.item.id.localeCompare(b.item.id));

    for (const entry of round) {
      if (picked.length >= limit) break;
      // Re-peek in case an earlier section in the same round picked the same canonical URL.
      const chosen = peek(entry.queue);
      if (!chosen) continue;
      entry.queue.index += 1;
      seen.add(canonicalUrl(chosen.url));
      perSourceCount.set(chosen.sourceId, (perSourceCount.get(chosen.sourceId) ?? 0) + 1);

      let balanced = false;
      if (multipleSections) {
        for (const [otherSection, otherQueue] of queues) {
          if (otherSection === entry.section) continue;
          const waiting = peek(otherQueue);
          if (waiting && waiting.score > chosen.score) { balanced = true; break; }
        }
      }
      const reasons = balanced ? [...chosen.reasons, 'Balanced across your sections'] : chosen.reasons;
      picked.push({ ...chosen, reasons });
    }
  }

  return picked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
