/**
 * Navigation, deep-links, and instant search index for the unified Settings modal.
 * Kept pure (no React or DOM imports) so unit tests can exercise every route and search query directly.
 * The list of settings itself is the core's, in `src/core/settings-map.ts`, because the agent searches it too.
 */

import type { SettingsSection } from '../../../src/core/settings-map.ts';

export { SETTINGS_ENTRIES, SETTINGS_GROUPS, SETTINGS_ITEMS, findSettings, searchSettings, settingEntry, settingPlace, settingsItem } from '../../../src/core/settings-map.ts';
export type { SettingControl, SettingsGroupId, SettingsNavGroup, SettingsNavItem, SettingsSearchEntry, SettingsSearchHit, SettingsSection } from '../../../src/core/settings-map.ts';

export interface SearchableSource {
  id: string;
  name: string;
  connectorId: string;
  enabled: boolean;
  folder?: string | null;
  lastError?: string | null;
}

export interface SourceSearchHit {
  sourceId: string;
  label: string;
  kindLabel: string;
  description: string;
}

const HASH_ALIASES: Record<string, SettingsSection> = {
  settings: 'general',
  'settings/general': 'general',
  'settings/home': 'home',
  'settings/podcasts': 'podcasts',
  'settings/tools': 'podcasts',
  'settings/library': 'library',
  'settings/refresh': 'library',
  'settings/storage': 'library',
  'settings/backups': 'library',
  'settings/agent': 'agent',
  'settings/providers': 'providers',
  'settings/accounts': 'account-x',
  'settings/account-x': 'account-x',
  'settings/accounts/x': 'account-x',
  'settings/account-youtube': 'account-youtube',
  'settings/accounts/youtube': 'account-youtube',
  'settings/account-bluesky': 'account-bluesky',
  'settings/accounts/bluesky': 'account-bluesky',
  'settings/account-mastodon': 'account-mastodon',
  'settings/accounts/mastodon': 'account-mastodon',
  'settings/devices': 'devices',
  'settings/remote': 'devices',
  'settings/server': 'server',
  'settings/keys': 'server',
  'settings/about': 'server',
  'settings/updates': 'server',
  // Account and Podcasts section deep-links now open directly inside the unified Settings sheet.
  'connection/x': 'account-x',
  'connection/youtube': 'account-youtube',
  'connection/bluesky': 'account-bluesky',
  'connection/mastodon': 'account-mastodon',
  'connection/podcasts': 'podcasts',
  'connection/websites': 'library',
};

/** Where on its page an address lands, for one that names a part of a page rather than the page. */
const HASH_ANCHORS: Record<string, string> = {
  'settings/tools': 'settings-podcasts-tools',
  'settings/storage': 'settings-storage',
  'settings/backups': 'settings-backups',
  'settings/keys': 'settings-keys',
  'settings/about': 'settings-about',
  'settings/updates': 'settings-about',
  'connection/websites': 'settings-websites',
};

const bareHash = (value: string) => {
  const trimmed = value.trim();
  return (trimmed.startsWith('#') ? trimmed.slice(1) : trimmed).trim().toLowerCase().replace(/\/+$/, '');
};

/** Maps a location hash (with or without leading `#`) to the unified Settings section it opens, if any. */
export function settingsSectionFromHash(value: string): SettingsSection | null {
  const bare = bareHash(value);
  if (!bare) return null;
  if (bare in HASH_ALIASES) return HASH_ALIASES[bare]!;
  if (bare.startsWith('settings/')) return 'general';
  return null;
}

export const settingsAnchorFromHash = (value: string): string | undefined => HASH_ANCHORS[bareHash(value)];

const SOURCE_KIND_LABELS: Record<string, string> = {
  rss: 'Website',
  podcast: 'Podcast',
  youtube: 'YouTube',
  x: 'X',
  bluesky: 'Bluesky',
  mastodon: 'Mastodon',
};

/** Searches individual websites, podcasts, channels, and social accounts for Settings search. */
export function searchSourceSettings(query: string, sources: readonly SearchableSource[], limit = 12): SourceSearchHit[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length || !sources.length) return [];
  const scored: Array<{ score: number; hit: SourceSearchHit }> = [];
  for (const source of sources) {
    const kindLabel = SOURCE_KIND_LABELS[source.connectorId] ?? source.connectorId;
    const nameLower = source.name.toLowerCase();
    const folderLower = (source.folder ?? '').trim().toLowerCase();
    const kindLower = kindLabel.toLowerCase();
    const statusWord = source.enabled ? '' : 'paused';
    const haystack = [nameLower, folderLower, kindLower, statusWord].filter(Boolean).join(' ');
    if (!words.every(word => haystack.includes(word))) continue;
    let score = 0;
    for (const word of words) {
      if (nameLower === word) score += 100;
      else if (nameLower.startsWith(word)) score += 65;
      else if (nameLower.includes(word)) score += 40;
      else if (folderLower && folderLower.includes(word)) score += 25;
      else score += 10;
    }
    const parts = [source.folder?.trim() || null, !source.enabled ? 'Paused' : null, source.lastError ? 'Error' : null].filter(Boolean);
    const description = parts.length ? `${parts.join(' · ')} · Source settings` : `${kindLabel} settings`;
    scored.push({
      score,
      hit: { sourceId: source.id, label: source.name, kindLabel, description },
    });
  }
  scored.sort((a, b) => b.score - a.score || a.hit.label.localeCompare(b.hit.label));
  return scored.slice(0, limit).map(row => row.hit);
}
