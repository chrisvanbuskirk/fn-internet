/** A quote keeps exactly the passages the listener selected. Its citation stays on the recording's original timeline. */
interface Passage { start: number | null; end: number | null; text: string }
interface Episode { id: string; title: string; sourceName: string }

export const MAX_CLIP_SECONDS = 600;
export function excerptTime(seconds: number): string {
  const ms = Math.round(seconds * 1000), whole = Math.floor(ms / 1000);
  const fraction = ms % 1000 ? '.' + String(ms % 1000).padStart(3, '0').replace(/0+$/, '') : '';
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}${fraction}`;
}
export function parseExcerptTime(value: string): number | null {
  const time = value.trim();
  if (!/^(?:\d+:)?(?:\d+:)?\d+(?:\.\d{1,3})?$/.test(time)) return null;
  const parts = time.split(':').map(Number);
  if (parts.slice(1).some(part => part >= 60)) return null;
  const seconds = parts.reduce((sum, part) => sum * 60 + part, 0);
  return Number.isFinite(seconds) && seconds <= 604800 ? seconds : null;
}

export function podcastQuote(item: Episode, passages: readonly Passage[], first: number, last: number, duration: number) {
  const from = passages[first], to = passages[last];
  if (!from || !to || first > last) return null;
  const words = passages.slice(first, last + 1).map(passage => passage.text).join('\n');
  const start = from.start, end = to.end ?? passages[last + 1]?.start ?? (duration || null);
  const attribution = [item.sourceName, item.title, ...(start === null ? [] : [excerptTime(start)])].join(' · ');
  const copy = `“${words}”\n\n${attribution}`;
  const reference = `item:${item.id}${start === null ? '' : `@${Number(start.toFixed(3))}`}`;
  const suffix = start === null ? '' : ` · ${excerptTime(start)}`;
  return { words, start, end, copy, note: { title: item.title.slice(0, 200 - suffix.length) + suffix, body: `${copy}\n${reference}` } };
}
