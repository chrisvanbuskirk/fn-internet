import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import { z } from 'zod';
import { afterField, listPosition } from './item-position.js';
import { COLLECTION_REASONS, COLLECTION_SECTIONS, type CollectionCounts, type CollectionEvent, type CollectionPage,
  type CollectionReason, type CollectionRun, type RefreshStartedBy } from './types.js';

const section = z.enum(COLLECTION_SECTIONS);
const reasonCode = z.enum(COLLECTION_REASONS);
const scopeCode = z.enum(['due', 'all', 'source', 'x', 'rss', 'podcast', 'youtube', 'bluesky', 'mastodon', 'site']);
const startedByCode = z.enum(['schedule', 'app', 'device', 'agent', 'cli']);
const KEEP_MS = 30 * 86_400_000;

export function collectionCounts(found = 0): CollectionCounts {
  return { found, inserted: 0, existing: 0, passed: 0, removed: 0, outsideRetention: 0, excluded: 0 };
}

export const collectionQuery = z.strictObject({
  sourceId: z.string().min(1).max(200).optional(),
  runId: z.uuid().optional(),
  limit: z.number().int().min(1).max(100).default(20),
  after: afterField,
});

export function collectionRun(by: RefreshStartedBy, scope: CollectionRun['scope'], at: number): CollectionRun {
  return { id: randomUUID(), startedBy: by, scope, startedAt: new Date(at).toISOString() };
}

/** The shared X request uses an empty storage key. Each person's source has its own library ID. */
export class CollectionLog {
  private readonly add: StatementSync;
  private readonly markStarted: StatementSync;
  private readonly markFinished: StatementSync;

  constructor(private readonly db: DatabaseSync) {
    this.add = db.prepare(`INSERT INTO collection_events(id,run_id,source_id,section,started_by,scope,started_at,reason)
      VALUES (?,?,?,?,?,?,?,'planned') ON CONFLICT(run_id,source_id) DO NOTHING`);
    this.markStarted = db.prepare("UPDATE collection_events SET reason='started' WHERE run_id=? AND source_id=?");
    this.markFinished = db.prepare(`UPDATE collection_events SET reason=?, finished_at=?, found=?, inserted=?, existing=?,
      passed=?, removed=?, outside_retention=?, excluded=? WHERE run_id=? AND source_id=?`);
  }

  /** Plan together before fetching. If collection stops abruptly, the last recorded stage remains readable. */
  plan(run: CollectionRun, targets: readonly { id: string; connectorId: string }[]): void {
    const cutoff = new Date(Date.parse(run.startedAt) - KEEP_MS).toISOString();
    this.db.prepare('DELETE FROM collection_events WHERE started_at < ?').run(cutoff);
    for (const target of targets) {
      const kind = section.safeParse(target.connectorId).data ?? 'other';
      this.add.run(randomUUID(), run.id, target.id, kind, run.startedBy, run.scope, run.startedAt);
    }
  }

  started(runId: string, sourceId: string): void {
    this.markStarted.run(runId, sourceId);
  }

  finish(runId: string, sourceId: string, reason: CollectionReason, at: number, counts = collectionCounts()): void {
    this.markFinished.run(reason, new Date(at).toISOString(), counts.found, counts.inserted, counts.existing,
      counts.passed, counts.removed, counts.outsideRetention, counts.excluded, runId, sourceId);
  }

  read(query: z.output<typeof collectionQuery>, now: number, readable?: readonly string[], siteSourceIds?: readonly string[]): CollectionPage {
    const where = ['started_at >= ?'];
    const values: SQLInputValue[] = [new Date(now - KEEP_MS).toISOString()];
    if (readable) {
      const kinds = readable.filter(id => id !== 'site');
      const sites = siteSourceIds ?? [];
      if (!kinds.length && !sites.length) return { items: [], nextAfter: null };
      if (kinds.length && sites.length) {
        where.push(`(section IN (${kinds.map(() => '?').join(',')}) OR (section = 'site' AND source_id IN (${sites.map(() => '?').join(',')})))`);
        values.push(...kinds, ...sites);
      } else if (kinds.length) {
        where.push(`section IN (${kinds.map(() => '?').join(',')})`);
        values.push(...kinds);
      } else {
        where.push(`(section = 'site' AND source_id IN (${sites.map(() => '?').join(',')}))`);
        values.push(...sites);
      }
    }
    if (query.sourceId !== undefined) {
      where.push('source_id=?');
      values.push(query.sourceId);
    }
    if (query.runId !== undefined) {
      where.push('run_id=?');
      values.push(query.runId);
    }
    if (query.after) {
      where.push('(started_at < ? OR (started_at = ? AND id > ?))');
      values.push(query.after.at, query.after.at, query.after.id);
    }
    const rows = this.db.prepare(`SELECT * FROM collection_events WHERE ${where.join(' AND ')}
      ORDER BY started_at DESC, id LIMIT ?`).all(...values, query.limit + 1);
    const page = rows.slice(0, query.limit);
    // A newer version of the app may have written a code this one doesn't know, as after going back to an earlier build.
    // That row is left out, rather than the whole page failing, and the page still carries on after it.
    const items = page.flatMap((row): CollectionEvent[] => {
      const kind = section.safeParse(row.section), scope = scopeCode.safeParse(row.scope);
      const by = startedByCode.safeParse(row.started_by), reason = reasonCode.safeParse(row.reason);
      if (!kind.success || !scope.success || !by.success || !reason.success) return [];
      return [{
        id: String(row.id), runId: String(row.run_id), sourceId: row.source_id ? String(row.source_id) : null,
        section: kind.data, scope: scope.data, startedBy: by.data,
        startedAt: String(row.started_at), finishedAt: row.finished_at === null ? null : String(row.finished_at),
        reason: reason.data, found: Number(row.found), inserted: Number(row.inserted), existing: Number(row.existing),
        passed: Number(row.passed), removed: Number(row.removed), outsideRetention: Number(row.outside_retention), excluded: Number(row.excluded),
      }];
    });
    const last = page.at(-1);
    return { items, nextAfter: last && rows.length > query.limit ? listPosition(String(last.started_at), String(last.id)) : null };
  }

  /** Only the human interface resolves source names. */
  names(items: readonly CollectionEvent[]): Record<string, string> {
    const ids = [...new Set(items.flatMap(item => item.sourceId ? [item.sourceId] : []))];
    if (!ids.length) return {};
    const rows = this.db.prepare(`SELECT id, name FROM sources WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    return Object.fromEntries(rows.map(row => [String(row.id), String(row.name)]));
  }
}
