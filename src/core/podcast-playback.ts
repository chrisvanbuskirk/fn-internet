import type { AdBreak } from './types.js';

/** Playback positions always refer to the original audio, including when the player skips a pause or a sponsor. */
export interface PlaybackPreferences {
  speed: number; introSeconds: number; outroSeconds: number; shortenSilences: boolean; voiceBoost: boolean; skipSponsors: boolean;
}
export type PlaybackPatch = Omit<Partial<PlaybackPreferences>, 'skipSponsors'> & { skipSponsors?: boolean | null };

export interface ShowPlayback {
  settings: PlaybackPreferences; overrides: Partial<PlaybackPreferences>; ffmpeg: boolean;
}
export interface SilenceSpan { start: number; end: number | null }
export interface EpisodePlayback {
  sourceId: string; settings: PlaybackPreferences; silenceState: 'off' | 'unavailable' | 'pending' | 'ready' | 'failed';
  silences: SilenceSpan[];
}
export const PLAYBACK_DEFAULTS: PlaybackPreferences = { speed: 1, introSeconds: 0, outroSeconds: 0, shortenSilences: false, voiceBoost: false, skipSponsors: false };
export const PLAYBACK_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3];

/** The last range that started at or before this time. Both silence spans and ad breaks come from the core in time order. */
function lastStarted(time: number, spans: readonly { start: number }[]): number {
  let low = 0, high = spans.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (spans[mid]!.start <= time) low = mid + 1; else high = mid;
  }
  return low - 1;
}

export type ChapterSource = 'embedded' | 'publisher' | 'agent' | null;

/** Automatic skipping trusts reviewed markers and chapter times embedded in the downloaded file, not feed chapters that can drift when ads are inserted at download. */
function autoSkips(ad: AdBreak, chapterSource: ChapterSource): boolean {
  return ad.source === 'reviewed' || (ad.source === 'chapter' && chapterSource === 'embedded');
}

function sponsorEnd(time: number, duration: number, breaks: readonly AdBreak[], chosen: number | null, chapterSource: ChapterSource): number | null {
  let end = time;
  for (let i = Math.max(0, lastStarted(time, breaks)); i < breaks.length; i++) {
    const ad = breaks[i]!;
    if (ad.start > end || ad.end <= end || !autoSkips(ad, chapterSource)) break;
    if (chosen !== null && chosen >= ad.start && chosen < ad.end) break;
    end = ad.end;
  }
  return end > time ? Math.min(end, duration) : null;
}

/** Ignore trims that would consume the entire episode. An explicit seek always starts where the person chose. */
export function playbackStart(position: number, duration: number, settings: PlaybackPreferences, explicit: boolean, breaks: readonly AdBreak[] = [], chapterSource: ChapterSource = null) {
  if (explicit || !Number.isFinite(duration) || duration <= 0) return position;
  const start = duration > settings.introSeconds + settings.outroSeconds ? Math.max(position, settings.introSeconds) : position;
  return settings.skipSponsors && start < duration ? sponsorEnd(start, duration, breaks, null, chapterSource) ?? start : start;
}

/** Target time when an active sponsor break should auto-skip right now, or null. */
export function sponsorSkipTarget(time: number, duration: number, settings: PlaybackPreferences, chosen: number | null, breaks: readonly AdBreak[] = [], chapterSource: ChapterSource = null): number | null {
  if (!settings.skipSponsors || !Number.isFinite(duration) || duration <= 0 || time >= duration) return null;
  return sponsorEnd(time, duration, breaks, chosen, chapterSource);
}

/** Respect an explicit seek into a break, outro, or silence. Leave a short breath at each side of other pauses. */
export function playbackSkip(time: number, duration: number, settings: PlaybackPreferences, silences: readonly SilenceSpan[], chosen: number | null, breaks: readonly AdBreak[] = [], chapterSource: ChapterSource = null): number | null {
  if (!Number.isFinite(duration) || duration <= 0 || time >= duration) return null;
  const outro = duration - settings.outroSeconds;
  if (settings.outroSeconds > 0 && settings.introSeconds < outro && time >= outro && (chosen === null || chosen < outro)) return duration;
  const sponsor = sponsorSkipTarget(time, duration, settings, chosen, breaks, chapterSource);
  if (sponsor !== null) return sponsor;
  if (!settings.shortenSilences) return null;
  const span = silences[lastStarted(time, silences)];
  if (!span) return null;
  const end = Math.min(span.end ?? duration, duration);
  if (chosen !== null && chosen >= span.start && chosen < end) return null;
  return time >= span.start + 0.15 && time < end - 0.2 ? end - 0.15 : null;
}
