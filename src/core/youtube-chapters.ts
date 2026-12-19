import { MAX_ITEM_TEXT } from './types.js';

export interface YoutubeChapter {
  seconds: number;
  label: string;
  title: string;
}

const MAX_LINES = 400;
const MAX_LINE_CHARS = 300;
const MAX_CHAPTERS = 50;
const MAX_CHAPTER_SECONDS = 604_800;
const MAX_TITLE_CHARS = 120;
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const UNICODE_SPACES = /[\t\v\f\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/g;

function isSeparatorChar(code: number): boolean {
  // space, tab, -, –, —, :, |, •, ·
  return code === 32 || code === 9 || code === 45 || code === 8211 || code === 8212
    || code === 58 || code === 124 || code === 8226 || code === 183;
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function parseTimestamp(label: string): number | null {
  const parts = label.split(':');
  if (parts.length !== 2 && parts.length !== 3) return null;
  if (parts[0]!.length < 1 || parts[0]!.length > 2) return null;
  for (let i = 1; i < parts.length; i += 1) {
    if (parts[i]!.length !== 2) return null;
  }
  const nums = parts.map(Number);
  if (nums.some(n => !Number.isInteger(n) || n < 0)) return null;
  if (nums.length === 2) {
    const [m, s] = nums as [number, number];
    if (s >= 60) return null;
    const total = m * 60 + s;
    return total <= MAX_CHAPTER_SECONDS ? total : null;
  }
  const [h, m, s] = nums as [number, number, number];
  if (m >= 60 || s >= 60) return null;
  const total = h * 3600 + m * 60 + s;
  return total <= MAX_CHAPTER_SECONDS ? total : null;
}

/** Strict O(n) trim of leading/trailing separators and control characters. */
function cleanTitle(raw: string): string {
  const normalized = raw
    .slice(0, MAX_LINE_CHARS)
    .replace(CONTROL_CHARS, ' ')
    .replace(UNICODE_SPACES, ' ')
    .replace(/ {2,}/g, ' ');
  let start = 0;
  let end = normalized.length;
  while (start < end && isSeparatorChar(normalized.charCodeAt(start))) start += 1;
  while (end > start && isSeparatorChar(normalized.charCodeAt(end - 1))) end -= 1;
  return truncateUtf16(normalized.slice(start, end), MAX_TITLE_CHARS);
}

/** Truncates a string to at most `maxUnits` UTF-16 code units without splitting a surrogate pair. */
export function truncateUtf16(text: string, maxUnits: number): string {
  if (text.length <= maxUnits) return text;
  let end = maxUnits;
  if (end > 0) {
    const code = text.charCodeAt(end - 1);
    // High surrogate at cut boundary: step back one unit.
    if (code >= 0xD800 && code <= 0xDBFF) end -= 1;
  }
  return text.slice(0, end);
}

/** Reads a timestamp token at `pos` (optionally wrapped in `[...]` or `(...)`). */
function readTimestampAt(line: string, pos: number): { label: string; end: number } | null {
  let i = pos;
  let close = 0;
  if (i < line.length && (line.charCodeAt(i) === 91 || line.charCodeAt(i) === 40)) {
    close = line.charCodeAt(i) === 91 ? 93 : 41;
    i += 1;
  }
  const start = i;
  let colons = 0;
  while (i < line.length) {
    const code = line.charCodeAt(i);
    if (isDigit(code)) { i += 1; continue; }
    if (code === 58 && colons < 2) { colons += 1; i += 1; continue; }
    break;
  }
  if (colons === 0 || i - start > 8) return null;
  const label = line.slice(start, i);
  if (close) {
    if (i >= line.length || line.charCodeAt(i) !== close) return null;
    i += 1;
  }
  return { label, end: i };
}

/** Parses one bounded line in strict O(line.length) time with zero regex backtracking. */
function parseChapterLine(rawLine: string): { label: string; seconds: number; title: string } | null {
  const line = rawLine.slice(0, MAX_LINE_CHARS).replace(UNICODE_SPACES, ' ').trim();
  if (line.length < 5 || !line.includes(':')) return null;

  // 1. Try leading timestamp: "0:00 Intro", "[01:02:15] - Topic"
  const lead = readTimestampAt(line, 0);
  if (lead && lead.end < line.length) {
    const nextCode = line.charCodeAt(lead.end);
    if (isSeparatorChar(nextCode)) {
      const seconds = parseTimestamp(lead.label);
      if (seconds !== null) {
        const title = cleanTitle(line.slice(lead.end));
        if (title) return { label: lead.label, seconds, title };
      }
    }
  }

  // 2. Try trailing timestamp: "Intro - 0:00", "Outro (1:20:00)"
  let end = line.length;
  let open = 0;
  if (end > 0 && (line.charCodeAt(end - 1) === 93 || line.charCodeAt(end - 1) === 41)) {
    open = line.charCodeAt(end - 1) === 93 ? 91 : 40;
    end -= 1;
  }
  let start = end;
  let colons = 0;
  while (start > 0 && end - start <= 8) {
    const code = line.charCodeAt(start - 1);
    if (isDigit(code)) { start -= 1; continue; }
    if (code === 58 && colons < 2) { colons += 1; start -= 1; continue; }
    break;
  }
  if (colons > 0) {
    const label = line.slice(start, end);
    let before = start;
    if (open) {
      if (before === 0 || line.charCodeAt(before - 1) !== open) return null;
      before -= 1;
    }
    if (before > 0 && isSeparatorChar(line.charCodeAt(before - 1))) {
      const seconds = parseTimestamp(label);
      if (seconds !== null) {
        const title = cleanTitle(line.slice(0, before));
        if (title) return { label, seconds, title };
      }
    }
  }
  return null;
}

/**
 * Extracts timestamped chapters from a YouTube video description in strict O(n) linear time.
 * Returns an empty array unless at least two monotonically ordered chapters are found.
 */
export function parseYoutubeChapters(text: string): YoutubeChapter[] {
  if (!text) return [];
  const chapters: YoutubeChapter[] = [];
  let lastSeconds = -1;
  let lineCount = 0;
  let pos = 0;
  while (pos < text.length && lineCount < MAX_LINES && chapters.length < MAX_CHAPTERS) {
    const nl = text.indexOf('\n', pos);
    const end = nl === -1 ? text.length : nl;
    const rawLine = text.slice(pos, Math.min(end, pos + MAX_LINE_CHARS));
    pos = nl === -1 ? text.length : nl + 1;
    lineCount += 1;
    const parsed = parseChapterLine(rawLine);
    if (!parsed || parsed.seconds <= lastSeconds) continue;
    lastSeconds = parsed.seconds;
    chapters.push(parsed);
  }
  return chapters.length >= 2 ? chapters : [];
}

/**
 * Normalizes a plain-text YouTube description while preserving line breaks (so chapter timestamps survive).
 * Collapses all horizontal/Unicode spaces, strips control/invisible chars, and truncates safely by UTF-16 units.
 */
export function plainYoutubeDescription(raw: unknown, maxChars = MAX_ITEM_TEXT): { text: string; truncated: boolean } | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_CHARS, '')
    .split('\n')
    .map(line => line.replace(UNICODE_SPACES, ' ').replace(/ {2,}/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= maxChars) return { text: cleaned, truncated: false };
  const cut = truncateUtf16(cleaned, maxChars).trimEnd();
  return cut ? { text: cut, truncated: true } : undefined;
}
