import type { PlaybackPreferences, SilenceSpan } from './podcast-playback.js';
import { orderedChapters, PROBE_TRIES, type FileChapters } from './podcast-chapters.js';
import { EMPTY_CREDITS, NEW_EPISODE_MARGIN_MS, releaseNotice, type DiscoverySource } from './podcast-discovery.js';
import type { PodcastChapter, ReviewedMarkers, ShowCredits } from './types.js';
import type { DatabaseSync } from 'node:sqlite';
import type { PodcastEpisodeState, PodcastJob, PodcastJobKind, PodcastTranscript } from './podcast-types.js';

const episode = (r: Record<string, unknown>): PodcastEpisodeState => ({ itemId: String(r.item_id), position: Number(r.position), duration: Number(r.duration), completed: Boolean(r.completed), pinned: Boolean(r.pinned), file: r.file as string | null, bytes: Number(r.bytes), mime: r.mime as string | null, downloadedAt: r.downloaded_at as string | null, blocked: Boolean(r.blocked) });
const job = (r: Record<string, unknown>): PodcastJob => ({ title: String(r.title ?? ''), itemId: String(r.item_id), kind: r.kind as PodcastJobKind, state: r.state as PodcastJob['state'], error: r.error as string | null, token: r.token as string | null, leaseUntil: Number(r.lease_until), automatic: Boolean(r.automatic), ...(r.local_file ? { localDownloadOnly: true } : {}) });

/** Shares the library connection and its transactions; never opens a second database. */
export class PodcastStore {
  constructor(private readonly db: DatabaseSync) {}

  saveDiscovery(id: string, credits: ShowCredits) {
    this.db.prepare('UPDATE sources SET podcast_discovery = ? WHERE id = ?').run(JSON.stringify(credits), id);
  }
  hasShows(ids: string[]): boolean {
    const row = this.db.prepare("SELECT COUNT(*) AS n FROM sources WHERE connector_id = 'podcast' AND removed_at IS NULL AND id IN (SELECT value FROM json_each(?))").get(JSON.stringify(ids));
    return Number(row?.n) === ids.length;
  }
  discovery(id: string): ShowCredits {
    const raw = this.db.prepare('SELECT podcast_discovery FROM sources WHERE id = ?').get(id)?.podcast_discovery;
    return typeof raw === 'string' ? JSON.parse(raw) as ShowCredits : EMPTY_CREDITS;
  }
  /** Matching needs other shows' hosts and addresses. Their recommendation lists can stay on disk. */
  discoverySources(includeHosts: boolean): DiscoverySource[] {
    return this.db.prepare(`SELECT id, name, json_extract(config, '$.url') AS url,
      CASE WHEN ? THEN json_extract(podcast_discovery, '$.hosts') END AS hosts,
      (SELECT json_group_array(url) FROM podcast_feed_aliases WHERE source_id = sources.id) AS aliases FROM sources
      WHERE connector_id = 'podcast' AND removed_at IS NULL ORDER BY name COLLATE NOCASE, id`).all(Number(includeHosts)).map(row => ({
      id: String(row.id), name: String(row.name), url: String(row.url), aliases: JSON.parse(String(row.aliases)) as string[],
      hosts: row.hosts ? JSON.parse(String(row.hosts)) as ShowCredits['hosts'] : [],
    }));
  }
  rememberFeedAlias(id: string, url: string) {
    this.db.prepare('INSERT OR IGNORE INTO podcast_feed_aliases(url, source_id) VALUES (?, ?)').run(url, id);
  }
  notifyEnabled(id: string) {
    return this.db.prepare('SELECT podcast_notify FROM sources WHERE id = ?').get(id)?.podcast_notify === 1;
  }
  setNotify(id: string, enabled: boolean) {
    this.db.prepare('UPDATE sources SET podcast_notify = ? WHERE id = ?').run(Number(enabled), id);
  }
  /** Called inside commitSync. Updating an episode or losing the sync transaction cannot leave a release alert. */
  recordRelease(refresh: string, source: string, ids: readonly string[], lastRead: string, now: number) {
    if (!this.notifyEnabled(source)) return;
    this.db.prepare('DELETE FROM podcast_release_alerts WHERE created_at < ?').run(now - 86_400_000);
    this.db.prepare(`INSERT INTO podcast_release_alerts (refresh_id, source_id, created_at, episodes)
      SELECT ?, s.id, ?, COUNT(*) FROM sources s JOIN items i ON i.source_id = s.id
      WHERE i.id IN (SELECT value FROM json_each(?)) AND s.id = ? AND s.enabled = 1 AND s.removed_at IS NULL AND i.published_at BETWEEN ? AND ? GROUP BY s.id`)
      .run(refresh, now, JSON.stringify(ids), source, new Date(Date.parse(lastRead) - NEW_EPISODE_MARGIN_MS).toISOString(), new Date(now).toISOString());
  }
  finishReleases(refresh: string) {
    this.db.prepare('UPDATE podcast_release_alerts SET ready = 1 WHERE refresh_id = ?').run(refresh);
  }
  pendingRelease(now: number): string | undefined {
    const row = this.db.prepare('SELECT refresh_id FROM podcast_release_alerts WHERE ready = 1 AND created_at >= ? ORDER BY created_at, refresh_id LIMIT 1').get(now - 86_400_000);
    return row ? String(row.refresh_id) : undefined;
  }
  /** The caller claims all shows in one refresh in one write transaction, even when several processes share a library. */
  takeRelease(refresh: string) {
    const shows = this.db.prepare(`SELECT s.name, a.episodes FROM podcast_release_alerts a JOIN sources s ON s.id = a.source_id
      WHERE a.refresh_id = ? AND a.ready = 1 AND s.podcast_notify = 1 AND s.enabled = 1 AND s.removed_at IS NULL
      ORDER BY s.name COLLATE NOCASE, s.id`).all(refresh);
    this.db.prepare('DELETE FROM podcast_release_alerts WHERE refresh_id = ? AND ready = 1').run(refresh);
    return releaseNotice(shows.map(row => ({ name: String(row.name), count: Number(row.episodes) })));
  }
  playbackOverrides(id: string): Partial<PlaybackPreferences> {
    const raw = this.db.prepare('SELECT podcast_playback FROM sources WHERE id = ?').get(id)?.podcast_playback;
    return typeof raw === 'string' ? JSON.parse(raw) : {};
  }
  setPlaybackOverrides(id: string, settings: Partial<PlaybackPreferences>) {
    this.db.prepare('UPDATE sources SET podcast_playback = ? WHERE id = ?').run(Object.keys(settings).length ? JSON.stringify(settings) : null, id);
  }
  queueSilences(sourceId: string, itemId: string | null = null) {
    this.db.prepare(`INSERT OR IGNORE INTO podcast_silences(item_id, file)
      SELECT p.item_id, p.file FROM podcast_episodes p JOIN items i ON i.id = p.item_id
      WHERE i.source_id = ? AND p.file IS NOT NULL AND (? IS NULL OR p.item_id = ?)`).run(sourceId, itemId, itemId);
  }
  cancelPendingSilences(sourceId: string) {
    this.db.prepare('DELETE FROM podcast_silences WHERE spans IS NULL AND item_id IN (SELECT id FROM items WHERE source_id = ?)').run(sourceId);
  }
  silenceResult(id: string, file: string): { spans: SilenceSpan[] | null; failed: boolean } {
    const row = this.db.prepare('SELECT spans, failed FROM podcast_silences WHERE item_id = ? AND file = ?').get(id, file);
    return { spans: typeof row?.spans === 'string' ? JSON.parse(row.spans) : null, failed: Boolean(row?.failed) };
  }
  hasPendingSilences(now: number) {
    return Boolean(this.db.prepare('SELECT 1 FROM podcast_silences WHERE spans IS NULL AND failed = 0 AND (token IS NULL OR lease_until <= ?) LIMIT 1').get(now));
  }
  /** Called inside an immediate transaction. Only one scan in the library runs at a time, including across processes. */
  claimSilences(token: string, now: number, until: number): string | null {
    const row = this.db.prepare(`UPDATE podcast_silences SET token = ?, lease_until = ? WHERE item_id = (
      SELECT item_id FROM podcast_silences WHERE spans IS NULL AND failed = 0 AND (token IS NULL OR lease_until <= ?)
      AND NOT EXISTS (SELECT 1 FROM podcast_silences WHERE token IS NOT NULL AND lease_until > ?)
      ORDER BY rowid LIMIT 1) RETURNING file`).get(token, until, now, now);
    return typeof row?.file === 'string' ? row.file : null;
  }
  ownsSilences(token: string) { return Boolean(this.db.prepare('SELECT 1 FROM podcast_silences WHERE token = ?').get(token)); }
  finishSilences(token: string, spans: SilenceSpan[] | null) {
    this.db.prepare('UPDATE podcast_silences SET spans = ?, failed = ?, token = NULL, lease_until = NULL WHERE token = ?').run(spans === null ? null : JSON.stringify(spans), Number(spans === null), token);
  }
  releaseSilences(token: string) { this.db.prepare('UPDATE podcast_silences SET token = NULL, lease_until = NULL WHERE token = ?').run(token); }
  state(id: string): PodcastEpisodeState {
    const row = this.db.prepare('SELECT * FROM podcast_episodes WHERE item_id = ?').get(id);
    return row ? episode(row) : { itemId: id, position: 0, duration: 0, completed: false, pinned: false, file: null, bytes: 0, mime: null, downloadedAt: null, blocked: false };
  }
  ensure(id: string) { this.db.prepare('INSERT OR IGNORE INTO podcast_episodes(item_id) VALUES(?)').run(id); }
  markerState(id: string, file: string | null = null): { revision: string | null; batches: ReviewedMarkers[] } {
    const value = this.db.prepare('SELECT reviewed_markers FROM podcast_episodes WHERE item_id = ? AND (? IS NULL OR file = ?)').get(id, file, file)?.reviewed_markers;
    return typeof value === 'string' ? JSON.parse(value) : { revision: null, batches: [] };
  }
  setMarkers(id: string, revision: string, batches: ReviewedMarkers[]) {
    this.db.prepare('UPDATE podcast_episodes SET reviewed_markers = ? WHERE item_id = ?').run(JSON.stringify({ revision, batches }), id);
  }
  upNext() {
    // `download` is a waiting or running download job, and `automatic` whether only the schedule would run it.
    return this.db.prepare(`SELECT p.item_id, p.file, i.title, s.name, d.automatic AS automatic, d.local_file AS local_file, d.item_id AS download
      FROM podcast_episodes p JOIN items i ON i.id = p.item_id JOIN sources s ON s.id = i.source_id
      LEFT JOIN podcast_jobs d ON d.item_id = p.item_id AND d.kind = 'download' AND d.state IN ('queued', 'running')
      WHERE p.queue_position IS NOT NULL ORDER BY p.queue_position, p.item_id`).all().map(row => ({
        id: String(row.item_id), title: String(row.title), sourceName: String(row.name), file: row.file as string | null,
        download: row.download === null ? null : { automatic: Number(row.automatic) === 1 && row.local_file === null },
      }));
  }
  recentlyPlayed(limit = 20) {
    return this.db.prepare(`SELECT p.item_id, i.source_id, s.name AS source_name, i.title,
      p.position, p.duration, p.completed, p.progress_at, p.file
      FROM podcast_episodes p
      JOIN items i ON i.id = p.item_id
      JOIN sources s ON s.id = i.source_id
      WHERE p.progress_at IS NOT NULL AND (p.position > 0 OR p.completed = 1)
      ORDER BY p.progress_at DESC, p.item_id
      LIMIT ?`).all(limit).map(row => ({
        id: String(row.item_id),
        sourceId: String(row.source_id),
        sourceName: String(row.source_name),
        title: String(row.title),
        position: Number(row.position),
        duration: Number(row.duration),
        completed: Boolean(row.completed),
        playedAt: String(row.progress_at),
        file: row.file as string | null,
      }));
  }
  /** Called in a transaction. Only changed positions advance the device change sequence. */
  setUpNext(ids: readonly string[], now: string, removed?: string, clearOthers = false) {
    if (clearOthers) {
      if (ids.length === 0) {
        this.db.prepare('UPDATE podcast_episodes SET queue_position = NULL WHERE queue_position IS NOT NULL').run();
      } else {
        this.db.prepare(`UPDATE podcast_episodes SET queue_position = NULL WHERE queue_position IS NOT NULL AND item_id NOT IN (${ids.map(() => '?').join(', ')})`).run(...ids);
      }
    } else if (removed) {
      this.db.prepare('UPDATE podcast_episodes SET queue_position = NULL WHERE item_id = ? AND queue_position IS NOT NULL').run(removed);
    }
    const set = this.db.prepare(`UPDATE podcast_episodes SET queue_added_at = CASE WHEN queue_position IS NULL THEN ? ELSE queue_added_at END,
      queue_position = ? WHERE item_id = ? AND queue_position IS NOT ?`);
    for (const [index, id] of ids.entries()) set.run(now, index + 1, id, index + 1);
  }
  /** Where an episode was at `at`, unless something changed it later. `at` is an ISO time in one format. */
  progress(id: string, position: number, duration: number, completed: boolean, at: string) {
    this.ensure(id);
    // A delayed finish from a phone must not take a newly requeued episode off the list.
    this.db.prepare(`UPDATE podcast_episodes SET position = ?, duration = ?, completed = ?, progress_at = ?,
      queue_position = CASE WHEN ? AND queue_added_at <= ? AND (progress_at IS NULL OR progress_at < ? OR completed = 0)
        THEN NULL ELSE queue_position END WHERE item_id = ? AND (progress_at IS NULL OR progress_at <= ?)`)
      .run(position, duration, Number(completed), at, Number(completed), at, at, id, at);
  }
  pin(id: string, value: boolean) { this.ensure(id); this.db.prepare('UPDATE podcast_episodes SET pinned = ? WHERE item_id = ?').run(Number(value), id); }
  file(id: string, file: string, bytes: number, mime: string, now: string) {
    this.ensure(id);
    this.db.prepare('UPDATE podcast_episodes SET file = ?, bytes = ?, mime = ?, downloaded_at = ?, blocked = 0 WHERE item_id = ?').run(file, bytes, mime, now, id);
  }
  forgetFile(id: string) {
    this.ensure(id);
    this.db.prepare('UPDATE podcast_episodes SET file = NULL, bytes = 0, mime = NULL, downloaded_at = NULL, pinned = 0, blocked = 1 WHERE item_id = ?').run(id);
  }
  /** Every downloaded file's bytes, for the whole library's ceiling. */
  downloadedBytes(): number {
    return Number(this.db.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM podcast_episodes WHERE file IS NOT NULL').get()!.n);
  }
  files(sourceId: string) {
    return this.db.prepare('SELECT p.*, i.is_saved FROM podcast_episodes p JOIN items i ON i.id = p.item_id WHERE i.source_id = ? AND p.file IS NOT NULL ORDER BY p.downloaded_at, p.item_id').all(sourceId).map(row => ({ ...episode(row), saved: Boolean(row.is_saved) }));
  }
  transcript(id: string): PodcastTranscript | null {
    const row = this.db.prepare('SELECT body FROM podcast_transcripts WHERE item_id = ?').get(id);
    return row ? JSON.parse(String(row.body)) as PodcastTranscript : null;
  }
  /** A download has a fresh private media name, even if the publisher serves the same URL again. */
  transcriptFile(id: string): string | null {
    const row = this.db.prepare('SELECT audio_file FROM podcast_transcripts WHERE item_id = ?').get(id);
    return typeof row?.audio_file === 'string' ? row.audio_file : null;
  }
  chapters(id: string, url?: string): PodcastChapter[] {
    const row = this.db.prepare('SELECT body FROM podcast_chapters WHERE item_id = ? AND publisher_url IS ?').get(id, url ?? null);
    return row ? orderedChapters(JSON.parse(String(row.body))) : [];
  }
  setChapters(id: string, chapters: PodcastChapter[], url?: string) {
    this.db.prepare(`INSERT INTO podcast_chapters(item_id, body, publisher_url) VALUES(?, ?, ?)
      ON CONFLICT(item_id) DO UPDATE SET body = excluded.body, publisher_url = excluded.publisher_url
      WHERE body IS NOT excluded.body OR publisher_url IS NOT excluded.publisher_url`).run(id, JSON.stringify(chapters), url ?? null);
  }
  generatedChapters(id: string): PodcastChapter[] {
    const row = this.db.prepare("SELECT body FROM podcast_chapters WHERE item_id = ? AND publisher_url = 'agent'").get(id);
    return row ? orderedChapters(JSON.parse(String(row.body))) : [];
  }
  setGeneratedChapters(id: string, chapters: PodcastChapter[]) {
    this.db.prepare(`INSERT INTO podcast_chapters(item_id, body, publisher_url) VALUES(?, ?, 'agent')
      ON CONFLICT(item_id) DO UPDATE SET body = excluded.body, publisher_url = 'agent'
      WHERE publisher_url IS NULL OR publisher_url = 'agent'`).run(id, JSON.stringify(chapters));
  }
  clearGeneratedChapters(id: string) {
    this.db.prepare("DELETE FROM podcast_chapters WHERE item_id = ? AND publisher_url = 'agent'").run(id);
  }
  fileChapters(id: string, file: string): FileChapters | null {
    const row = this.db.prepare('SELECT embedded_chapters FROM podcast_episodes WHERE item_id = ? AND file = ?').get(id, file);
    return typeof row?.embedded_chapters === 'string' ? JSON.parse(row.embedded_chapters) : null;
  }
  /** A download never probed, or one whose probe failed under another program or more than a day ago, a few times at most. */
  claimChapterFile(token: string, now: number, until: number, program: string): { id: string; file: string } | null {
    const pending = `file IS NOT NULL AND (embedded_chapters IS NULL OR (json_extract(embedded_chapters, '$.failed') IS NOT NULL
      AND (json_extract(embedded_chapters, '$.failed.program') IS NOT ? OR (json_extract(embedded_chapters, '$.failed.tries') < ${PROBE_TRIES}
      AND json_extract(embedded_chapters, '$.failed.at') <= ?)))) AND (chapter_lease_until IS NULL OR chapter_lease_until <= ?)`;
    const retry = now - 86_400_000;
    if (!this.db.prepare(`SELECT 1 FROM podcast_episodes WHERE ${pending} LIMIT 1`).get(program, retry, now)) return null;
    // The single write chooses and leases the same download, including when another process is running.
    const row = this.db.prepare(`UPDATE podcast_episodes SET chapter_token = ?, chapter_lease_until = ? WHERE item_id = (
      SELECT item_id FROM podcast_episodes WHERE ${pending}
      AND NOT EXISTS (SELECT 1 FROM podcast_episodes WHERE chapter_token IS NOT NULL AND chapter_lease_until > ?)
      ORDER BY rowid LIMIT 1) RETURNING item_id, file`).get(token, until, program, retry, now, now);
    return typeof row?.file === 'string' ? { id: String(row.item_id), file: row.file } : null;
  }
  finishChapterFile(token: string, result: FileChapters | null) {
    this.db.prepare(`UPDATE podcast_episodes SET embedded_chapters = ?, chapter_token = NULL, chapter_lease_until = NULL
      WHERE chapter_token = ?`).run(result === null ? null : JSON.stringify(result), token);
  }
  setTranscript(id: string, value: PodcastTranscript, audioFile: string | null = null) {
    this.db.prepare('INSERT INTO podcast_transcripts(item_id, body, words, audio_file) VALUES(?, ?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET body = excluded.body, words = excluded.words, audio_file = excluded.audio_file').run(id, JSON.stringify(value), value.segments.map(segment => segment.text).join('\n'), audioFile);
  }
  removeTranscript(id: string) { this.db.prepare('DELETE FROM podcast_transcripts WHERE item_id = ?').run(id); }
  transcriptCount(sourceId: string): number { return Number(this.db.prepare('SELECT COUNT(*) AS n FROM podcast_transcripts t JOIN items i ON i.id = t.item_id WHERE i.source_id = ?').get(sourceId)!.n); }
  /** A batch reads only existing audio without a transcript, respecting a deliberate removal and pending jobs. */
  *missingTranscripts(sourceId: string) {
    const rows = this.db.prepare(`SELECT p.item_id, p.file FROM podcast_episodes p JOIN items i ON i.id = p.item_id
      WHERE i.source_id = ? AND p.file IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM podcast_transcripts t WHERE t.item_id = p.item_id)
        AND NOT EXISTS (SELECT 1 FROM library_settings s WHERE s.key = 'podcast.noTranscript.' || p.item_id)
        AND NOT EXISTS (SELECT 1 FROM podcast_jobs j WHERE j.item_id = p.item_id AND j.kind = 'transcript' AND j.state IN ('queued','running'))
      ORDER BY p.downloaded_at DESC, p.item_id`).iterate(sourceId);
    for (const row of rows) yield { id: String(row.item_id), file: String(row.file) };
  }
  activeJobCount(): number {
    return Number(this.db.prepare("SELECT COUNT(*) AS n FROM podcast_jobs WHERE state IN ('queued', 'running')").get()!.n);
  }
  jobs(sourceId?: string): PodcastJob[] {
    return this.db.prepare(`SELECT j.*, i.title FROM podcast_jobs j JOIN items i ON i.id = j.item_id ${sourceId ? 'WHERE i.source_id = ?' : ''} ORDER BY j.rowid`).all(...(sourceId ? [sourceId] : [])).map(job);
  }
  enqueue(id: string, kind: PodcastJobKind, automatic: boolean, localFile: string | null = null) {
    if (!automatic) this.db.prepare("UPDATE podcast_jobs SET automatic = 0 WHERE item_id = ? AND kind = ? AND state = 'queued'").run(id, kind);
    this.db.prepare(`INSERT INTO podcast_jobs(item_id, kind, state, automatic, local_file) VALUES(?, ?, 'queued', ?, ?)
      ON CONFLICT(item_id, kind) DO UPDATE SET state = 'queued', error = NULL, token = NULL, lease_until = 0, automatic = excluded.automatic, local_file = excluded.local_file
      WHERE podcast_jobs.state NOT IN ('queued', 'running')`).run(id, kind, Number(automatic), localFile);
  }
  /**
   * The next job in one lane, downloads or transcripts. Each lane runs one job at a time for the whole library, across
   * server, scheduler, and CLI processes, so a long transcription never holds up a download. What a person asked for goes
   * before what's automatic, and a transcript waits while its own episode's download is queued or running.
   */
  claim(token: string, now: number, automatic: boolean, lane: PodcastJobKind): (PodcastJob & { localFile: string | null }) | null {
    const row = this.db.prepare(`UPDATE podcast_jobs SET state = 'running', token = ?, lease_until = ? WHERE rowid = (
      SELECT rowid FROM podcast_jobs j WHERE j.kind = ? AND (j.state = 'queued' OR (j.state = 'running' AND j.lease_until < ?)) AND (j.automatic = 0 OR j.local_file IS NOT NULL OR ? = 1)
        AND NOT (j.kind = 'transcript' AND EXISTS(SELECT 1 FROM podcast_jobs d WHERE d.item_id = j.item_id AND d.kind = 'download' AND d.state IN ('queued', 'running')))
      ORDER BY j.automatic, j.rowid LIMIT 1
    ) AND NOT EXISTS(SELECT 1 FROM podcast_jobs WHERE kind = ? AND state = 'running' AND lease_until >= ?) RETURNING *`).get(token, now + 120000, lane, now, Number(automatic), lane, now);
    return row ? { ...job(row), localFile: row.local_file as string | null } : null;
  }
  heartbeat(token: string, now: number): boolean { return this.db.prepare("UPDATE podcast_jobs SET lease_until = ? WHERE token = ? AND state = 'running'").run(now + 120000, token).changes > 0; }
  owns(token: string) { return Boolean(this.db.prepare("SELECT 1 FROM podcast_jobs WHERE token = ? AND state = 'running'").get(token)); }
  /** Current persisted automatic flag for a running lease so promoting a running job takes effect immediately on heartbeats. */
  isAutomatic(token: string): boolean {
    const row = this.db.prepare("SELECT automatic FROM podcast_jobs WHERE token = ? AND state = 'running'").get(token) as { automatic?: unknown } | undefined;
    return Boolean(row?.automatic);
  }
  finish(token: string, error: string | null) { this.db.prepare("UPDATE podcast_jobs SET state = ?, error = ?, token = NULL, lease_until = 0 WHERE token = ? AND state = 'running'").run(error ? 'error' : 'complete', error, token); }
  cancel(id: string) { this.db.prepare("UPDATE podcast_jobs SET state = 'cancelled', token = NULL, lease_until = 0 WHERE item_id = ? AND state IN ('queued', 'running')").run(id); }
  cancelKind(id: string, kind: PodcastJobKind) { this.db.prepare("UPDATE podcast_jobs SET state = 'cancelled', token = NULL, lease_until = 0 WHERE item_id = ? AND kind = ? AND state IN ('queued', 'running')").run(id, kind); }
  /** Promotes an automatic/policy job to an explicit user request so changing defaults does not cancel it. */
  promoteManual(id: string, kind: PodcastJobKind) { this.db.prepare("UPDATE podcast_jobs SET automatic = 0 WHERE item_id = ? AND kind = ? AND state IN ('queued', 'running')").run(id, kind); }
  cancelAutomatic(sourceId: string, kind?: PodcastJobKind) {
    if (kind) {
      this.db.prepare("UPDATE podcast_jobs SET state = 'cancelled', token = NULL, lease_until = 0 WHERE automatic = 1 AND local_file IS NULL AND kind = ? AND state IN ('queued', 'running') AND item_id IN (SELECT id FROM items WHERE source_id = ?)").run(kind, sourceId);
    } else {
      this.db.prepare("UPDATE podcast_jobs SET state = 'cancelled', token = NULL, lease_until = 0 WHERE automatic = 1 AND local_file IS NULL AND state IN ('queued', 'running') AND item_id IN (SELECT id FROM items WHERE source_id = ?)").run(sourceId);
    }
  }
  release(token: string) { this.db.prepare("UPDATE podcast_jobs SET state = 'queued', token = NULL, lease_until = 0 WHERE token = ? AND state = 'running'").run(token); }
  referencedFiles(): Set<string> { return new Set(this.db.prepare('SELECT file FROM podcast_episodes WHERE file IS NOT NULL').all().map(row => String(row.file))); }
  garbage(): string[] { return this.db.prepare('SELECT file FROM podcast_garbage').all().map(row => String(row.file)); }
  cleared(file: string) { this.db.prepare('DELETE FROM podcast_garbage WHERE file = ?').run(file); }
}
