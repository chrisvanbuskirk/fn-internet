/** Navigation sections for the unified Connections modal sheet. */
export type ConnectionsSection = 'all' | 'add' | 'sites' | 'connected' | 'opml' | (string & {});

/** Parses `#connections` or `#connections/<section>` hashes into a Connections modal section, or null for non-connections hashes. */
export function connectionsSectionFromHash(hash: string): ConnectionsSection | null {
  const trimmed = hash.trim();
  const clean = (trimmed.startsWith('#') ? trimmed.slice(1) : trimmed).split('?')[0] ?? '';
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (lower === 'connections') return 'all';
  if (!lower.startsWith('connections/')) return null;
  const raw = lower.slice('connections/'.length).replace(/\/+$/, '');
  if (!raw || raw.includes('/')) return 'all';
  if (/^[a-z0-9_-]{1,40}$/.test(raw)) return raw;
  return 'all';
}

/** Parses `#connection/source/<id>` hashes into a source ID for the unified per-source settings modal. */
export function sourceSettingsIdFromHash(hash: string): string | null {
  const trimmed = hash.trim();
  const clean = (trimmed.startsWith('#') ? trimmed.slice(1) : trimmed).split('?')[0] ?? '';
  if (!clean.toLowerCase().startsWith('connection/source/')) return null;
  const raw = clean.slice('connection/source/'.length).replace(/\/+$/, '');
  if (!raw || raw.includes('/')) return null;
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded || null;
  } catch {
    return null;
  }
}
