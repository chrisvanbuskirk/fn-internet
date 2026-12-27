/** The same references are recognized in the answer, its saved text, and a copy. A malformed time stays plain text. */
export interface CitationRef { id: string; seconds?: number }

const TOKEN = /(\bitem:[A-Za-z0-9-]+(?:@[\w+/@-]*(?:[.:][\w+/@-]+)*)?)/g;
const REFERENCE = /^item:([A-Za-z0-9-]{1,200})(?:@(\d{1,6}(?:\.\d{1,17})?))?$/;
const SHORT_ID_MIN = 6;

export function citationParts(text: string): (string | (CitationRef & { raw: string }))[] {
  return text.split(TOKEN).map((part, index) => {
    const match = index % 2 ? REFERENCE.exec(part) : null;
    if (!match) return part;
    return { raw: part, id: match[1]!, ...(match[2] === undefined ? {} : { seconds: Number(match[2]) }) };
  });
}

export const citationKey = ({ id, seconds }: CitationRef) => seconds === undefined ? id : `${id}@${seconds}`;

/**
 * Expands a shortened item ID prefix (such as an 8-character UUID prefix) when and only when
 * it uniquely matches one full item ID seen in the current turn.
 */
export function resolveShortId(rawId: string, knownIds: ReadonlySet<string>): string {
  if (!knownIds.size || knownIds.has(rawId) || rawId.length < SHORT_ID_MIN) return rawId;
  const needle = rawId.toLowerCase();
  let matched: string | null = null;
  for (const id of knownIds) {
    if (id.toLowerCase().startsWith(needle)) {
      if (matched !== null) return rawId;
      matched = id;
    }
  }
  return matched ?? rawId;
}

/**
 * Expands shortened item ID prefixes (such as 8-character UUID prefixes written by smaller/local models)
 * when and only when the prefix uniquely matches one full item ID seen in the current turn.
 * Ambiguous or unseen prefixes are left unchanged so citations can never probe unread items.
 */
export function normalizeShortCitations(text: string, knownIds: ReadonlySet<string>): string {
  if (!knownIds.size || !text.includes('item:')) return text;
  return citationParts(text).map(part => {
    if (typeof part === 'string') return part;
    const resolved = resolveShortId(part.id, knownIds);
    if (resolved === part.id) return part.raw;
    return `item:${resolved}${part.seconds === undefined ? '' : `@${part.seconds}`}`;
  }).join('');
}

/** Resolves a citation reference against a core-verified list (exact match first, then unique prefix match). */
export function findCitedItem<T extends CitationRef>(
  part: CitationRef,
  cited: readonly T[],
  byKey?: ReadonlyMap<string, T>,
): T | undefined {
  const exact = byKey
    ? byKey.get(citationKey(part))
    : cited.find(item => item.id === part.id && item.seconds === part.seconds);
  if (exact) return exact;
  if (part.id.length < SHORT_ID_MIN) return undefined;
  const needle = part.id.toLowerCase();
  let matched: T | undefined;
  for (const item of cited) {
    if (item.seconds !== part.seconds) continue;
    if (item.id.toLowerCase().startsWith(needle)) {
      if (matched) return undefined;
      matched = item;
    }
  }
  return matched;
}
