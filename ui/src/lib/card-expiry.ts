import { moment } from './format.ts';

const DAY_MS = 86_400_000;

/** Whether a card that was still open has run out by now. The server refuses it too, so this only says so sooner. */
export function ranOut(expiresAt: string, now = Date.now()): boolean {
  return Date.parse(expiresAt) <= now;
}

/** When a card runs out, for one that does so within a day. One with days left says nothing, because it's no hurry. */
export function runsOut(expiresAt: string, now = Date.now()): string | null {
  const at = Date.parse(expiresAt);
  if (!Number.isFinite(at) || at <= now || at - now > DAY_MS) return null;
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  return `Runs out ${sameDay ? `at ${new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : moment(expiresAt)}.`;
}
