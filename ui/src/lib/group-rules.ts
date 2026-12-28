import { hoursText, keepText, plural } from './format.ts';
import { SECTION_NAMES } from './refresh.ts';
import type { RetentionStatus, Schedules, SectionSchedule } from './types.ts';

export interface GroupRule {
  id: SectionSchedule['id'];
  name: string;
  /** What is in force for the group, wherever it was set. */
  rule: string;
  /** Whether that is the group's own choice or the defaults. */
  from: string;
  /** Sources in it that go their own way, or null when they all follow. */
  exceptions: string | null;
}

/**
 * One line for each group of sources, saying which rules it follows. The server says what those are. A group with no
 * sources is left out, unless a rule was set for it, because one that would remove things has to be somewhere a person can see it.
 */
export function groupRules(schedules: Schedules, retention: RetentionStatus, counts: Readonly<Record<string, number>>, collecting: readonly string[]): GroupRule[] {
  return schedules.sections.flatMap(schedule => {
    const kept = retention.sections.find(row => row.id === schedule.id);
    if (!kept) return [];
    const own = [schedule.from === 'section' && 'hours', kept.from === 'section' && 'keep rule'].filter(Boolean);
    if (!counts[schedule.id] && !own.length) return [];
    const refresh = !collecting.includes(schedule.id) ? 'Not collecting now' : schedule.effectiveHours.length ? `Refreshes at ${hoursText(schedule.effectiveHours)}` : 'Refreshes only when you ask';
    const hours = schedule.sourcesWithOwn ?? 0;
    const keeps = kept.sourcesWithOwn ?? 0;
    const exceptions = [hours && `${plural(hours, 'source')} with other hours`, keeps && `${plural(keeps, 'source')} with another keep rule`].filter(Boolean).join(', ');
    return [{
      id: schedule.id,
      name: SECTION_NAMES[schedule.id] ?? schedule.id,
      rule: `${refresh} · Keeps ${keepText(kept.effectiveKeep).toLowerCase()}`,
      from: own.length ? `Own ${own.join(' and ')}` : 'Same as default',
      exceptions: exceptions ? `Except ${exceptions}` : null,
    }];
  });
}
