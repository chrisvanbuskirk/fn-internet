import { runPodcastTool } from './podcast-transcripts.js';
import { z } from 'zod';
import type { AdBreak, AdRange, PodcastChapter } from './types.js';
import type { TranscriptSegment } from './podcast-types.js';

/** `failed` marks a probe that didn't finish: which program ran, when, and how many times, so it can be tried again. */
export interface FileChapters { duration: number | null; chapters: PodcastChapter[]; failed?: { program: string; at: number; tries: number } }
/** A failed probe is tried again when the program changes, or a day later, up to this many times. */
export const PROBE_TRIES = 3;
export const PROBE_DEADLINE = 15_000;
const MAX_TIME = 7 * 86400, MAX_CHAPTERS = 1000;

function seconds(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value))) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= MAX_TIME ? n : null;
}

export function orderedChapters(input: PodcastChapter[]): PodcastChapter[] {
  return input.filter(ch => seconds(ch.startTime) !== null)
    .map(ch => {
      const end = seconds(ch.endTime);
      return { startTime: ch.startTime, title: ch.title.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 300),
        ...(end !== null && end > ch.startTime ? { endTime: end } : {}) };
    }).sort((a, b) => a.startTime - b.startTime)
    .filter((ch, i, sorted) => i === 0 || ch.startTime !== sorted[i - 1]!.startTime)
    .map((ch, i) => ch.title ? ch : { ...ch, title: `Chapter ${i + 1}` });
}

export function publisherChapters(input: unknown): PodcastChapter[] {
  if (!Array.isArray(input) || input.length > MAX_CHAPTERS) throw new Error('Invalid publisher chapter list.');
  const chapters: PodcastChapter[] = [];
  for (const row of input) {
    if (typeof row?.startTime !== 'number' || seconds(row.startTime) === null) continue;
    const end = seconds(row.endTime);
    chapters.push({ startTime: row.startTime, title: typeof row.title === 'string' ? row.title : '', ...(end === null ? {} : { endTime: end }) });
  }
  return orderedChapters(chapters);
}

/** ffprobe receives only a checked local file. It returns timing and titles, with fixed demuxers and bounded output. */
export async function embeddedChapters(file: string, program: string, parent: AbortSignal): Promise<FileChapters> {
  const oversized = new AbortController();
  const signal = AbortSignal.any([parent, oversized.signal, AbortSignal.timeout(PROBE_DEADLINE)]);
  let bytes = 0;
  const chunks: Buffer[] = [];
  await runPodcastTool(program, ['-v', 'error', '-max_alloc', '67108864', '-protocol_whitelist', 'file',
    '-format_whitelist', 'mp3,mov,ogg,flac,wav,aac', '-probesize', '5000000', '-analyzeduration', '3000000',
    '-show_entries', 'format=duration:chapter=start_time,end_time:chapter_tags=title', '-of', 'json', '-i', file], signal, chunk => {
    bytes += chunk.length;
    if (bytes <= 1024 * 1024) chunks.push(chunk);
    else oversized.abort();
  });
  return parseFileChapters(Buffer.concat(chunks).toString('utf8'));
}

export function parseFileChapters(output: string): FileChapters {
  const data = JSON.parse(output);
  const chapters: PodcastChapter[] = [];
  if (Array.isArray(data?.chapters)) {
    for (const row of data.chapters.slice(0, MAX_CHAPTERS)) {
      const start = seconds(row?.start_time), end = seconds(row?.end_time);
      const title = row?.tags?.title ?? row?.tags?.TITLE;
      if (start !== null) chapters.push({ startTime: start, title: typeof title === 'string' ? title : '', ...(end === null ? {} : { endTime: end }) });
    }
  }
  return { duration: seconds(data?.format?.duration), chapters: orderedChapters(chapters) };
}

// A sponsor's name may follow "Sponsor:", but "Ad", "Commercial" and the like have to be the whole title, with at most a
// short number or letter label (e.g. "Sponsor break A", "Ad break 2"), because "AD 1066: The Norman Conquest" and "Commercial: real estate law" are editorial chapters.
const SPONSOR_TITLE = /^(?:\[(?:ad|sponsor|advertisement)\](?:\s|$)|(?:sponsored by|sponsored segment|a word from (?:our|the) sponsors?)\b|(?:(?:our |paid )?sponsors?|sponsor (?:message|break|segment|read))(?:(?:\s+(?:#?\d{1,2}|[A-Za-z]))?\s*$|\s*[:|/·–—-]\s*)|(?:ads?|ad break|advertisement|commercial(?: break)?|sponsorship)(?: (?:#?\d{1,2}|[A-Za-z]))?\s*$)/i;
const AD_INTRO = /\b(?:brought to you by|(?:this (?:episode|show|podcast|segment) is |we(?:'re| are) )sponsored by|(?:a (?:quick )?word|a message) from (?:our|today's|the) sponsors?|(?:our|today's) sponsor is)\b|\[(?:ad(?:vertisement)?|ad break|sponsor message)\]/i;
const PRESENTED_BY = /\bpresented by\b/i;
const PRESENTED_SHOW_FRAMING = /\b(?:welcome back to [^,.?!]{1,60}|(?:today's |this )?(?:show|podcast|episode|segment|broadcast|topic|conversation))[,\s]+(?:is )?presented by\b/i;
const AD_CTA_CONTEXT = /\b(?:check (?:them|him|her|it|us) out|visit [a-z0-9-]+(?:\.[a-z]{2,})|\.[a-z]{2,}\b|locations?\b|official \w+ of\b|save (?:you )?money|call (?:1-)?8(?:00|44|55|66|77|88))/i;
const CODE_OFFER = /\b(?:(?:use|enter|apply|redeem) (?:the |our |my )?(?:promo(?:tional)? |discount |offer |coupon )?code|promo code)\s+(?:is\s+)?([\w-]+)\b/i;
const CODE_CONTEXT = /\b(?:checkout|discount|save|savings|off|trial|subscription|purchase|order)\b/i;
function adCue(words: string) {
  if (NEGATED.test(words)) return false;
  if (AD_INTRO.test(words)) return true;
  if (PRESENTED_BY.test(words) && (PRESENTED_SHOW_FRAMING.test(words) || AD_CTA_CONTEXT.test(words))) return true;
  const code = CODE_OFFER.exec(words);
  if (!code || /^(?:a|the|to|in|on|for|as|when|is|was|means?|works?|and|or|at|from)$/i.test(code[1]!)) return false;
  return CODE_CONTEXT.test(words) || /^[A-Z\d_-]+$/.test(code[1]!) || /\b(?:promo(?:tional)?|discount|offer|coupon) code\b/i.test(code[0]);
}
const RETURN_CUE = /^(?:[\s[(]*end (?:of )?(?:advertisement|ad break|sponsor message)\b|[\s"“[(]*(?:(?:and )?now[, ]+|and )?(?:back to (?:the|our) (?:show|episode|conversation|interview|program)|welcome back\b|let's (?:get back|return) to\b))/i;
const NEGATED = /\b(?:not|never|isn't|aren't) (?:sponsored|brought to you|presented) by\b/i;
const MAX_BREAK = 300, MAX_MARKERS = 100;

/** Use the current file's local transcript only. In the absence of an explicit return, stop at the last positive cue. */
function transcriptBreaks(segments: readonly TranscriptSegment[], duration: number): AdBreak[] {
  const ranges: AdBreak[] = [];
  let budget = duration / 4;
  let start: number | null = null, lastCueEnd = 0, previousEnd = 0;
  const finish = (end: number) => {
    if (start !== null && end > start && end - start <= Math.min(MAX_BREAK, budget) && ranges.length < MAX_MARKERS) {
      ranges.push({ start, end, source: 'transcript' });
      budget -= end - start;
    }
    start = null;
  };
  for (const [index, segment] of segments.entries()) {
    const at = seconds(segment.start), until = seconds(segment.end ?? segments[index + 1]?.start);
    if (at === null || until === null || until <= at || at >= duration || at < previousEnd - 0.5) continue;
    const end = Math.min(until, duration);
    if (start !== null && (at - start > MAX_BREAK || at - previousEnd > 15)) finish(lastCueEnd);
    const words = segment.text.replaceAll('’', "'").trim();
    if (start !== null && RETURN_CUE.test(words)) finish(at);
    else if (adCue(words)) {
      start ??= at;
      lastCueEnd = end;
    }
    previousEnd = end;
    if (ranges.length >= MAX_MARKERS || budget <= 0) break;
  }
  finish(lastCueEnd);
  return ranges;
}

const markerSecond = z.number().int().min(0).max(MAX_TIME);
export const markerRanges = z.array(z.strictObject({ start: markerSecond, end: markerSecond })).min(1).max(8);
const overlaps = (a: AdRange, b: AdRange) => a.start < b.end && b.start < a.end;

/** Show actual words from the recording. Whole-second cuts may round a cue boundary by less than a second. */
export function markerEvidence(range: AdRange, segments: TranscriptSegment[]): string | null {
  let first: string | null = null, endsInTranscript = false;
  for (const [i, cue] of segments.entries()) {
    const end = cue.end ?? segments[i + 1]?.start;
    if (cue.start == null || end == null || end <= cue.start || !cue.text.trim() || !overlaps(range, { start: cue.start, end })) continue;
    if (cue.start < range.start + 1 && first === null) first = cue.text;
    if (end > range.end - 1) endsInTranscript = true;
    if (first && endsInTranscript) return first;
  }
  return null;
}

/** Validate all reviewed time together, including earlier approvals, before offering or applying a card. */
export function markerProblem(ranges: AdRange[], existing: AdRange[], breaks: AdBreak[], evidence: (string | null)[], duration: number): string | null {
  const all = [...existing, ...ranges].sort((a, b) => a.start - b.start);
  if (ranges.some(r => r.end <= r.start || r.end > duration || r.end - r.start > MAX_BREAK)) return 'Each range must be inside the episode and last between one second and five minutes.';
  if (all.length > 24 || all.reduce((sum, r) => sum + r.end - r.start, 0) > duration / 4) return 'Reviewed markers can cover at most a quarter of the episode, in up to 24 ranges.';
  if (all.some((r, i) => i > 0 && overlaps(r, all[i - 1]!)) || ranges.some(r => breaks.some(b => b.source === 'chapter' && overlaps(r, b)))) return 'Choose separate ranges outside existing sponsor chapters and reviewed markers.';
  if (evidence.includes(null)) return 'Each range must start and end in timed passages from the transcript of this download.';
  return null;
}

export function podcastAdBreaks(chapters: readonly PodcastChapter[], local: readonly TranscriptSegment[], duration: number, reviewed: AdRange[] = []): AdBreak[] {
  duration = seconds(duration) ?? 0;
  const chapterBreaks: AdBreak[] = [];
  for (const [index, chapter] of chapters.entries()) {
    if (!SPONSOR_TITLE.test(chapter.title)) continue;
    const end = Math.min(chapter.endTime ?? Infinity, chapters[index + 1]?.startTime ?? Infinity, duration > 0 ? duration : Infinity);
    // Held to the same five minutes as a break found in a transcript, so a misread title can never skip the rest of an episode.
    if (Number.isFinite(end) && end > chapter.startTime && end - chapter.startTime <= MAX_BREAK) chapterBreaks.push({ start: chapter.startTime, end, source: 'chapter' });
  }
  const confirmed = reviewed.filter(r => !chapterBreaks.some(ch => overlaps(ch, r))).map(r => ({ ...r, source: 'reviewed' as const }));
  const known = [...chapterBreaks, ...confirmed];
  const inferred = transcriptBreaks(local, duration).filter(ad => !known.some(b => overlaps(b, ad)));
  return [...known, ...inferred].sort((a, b) => a.start - b.start);
}

const MAX_AGENT_CHAPTERS = 30;
const MAX_CHAPTER_PROMPT_CHARS = 24_000;

/**
 * Formats timed transcript segments into a bounded `[MM:SS] text` script for chapter generation.
 * When a transcript exceeds the budget, segments are evenly sampled across the full episode so late topics stay covered.
 */
export function condenseTranscriptForChapters(segments: readonly TranscriptSegment[], speakers?: Record<string, string>, maxChars = MAX_CHAPTER_PROMPT_CHARS): string {
  const timed = segments.filter(segment => segment.start !== null && Number.isFinite(segment.start) && segment.text.trim());
  if (!timed.length) return '';
  const formatLine = (segment: TranscriptSegment) => {
    const whole = Math.max(0, Math.floor(segment.start!));
    const stamp = `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
    const who = segment.speaker ? (speakers?.[segment.speaker]?.trim() || segment.speaker) : '';
    const text = segment.text.replace(/\s+/g, ' ').trim().slice(0, 320);
    return who ? `[${stamp}] ${who}: ${text}` : `[${stamp}] ${text}`;
  };
  const allLines = timed.map(formatLine);
  const joined = allLines.join('\n');
  if (joined.length <= maxChars) return joined;
  const avgLen = Math.max(20, joined.length / allLines.length);
  const targetCount = Math.max(10, Math.floor(maxChars / (avgLen + 1)));
  const stride = allLines.length / targetCount;
  const picked: string[] = [];
  let used = 0;
  for (let i = 0; i < targetCount; i++) {
    const line = allLines[Math.min(allLines.length - 1, Math.floor(i * stride))]!;
    if (used + line.length + 1 > maxChars) break;
    picked.push(line);
    used += line.length + 1;
  }
  return picked.join('\n');
}

/**
 * Extracts and validates a chapter list produced by an agent from untrusted transcript text.
 * Rejects out-of-range timestamps, strips control characters, deduplicates, and requires at least 2 valid chapters.
 */
export function parseAgentChapters(raw: string, maxDuration: number): PodcastChapter[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1]?.trim();
  const candidate = fenced ?? trimmed;
  const startIdx = candidate.indexOf('[');
  const endIdx = candidate.lastIndexOf(']');
  if (startIdx < 0 || endIdx <= startIdx) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(candidate.slice(startIdx, endIdx + 1)); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const ceiling = Number.isFinite(maxDuration) && maxDuration > 0 ? maxDuration : MAX_TIME;
  const rows: PodcastChapter[] = [];
  for (const entry of parsed.slice(0, MAX_AGENT_CHAPTERS * 2)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const start = seconds(obj.startTime ?? obj.start);
    const rawTitle = typeof obj.title === 'string' ? obj.title : '';
    const title = rawTitle.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (start === null || !title) continue;
    if (ceiling > 0 && start >= ceiling) continue;
    rows.push({ startTime: Math.round(start), title });
  }
  const ordered = orderedChapters(rows).slice(0, MAX_AGENT_CHAPTERS);
  return ordered.length >= 2 ? ordered : [];
}
