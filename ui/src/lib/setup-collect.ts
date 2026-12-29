import { plural } from './format.ts';
import type { PublicSource, SyncResponse, SyncResult } from './types.ts';

/**
 * One thing setup collects: a single source, or a display group of explicitly chosen Bluesky/Mastodon source IDs.
 * Every sync request still targets individual `sourceId`s, never a section-wide refresh.
 */
export type WizardCollectTarget =
  | { id: string; kind: 'source'; sourceId: string; name: string }
  | { id: string; kind: 'group'; section: 'bluesky' | 'mastodon'; sourceIds: readonly string[]; name: string };

/** Exact source IDs added during an onboarding session so setup collection never touches unrelated sources. */
export interface SetupSessionPicks {
  sourceIds: readonly string[];
}

export type SyncRowOutcome = 'done' | 'skipped' | 'offline' | 'error';

type Collectable = Pick<PublicSource, 'id' | 'name' | 'connectorId' | 'enabled' | 'lastSyncedAt'>;

const ONE_BY_ONE: readonly string[] = ['rss', 'podcast', 'youtube'];
const COLLECTABLE_CONNECTORS: readonly string[] = ['rss', 'podcast', 'youtube', 'bluesky', 'mastodon'];

export function onboardingPicksKey(libraryKey: string): string {
  return `fn.onboarding.picks:${libraryKey || 'default'}`;
}

export function loadOnboardingPicks(storage: Pick<Storage, 'getItem'> | null | undefined, libraryKey: string): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(onboardingPicksKey(libraryKey));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((value): value is string => typeof value === 'string' && value.length > 0))];
  } catch {
    return [];
  }
}

export function saveOnboardingPicks(
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined,
  libraryKey: string,
  ids: readonly string[],
): void {
  if (!storage) return;
  const unique = [...new Set(ids.filter(id => typeof id === 'string' && id.length > 0))];
  try {
    if (unique.length === 0) storage.removeItem(onboardingPicksKey(libraryKey));
    else storage.setItem(onboardingPicksKey(libraryKey), JSON.stringify(unique));
  } catch { /* ignore */ }
}

export function removeOnboardingPick(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null | undefined,
  libraryKey: string,
  id: string,
): string[] {
  const next = loadOnboardingPicks(storage, libraryKey).filter(entry => entry !== id);
  saveOnboardingPicks(storage, libraryKey, next);
  return next;
}

/**
 * Classifies one `/sync` response strictly: offline is distinct from ok, empty items or any error is an error,
 * and any skipped item (even alongside ok items) is skipped rather than done.
 */
export function classifySyncResponse(result: Pick<SyncResponse, 'items' | 'offline'>): { status: SyncRowOutcome; inserted: number } {
  const inserted = result.items.reduce((sum, item) => sum + item.inserted, 0);
  if (result.offline) return { status: 'offline', inserted };
  if (result.items.length === 0 || result.items.some(item => item.status === 'error')) return { status: 'error', inserted };
  if (result.items.some(item => item.status === 'skipped')) return { status: 'skipped', inserted };
  return { status: 'done', inserted };
}

/**
 * What to collect for the sources `wanted` picks out, in the order setup shows it.
 * Never X (which can cost money) and never a section-wide request; multiple Bluesky or Mastodon picks are grouped
 * visually while retaining their exact source IDs.
 */
export function collectTargets(
  sources: readonly Collectable[],
  wanted: (source: Collectable) => boolean,
): WizardCollectTarget[] {
  const picked = sources.filter(source => source.enabled && COLLECTABLE_CONNECTORS.includes(source.connectorId) && wanted(source));
  const targets: WizardCollectTarget[] = picked
    .filter(source => ONE_BY_ONE.includes(source.connectorId))
    .map(source => ({ id: `source:${source.id}`, kind: 'source', sourceId: source.id, name: source.name }));
  for (const [section, name] of [['bluesky', 'Bluesky'], ['mastodon', 'Mastodon']] as const) {
    const pickedInSection = picked.filter(source => source.connectorId === section);
    if (pickedInSection.length === 1) {
      const only = pickedInSection[0]!;
      targets.push({ id: `source:${only.id}`, kind: 'source', sourceId: only.id, name: only.name });
    } else if (pickedInSection.length > 1) {
      targets.push({
        id: `group:${section}`,
        kind: 'group',
        section,
        sourceIds: pickedInSection.map(source => source.id),
        name: `${plural(pickedInSection.length, 'person', 'people')} on ${name}`,
      });
    }
  }
  return targets;
}

/** Expands a list of Finish targets into their exact source IDs in execution order. */
export function targetSourceIds(target: WizardCollectTarget): readonly string[] {
  return target.kind === 'source' ? [target.sourceId] : target.sourceIds;
}

export interface CollectPicksServer {
  sources(): Promise<readonly Collectable[]>;
  /** Authoritative single-source lookup used to verify a pick missing from paginated `sources()` before resolving it. */
  source?(id: string): Promise<Collectable | null>;
  syncing(): Promise<boolean>;
  sync(body: { sourceId: string }): Promise<Pick<SyncResponse, 'items' | 'offline'>>;
  /** Whether the server refused because another refresh was running. */
  busy(error: unknown): boolean;
  /** Called after each one, so the window shows what came. */
  collected?(): Promise<unknown>;
  /** Called once a picked source ID succeeded (or is already collected/removed) so persisted picks can drop it. */
  onResolved?(sourceId: string): void;
  wait?(ms: number): Promise<void>;
}

/** How long to look for another refresh to end, a look every 1.5 seconds: ten minutes. */
const LOOKS = 400;

/**
 * Collects what was picked in setup and has never been collected, once setup closes before its last step has done it.
 * Syncs exclusively by explicit `sourceId`, waits for another running refresh, stops cleanly when offline, and notifies
 * `onResolved` only when a source genuinely completes or no longer needs collection.
 */
export async function collectPicks(server: CollectPicksServer, picks?: SetupSessionPicks): Promise<SyncResult[]> {
  if (picks && picks.sourceIds.length === 0) return [];
  const wait = server.wait ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  let looks = LOOKS;
  const idle = async (): Promise<boolean> => {
    while (await server.syncing().catch(() => false)) {
      if (looks-- <= 0) return false;
      await wait(1500);
    }
    return true;
  };
  if (!await idle()) {
    return [{
      sourceId: 'setup',
      sourceName: 'What you picked',
      status: 'error',
      fetched: 0,
      inserted: 0,
      error: 'Another refresh kept running, so collection did not start.',
    }];
  }
  const allSources = await server.sources();
  const byId = new Map(allSources.map(source => [source.id, source]));
  const targets: { sourceId: string; name: string }[] = [];
  if (picks) {
    for (const id of [...new Set(picks.sourceIds)]) {
      let row = byId.get(id);
      if (!row && server.source) {
        try {
          row = (await server.source(id)) ?? undefined;
        } catch {
          // Transient error verifying existence: retain pick unresolved instead of discarding it.
          continue;
        }
      }
      if (!row || !COLLECTABLE_CONNECTORS.includes(row.connectorId) || row.lastSyncedAt !== null) {
        server.onResolved?.(id);
        continue;
      }
      // Keep disabled, never-collected picks unresolved so pausing a source never discards pending setup work.
      if (!row.enabled) continue;
      targets.push({ sourceId: row.id, name: row.name });
    }
  } else {
    for (const row of allSources) {
      if (row.enabled && row.lastSyncedAt === null && COLLECTABLE_CONNECTORS.includes(row.connectorId)) {
        targets.push({ sourceId: row.id, name: row.name });
      }
    }
  }

  const results: SyncResult[] = [];
  let stopEarly = false;
  for (const target of targets) {
    if (stopEarly) break;
    for (;;) {
      try {
        const response = await server.sync({ sourceId: target.sourceId });
        const classified = classifySyncResponse(response);
        if (classified.status === 'offline') {
          stopEarly = true;
          results.push({
            sourceId: target.sourceId,
            sourceName: target.name,
            status: 'error',
            fetched: 0,
            inserted: classified.inserted,
            error: 'This computer appears to be offline. Collection will retry when back online.',
          });
        } else if (classified.status === 'done') {
          results.push(...response.items);
          server.onResolved?.(target.sourceId);
        } else if (response.items.length === 0) {
          results.push({
            sourceId: target.sourceId,
            sourceName: target.name,
            status: 'error',
            fetched: 0,
            inserted: 0,
            error: 'Could not collect right now.',
          });
        } else {
          results.push(...response.items);
        }
      } catch (error) {
        if (server.busy(error)) {
          if (looks-- > 0) {
            await wait(1500);
            if (await idle()) continue;
          }
          stopEarly = true;
          results.push({
            sourceId: target.sourceId,
            sourceName: target.name,
            status: 'error',
            fetched: 0,
            inserted: 0,
            error: 'Another refresh kept running, so collection did not finish.',
          });
        } else {
          results.push({
            sourceId: target.sourceId,
            sourceName: target.name,
            status: 'error',
            fetched: 0,
            inserted: 0,
            error: error instanceof Error && error.message ? error.message : 'Could not collect right now.',
          });
        }
      }
      break;
    }
    await server.collected?.().catch(() => {});
  }
  return results;
}
