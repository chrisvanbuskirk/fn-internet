import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { after } from 'node:test';
import { z } from 'zod/v4';
import { listBackups } from '../dist/core/backups.js';
import { InternetService } from '../dist/core/service.js';
import { OLDEST_UPGRADABLE, SCHEMA_VERSION, STEPS } from '../dist/core/schema.js';
import { UPGRADE_BACKUPS_KEPT } from '../dist/core/store.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

const FILE = 'fn-internet.sqlite';
/** Schemas a real library has been at, as definitions only. A new one goes here whenever a version ships to one. */
const OLD = [25, 26, 27, 28, 30, 31, 38, 39, 40, 41, 44, 45, 46, 47];
/** Schemas from while the app was being built, before its first release. Their steps are gone, so they're refused. */
const TOO_OLD = [13, 22];
const connectors = ['rss', 'x', 'bluesky'].map(id => ({ id, name: id, description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [] }) }));
const STORIES = ['The lighthouse keeper', 'A harbor at dusk', 'Notes on tide tables', 'The ferry timetable'];

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A library as an older version left it: that version's schema, filled with synthetic sources and items. */
function oldLibrary(_t, version) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), `li-upgrade-${version}-`)));
  tempDirs.push(dir);
  const db = new DatabaseSync(join(dir, FILE));
  db.exec(readFileSync(new URL(`./fixtures/schema-${version}.sql`, import.meta.url), 'utf8'));
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, version);
  // From 28 a library always has its change sequence's one row, which the triggers below count on.
  if (version >= 28) db.exec('INSERT INTO library_changes(id, seq, horizon) VALUES (1, 0, 0)');
  const source =db.prepare('INSERT INTO sources(id, connector_id, name, config, enabled, weight, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  source.run('site', 'rss', 'A Website', '{"url":"https://example.com/feed"}', 1, 5, '2026-10-01T00:00:00.000Z');
  source.run('quiet', 'rss', 'A Paused Website', '{"url":"https://example.org/feed"}', 0, 1, '2026-10-01T00:00:00.000Z');
  source.run('person', 'x', 'Ada Example', '{"username":"ada_example","limit":10}', 1, 1, '2026-10-01T00:00:00.000Z');
  const item = db.prepare('INSERT INTO items(id, source_id, external_id, url, title, summary, published_at, fetched_at, kind, is_read, is_saved) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  STORIES.forEach((title, index) => item.run(`item-${index}`, index < 3 ? 'site' : 'quiet', `external-${index}`, `https://example.com/${index}`, title, `Summary ${index}`, `2026-10-0${index + 1}T08:00:00.000Z`, '2026-10-05T00:00:00.000Z', 'article', Number(index === 1), Number(index === 2)));
  db.prepare('INSERT INTO daily_editions(date, selection) VALUES (?, ?)').run('2026-10-05', JSON.stringify({ generatedAt: '2026-10-05T07:00:00.000Z', candidateCount: 4, limit: 20, perSource: 3, items: [{ id: 'item-0', score: 1, reasons: [] }] }));
  if (version >= 25) db.exec("UPDATE sources SET favorite = 1 WHERE id = 'person'");
  db.close();
  return dir;
}

const read = (path, sql) => { const db = new DatabaseSync(path, { readOnly: true }); try { return db.prepare(sql).all(); } finally { db.close(); } };
const open = (t, dir) => { const service = new InternetService(dir, connectors); t.after(() => { try { service.close(); } catch { /* A test closed it. */ } }); return service; };
const upgradeCopies = dir => existsSync(join(dir, 'backups')) ? readdirSync(join(dir, 'backups')).filter(name => name.startsWith('fn-internet-before-upgrade-')).sort() : [];

/** Every table's columns, and every index and trigger, so two libraries can be compared whatever order they were built in. */
function shape(path) {
  const tables = read(path, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map(row => row.name);
  return {
    tables: Object.fromEntries(tables.map(name => [name, read(path, `PRAGMA table_info("${name}")`).map(column => `${column.name} ${column.type} ${column.notnull ? 'NOT NULL' : ''} ${column.pk ? 'PK' : ''}`.trim()).sort()])),
    indexes: read(path, "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name").map(row => row.name),
    triggers: read(path, "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").map(row => row.name),
    version: read(path, 'PRAGMA user_version')[0].user_version,
  };
}

function fresh(t) {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-upgrade-fresh-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  new InternetService(dir, connectors).close();
  return join(dir, FILE);
}

test('schema 33 keeps publisher chapters tied to their feed and existing audio ready to inspect', t => {
  const dir = oldLibrary(t, 31), db = new DatabaseSync(join(dir, FILE));
  STEPS[32](db); STEPS[33](db);
  const url = 'https://example.org/chapters.json';
  db.prepare("UPDATE items SET podcast = ? WHERE id = 'item-0'").run(JSON.stringify({ chaptersUrl: url }));
  db.exec("PRAGMA user_version = 33; INSERT INTO podcast_episodes(item_id, file, position, queue_position) VALUES ('item-0', 'existing.media', 13, 1)");
  db.prepare("INSERT INTO podcast_chapters(item_id, body) VALUES ('item-0', ?)").run(JSON.stringify([{ startTime: 0, title: 'Start' }]));
  db.close();
  const { store } = open(t, dir);
  assert.equal(store.upgradedFrom.version, 33);
  assert.deepEqual(store.podcasts.chapters('item-0', url), [{ startTime: 0, title: 'Start' }]);
  assert.deepEqual(store.podcasts.chapters('item-0', 'https://example.org/new.json'), []);
  assert.deepEqual(store.podcasts.chapters('item-0'), []);
  assert.equal(store.podcasts.state('item-0').position, 13);
  assert.equal(store.podcasts.claimChapterFile('probe', 1, 20, 'ffprobe')?.file, 'existing.media');
});

test('a library at schema 38 gets a place for whole text, and what it had indexed is still found', async t => {
  const dir = oldLibrary(t, 38);
  // The feed now carries the whole of an article the library has had since before the upgrade.
  const whole = 'Summary 0\nThe lamp room smelled of paraffin.';
  const feed = { items: [{ externalId: 'external-0', url: 'https://example.com/0', title: STORIES[0], summary: 'Summary 0', kind: 'article', publishedAt: '2026-10-01T08:00:00.000Z', text: whole }] };
  const service = new InternetService(dir, [{ ...connectors[0], sync: async () => feed }, ...connectors.slice(1)]);
  t.after(() => { try { service.close(); } catch { /* Closed below. */ } });
  assert.equal(service.store.upgradedFrom.version, 38);

  // The upgrade fills nothing in, so every item is as it was, and found as it was.
  assert.equal(service.itemList({ limit: 20 }).items.some(item => item.hasText), false);
  assert.equal(service.itemText('item-0'), null);
  assert.equal(service.libraryResearch({ query: 'lighthouse' }).passages[0].itemId, 'item-0');
  assert.deepEqual(service.libraryResearch({ query: 'paraffin' }).passages, []);

  const cursor = service.changes().cursor;
  await service.sync('site');
  assert.equal(service.itemText('item-0').text, whole);
  assert.equal(service.libraryResearch({ query: 'paraffin' }).passages[0].itemId, 'item-0', 'the index holds the text once the feed gives it');
  assert.equal(service.libraryResearch({ query: 'lighthouse' }).passages[0].itemId, 'item-0', 'and still the title');
  assert.deepEqual(service.changes({ since: cursor }).items.map(item => [item.id, item.hasText]), [['item-0', true]]);
  assert.deepEqual(service.itemList({ limit: 20 }).items.filter(item => item.read).map(item => item.id), ['item-1'], 'what was read is still read');
  service.close();
  const path = join(dir, FILE);
  assert.deepEqual(read(path, 'PRAGMA foreign_key_check'), []);
  assert.equal(read(path, 'SELECT COUNT(*) AS n FROM item_search_docsize')[0].n, STORIES.length);
  assert.equal(read(path, 'SELECT COUNT(*) AS n FROM item_texts')[0].n, 1);
});

for (const version of OLD) {
  test(`a library at schema ${version} upgrades with everything it held, and a copy from before`, t => {
    const dir = oldLibrary(t, version);
    const service = open(t, dir);
    assert.equal(service.podcasts.defaults().transcripts, 'manual', 'existing libraries keep their on-request default');
    const { upgradedFrom } = service.store;
    assert.equal(upgradedFrom.version, version);

    // What was there is still there, as it was.
    const items = service.itemList({ limit: 20 }).items;
    assert.deepEqual(items.map(item => item.title).sort(), [...STORIES].sort());
    assert.deepEqual(items.filter(item => item.read).map(item => item.id), ['item-1']);
    assert.deepEqual(items.filter(item => item.saved).map(item => item.id), ['item-2']);
    assert.equal(service.sourceRead('quiet').enabled, false, 'a pause survives');
    assert.equal(service.sourceRead('site').weight, 5);
    assert.equal(service.dailyEdition({ date: '2026-10-05' }).items[0].id, 'item-0', 'an earlier day keeps its selection');
    assert.equal(service.person('person').favorite, true, 'a favorite survives');
    // Everything already there is in the change sequence, so a phone can start from the beginning.
    const library = service.changes().cursor.split('.')[1];
    const everything = service.changes({ since: `c1.${library}.0`, limit: 500 });
    assert.deepEqual([everything.items.length, everything.sources.length, everything.more], [STORIES.length, 3, false]);
    assert.equal(everything.cursor, service.changes().cursor);
    assert.equal(service.changes({ since: everything.cursor }).items.length, 0);
    service.itemUpdate('item-0', { read: true });
    assert.deepEqual(service.changes({ since: everything.cursor }).items.map(item => item.id), ['item-0'], 'and the triggers keep it after');

    // The copy is the library as it was, whole, private, and listed with the other backups.
    assert.ok(existsSync(upgradedFrom.backup));
    if (process.platform !== 'win32') assert.equal(statSync(upgradedFrom.backup).mode & 0o777, 0o600);
    assert.equal(read(upgradedFrom.backup, 'PRAGMA user_version')[0].user_version, version);
    assert.equal(read(upgradedFrom.backup, 'SELECT COUNT(*) AS n FROM items')[0].n, STORIES.length);
    assert.equal(read(upgradedFrom.backup, 'PRAGMA integrity_check')[0].integrity_check, 'ok');
    assert.ok(listBackups(dir).some(file => file.path === upgradedFrom.backup && file.kind === 'library'));
    service.close();

    // What it became is sound, searchable, and the same shape as a library made today.
    const path = join(dir, FILE);
    assert.equal(read(path, 'PRAGMA integrity_check')[0].integrity_check, 'ok');
    assert.deepEqual(read(path, 'PRAGMA foreign_key_check'), []);
    assert.equal(read(path, 'SELECT COUNT(*) AS n FROM item_search_docsize')[0].n, STORIES.length, 'every item is in the search index');
    assert.equal(read(path, "SELECT COUNT(*) AS n FROM item_search WHERE item_search MATCH 'lighthouse'")[0].n, 1);
    assert.deepEqual(shape(path), shape(fresh(t)));
    assert.equal(shape(path).version, SCHEMA_VERSION);
    assert.ok(shape(path).indexes.includes('items_source_date') && !shape(path).indexes.includes('items_source'), 'version 26\'s index');

    // Opening it again upgrades nothing, and copies nothing.
    const again = open(t, dir);
    assert.equal(again.store.upgradedFrom, null);
    assert.equal(upgradeCopies(dir).length, 1);
  });
}

test('a library at schema 40 keeps its text, and none of it is called the whole article until its feed says so', async t => {
  const dir = oldLibrary(t, 40);
  const whole = 'Summary 0\nThe lamp room smelled of paraffin.';
  {
    // Text kept before the upgrade, when every text was taken to be the whole article.
    const db = new DatabaseSync(join(dir, FILE));
    const keep = db.prepare("INSERT INTO item_texts(item_id, text, truncated, origin, kept_at) VALUES (?, ?, ?, 'feed', '2026-11-20T00:00:00.000Z')");
    keep.run('item-0', whole, 0);
    keep.run('item-1', 'Summary 1\nA teaser a feed carried.', 0);
    keep.run('item-2', 'Summary 2\nThe first part of a long one.', 1);
    db.close();
  }
  const article = index => ({ externalId: `external-${index}`, url: `https://example.com/${index}`, title: STORIES[index], summary: `Summary ${index}`, kind: 'article', publishedAt: `2026-10-0${index + 1}T08:00:00.000Z` });
  const feed = { items: [{ ...article(0), text: whole, textWhole: true }, { ...article(1), text: 'Summary 1\nA teaser a feed carried.' }] };
  const service = new InternetService(dir, [{ ...connectors[0], sync: async () => feed }, ...connectors.slice(1)]);
  t.after(() => { try { service.close(); } catch { /* Closed below. */ } });
  assert.equal(service.store.upgradedFrom.version, 40);

  // Nothing is lost, and nothing is vouched for: the upgrade can't know which of these a feed gave whole.
  const texts = () => ['item-0', 'item-1', 'item-2'].map(id => { const { text, whole: sure, truncated } = service.itemText(id); return [text.split('\n')[1], sure, truncated]; });
  assert.deepEqual(texts(), [['The lamp room smelled of paraffin.', false, false], ['A teaser a feed carried.', false, false], ['The first part of a long one.', false, true]]);
  assert.deepEqual(service.itemList({ limit: 20 }).items.map(item => [item.id, item.hasText, item.textWhole, item.textTruncated]).sort(),
    [['item-0', true, undefined, undefined], ['item-1', true, undefined, undefined], ['item-2', true, undefined, true], ['item-3', undefined, undefined, undefined]]);
  assert.equal(service.libraryResearch({ query: 'paraffin' }).passages[0].itemId, 'item-0', 'and it is still found');

  // The next read of the feed says which is whole, and a phone hears of that one item only.
  const cursor = service.changes().cursor;
  await service.sync('site');
  assert.deepEqual(texts().map(([, sure]) => sure), [true, false, false]);
  assert.deepEqual(service.changes({ since: cursor }).items.map(item => [item.id, item.hasText, item.textWhole]), [['item-0', true, true]]);
  service.close();
  assert.deepEqual(read(join(dir, FILE), 'PRAGMA foreign_key_check'), []);
});

test('every version after the oldest has its step, so no library is left part way', () => {
  for (let version = OLDEST_UPGRADABLE + 1; version <= SCHEMA_VERSION; version += 1) assert.equal(typeof STEPS[version], 'function', `version ${version}`);
  assert.deepEqual(Object.keys(STEPS).map(Number).filter(version => version <= OLDEST_UPGRADABLE || version > SCHEMA_VERSION), []);
  assert.ok(OLD.includes(OLDEST_UPGRADABLE), 'the oldest version that upgrades has a fixture');
});

for (const version of TOO_OLD) {
  test(`a library at schema ${version}, from before the first release, is refused and left exactly as it was`, t => {
    const dir = oldLibrary(t, version);
    assert.throws(() => new InternetService(dir, connectors), /from before fn internet's first release, and this version can't upgrade it\. Nothing was changed/);
    const path = join(dir, FILE);
    assert.equal(read(path, 'PRAGMA user_version')[0].user_version, version);
    assert.equal(read(path, 'SELECT COUNT(*) AS n FROM items')[0].n, STORIES.length);
    assert.deepEqual(upgradeCopies(dir), [], 'nothing to copy, because nothing was going to change');
  });
}

test('a library that can\'t be copied first isn\'t upgraded, and opens once it can be', t => {
  const dir = oldLibrary(t, 25);
  // Something in the way of the backups folder, as a full or read-only disk would be.
  writeFileSync(join(dir, 'backups'), 'not a folder');
  assert.throws(() => new InternetService(dir, connectors), /needs upgrading, and a backup of it couldn't be made first, so nothing was changed/);
  const path = join(dir, FILE);
  assert.equal(read(path, 'PRAGMA user_version')[0].user_version, 25, 'still the version it was');
  assert.equal(read(path, 'SELECT COUNT(*) AS n FROM items')[0].n, STORIES.length);
  assert.deepEqual(read(path, "SELECT name FROM sqlite_master WHERE name = 'items_source_date'"), [], 'no step ran');

  rmSync(join(dir, 'backups'));
  const service = open(t, dir);
  assert.equal(service.store.upgradedFrom.version, 25);
  assert.equal(service.itemList({ limit: 20 }).items.length, STORIES.length);
});

test('only the newest few copies from before an upgrade are kept, and a person\'s own backups are never touched', t => {
  const dir = oldLibrary(t, 25);
  mkdirSync(join(dir, 'backups'));
  const earlier = [1, 2, 3, 4].map(day => `fn-internet-before-upgrade-24-2026100${day}-080000-000.sqlite`);
  const own = ['fn-internet-20261001-080000-000.sqlite', 'fn-internet-chats-20261001-080000-000.ndjson', 'before-a-trip.sqlite'];
  for (const name of [...earlier, ...own]) writeFileSync(join(dir, 'backups', name), 'synthetic');
  open(t, dir);
  const kept = upgradeCopies(dir);
  assert.equal(kept.length, UPGRADE_BACKUPS_KEPT);
  assert.ok(kept.at(-1).startsWith('fn-internet-before-upgrade-25-'), 'the one just made');
  assert.deepEqual(kept.slice(0, -1), earlier.slice(-(UPGRADE_BACKUPS_KEPT - 1)), 'and the newest of the rest');
  for (const name of own) assert.ok(existsSync(join(dir, 'backups', name)), name);
});

test('a new library has nothing to copy, and a library from a newer version is refused untouched', t => {
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-upgrade-new-')));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const service = new InternetService(dir, connectors);
  assert.equal(service.store.upgradedFrom, null);
  assert.deepEqual(upgradeCopies(dir), []);
  service.close();

  const path = join(dir, FILE);
  const current = read(path, 'PRAGMA user_version')[0].user_version;
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA user_version = ${current + 1}`);
  db.close();
  assert.throws(() => new InternetService(dir, connectors), /needs a newer version of fn internet/);
  assert.equal(read(path, 'PRAGMA user_version')[0].user_version, current + 1);
  assert.deepEqual(upgradeCopies(dir), []);
});

test('an existing refresh summary survives the collection-log upgrade with no invented source events', t => {
  const dir = oldLibrary(t, 39);
  const db = new DatabaseSync(join(dir, FILE));
  const id = '5b100030-003a-4de7-a57a-000000000000';
  const at = new Date().toISOString();
  const text = 'A synthetic article kept before the collection log existed.';
  db.prepare("INSERT INTO item_texts(item_id,text,truncated,origin,kept_at) VALUES (?,?,0,'feed',?)").run('item-0', text, at);
  db.prepare('INSERT INTO refresh_runs(id,started_at,finished_at,started_by,scope,ok,failed,inserted,waited) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, at, at, 'schedule', 'all', 1, 0, 0, '{}');
  db.close();
  const service = open(t, dir);
  assert.equal(service.refreshRun(id).ok, 1);
  assert.equal(service.itemText('item-0').text, text);
  assert.deepEqual(service.collectionLog({ runId: id }), { items: [], nextAfter: null });
});
