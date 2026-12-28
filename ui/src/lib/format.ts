export function localDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function dateText(value: string | Date | null | undefined, options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(undefined, options).format(date);
}

export function moment(value: string | null | undefined): string {
  return dateText(value, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function ago(value: string | null | undefined, now = Date.now()): string {
  if (!value) return '';
  const elapsed = Math.max(0, now - new Date(value).getTime());
  if (!Number.isFinite(elapsed)) return '';
  if (elapsed < 3_600_000) return `${Math.max(1, Math.floor(elapsed / 60_000))}m`;
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h`;
  if (elapsed < 7 * 86_400_000) return `${Math.floor(elapsed / 86_400_000)}d`;
  return dateText(value);
}

export function refreshedText(value: string | null | undefined, now = Date.now()): string {
  if (!value) return 'Not refreshed yet';
  const elapsed = Math.max(0, now - new Date(value).getTime());
  if (!Number.isFinite(elapsed)) return 'Not refreshed yet';
  if (elapsed < 60_000) return 'Refreshed just now';
  if (elapsed < 3_600_000) return `Refreshed ${Math.floor(elapsed / 60_000)}m ago`;
  if (elapsed < 86_400_000) return `Refreshed ${Math.floor(elapsed / 3_600_000)}h ago`;
  return `Refreshed ${dateText(value)}`;
}

export function plural(count: number, singular: string, many = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : many}`;
}

export function sizeText(bytes: number): string {
  if (bytes < 1_000_000) return `${Math.max(bytes === 0 ? 0 : 1, Math.round(bytes / 1_000))} KB`;
  if (bytes < 1_000_000_000) return `${Math.round(bytes / 1_000_000)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

export function money(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/** Parses a dollar allowance like "2", "2.50", or "$15" into integer cents (1..maxCents), or null if invalid. */
export function parseDailyAllowanceCents(raw: string, maxCents = 10_000): number | null {
  const trimmed = raw.trim().replace(/^\$\s*/, '');
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(trimmed)) return null;
  const cents = Math.round(Number(trimmed) * 100);
  if (!Number.isFinite(cents) || cents < 1 || cents > maxCents) return null;
  return cents;
}

/** For a provider's rates, where a tenth of a cent matters. */
export function moneyMicros(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(micros % 10_000 ? 3 : 2)}`;
}

export function monogram(name: string | undefined): string {
  return String(name || 'LI').split(/\s+/).filter(Boolean).slice(0, 2).map(word => [...word][0]).join('').toUpperCase();
}

/** A stable palette for a source, so it keeps the same color everywhere. */
export function tone(name: string | undefined): number {
  let hash = 0;
  for (const char of name || '') hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % 6;
}

export function hourLabel(hour: number): string {
  const suffix = hour < 12 ? 'am' : 'pm';
  return `${hour % 12 === 0 ? 12 : hour % 12}${suffix}`;
}

/** "7am, 12pm, 7pm", as a schedule reads. */
export const hoursText = (hours: readonly number[]) => hours.length ? hours.map(hourLabel).join(', ') : 'only when you ask';

export const KEEP_PRESETS: Record<number, string> = { 7: '7 days', 30: '30 days', 90: '90 days', 180: '6 months', 365: '1 year' };
export const keepText = (keep: 'all' | number) => keep === 'all' ? 'Everything' : KEEP_PRESETS[keep] ?? plural(keep, 'day');

/** Rough reading-time label for full article text, omitted for very short excerpts. */
export function readingTime(text: string | null | undefined, minWords = 80): string | null {
  if (!text) return null;
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  if (words < minWords) return null;
  return `${Math.max(1, Math.round(words / 230))} min read`;
}
