/** The sidebar's groups that fold away. */
export const SIDE_GROUPS = ['social', 'media', 'websites'] as const;
export type SideGroup = typeof SIDE_GROUPS[number];

const KEY = 'fn-internet-sidebar-collapsed';

/** The folded groups a stored value names, leaving out anything else. */
export function parseCollapsed(text: string | null): ReadonlySet<SideGroup> {
  const known = new Set<string>(SIDE_GROUPS);
  return new Set((text ?? '').split(',').filter((name): name is SideGroup => known.has(name)));
}

/** The set with this group folded or opened. */
export function toggleGroup(collapsed: ReadonlySet<SideGroup>, group: SideGroup): ReadonlySet<SideGroup> {
  const next = new Set(collapsed);
  if (!next.delete(group)) next.add(group);
  return next;
}

/** Which groups were folded last time. Only a convenience, so a window with no storage starts with every group open. */
export function loadCollapsed(): ReadonlySet<SideGroup> {
  if (typeof window === 'undefined') return new Set();
  try { return parseCollapsed(localStorage.getItem(KEY)); } catch { return new Set(); }
}

export function saveCollapsed(collapsed: ReadonlySet<SideGroup>): void {
  if (typeof window === 'undefined') return;
  try { localStorage.setItem(KEY, SIDE_GROUPS.filter(group => collapsed.has(group)).join(',')); } catch { /* It lasts until the app closes. */ }
}

const FOLDERS_KEY = 'fn-internet-sidebar-folders';

export interface WebsiteFolderGroup<T> {
  name: string;
  sources: T[];
}

/** Group websites that have a folder alphabetically, leaving the rest unfiled in their existing order. */
export function groupWebsitesByFolder<T extends { folder?: string | null }>(websites: readonly T[]): {
  folders: WebsiteFolderGroup<T>[];
  unfiled: T[];
} {
  const grouped = new Map<string, T[]>();
  const unfiled: T[] = [];
  for (const source of websites) {
    const folder = typeof source.folder === 'string' ? source.folder.trim() : '';
    if (!folder) { unfiled.push(source); continue; }
    const list = grouped.get(folder) ?? [];
    list.push(source);
    grouped.set(folder, list);
  }
  const folders = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .map(([name, sources]) => ({ name, sources }));
  return { folders, unfiled };
}

/** Which website folders were folded last time, ignoring malformed stored values. */
export function parseCollapsedFolders(text: string | null): ReadonlySet<string> {
  if (!text) return new Set();
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((name): name is string => typeof name === 'string' && name.trim().length > 0));
  } catch { return new Set(); }
}

export function toggleFolder(collapsed: ReadonlySet<string>, folder: string): ReadonlySet<string> {
  const next = new Set(collapsed);
  if (!next.delete(folder)) next.add(folder);
  return next;
}

export function loadCollapsedFolders(): ReadonlySet<string> {
  if (typeof window === 'undefined') return new Set();
  try { return parseCollapsedFolders(localStorage.getItem(FOLDERS_KEY)); } catch { return new Set(); }
}

export function saveCollapsedFolders(collapsed: ReadonlySet<string>): void {
  if (typeof window === 'undefined') return;
  try { localStorage.setItem(FOLDERS_KEY, JSON.stringify([...collapsed])); } catch { /* It lasts until the app closes. */ }
}
