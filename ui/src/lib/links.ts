/** Feed links are untrusted: only plain web addresses become links at all. */
export function safeLink(value: string | undefined | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** The site a link goes to, for showing beside anything that would fetch it. */
export function linkHost(value: string | undefined | null): string | undefined {
  const link = safeLink(value);
  return link ? new URL(link).host : undefined;
}

/**
 * Whether an item still has an article worth fetching from its site. Not when the library surely holds the whole of it,
 * or the first part of one too long to keep, which is more than a fetch returns. It does when the library holds only
 * what a feed carried, because that may be an excerpt. The core marks which, and `item_article` goes by the same marks.
 * Never for an article from a site the person signs in to: that is only read in the app's own browser, by collection,
 * and the core refuses to fetch its page any other way.
 */
export const articleToFetch = (item: { kind: string; connectorId?: string; textWhole?: true; textTruncated?: true }) => item.kind === 'article' && item.connectorId !== 'site' && !item.textWhole && !item.textTruncated;

/** Whether a shared signed-in site item can be read in full on demand through the app's guarded browser (`site_read`). */
export const siteArticleToFetch = (item: { kind: string; connectorId?: string; textWhole?: true; textTruncated?: true }) => item.kind === 'article' && item.connectorId === 'site' && !item.textWhole && !item.textTruncated;

/** Whether typed words could be an address or a handle, which is all Look up can use. A name with spaces can't. */
export const couldBeAddress = (words: string) => !/\s/.test(words.trim()) || /[./@:]/.test(words);

/** Returns a safe YouTube timestamp deep-link (`&t=Ns`) for a YouTube video URL, or null for non-YouTube URLs. */
export function youtubeUrlAt(value: string | undefined | null, seconds: number): string | null {
  const link = safeLink(value);
  if (!link || !Number.isFinite(seconds) || seconds < 0) return null;
  try {
    const url = new URL(link);
    const host = url.hostname.toLowerCase();
    if (host !== 'www.youtube.com' && host !== 'youtube.com' && host !== 'm.youtube.com' && host !== 'youtu.be') return null;
    url.searchParams.set('t', `${Math.floor(seconds)}s`);
    return url.href;
  } catch {
    return null;
  }
}
