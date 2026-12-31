import { settingEntry, settingPlace } from './settings-map.js';
import { guideSection, guideUrl } from './guides.js';
import type { AnswerHelp } from './types.js';

/** How many settings and user guide sections one answer shows beneath it, all its suggest_settings calls together. */
export const MAX_HELP_PER_ANSWER = 6;

/**
 * What suggest_settings shows, from the ids a model gave. Each word, place, and address comes from the app's own lists,
 * never from the model, so all a model can choose is which of them. Ids that aren't in a list are left out.
 */
export function answerHelp(input: { settings?: readonly string[]; guides?: readonly string[] }): AnswerHelp[] {
  const help: AnswerHelp[] = [];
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
  const fresh = more.filter((entry, at) => !shown.some(kept => kept.kind === entry.kind && kept.id === entry.id) && more.findIndex(other => other.kind === entry.kind && other.id === entry.id) === at)
    .slice(0, Math.max(0, MAX_HELP_PER_ANSWER - shown.length));
  shown.push(...fresh);
  return fresh;
}
