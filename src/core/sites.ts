import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Site, SiteState } from './types.js';

const STATES: readonly SiteState[] = ['unchecked', 'signed_in', 'needs_sign_in', 'challenge'];

function siteFromRow(row: Record<string, unknown>): Site {
  const state = STATES.find(known => known === row.state) ?? 'unchecked';
  return {
    id: String(row.id), host: String(row.host), name: String(row.name), signInUrl: String(row.sign_in_url),
    searchUrl: row.search_url === null || row.search_url === undefined ? null : String(row.search_url),
    recipe: String(row.recipe), state, shared: Boolean(row.share_text),
    checkedAt: row.checked_at === null ? null : String(row.checked_at), addedAt: String(row.added_at),
  };
}

/**
 * The sites a person signs in to, as the library keeps them. A site's sign-in is never here: it's in the app's Chrome
 * profile, outside the library. Its sections are sources whose connector is `site`, found by their address's host.
 */
export class SiteRecords {
  constructor(private readonly db: DatabaseSync) {}

  list(): Site[] {
    return this.db.prepare('SELECT * FROM sites ORDER BY name COLLATE NOCASE, host').all().map(siteFromRow);
  }

  find(id: string): Site | null {
    const row = this.db.prepare('SELECT * FROM sites WHERE id = ?').get(id);
    return row ? siteFromRow(row) : null;
  }

  byHost(host: string): Site | null {
    const row = this.db.prepare('SELECT * FROM sites WHERE host = ?').get(host);
    return row ? siteFromRow(row) : null;
  }

  add(input: { host: string; name: string; signInUrl: string; recipe: string; now: string }): Site {
    const id = randomUUID();
    this.db.prepare('INSERT INTO sites(id, host, name, sign_in_url, recipe, added_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, input.host, input.name, input.signInUrl, input.recipe, input.now);
    return this.find(id)!;
  }

  /** Updates a site's display name, sign-in address, search address template, or whether the on-board agent may read its articles. */
  update(id: string, patch: { name?: string | undefined; signInUrl?: string | undefined; searchUrl?: string | null | undefined; shared?: boolean | undefined }): Site {
    const current = this.find(id);
    if (!current) throw new Error('Site not found.');
    const nextName = patch.name ?? current.name;
    const nextSignIn = patch.signInUrl ?? current.signInUrl;
    const nextSearchUrl = patch.searchUrl === undefined ? current.searchUrl : patch.searchUrl;
    const nextShared = patch.shared === undefined ? current.shared : patch.shared;
    this.db.prepare('UPDATE sites SET name = ?, sign_in_url = ?, search_url = ?, share_text = ? WHERE id = ?')
      .run(nextName, nextSignIn, nextSearchUrl, Number(nextShared), id);
    return this.find(id)!;
  }

  /** Saves an auto-discovered search template when none is set yet. */
  setSearchUrl(id: string, searchUrl: string | null): void {
    this.db.prepare('UPDATE sites SET search_url = ? WHERE id = ?').run(searchUrl, id);
  }

  /** Removes a site record. Its sections and browser sign-in are cleared beside this by the service. */
  remove(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM sites WHERE id = ?').run(id).changes) > 0;
  }

  /** Hosts of sites the person explicitly shared with the on-board agent. */
  sharedHosts(): Set<string> {
    return new Set(this.db.prepare('SELECT host FROM sites WHERE share_text = 1').all().map(row => String(row.host).toLowerCase()));
  }

  /** What a collection learned about the sign-in, or that a person has just had the sign-in window open. */
  setState(id: string, state: SiteState, now: string): void {
    this.db.prepare('UPDATE sites SET state = ?, checked_at = ? WHERE id = ?').run(state, now, id);
  }

  /** A collection ran and learned nothing new about the sign-in. */
  checked(id: string, now: string): void {
    this.db.prepare('UPDATE sites SET checked_at = ? WHERE id = ?').run(now, id);
  }

  /**
   * Whether the library already knows an article on a site by this address, in any of that site's sections: it holds
   * it, a person removed it, or a collection passed it over. The address carries the host, so sites can't collide.
   */
  seen(externalId: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM items i JOIN sources s ON s.id = i.source_id WHERE s.connector_id = 'site' AND i.external_id = ?
      UNION ALL SELECT 1 FROM removed_items r JOIN sources s ON s.id = r.source_id WHERE s.connector_id = 'site' AND r.external_id = ?
      UNION ALL SELECT 1 FROM passed_items p JOIN sources s ON s.id = p.source_id WHERE s.connector_id = 'site' AND p.external_id = ? LIMIT 1`)
      .get(externalId, externalId, externalId));
  }
}
