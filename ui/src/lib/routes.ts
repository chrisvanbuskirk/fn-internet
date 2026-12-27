import type { Route, View } from './context.ts';
import { settingsSectionFromHash } from './settings-nav.ts';
import { peoplePlace } from './people.ts';

const VIEWS = new Set<View>(['home', 'today', 'youtube', 'podcasts', 'everything', 'saved', 'agent', 'automations', 'browser', 'connections', 'settings', 'mentions']);
const CONNECTIONS = new Set(['x', 'youtube', 'bluesky', 'mastodon', 'podcasts', 'websites']);

const decoded = (value: string) => {
  try { return decodeURIComponent(value); } catch { return value; /* A malformed link stays literal. */ }
};

/** Where an address in the window's location points. Anything it doesn't know opens a page that always exists. */
export function routeFromHash(value: string): Route {
  const trimmed = value.trim();
  const hash = (trimmed.startsWith('#') ? trimmed.slice(1) : trimmed).trim();
  const lower = hash.toLowerCase();
  if (lower === 'settings' || lower.startsWith('settings/')) {
    return { view: 'settings', sourceId: null, settingsSection: settingsSectionFromHash(hash) ?? 'general' };
  }
  if (hash === 'podcasts/transcripts') return { view: 'podcasts', sourceId: null, transcripts: true };
  if (hash.startsWith('source/') && hash.length > 7) return { view: 'source', sourceId: decoded(hash.slice(7)) };
  if (hash.startsWith('folder/') && hash.length > 7) {
    const folder = decoded(hash.slice(7)).trim();
    return folder ? { view: 'folder', sourceId: null, folder } : { view: 'today', sourceId: null };
  }
  if (hash.startsWith('agent/note/') && hash.length > 11) return { view: 'agent', sourceId: null, noteId: decoded(hash.slice(11)) };
  if (hash.startsWith('agent/') && hash.length > 6) return { view: 'agent', sourceId: null, chatId: decoded(hash.slice(6)) };
  if (hash === 'automations/collection') return { view: 'automations', sourceId: null, collectionHistory: true };
  if (hash.startsWith('automations/refresh/') && hash.length > 20) return { view: 'automations', sourceId: null, refreshId: decoded(hash.slice(20)) };
  if (hash.startsWith('automations/') && hash.length > 12) return { view: 'automations', sourceId: null, automationId: decoded(hash.slice(12)) };
  if (hash.startsWith('connection/source/') && hash.length > 18) {
    const [encoded, query] = hash.slice(18).split('?');
    const from = new URLSearchParams(query).get('from');
    return { view: 'connection', sourceId: decoded(encoded!), connectionId: 'source', from: from && CONNECTIONS.has(from) ? from : null };
  }
  if (hash.startsWith('connection/')) {
    const connectionId = hash.slice(11);
    return CONNECTIONS.has(connectionId) ? { view: 'connection', sourceId: null, connectionId } : { view: 'connections', sourceId: null };
  }
  if (lower.startsWith('everything?')) {
    const q = new URLSearchParams(hash.slice('everything?'.length)).get('q')?.trim() || null;
    return { view: 'everything', sourceId: null, ...(q ? { searchQuery: q } : {}) };
  }
  // People is one section. A network's name is still an address, for its posts within People, so older links keep working.
  const people = peoplePlace(hash);
  if (people) return { view: 'people', sourceId: people.personId, network: people.network, everyone: people.everyone };
  return { view: VIEWS.has(hash as View) ? hash as View : 'today', sourceId: null };
}
