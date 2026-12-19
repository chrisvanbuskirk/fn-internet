export interface YoutubeChapter {
  seconds: number;
  label: string;
  title: string;
}

const MAX_LINES = 400;
const MAX_CHAPTERS = 50;
const MAX_CHAPTER_SECONDS = 604_800;
const MAX_TITLE_CHARS = 120;
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

// Matches either leading timestamp ("0:00 Intro", "01:02:15 - Topic") or trailing timestamp ("Intro - 0:00").
const LEADING_TS = /^\s*(?:\[|\()?(\d{1,2}:\d{2}(?::\d{2})?)(?:\]|\))?\s*(?:[-–—:|•·]\s*|\s+)(.+?)\s*$/;
const TRAILING_TS = /^\s*(.+?)\s+(?:[-–—:|•·]\s*)?(?:\[|\()?(\d{1,2}:\d{2}(?::\d{2})?)(?:\]|\))?\s*$/;

function parseTimestamp(label: string): number | null {
  const parts = label.split(':').map(Number);
  if (parts.length !== 2 && parts.length !== 3) return null;
  if (parts.some(n => !Number.isInteger(n) || n < 0)) return null;
  if (parts.length === 2) {
    const [m, s] = parts as [number, number];
    if (s >= 60) return null;
    const total = m * 60 + s;
    return total <= MAX_CHAPTER_SECONDS ? total : null;
  }
  const [h, m, s] = parts as [number, number, number];
  if (m >= 60 || s >= 60) return null;
  const total = h * 3600 + m * 60 + s;
  return total <= MAX_CHAPTER_SECONDS ? total : null;
}

function cleanTitle(raw: string): string {
  return raw
    .replace(CONTROL_CHARS, ' ')
    .replace(/^[-–—:|•·\s]+/, '')
    .replace(/[-–—:|•·\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE_CHARS);
}

/**
 * Extracts timestamped chapters from a YouTube video description in one linear pass.
 * Returns an empty array unless at least two monotonically ordered chapters are found.
 */
export function parseYoutubeChapters(text: string): YoutubeChapter[] {
  if (!text) return [];
  const lines = text.split(/\r?\n/, MAX_LINES);
  const chapters: YoutubeChapter[] = [];
  let lastSeconds = -1;
  for (const line of lines) {
    if (chapters.length >= MAX_CHAPTERS) break;
    if (!line.includes(':')) continue;
    let label: string | undefined;
    let rawTitle: string | undefined;
    const lead = LEADING_TS.exec(line);
    if (lead) {
      label = lead[1];
      rawTitle = lead[2];
    } else {
      const trail = TRAILING_TS.exec(line);
      if (trail) {
        rawTitle = trail[1];
        label = trail[2];
      }
    }
    if (!label || !rawTitle) continue;
    const seconds = parseTimestamp(label);
    if (seconds === null || seconds < lastSeconds) continue;
    const title = cleanTitle(rawTitle);
    if (!title) continue;
    // Skip duplicate identical timestamp if it immediately repeats.
    if (seconds === lastSeconds) continue;
    lastSeconds = seconds;
    chapters.push({ seconds, label, title });
  }
  return chapters.length >= 2 ? chapters : [];
}

/**
 * Normalizes a plain-text YouTube description while preserving line breaks (so chapter timestamps survive).
 * Strips control/invisible characters and caps length cleanly at whole characters.
 */
export function plainYoutubeDescription(raw: unknown, maxChars = 100_000): { text: string; truncated: boolean } | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_CHARS, '')
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!cleaned) return undefined;
  if (cleaned.length <= maxChars) return { text: cleaned, truncated: false };
  const cut = Array.from(cleaned).slice(0, maxChars).join('').trimEnd();
  return cut ? { text: cut, truncated: true } : undefined;
}
