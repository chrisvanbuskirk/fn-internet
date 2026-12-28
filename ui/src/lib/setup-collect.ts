import { plural } from './format.ts';
import type { PublicSource, SyncResponse, SyncResult } from './types.ts';

/** One thing setup collects: a source by itself, or everyone added on Bluesky or Mastodon at once. */
export type WizardCollectTarget =
  | { id: string; kind: 'source'; sourceId: string; name: string }
  | { id: string; kind: 'section'; section: 'bluesky' | 'mastodon'; name: string };

type Collectable = Pick<PublicSource, 'id' | 'name' | 'connectorId' | 'enabled' | 'lastSyncedAt'>;

const ONE_BY_ONE: readonly string[] = ['rss', 'podcast', 'youtube'];

/** What to collect for the sources `wanted` picks out, in the order setup shows it. Never X, which can cost money. */
export function collectTargets(
  sources: readonly Collectable[],
  wanted: (source: Collectable) => boolean,
  atLeast: { bluesky: number; mastodon: number } = { bluesky: 0, mastodon: 0 },
): WizardCollectTarget[] {
  const picked = sources.filter(source => source.enabled && wanted(source));
  const targets: WizardCollectTarget[] = picked.filter(source => ONE_BY_ONE.includes(source.connectorId))
    .map(source => ({ id: `source:${source.id}`, kind: 'source', sourceId: source.id, name: source.name }));
  for (const [section, name] of [['bluesky', 'Bluesky'], ['mastodon', 'Mastodon']] as const) {
    const people = Math.max(atLeast[section], picked.filter(source => source.connectorId === section).length);
    if (people) targets.push({ id: `section:${section}`, kind: 'section', section, name: `${plural(people, 'person', 'people')} on ${name}` });
  }
  return targets;
}

export interface CollectPicksServer {
  sources(): Promise<readonly Collectable[]>;
  syncing(): Promise<boolean>;
  sync(body: { sourceId: string } | { section: string }): Promise<Pick<SyncResponse, 'items'>>;
  /** Whether the server refused because another refresh was running. */
  busy(error: unknown): boolean;
  /** Called after each one, so the window shows what came. */
  collected?(): Promise<unknown>;
  wait?(ms: number): Promise<void>;
}

/** How long to look for another refresh to end, a look every 1.5 seconds: ten minutes. */
const LOOKS = 400;

/**
 * Collects what was picked in setup and has never been collected, once setup closes before its last step has done it.
 * Refreshes run one at a time on the server, so this waits for one that's running, which may be collecting the same
 * sources, and reads what's left after it. One that fails doesn't stop the rest. The next refresh tries it again.
 */
export async function collectPicks(server: CollectPicksServer): Promise<SyncResult[]> {
  const wait = server.wait ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  let looks = LOOKS;
  const idle = async (): Promise<boolean> => {
    while (await server.syncing().catch(() => false)) {
      if (looks-- <= 0) return false;
      await wait(1500);
    }
    return true;
  };
  if (!await idle()) return [];
  const results: SyncResult[] = [];
  for (const target of collectTargets(await server.sources(), source => source.lastSyncedAt === null)) {
    const body = target.kind === 'source' ? { sourceId: target.sourceId } : { section: target.section };
    for (;;) {
      try {
        results.push(...(await server.sync(body)).items);
      } catch (error) {
        if (server.busy(error) && looks-- > 0) {
          await wait(1500);
          if (await idle()) continue;
        }
      }
      break;
    }
    await server.collected?.().catch(() => {});
  }
  return results;
}
