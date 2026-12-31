import { settingEntry, settingPlace } from './settings-map.js';
import { guideSection, guideUrl } from './guides.js';
import type { ScheduleSection } from './schedule.js';
import type { AnswerHelp, GroupHelp, SourceHelp } from './types.js';

/** The names a section goes by in a chat. */
export const GROUP_LABELS: Record<ScheduleSection, string> = { rss: 'Websites', podcast: 'Podcasts', youtube: 'YouTube', x: 'X', bluesky: 'Bluesky', mastodon: 'Mastodon' };

/** A source the core has already checked a model may name, with the name and connector the library keeps for it. */
export interface HelpSource { id: string; name: string; connectorId: string; show: SourceHelp }

/** How many settings, sources, sections, and user guide sections one answer shows beneath it, all its suggest_settings calls together. */
export const MAX_HELP_PER_ANSWER = 6;

/**
 * What suggest_settings shows, from the ids a model gave. Each word, place, and address comes from the app's own lists,
 * never from the model, so all a model can choose is which of them. Ids that aren't in a list are left out.
 */
export function answerHelp(input: { settings?: readonly string[]; guides?: readonly string[]; sources?: readonly HelpSource[]; groups?: readonly { section: ScheduleSection; show: GroupHelp }[] }): AnswerHelp[] {
  const help: AnswerHelp[] = [];
  for (const { id, name, connectorId, show } of input.sources ?? []) help.push({ kind: 'source', id, show, name, connectorId });
  for (const { section, show } of input.groups ?? []) help.push({ kind: 'group', id: section, show, label: GROUP_LABELS[section] });
  for (const id of input.settings ?? []) {
    const entry = settingEntry(id);
    if (!entry) continue;
    help.push({
      kind: 'setting', id, label: entry.label, where: settingPlace(entry),
      ...(entry.control ? { control: entry.control } : {}),
      ...('section' in entry && entry.section ? { section: entry.section, ...(entry.anchor ? { anchor: entry.anchor } : {}) } : {}),
      ...('hash' in entry && entry.hash ? { hash: entry.hash } : {}),
    });
  }
  for (const id of input.guides ?? []) {
    const section = guideSection(id);
    if (section) help.push({ kind: 'guide', id, guide: section.guide, heading: section.heading, url: guideUrl(section) });
  }
  return help;
}

/** Adds what's new to what an answer already shows, up to the most it can, and returns only the new ones. */
export function addHelp(shown: AnswerHelp[], more: readonly AnswerHelp[]): AnswerHelp[] {
  const fresh = more.filter((entry, at) => !shown.some(kept => helpKey(kept) === helpKey(entry)) && more.findIndex(other => helpKey(other) === helpKey(entry)) === at)
    .slice(0, Math.max(0, MAX_HELP_PER_ANSWER - shown.length));
  shown.push(...fresh);
  return fresh;
}

/** One show's refresh and its downloads are two things to show, so a source counts once for each. */
export function helpKey(entry: AnswerHelp): string {
  return entry.kind === 'source' || entry.kind === 'group' ? `${entry.kind}:${entry.id}:${entry.show}` : `${entry.kind}:${entry.id}`;
}
