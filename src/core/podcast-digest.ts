/** The podcast starter runs as an ordinary scheduled chat. Only the person chooses its shows. */
export const PODCAST_DIGEST_STARTER = {
  name: 'Daily podcast digest',
  instruction: 'Summarize yesterday’s new episodes from my selected shows. Give each episode a short paragraph with its main points. Cite useful transcript moments. If only the episode description is available, label the summary accordingly. Say which episodes you could only partly cover.',
  hour: 8,
};
export const MAX_DIGEST_SHOWS = 500;

export interface PodcastDigestWindow {
  shows: readonly string[];
  from: string;
  until: string;
}

/** Local midnight `offset` days from the day `at` falls on, including 23- and 25-hour days. */
function midnight(at: number, offset: number): number {
  const day = new Date(at);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset).getTime();
}

/**
 * The calendar days a digest covers on the library computer. It ends at the midnight before the slot it runs for, not
 * the moment it runs, so a run that was late still covers the right day. It starts where the last run's days ended, so
 * days the computer slept through are covered once they wake it, at most a week back. A first run, or a second slot
 * on the same day, covers the day before.
 */
export function podcastDigestWindow(shows: readonly string[], slot: number, previousSlot: number | null = null): PodcastDigestWindow {
  const dayBefore = midnight(slot, -1);
  const from = previousSlot === null ? dayBefore : Math.max(midnight(slot, -7), Math.min(dayBefore, midnight(previousSlot, 0)));
  return { shows, from: new Date(from).toISOString(), until: new Date(midnight(slot, 0)).toISOString() };
}
