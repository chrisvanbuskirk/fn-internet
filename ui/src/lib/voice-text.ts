/**
 * Voice input's words, and where they go in a message box. Kept apart from the hook so tests can run it without a window.
 */
import type { VoiceText } from './types.ts';

/** Seconds as the timer beside the mic shows them: 0:07, 1:42. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/**
 * Puts spoken words where the caret is, replacing anything selected, with a space either side where words would
 * otherwise run together. Whatever doesn't fit in the box's limit is left off at a word's end. The caret goes after it.
 */
export function insertSpoken(value: string, start: number, end: number, spoken: string, limit: number): { value: string; caret: number } {
  const from = Math.max(0, Math.min(start, value.length));
  const to = Math.max(from, Math.min(end, value.length));
  const before = value.slice(0, from);
  const after = value.slice(to);
  let words = spoken.replace(/\s+/g, ' ').trim();
  if (!words) return { value, caret: to };
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const tail = after && !/^[\s.,;:!?)\]}]/.test(after) ? ' ' : '';
  const room = limit - before.length - after.length - lead.length - tail.length;
  if (room <= 0) return { value, caret: to };
  if (words.length > room) {
    const cut = words.slice(0, room);
    const space = cut.lastIndexOf(' ');
    words = (space > 0 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, '');
  }
  if (!words) return { value, caret: to };
  const placed = `${before}${lead}${words}${tail}`;
  return { value: `${placed}${after}`, caret: placed.length - tail.length };
}

/** What to say when a recording gave no words, or null when it did. */
export function nothingHeard(result: Pick<VoiceText, 'text' | 'heard'>, mac: boolean): string | null {
  if (result.text.trim()) return null;
  if (result.heard === 'silent') {
    return mac
      ? 'The microphone gave no sound. Check that it isn’t muted, and that fn internet is on in System Settings, Privacy & Security, Microphone.'
      : 'The microphone gave no sound. Check that it isn’t muted, and that the right one is chosen in your sound settings.';
  }
  if (result.heard === 'quiet') return 'That was too quiet to make out. Try again a little closer to the microphone.';
  return 'Whisper didn’t catch any words. Try again.';
}

/** A press this long or longer is held to talk, and letting go stops. A shorter one is a click, and the next click stops. */
export const HOLD_MS = 450;

/**
 * How loud the microphone is, as the bars and the mic's ring show it: the shell's loudest sample, in decibels, from a
 * quiet room at -50 dB (0) to a raised voice at -10 dB (1). On a straight scale, ordinary speech would barely move them.
 */
export function loudness(peak: number): number {
  if (!(peak > 0)) return 0;
  return Math.min(1, Math.max(0, (20 * Math.log10(peak) + 50) / 40));
}

/** Loud enough to be a voice, about -40 dB, rather than the room. */
export const HEARD = 0.25;

/** After this long with nothing as loud as a voice, the line under the box says so. */
export const QUIET_AFTER_MS = 2500;

/** What the line under the box says when the microphone gives nothing like a voice. */
export function quietHint(platform: 'mac' | 'windows' | 'other'): string {
  if (platform === 'mac') return 'Can’t hear anything yet. Check the input in System Settings, Sound.';
  if (platform === 'windows') return 'Can’t hear anything yet. Check the input in Settings, System, Sound.';
  return 'Can’t hear anything yet. Check the input in your sound settings.';
}
