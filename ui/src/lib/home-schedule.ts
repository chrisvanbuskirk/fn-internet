import { useEffect, useState } from 'react';
import type { HomeView } from './types.ts';

/** At least this often, because a timer can sleep through the time with the computer. */
const LOOK_AT_MOST_MS = 60_000;
// A little after the time, so the core sees it has passed too.
const AFTER_MS = 250;
// A refresh due this close counts as starting, since the app's own schedule may not have woken for it yet.
const REFRESH_SOON_MS = 60_000;
// While one runs, look again this often, and never wait longer than the last of these past the time.
const REFRESH_LOOK_MS = 10_000;
const REFRESH_WAIT_MS = 5 * 60_000;

/**
 * What the person is in the middle of, which a switch to the next design waits for. Nothing the page in Home's frame sends
 * is here, or could be, so a page can't keep itself showing or choose when it shows.
 */
export interface HomeBusy {
  /** An item is open beside the page. */
  itemOpen: boolean;
  /** The agent is answering a request from Home's field. */
  answering: boolean;
  /** A card from that chat is waiting for the person. */
  cardWaiting: boolean;
  /** A change the person made is still being saved. */
  changing: boolean;
}

/** Whether the core's time for another design has come. */
export function switchDue(changesAt: string | null, now: number): boolean {
  if (changesAt === null) return false;
  const at = Date.parse(changesAt);
  return Number.isFinite(at) && now >= at;
}

export function holdsSwitch(busy: HomeBusy): boolean {
  return busy.itemOpen || busy.answering || busy.cardWaiting || busy.changing;
}

/** How long until it's worth looking again. */
export function nextLook(changesAt: string | null, now: number): number {
  if (changesAt === null || switchDue(changesAt, now)) return LOOK_AT_MOST_MS;
  return Math.min(LOOK_AT_MOST_MS, Date.parse(changesAt) - now + AFTER_MS);
}

/**
 * Whether the app's own refresh is running or about to, so a new day's selection, which is kept once it's made, would miss
 * what that refresh brings. A morning design at 07:00 waits for the 07:00 refresh.
 */
export function refreshPending(schedule: { running: boolean; nextRunAt: string | null } | null, now: number): boolean {
  if (!schedule) return false;
  if (schedule.running) return true;
  const next = schedule.nextRunAt === null ? Number.NaN : Date.parse(schedule.nextRunAt);
  return Number.isFinite(next) && next <= now + REFRESH_SOON_MS;
}

/** Whether the switch has waited for a refresh as long as it ever will. */
export function waitedForRefresh(changesAt: string | null, now: number): boolean {
  return changesAt !== null && now >= Date.parse(changesAt) + REFRESH_WAIT_MS;
}

/** What the window is showing, and what the core says should show. A difference means the schedule changed somewhere else. */
export function scheduleMoved(shown: { design: string; changesAt: string | null }, now: { showing: { id: string }; changesAt: string | null }): boolean {
  return shown.design !== now.showing.id || shown.changesAt !== now.changesAt;
}

/**
 * Loads Home again once the core's time for another design passes, or once the core says something else should show,
 * because the schedule changed on another device or in another chat. Nothing the person is doing may be interrupted. It
 * looks on a timer, at least once a minute, and whenever the window comes back to the front, since a laptop sleeps through
 * timers. Only the core's answers count, never the frame.
 */
export interface HomeAsk {
  schedule(): Promise<{ showing: { id: string }; changesAt: string | null }>;
  refresh(): Promise<{ running: boolean; nextRunAt: string | null } | null>;
}

export function useHomeSwitch(shown: { design: string; changesAt: string | null } | null, busy: HomeBusy, reload: () => void, ask: HomeAsk): void {
  const [look, setLook] = useState(0);
  const changesAt = shown?.changesAt ?? null;
  useEffect(() => {
    if (!shown) return;
    const again = () => setLook(count => count + 1);
    const timer = setTimeout(again, nextLook(changesAt, Date.now()));
    const visible = () => { if (document.visibilityState === 'visible') again(); };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', visible);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [changesAt, look, shown]);
  const held = holdsSwitch(busy);
  const design = shown?.design ?? null;
  useEffect(() => {
    if (held || design === null) return;
    let current = true;
    if (switchDue(changesAt, Date.now())) {
      if (waitedForRefresh(changesAt, Date.now())) { reload(); return; }
      // A design that starts as a refresh does waits for it, so the day's selection has what it brought.
      void ask.refresh().catch(() => null).then(refresh => {
        if (!current) return;
        if (!refreshPending(refresh, Date.now())) reload();
        else setTimeout(() => { if (current) setLook(count => count + 1); }, REFRESH_LOOK_MS);
      });
      return () => { current = false; };
    }
    if (!look || document.visibilityState !== 'visible') return;
    void ask.schedule().then(now => { if (current && scheduleMoved({ design, changesAt }, now)) reload(); }).catch(() => {});
    return () => { current = false; };
  }, [ask, changesAt, design, held, look, reload]);
}

/** A time from the core, as the clock on this computer shows it. */
export function clockOf(value: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(value));
}

/** Whether the same design, on the same day, now has other items: a refresh picked them again. */
export function pickedAgain(shown: Pick<HomeView, 'version' | 'date' | 'design' | 'items'> | null, next: Pick<HomeView, 'version' | 'date' | 'design' | 'items'>): boolean {
  if (!shown || shown.version !== next.version || shown.date !== next.date || shown.design.id !== next.design.id) return false;
  return shown.items.length !== next.items.length || shown.items.some((item, index) => item.id !== next.items[index]!.id);
}
