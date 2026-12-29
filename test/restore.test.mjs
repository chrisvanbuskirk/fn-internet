import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs, { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir, uptime } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { listBackups, restoreBackup, restoreLibrary } from '../dist/core/backups.js';
import { InternetService } from '../dist/core/service.js';
import { RESTORE_READY, RESTORING, finishRestore } from '../dist/core/store.js';
import { budgetDay } from '../dist/core/x-feed.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

// Bringing a backup back in the library's own place: what was there is set aside whole, and a restore that can't work or
// is cut short never leaves a person without a library. Everything here is synthetic.

const FILE = 'fn-internet.sqlite';
const KEY = 'synthetic-key-0123456789';
const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [] }) };
const openLibrary = dir => new InternetService(dir, [connector]);
const notes = dir => { const service = openLibrary(dir); try { return service.noteList({}).items.map(note => note.title).sort(); } finally { service.close(); } };
const read = (path, sql, ...params) => { const db = new DatabaseSync(path, { readOnly: true }); try { return db.prepare(sql).all(...params).map(row => ({ ...row })); } finally { db.close(); } };

/** A library backed up with one note, that has two now. */
async function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-restore-'))));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const service = openLibrary(dir);
  service.noteSave({ title: 'Before', body: 'Kept.' }, 'person');
  const backup = await service.backupCreate();
  service.noteSave({ title: 'After', body: 'Written since.' }, 'person');
  service.close();
  return { dir, backup: backup.name };
}

test('a restore puts the backup in the library\'s place, sets the library aside, and can be undone the same way', async t => {
  const { dir, backup } = await library(t);
  writeFileSync(join(dir, 'credentials', 'xai.apiKey.secret'), KEY, { mode: 0o600 });
  assert.deepEqual(notes(dir), ['After', 'Before']);

  const done = restoreLibrary(dir, backup, new Date('2026-10-05T12:00:00.000Z'));
  assert.deepEqual([done.restored, done.setAside, done.counts.notes], [backup, 'fn-internet-before-restore-20261005-120000-000.sqlite', 1]);
  assert.deepEqual(notes(dir), ['Before']);
  assert.equal(existsSync(join(dir, RESTORING)), false, 'nothing half done is left');
  assert.equal(readFileSync(join(dir, 'credentials', 'xai.apiKey.secret'), 'utf8'), KEY, 'saved keys stay where they were');
  assert.deepEqual(listBackups(dir).map(file => file.name).sort(), [backup, done.setAside].sort(), 'both are in the list');

  const undone = restoreLibrary(dir, done.setAside, new Date('2026-10-05T12:00:00.000Z'));
  assert.notEqual(undone.setAside, done.setAside, 'a second one in the same moment never replaces the first');
  assert.deepEqual(notes(dir), ['After', 'Before']);
});

test('a backup that can\'t be used changes nothing', async t => {
  const { dir, backup } = await library(t);
  const damaged = 'fn-internet-20260101-000000-000.sqlite';
  const newer = 'fn-internet-20260102-000000-000.sqlite';
  writeFileSync(join(dir, 'backups', damaged), Buffer.alloc(8192, 'x'));
  copyFileSync(join(dir, 'backups', backup), join(dir, 'backups', newer));
  const db = new DatabaseSync(join(dir, 'backups', newer)); db.exec('PRAGMA user_version = 9999'); db.close();
  const before = readFileSync(join(dir, FILE));
  for (const [name, message] of [[damaged, /not a usable/], [newer, /newer version/], ['fn-internet-20250101-000000-000.sqlite', /no longer there/], ['../fn-internet.sqlite', /Choose one of the backups/], ['fn-internet-chats-20250101-000000-000.ndjson', /Choose one of the backups/]]) {
    assert.throws(() => restoreLibrary(dir, name, new Date()), message);
  }
  assert.deepEqual(readFileSync(join(dir, FILE)), before);
  assert.equal(existsSync(join(dir, RESTORING)), false);
  assert.equal(listBackups(dir).some(file => file.name.includes('before-restore')), false);
});

test('a restore flushes only files it opened for writing, because Windows refuses any other', async t => {
  const { dir, backup } = await library(t);
  const { openSync, fsyncSync } = fs;
  const readOnly = new Set();
  let flushed = 0;
  t.after(() => { Object.assign(fs, { openSync, fsyncSync }); syncBuiltinESMExports(); });
  fs.openSync = (path, flags, mode) => {
    const fd = openSync(path, flags, mode);
    const writes = typeof flags === 'number' ? (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) !== 0 : /[wa+]/.test(flags ?? 'r');
    if (writes) readOnly.delete(fd); else readOnly.add(fd);
    return fd;
  };
  // A folder is only flushed where that's allowed, so a library's files are all this is about.
  fs.fsyncSync = fd => {
    if (readOnly.has(fd) && fs.fstatSync(fd).isFile()) throw Object.assign(new Error('EPERM: operation not permitted, fsync'), { code: 'EPERM' });
    flushed += 1;
    return fsyncSync(fd);
  };
  syncBuiltinESMExports();
  assert.equal(restoreLibrary(dir, backup, new Date()).restored, backup);
  assert.ok(flushed >= 2, 'the library and the note that it is ready');
});

test('a library another program has open isn\'t replaced under it', async t => {
  const { dir, backup } = await library(t);
  const other = openLibrary(dir);
  try { assert.throws(() => restoreLibrary(dir, backup, new Date()), /Something else is using this library/); }
  finally { other.close(); }
  assert.deepEqual(notes(dir), ['After', 'Before']);
  assert.equal(restoreLibrary(dir, backup, new Date()).restored, backup, 'and it works once that has gone');
});

test('a damaged library is set aside with whatever is beside it, and one that is missing needs nothing set aside', async t => {
  const { dir, backup } = await library(t);
  writeFileSync(join(dir, FILE), Buffer.alloc(8192, 'x'));
  writeFileSync(join(dir, `${FILE}-wal`), 'left by a crash');
  const done = restoreLibrary(dir, backup, new Date());
  assert.deepEqual(notes(dir), ['Before']);
  assert.deepEqual(read(join(dir, FILE), 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }], 'an old log is never written onto the restored file');
  assert.equal(readFileSync(join(dir, 'backups', done.setAside)).length, 8192);

  const service = openLibrary(dir);
  assert.equal(service.backupDelete(done.setAside).deleted, true);
  service.close();
  assert.equal(readdirSync(join(dir, 'backups')).some(name => name.startsWith(done.setAside)), false, 'and it goes whole when it\'s deleted');

  rmSync(join(dir, FILE));
  assert.equal(restoreLibrary(dir, backup, new Date()).setAside, null);
  assert.deepEqual(notes(dir), ['Before']);
});

test('a restore that was cut short is finished when the library is next opened, wherever it stopped', async t => {
  for (const moved of [0, 1]) {
    const { dir, backup } = await library(t);
    // As a restore leaves it once the copy is ready, before or after the library itself has moved.
    const setAside = 'fn-internet-before-restore-20261005-120000-000.sqlite';
    mkdirSync(join(dir, RESTORING));
    copyFileSync(join(dir, 'backups', backup), join(dir, RESTORING, FILE));
    writeFileSync(join(dir, RESTORING, RESTORE_READY), JSON.stringify({ setAside }));
    if (moved) renameSync(join(dir, FILE), join(dir, 'backups', setAside));
    assert.deepEqual(notes(dir), ['Before']);
    assert.equal(read(join(dir, 'backups', setAside), 'SELECT COUNT(*) AS n FROM notes')[0].n, 2);
    assert.equal(existsSync(join(dir, RESTORING)), false);
  }
  const { dir } = await library(t);
  mkdirSync(join(dir, RESTORING));
  writeFileSync(join(dir, RESTORING, FILE), 'a copy that never finished');
  finishRestore(dir);
  assert.deepEqual(notes(dir), ['After', 'Before'], 'a copy that was never ready is never used');
  writeFileSync(join(dir, RESTORING, RESTORE_READY), JSON.stringify({ setAside: '../../elsewhere.sqlite' }));
  assert.throws(() => finishRestore(dir), /can't be read\. Nothing was changed/);
});

test('what was already spent on X today stays spent', async t => {
  const { dir, backup } = await library(t);
  const db = new DatabaseSync(join(dir, FILE));
  db.prepare('INSERT INTO x_post_budget(account_id, day, used_micros) VALUES (?, ?, ?)').run('1', '2026-10-05', 750_000);
  db.close();
  restoreLibrary(dir, backup, new Date());
  assert.deepEqual(read(join(dir, FILE), 'SELECT account_id, day, used_micros FROM x_post_budget'), [{ account_id: '1', day: '2026-10-05', used_micros: 750_000 }]);
});

const run = (...args) => new Promise(resolve => {
  const child = spawn(process.execPath, ['--import', new URL('./no-os-store.mjs', import.meta.url).href, fileURLToPath(new URL('../dist/adapters/web.js', import.meta.url)), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; let err = '';
  child.stdout.on('data', chunk => { out += chunk; });
  child.stderr.on('data', chunk => { err += chunk; });
  child.once('close', code => resolve({ code, answer: JSON.parse(out), err }));
});

test('the server lists and restores backups for a window whose library won\'t open', async t => {
  const { dir, backup } = await library(t);
  writeFileSync(join(dir, FILE), Buffer.alloc(8192, 'x'));
  const listed = await run('--data-dir', dir, '--list-backups');
  assert.equal(listed.code, 0);
  assert.deepEqual([listed.answer.ok, listed.answer.items.map(item => Object.keys(item))], [true, [['name', 'bytes', 'createdAt']]], 'no path, and nothing from inside one');
  const refused = await run('--data-dir', dir, '--restore-backup', 'fn-internet-20250101-000000-000.sqlite');
  assert.deepEqual([refused.code, refused.answer], [1, { ok: false, error: 'That backup is no longer there.' }]);
  assert.match(refused.err, /Backups: RefusedError: That backup is no longer there\./);
  const done = await run('--data-dir', dir, '--restore-backup', backup);
  assert.deepEqual([done.code, done.answer.ok, done.answer.restored], [0, true, backup]);
  assert.deepEqual(notes(dir), ['Before']);
});

test('restore preserves current host permissions, endpoints, backup settings, and X controls, expires open cards, and invalidates stale note audio', async t => {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-restore-hardening-'))));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const mirror = realpathSync(mkdtempSync(join(tmpdir(), 'fn-restore-mirror-')));
  t.after(() => rmSync(mirror, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  const first = openLibrary(dir);
  const note = first.noteSave({ title: 'Brief', body: 'Old text' }, 'person');
  first.sendingSet({ x: true });
  first.backupSettingsSet({ schedule: 'weekly', copyTo: mirror });
  const copy = await first.backupCreate();
  // Create an open proposal directly in the backed-up DB and verify restore expires it.
  const copyDb = new DatabaseSync(copy.path);
  copyDb.prepare("INSERT INTO agent_chats(id, title, named, runtime, archived, created_at, updated_at) VALUES ('c1', 'Chat', 0, 'claude-code', 0, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')").run();
  copyDb.prepare("INSERT INTO agent_proposals(id, chat_id, message_id, tool, input, digest, level, title, changes, status, created_at, expires_at) VALUES ('p1', 'c1', 'm1', 'note_save', '{}', 'abcd', 'write', 'Save note', '[]', 'open', '2026-10-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z')").run();
  copyDb.close();

  // Revoke X sending and mirror folder, edit note, and save narration for the edited note.
  first.sendingSet({ x: false });
  first.backupSettingsSet({ schedule: 'off', copyTo: null });
  first.noteSave({ id: note.id, title: 'Brief', body: 'New text' }, 'person');
  first.briefingAudio.save(note.id, Buffer.from('fake-audio-new'), {
    noteId: note.id,
    provider: 'openai',
    voice: 'alloy',
    mime: 'audio/wav',
    bytes: 14,
    chars: 8,
    generatedAt: new Date().toISOString(),
  }, (await import('../dist/core/briefing-audio.js')).noteTextDigest('Brief', 'New text'));
  first.close();

  // Corrupt ready.json beside an intact library must not brick startup or restore.
  mkdirSync(join(dir, RESTORING), { recursive: true });
  writeFileSync(join(dir, RESTORING, RESTORE_READY), '{');

  // Leftover hot rollback journal must be moved aside and never corrupt the restored DB.
  writeFileSync(join(dir, `${FILE}-journal`), 'corrupt-journal-bytes');

  restoreLibrary(dir, copy.name, new Date('2026-10-05T12:00:00.000Z'));
  assert.equal(existsSync(join(dir, `${FILE}-journal`)), false);
  assert.deepEqual(read(join(dir, FILE), 'PRAGMA integrity_check'), [{ integrity_check: 'ok' }]);
  assert.equal(read(join(dir, FILE), "SELECT status FROM agent_proposals WHERE id = 'p1'")[0].status, 'failed');

  const reopened = openLibrary(dir);
  try {
    assert.equal(reopened.sendingStatus().x.allowed, false, 'revoked X sending stays revoked');
    assert.deepEqual(reopened.backupSettings().copyTo, null, 'disconnected mirror folder stays disconnected');
    assert.equal(reopened.backupSettings().schedule, 'off', 'disabled backup schedule stays disabled');
    const restoredNote = reopened.noteRead(note.id);
    assert.equal(restoredNote.body, 'Old text');
    assert.equal(restoredNote.hasAudio, undefined, 'narration from newer revision is rejected');
    assert.throws(() => reopened.noteAudioStream(note.id), /No audio briefing/);
  } finally {
    reopened.close();
  }
});

test('a library too damaged to read keeps making backups, in its own folder, and shares nothing', async t => {
  const { dir } = await library(t);
  const mirror = realpathSync(mkdtempSync(join(tmpdir(), 'fn-restore-mirror-')));
  t.after(() => rmSync(mirror, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const service = openLibrary(dir);
  service.backupSettingsSet({ schedule: 'daily', keep: 14, copyTo: mirror });
  const backup = await service.backupCreate();
  service.close();
  writeFileSync(join(dir, FILE), Buffer.alloc(8192, 'x'));
  restoreLibrary(dir, backup.name, new Date());

  const restored = openLibrary(dir);
  try {
    assert.deepEqual(restored.backupSettings(), { schedule: 'daily', keep: 14, copyTo: null, lastAutoAt: null, lastAutoError: null });
    assert.ok(await restored.backupAutoTick(), 'and the next one is made');
  } finally { restored.close(); }
  assert.deepEqual(read(join(dir, FILE), "SELECT value FROM library_settings WHERE key = 'agent.readable'"), [{ value: '[]' }]);
  assert.equal(readdirSync(mirror).filter(name => name !== backup.name).length, 0, 'a second folder may be another library\'s by now');
});

test('a library is set aside with a log that holds something, and without an empty one', async t => {
  const { dir, backup } = await library(t);
  const done = restoreLibrary(dir, backup, new Date('2026-10-05T12:00:00.000Z'));
  assert.deepEqual(readdirSync(join(dir, 'backups')).filter(name => name.startsWith(done.setAside)), [done.setAside], 'a whole library is one file, so it can be exported');

  // Power lost after the library had moved and before its log had, with a note that's only in the log.
  const open = openLibrary(dir);
  open.noteSave({ title: 'Only in the log', body: 'Kept.' }, 'person');
  const parts = ['', '-wal'].map(part => [part, readFileSync(join(dir, FILE + part))]);
  open.close();
  const setAside = 'fn-internet-before-restore-20261006-120000-000.sqlite';
  mkdirSync(join(dir, RESTORING));
  copyFileSync(join(dir, 'backups', backup), join(dir, RESTORING, FILE));
  writeFileSync(join(dir, RESTORING, RESTORE_READY), JSON.stringify({ setAside }));
  rmSync(join(dir, FILE));
  writeFileSync(join(dir, 'backups', setAside), parts[0][1]);
  writeFileSync(join(dir, `${FILE}-wal`), parts[1][1]);
  assert.deepEqual(notes(dir), ['Before']);
  assert.deepEqual(read(join(dir, 'backups', setAside), 'SELECT title FROM notes ORDER BY title').map(note => note.title), ['Before', 'Only in the log']);
});

test('a restore that lost power never locks a library, even once its process number is something else\'s', async t => {
  const { dir } = await library(t);
  const lock = join(dir, '.restore.lock');
  writeFileSync(lock, JSON.stringify({ pid: process.ppid }));
  assert.throws(() => openLibrary(dir), /restore is currently in progress/, 'one that may still be running does');
  const beforeStarting = Date.now() / 1000 - uptime() - 60;
  utimesSync(lock, beforeStarting, beforeStarting);
  assert.deepEqual(notes(dir), ['After', 'Before']);
  assert.equal(existsSync(lock), false);
});

test('a backups folder can be a link to another folder', { skip: process.platform === 'win32' }, async t => {
  const { dir, backup } = await library(t);
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'fn-restore-linked-')));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  renameSync(join(dir, 'backups'), join(elsewhere, 'copies'));
  symlinkSync(join(elsewhere, 'copies'), join(dir, 'backups'));
  const service = openLibrary(dir);
  const made = await service.backupCreate();
  assert.deepEqual(service.backupList().items.map(file => file.name).sort(), [backup, made.name].sort());
  assert.equal(service.backupDelete(made.name).deleted, true);
  service.close();
  assert.ok(restoreLibrary(dir, backup, new Date()).setAside);
  assert.deepEqual(notes(dir), ['Before']);
});

/** What a restore in the app does with every setting a library stores, by its key or the start of it. */
const SETTINGS = {
  // As they are now, because they're what a person allows or this computer has. Unset podcast policy keys stay unset (fail closed).
  now: ['agent.localModel', 'agent.readable', 'agent.webSearch', 'backup.settings', 'channel.', 'channel.mastodon.account', 'podcast.autoChapters', 'podcast.checked.', 'podcast.defaults', 'podcast.last.', 'podcast.libraryMaxMiB', 'podcast.playback.defaults', 'podcast.settings.', 'speech.settings'],
  // As they are now, with the backup filling in what the library in use never had.
  filled: ['podcast.noTranscript.'],
  // Surviving chats and automations keep their backup server binding; phantom live-only IDs are never imported.
  bindings: ['agent.localModel.chatEndpoints', 'agent.localModel.automationEndpoints'],
  backup: ['home.choice', 'home.schedule', 'home.schedule.before', 'rss.fullText.', 'schedule.default', 'schedule.section.'],
  // Left out on purpose: keep limits, setup, which reads as finished without it, and what podcast jobs were asked for, because the jobs go.
  gone: ['onboarding.state', 'podcast.elevenlabsDispatched.', 'podcast.provider.', 'podcast.request.', 'retention.backedUp', 'retention.default', 'retention.lastSweep', 'retention.section.', 'retention.sweptOn'],
  // A restored library is another library to a phone.
  fresh: ['library.id'],
};
const PODCASTS = SETTINGS.now.filter(key => key.startsWith('podcast.'));
const named = key => key === 'channel.' ? 'channel.x' : key.endsWith('.') ? `${key}one` : key;

test('every setting the library stores has a place in the list above', () => {
  const core = fileURLToPath(new URL('../src/core/', import.meta.url));
  const source = readdirSync(core).filter(name => name.endsWith('.ts')).map(name => readFileSync(join(core, name), 'utf8')).join('\n');
  const constants = new Map([...source.matchAll(/const ([A-Z][A-Z_]+) = '([^']+)'/g)].map(([, name, value]) => [name, value]));
  const written = new Set();
  for (const [, given] of source.matchAll(/settingSet\(([^,]+),/g)) {
    // Inside the store itself, and the count of messages sent, which another test here covers.
    if (/^key(: string)?$/.test(given)) continue;
    if (given === 'allowedKey(channel)') { written.add('channel.'); continue; }
    if (given === 'dispatchKey') { written.add('podcast.elevenlabsDispatched.'); continue; }
    const key = /^[A-Z_]+$/.test(given) ? constants.get(given)
      : given.replace(/^['`]|['`]$/g, '').replace(/\$\{([A-Z_]+)\}/g, (_, name) => constants.get(name)).replace(/\$\{.*$/, '');
    assert.match(String(key), /^[a-z]+\.[A-Za-z.]+$/, `can't tell which setting ${given} is`);
    written.add(key);
  }
  written.add('library.id');
  const listed = Object.values(SETTINGS).flat();
  assert.deepEqual([...written].sort(), [...listed].sort(), 'a new setting needs a decision about restores: keep it, carry it, or say why it goes');
});

function seedShow(path, { id, playback, notify, removedAt = null }, settings = {}) {
  const db = new DatabaseSync(path);
  db.prepare(`INSERT INTO sources(id, connector_id, name, config, enabled, weight, created_at, podcast_playback, podcast_notify, removed_at)
    VALUES (?, 'podcast', ?, ?, 1, 5, '2026-10-01T00:00:00.000Z', ?, ?, ?)`).run(id, `Show ${id}`, JSON.stringify({ url: `https://example.org/${id}.xml` }), playback && JSON.stringify(playback), notify, removedAt);
  for (const [key, value] of Object.entries(settings)) db.prepare('INSERT OR REPLACE INTO library_settings(key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
  db.close();
}

/** A backup whose settings all say "backup", and the library since, whose settings all say "now". */
async function settled(t) {
  const { dir, backup } = await library(t);
  const fill = (path, value) => {
    const db = new DatabaseSync(path);
    const set = db.prepare('INSERT OR REPLACE INTO library_settings(key, value) VALUES (?, ?)');
    // Real surviving chat and automation rows so endpoint-binding carry-forward filters phantom live-only IDs.
    const insertChat = db.prepare("INSERT OR IGNORE INTO agent_chats(id, title, named, runtime, archived, created_at, updated_at) VALUES (?, 'Chat', 0, 'local-model', 0, '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')");
    const insertAuto = db.prepare("INSERT OR IGNORE INTO automations(id, name, instruction, runtime, target, enabled, hours, days, armed_at, created_at, updated_at) VALUES (?, 'Auto', 'Prompt', 'local-model', 'chat', 0, '[7]', '[]', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z')");
    for (const id of ['both', value, 'unbound-in-backup']) {
      if (value === 'backup' || id !== 'backup') {
        insertChat.run(id);
        insertAuto.run(id);
      }
    }
    for (const key of Object.values(SETTINGS).flat()) {
      if (SETTINGS.bindings.includes(key)) {
        const map = value === 'backup'
          ? { both: 'backup', backup: 'backup' }
          : { both: 'now', now: 'now', 'unbound-in-backup': 'now' };
        set.run(key, JSON.stringify(map));
      } else {
        set.run(named(key), JSON.stringify(value));
      }
    }
    for (const key of [...SETTINGS.filled, ...PODCASTS, 'channel.']) set.run(`${key}only-${value}`, JSON.stringify(value));
    db.close();
  };
  fill(join(dir, 'backups', backup), 'backup');
  fill(join(dir, FILE), 'now');
  seedShow(join(dir, FILE), { id: 'one', playback: null, notify: 0 });
  const settings = () => Object.fromEntries(read(join(dir, FILE), 'SELECT key, value FROM library_settings').map(row => [row.key, JSON.parse(row.value)]));
  return { dir, backup, settings };
}

test('a restore in the app drops no setting silently, fails closed on unset podcast policies, and filters phantom bindings', async t => {
  const { dir, backup, settings } = await settled(t);
  restoreLibrary(dir, backup, new Date());
  const after = settings();
  for (const key of [...SETTINGS.now, ...SETTINGS.filled]) assert.equal(after[named(key)], 'now', key);
  for (const key of SETTINGS.backup) assert.equal(after[named(key)], 'backup', key);
  for (const key of SETTINGS.gone) assert.equal(after[named(key)], undefined, key);
  for (const key of SETTINGS.filled) assert.deepEqual([after[`${key}only-now`], after[`${key}only-backup`]], ['now', 'backup'], key);
  for (const key of PODCASTS) assert.deepEqual([after[`${key}only-now`], after[`${key}only-backup`]], ['now', undefined], key);
  // Restored rows keep only their backup endpoint binding; unbound historical rows stay unbound and live-only phantoms are dropped.
  for (const key of SETTINGS.bindings) assert.deepEqual(after[key], { both: 'backup', backup: 'backup' }, key);
  assert.equal(after['channel.only-backup'], undefined, 'sending someone allowed back then is not allowed again');
  assert.match(after['library.id'], /^[0-9a-f-]{36}$/);
});

test('in-app restore fails closed when live podcast policies are unset and carries per-show playback and alert choices', async t => {
  const { dir, backup } = await library(t);
  const backupPath = join(dir, 'backups', backup);
  const livePath = join(dir, FILE);
  const seedShow = (path, playback, notify, extraSettings = {}) => {
    const db = new DatabaseSync(path);
    db.prepare(`INSERT INTO sources(id, connector_id, name, config, enabled, weight, created_at, podcast_playback, podcast_notify)
      VALUES ('show-1', 'podcast', 'Show One', '{"url":"https://example.org/feed.xml"}', 1, 5, '2026-10-01T00:00:00.000Z', ?, ?)`).run(playback, notify);
    for (const [k, v] of Object.entries(extraSettings)) {
      db.prepare('INSERT OR REPLACE INTO library_settings(key, value) VALUES (?, ?)').run(k, JSON.stringify(v));
    }
    db.close();
  };
  // Backup had automatic downloads, autoChapters, voiceBoost override, and alerts ON.
  seedShow(backupPath, JSON.stringify({ voiceBoost: true, speed: 1.5 }), 1, {
    'podcast.defaults': { hours: [7], latest: 3, newEpisodes: true, transcripts: 'local' },
    'podcast.autoChapters': true,
    'podcast.settings.show-1': { keepDays: 1, maxMiB: 100, removePlayed: true },
  });
  // Live library has podcast policies unset (off), playback cleared to NULL, and release alerts disabled (0).
  seedShow(livePath, null, 0);
  const liveDb = new DatabaseSync(livePath);
  liveDb.exec("DELETE FROM library_settings WHERE key LIKE 'podcast.%'");
  liveDb.close();

  restoreLibrary(dir, backup, new Date());
  const settings = Object.fromEntries(read(livePath, 'SELECT key, value FROM library_settings').map(row => [row.key, JSON.parse(row.value)]));
  assert.equal(settings['podcast.defaults'], undefined, 'unset live defaults must not resurrect backup automatic downloads');
  assert.equal(settings['podcast.autoChapters'], undefined, 'unset live autoChapters must not resurrect backup AI chapters');
  assert.equal(settings['podcast.settings.show-1'], undefined, 'unset live show rules must not resurrect backup cleanup');
  const [show] = read(livePath, "SELECT podcast_playback, podcast_notify FROM sources WHERE id = 'show-1'");
  assert.deepEqual(show, { podcast_playback: null, podcast_notify: 0 }, 'cleared playback override and disabled alert must survive restore');
});

const podcastChoices = dir => ({
  settings: Object.fromEntries(read(join(dir, FILE), "SELECT key, value FROM library_settings WHERE key LIKE 'podcast.%'").map(row => [row.key, JSON.parse(row.value)])),
  shows: Object.fromEntries(read(join(dir, FILE), "SELECT id, podcast_playback, podcast_notify, removed_at FROM sources WHERE connector_id = 'podcast'")
    .map(row => [row.id, { playback: JSON.parse(row.podcast_playback), notify: row.podcast_notify, removed: row.removed_at !== null }])),
});

test('a new library in a lost one\'s place gets its shows\' choices and the storage limit back, and no downloads for every show', async t => {
  const { dir, backup } = await library(t);
  seedShow(join(dir, 'backups', backup), { id: 'one', playback: { speed: 1.5 }, notify: 1 }, {
    'podcast.defaults': { hours: [7], latest: 3, newEpisodes: true, transcripts: 'local' },
    'podcast.settings.one': { keepDays: 30 },
    'podcast.libraryMaxMiB': 51200,
    'podcast.playback.defaults': { speed: 1.25 },
  });
  const seeded = podcastChoices(dir).settings['podcast.defaults'];
  assert.deepEqual(seeded, { transcripts: 'prefer-local' });
  restoreLibrary(dir, backup, new Date());
  assert.deepEqual(podcastChoices(dir), {
    settings: { 'podcast.defaults': seeded, 'podcast.settings.one': { keepDays: 30 }, 'podcast.libraryMaxMiB': 51200, 'podcast.playback.defaults': { speed: 1.25 } },
    shows: { one: { playback: { speed: 1.5 }, notify: 1, removed: false } },
  });
});

test('a restore keeps the backup\'s choices only for a show the library never had, and brings back a removed one with its alert', async t => {
  const { dir, backup } = await library(t);
  const saved = join(dir, 'backups', backup), live = join(dir, FILE);
  seedShow(saved, { id: 'never', playback: { speed: 1.5 }, notify: 1 }, { 'podcast.settings.never': { keepDays: 30 }, 'podcast.libraryMaxMiB': 51200 });
  seedShow(saved, { id: 'kept', playback: { speed: 1.5 }, notify: 1 }, { 'podcast.settings.kept': { keepDays: 1 } });
  seedShow(saved, { id: 'removed', playback: { speed: 1.5 }, notify: 1 }, { 'podcast.settings.removed': { keepDays: 1 } });
  seedShow(live, { id: 'kept', playback: null, notify: 0 });
  // What removing a show does: its alert goes off by itself, and its other choices stay.
  seedShow(live, { id: 'removed', playback: { speed: 2 }, notify: 0, removedAt: '2026-10-02T00:00:00.000Z' }, { 'podcast.settings.removed': { keepDays: 9 } });
  restoreLibrary(dir, backup, new Date());
  assert.deepEqual(podcastChoices(dir), {
    settings: { 'podcast.defaults': { transcripts: 'prefer-local' }, 'podcast.settings.never': { keepDays: 30 }, 'podcast.settings.removed': { keepDays: 9 } },
    shows: {
      never: { playback: { speed: 1.5 }, notify: 1, removed: false },
      kept: { playback: null, notify: 0, removed: false },
      removed: { playback: { speed: 2 }, notify: 1, removed: false },
    },
  });
});

test('a show added again under a new id keeps the choices it has now', async t => {
  const { dir, backup } = await library(t);
  seedShow(join(dir, 'backups', backup), { id: 'one', playback: { speed: 1.5 }, notify: 1 }, { 'podcast.settings.one': { keepDays: 1 } });
  seedShow(join(dir, FILE), { id: 'one', playback: { speed: 2 }, notify: 0 }, { 'podcast.settings.again': { keepDays: 9 } });
  const db = new DatabaseSync(join(dir, FILE));
  db.exec("UPDATE sources SET id = 'again' WHERE id = 'one'");
  db.close();
  restoreLibrary(dir, backup, new Date());
  const { settings, shows } = podcastChoices(dir);
  assert.deepEqual(settings['podcast.settings.one'], { keepDays: 9 });
  assert.deepEqual(shows, { one: { playback: { speed: 2 }, notify: 0, removed: false } });
});

test('a backup restored into a new folder starts with no podcast choices, whichever version it came from', async t => {
  const { dir, backup } = await library(t);
  const saved = join(dir, 'backups', backup);
  seedShow(saved, { id: 'one', playback: { speed: 1.5 }, notify: 1 }, { 'podcast.settings.one': { keepDays: 30 }, 'podcast.libraryMaxMiB': 51200 });
  const restored = restoreBackup(saved, join(dir, 'elsewhere')).dataDir;
  assert.deepEqual(podcastChoices(restored), { settings: {}, shows: { one: { playback: null, notify: 0, removed: false } } });
  const old = new DatabaseSync(saved);
  for (const trigger of ['podcast_discovery_changed', 'podcast_alerts_off']) old.exec(`DROP TRIGGER ${trigger}`);
  for (const column of ['podcast_playback', 'podcast_notify']) old.exec(`ALTER TABLE sources DROP COLUMN ${column}`);
  old.close();
  const older = restoreBackup(saved, join(dir, 'older')).dataDir;
  assert.deepEqual(read(join(older, FILE), "SELECT key FROM library_settings WHERE key LIKE 'podcast.%'"), []);
});

test('beside a library too damaged to read, podcast choices start again, X stays stopped, and chats still know their local model server', async t => {
  const { dir, backup, settings } = await settled(t);
  const backupDb = new DatabaseSync(join(dir, 'backups', backup));
  backupDb.prepare(`INSERT OR REPLACE INTO x_feed_state(account_id, settings, cursor, last_checked_at, last_attempt_at, last_error)
    VALUES ('acct-1', ?, NULL, NULL, NULL, NULL)`).run(JSON.stringify({ enabled: true, dailyBudgetCents: 1000 }));
  backupDb.close();
  writeFileSync(join(dir, FILE), Buffer.alloc(8192, 'x'));
  restoreLibrary(dir, backup, new Date());
  const after = settings();
  for (const key of PODCASTS) assert.equal(after[named(key)], undefined, key);
  assert.equal(after['podcast.noTranscript.one'], 'backup', 'a transcript someone removed is not made again');
  for (const key of SETTINGS.bindings) assert.deepEqual(after[key], { both: 'backup', backup: 'backup' }, key);
  assert.equal(after['agent.localModel'], undefined);
  const [xState] = read(join(dir, FILE), "SELECT settings FROM x_feed_state WHERE account_id = 'acct-1'");
  assert.equal(JSON.parse(xState.settings).enabled, false, 'damaged live library must disable shared X collection from backup');
});

test('a malformed podcast config or missing library_settings in the live library never rolls back X spending controls on restore', async t => {
  for (const fault of ['malformed-podcast', 'missing-settings']) {
    const { dir, backup } = await library(t);
    const backupPath = join(dir, 'backups', backup);
    const livePath = join(dir, FILE);
    const today = new Date().toISOString().slice(0, 10);
    const bdb = new DatabaseSync(backupPath);
    bdb.prepare(`INSERT OR REPLACE INTO x_feed_state(account_id, settings, cursor, last_checked_at, last_attempt_at, last_error)
      VALUES ('acct-1', ?, NULL, NULL, NULL, NULL)`).run(JSON.stringify({ enabled: true, dailyBudgetCents: 1000 }));
    bdb.close();
    const ldb = new DatabaseSync(livePath);
    ldb.prepare(`INSERT OR REPLACE INTO x_feed_state(account_id, settings, cursor, last_checked_at, last_attempt_at, last_error)
      VALUES ('acct-1', ?, NULL, NULL, NULL, NULL)`).run(JSON.stringify({ enabled: false, dailyBudgetCents: 50 }));
    ldb.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-1', ?, 750000)`).run(today);
    if (fault === 'malformed-podcast') {
      ldb.prepare(`INSERT INTO sources(id, connector_id, name, config, enabled, weight, created_at)
        VALUES ('bad-pod', 'podcast', 'Bad Show', '{not-json', 1, 5, '2026-10-01T00:00:00.000Z')`).run();
    } else {
      ldb.exec('DROP TABLE library_settings');
    }
    ldb.close();

    restoreLibrary(dir, backup, new Date());
    const [xState] = read(livePath, "SELECT settings FROM x_feed_state WHERE account_id = 'acct-1'");
    const [budget] = read(livePath, "SELECT used_micros FROM x_post_budget WHERE account_id = 'acct-1' AND day = ?", today);
    assert.equal(JSON.parse(xState.settings).enabled, false, `${fault}: X must remain stopped`);
    assert.equal(JSON.parse(xState.settings).dailyBudgetCents, 50, `${fault}: lowered daily allowance must survive`);
    assert.equal(budget.used_micros, 750000, `${fault}: live spending ledger must survive`);
  }
});

test('restore fails closed on missing spending ledger, malformed X JSON, duplicate keys, and disabled X schedule', async t => {
  // 1. Missing x_post_budget in live DB must disable carried X collection instead of allowing unbudgeted spending.
  {
    const { dir, backup } = await library(t);
    const livePath = join(dir, FILE);
    const ldb = new DatabaseSync(livePath);
    ldb.prepare(`INSERT OR REPLACE INTO x_feed_state(account_id, settings, cursor, last_checked_at, last_attempt_at, last_error)
      VALUES ('acct-1', ?, NULL, NULL, NULL, NULL)`).run(JSON.stringify({ enabled: true, dailyBudgetCents: 50 }));
    ldb.exec('DROP TABLE x_post_budget');
    ldb.close();
    restoreLibrary(dir, backup, new Date());
    const [xState] = read(livePath, "SELECT settings FROM x_feed_state WHERE account_id = 'acct-1'");
    assert.equal(JSON.parse(xState.settings).enabled, false, 'missing live x_post_budget must force X disabled');
  }

  // 2. Malformed live X JSON retains an explicit disabled shared row and pauses individual X sources.
  {
    const { dir, backup } = await library(t);
    const backupPath = join(dir, 'backups', backup);
    const livePath = join(dir, FILE);
    const bdb = new DatabaseSync(backupPath);
    bdb.prepare(`INSERT OR REPLACE INTO x_feed_state(account_id, settings, cursor, last_checked_at, last_attempt_at, last_error)
      VALUES ('acct-1', ?, NULL, NULL, NULL, NULL)`).run(JSON.stringify({ enabled: true, dailyBudgetCents: 1000 }));
    bdb.prepare(`INSERT INTO sources(id, connector_id, name, config, enabled, weight, created_at)
      VALUES ('x-person', 'x', 'Person', '{"username":"person"}', 1, 5, '2026-10-01T00:00:00.000Z')`).run();
    bdb.close();
    const ldb = new DatabaseSync(livePath);
    ldb.prepare(`INSERT OR REPLACE INTO x_feed_state(account_id, settings, cursor, last_checked_at, last_attempt_at, last_error)
      VALUES ('acct-1', '{bad-json', NULL, NULL, NULL, NULL)`).run();
    ldb.close();
    restoreLibrary(dir, backup, new Date());
    const [xState] = read(livePath, "SELECT settings FROM x_feed_state WHERE account_id = 'acct-1'");
    assert.equal(JSON.parse(xState.settings).enabled, false);
    const [xSource] = read(livePath, "SELECT enabled FROM sources WHERE id = 'x-person'");
    assert.equal(xSource.enabled, 0, 'malformed live X JSON must also pause individual X sources');
  }

  // 3. Duplicate JSON keys in backup x_feed_state beside a damaged live DB still canonicalize to enabled: false.
  {
    const { dir, backup } = await library(t);
    const backupPath = join(dir, 'backups', backup);
    const livePath = join(dir, FILE);
    const bdb = new DatabaseSync(backupPath);
    bdb.prepare(`INSERT OR REPLACE INTO x_feed_state(account_id, settings, cursor, last_checked_at, last_attempt_at, last_error)
      VALUES ('acct-1', '{"enabled":false,"dailyBudgetCents":1000,"favorites":[],"interests":[],"mutedWords":[],"enabled":true}', NULL, NULL, NULL, NULL)`).run();
    bdb.close();
    writeFileSync(livePath, Buffer.alloc(8192, 'x'));
    restoreLibrary(dir, backup, new Date());
    const [xState] = read(livePath, "SELECT settings FROM x_feed_state WHERE account_id = 'acct-1'");
    assert.equal(JSON.parse(xState.settings).enabled, false, 'duplicate enabled keys must canonicalize to false');
  }

  // 4. Live disabled X schedule (schedule.section.x = []) survives restoring a backup whose schedule.section.x = [7].
  {
    const { dir, backup } = await library(t);
    const backupPath = join(dir, 'backups', backup);
    const livePath = join(dir, FILE);
    const bdb = new DatabaseSync(backupPath);
    bdb.prepare("INSERT OR REPLACE INTO library_settings(key, value) VALUES ('schedule.section.x', '[7]')").run();
    bdb.close();
    const ldb = new DatabaseSync(livePath);
    ldb.prepare("INSERT OR REPLACE INTO library_settings(key, value) VALUES ('schedule.section.x', '[]')").run();
    ldb.close();
    restoreLibrary(dir, backup, new Date());
    const [sched] = read(livePath, "SELECT value FROM library_settings WHERE key = 'schedule.section.x'");
    assert.deepEqual(JSON.parse(sched.value), [], 'restore must preserve live disabled X schedule');
  }

  // 5. Negative or corrupt live x_post_budget disables X on restore, and live budget reservation refuses negative rows (H-01).
  {
    const { dir, backup } = await library(t);
    const livePath = join(dir, FILE);
    const today = new Date().toLocaleDateString('en-CA');
    const ldb = new DatabaseSync(livePath);
    ldb.prepare(`INSERT OR REPLACE INTO x_feed_state(account_id, settings, cursor, last_checked_at, last_attempt_at, last_error)
      VALUES ('acct-1', ?, NULL, NULL, NULL, NULL)`).run(JSON.stringify({ enabled: true, dailyBudgetCents: 50 }));
    ldb.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-1', ?, -500000)`).run(today);
    ldb.close();
    restoreLibrary(dir, backup, new Date());
    const [xState] = read(livePath, "SELECT settings FROM x_feed_state WHERE account_id = 'acct-1'");
    assert.equal(JSON.parse(xState.settings).enabled, false, 'negative live x_post_budget must fail closed and disable X');
    const budgetRows = read(livePath, "SELECT used_micros FROM x_post_budget WHERE account_id = 'acct-1' AND day = ?", today);
    assert.equal(budgetRows.some(row => row.used_micros < 0), false, 'negative x_post_budget rows must never be copied into restored DB');

    // Also verify live Store reservation fails closed directly if a DB row is tampered to negative.
    const service = openLibrary(dir);
    try {
      const now = Date.now();
      const day = budgetDay(now);
      service.store.xConfigure('acct-1', { enabled: true, dailyBudgetCents: 50, favorites: [], interests: [], mutedWords: [] }, false);
      service.store.db.prepare(`INSERT OR REPLACE INTO sources(id, connector_id, name, config, enabled, weight, created_at)
        VALUES ('x-1', 'x', 'One', '{"username":"one"}', 1, 5, '2026-10-01T00:00:00.000Z')`).run();
      service.store.db.prepare(`INSERT OR REPLACE INTO account_sources(provider, account_id, remote_id, source_id, present)
        VALUES ('x', 'acct-1', 'r1', 'x-1', 1)`).run();
      service.store.db.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-1', ?, -500000)`).run(day);
      const budget = service.store.xBudget('acct-1', now);
      assert.equal(budget.remainingPosts, 0, 'negative ledger must report 0 remaining posts');
      const reserved = service.store.reserveXPosts('acct-1', 'tok', now, true, 50);
      assert.equal(reserved.reason, 'budget_exhausted', 'negative ledger must refuse post reservations');
      assert.equal(reserved.limit, 0, 'negative ledger must allow 0 posts');
      const spent = service.store.reserveXSpend('acct-1', 5000, now);
      assert.equal(spent, null, 'negative ledger must refuse spend reservations');
    } finally {
      service.close();
    }
  }

  // 6. Inherited live X schedule [7, 19] survives restoring a backup with no schedule.default (never silently adding noon),
  //    and malformed explicit live schedule.section.x fails closed to [] (H-01a).
  {
    const { dir, backup } = await library(t);
    const livePath = join(dir, FILE);
    const ldb = new DatabaseSync(livePath);
    ldb.prepare("INSERT OR REPLACE INTO library_settings(key, value) VALUES ('schedule.default', '[7,19]')").run();
    ldb.prepare("DELETE FROM library_settings WHERE key = 'schedule.section.x'").run();
    ldb.close();
    restoreLibrary(dir, backup, new Date());
    const service = openLibrary(dir);
    try {
      const xSched = service.scheduleStatus().sections.find(section => section.id === 'x');
      assert.deepEqual(xSched.effectiveHours, [7, 19], 'restoring a backup without schedule.default must not add noon (12) to X');
    } finally {
      service.close();
    }
  }
  {
    const { dir, backup } = await library(t);
    const livePath = join(dir, FILE);
    const ldb = new DatabaseSync(livePath);
    ldb.prepare("INSERT OR REPLACE INTO library_settings(key, value) VALUES ('schedule.section.x', '{malformed')").run();
    ldb.close();
    restoreLibrary(dir, backup, new Date());
    const [sched] = read(livePath, "SELECT value FROM library_settings WHERE key = 'schedule.section.x'");
    assert.deepEqual(JSON.parse(sched.value), [], 'malformed live schedule.section.x must fail closed to []');
  }

  // 7. Mixed corrupt restore preserves exact valid today spend (NOT $100/$300 synthetic charges!), marks accountingUnavailable,
  //    and blocks reserveXSpend; invalid-date-only account without x_feed_state fails closed live and after restore;
  //    oversized SQLite rowid (9223372036854775807) in backup does not throw ERR_OUT_OF_RANGE; damaged live DB locks X budget (H-01).
  {
    const { dir, backup } = await library(t);
    const livePath = join(dir, FILE);
    const now = Date.now();
    const today = budgetDay(now);
    const weekAgo = budgetDay(now - 6 * 86_400_000);
    const ldb = new DatabaseSync(livePath);
    ldb.prepare(`INSERT OR REPLACE INTO x_feed_state(account_id, settings, cursor, last_checked_at, last_attempt_at, last_error)
      VALUES ('acct-1', ?, NULL, NULL, NULL, NULL)`).run(JSON.stringify({ enabled: true, dailyBudgetCents: 50 }));
    ldb.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-1', ?, 500000)`).run(today);
    ldb.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-1', '2026-01-01', -1)`).run();
    ldb.close();
    restoreLibrary(dir, backup, new Date(now));
    const service = openLibrary(dir);
    try {
      assert.equal(service.store.xFeedState('acct-1').settings.enabled, false, 'mixed corrupt ledger must disable shared X');
      const budget1 = service.store.xBudget('acct-1', now);
      assert.equal(budget1.usedOrReservedCents, 50, 'valid $0.50 today spend must be preserved accurately, never overwritten with $100');
      assert.equal(budget1.accountingUnavailable, true, 'unverifiable accounting must be explicitly distinguished from actual charges');
      assert.equal(budget1.remainingMicros, 0, 'valid today spend + unverified ledger must leave 0 remaining');
      assert.equal(budget1.remainingPosts, 0);
      assert.equal(service.store.xSpentSince('acct-1', weekAgo), 500000, '7-day spending must report exact $0.50, not synthetic $300');
      assert.equal(service.store.reserveXSpend('acct-1', 5000, now), null, 'unverified ledger must block reserveXSpend too');

      // Live validation: oversized 64-bit int, fractional REAL, and invalid calendar date (with NO x_feed_state) must fail closed
      // without exposing Number.MAX_SAFE_INTEGER ($9.007B) as recorded spending.
      service.store.db.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-2', ?, 9223372036854775807)`).run(today);
      assert.equal(service.store.xBudget('acct-2', now).remainingPosts, 0);
      assert.equal(service.store.xBudget('acct-2', now).usedOrReservedCents, 0, 'unreadable today row must not fabricate fake charges');
      assert.equal(service.store.xBudget('acct-2', now).accountingUnavailable, true);
      assert.equal(service.store.reserveXSpend('acct-2', 5000, now), null);
      assert.equal(service.store.xSpentSince('acct-2', today), 0, 'corrupt row must never expose $9.007B sentinel as recorded spending');

      service.store.db.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-3', ?, 123.5)`).run(today);
      assert.equal(service.store.xBudget('acct-3', now).remainingPosts, 0);
      assert.equal(service.store.xBudget('acct-3', now).accountingUnavailable, true);
      assert.equal(service.store.xSpentSince('acct-3', today), 0);

      // Invalid-date-only account with an enabled source and valid daily allowance must block ALL live reservations.
      service.store.xConfigure('acct-4', { enabled: true, dailyBudgetCents: 50, favorites: [], interests: [], mutedWords: [] }, false);
      service.store.db.prepare(`INSERT OR REPLACE INTO sources(id, connector_id, name, config, enabled, weight, created_at)
        VALUES ('x-acct4', 'x', 'Four', '{"username":"four"}', 1, 5, '2026-10-01T00:00:00.000Z')`).run();
      service.store.db.prepare(`INSERT OR REPLACE INTO account_sources(provider, account_id, remote_id, source_id, present)
        VALUES ('x', 'acct-4', 'r4', 'x-acct4', 1)`).run();
      service.store.db.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-4', '2026-02-30', 500000)`).run();
      assert.equal(service.store.xSpentSince('acct-4', '2026-01-01'), 0);
      assert.equal(service.store.xBudget('acct-4', now).remainingMicros, 0, 'impossible date anywhere in account ledger must zero remaining');
      assert.equal(service.store.xBudget('acct-4', now).accountingUnavailable, true);
      assert.equal(service.store.reserveXSpend('acct-4', 5000, now), null, 'impossible date must block reserveXSpend');
      assert.equal(service.store.reserveXPosts('acct-4', 'tok-4', now, true, 50).reason, 'budget_exhausted', 'impossible date must block reserveXPosts');

      // Live Unicode whitespace / tab padded account IDs must fail closed for the canonical account.
      service.store.xConfigure('acct-tab', { enabled: true, dailyBudgetCents: 50, favorites: [], interests: [], mutedWords: [] }, false);
      service.store.db.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-tab\t', '2026-02-30', 500000)`).run();
      assert.equal(service.store.xBudget('acct-tab', now).accountingUnavailable, true);
      assert.equal(service.store.reserveXSpend('acct-tab', 5000, now), null);

      service.store.xConfigure('acct-nbsp', { enabled: true, dailyBudgetCents: 50, favorites: [], interests: [], mutedWords: [] }, false);
      service.store.db.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-nbsp\u00a0', '2026-02-30', 500000)`).run();
      assert.equal(service.store.xBudget('acct-nbsp', now).accountingUnavailable, true);
      assert.equal(service.store.reserveXSpend('acct-nbsp', 5000, now), null);

      // U+0085 (NEL) Unicode whitespace must also fail closed live and never bypass canonical validation.
      service.store.xConfigure('acct-nel', { enabled: true, dailyBudgetCents: 50, favorites: [], interests: [], mutedWords: [] }, false);
      service.store.db.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-nel\u0085', ?, 300000)`).run(today);
      service.store.db.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-nel', ?, 300000)`).run(today);
      assert.equal(service.store.xBudget('acct-nel', now).accountingUnavailable, true);
      assert.equal(service.store.reserveXSpend('acct-nel', 5000, now), null);

      // Implausible multi-billion rows must fail closed instead of summing into a $9.007B safe-integer overflow sentinel,
      // and historical spending through today must exclude future-dated rows (including tomorrow's midnight cushion).
      const tomorrow = budgetDay(now + 86_400_000);
      service.store.db.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-ovf', ?, 4503599627370496)`).run(today);
      service.store.db.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-ovf', ?, 4503599627370496)`).run(budgetDay(now - 86_400_000));
      assert.equal(service.store.xBudget('acct-ovf', now).accountingUnavailable, true);
      assert.equal(service.store.xSpentSince('acct-ovf', weekAgo, today), 0);

      service.store.db.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-hist', ?, 5000)`).run(today);
      service.store.db.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-hist', ?, 5000)`).run(tomorrow);
      assert.equal(service.store.xSpentSince('acct-hist', weekAgo, today), 5000, 'historical totals through today must exclude tomorrow cushion');
    } finally {
      service.close();
    }
  }

  // 7b. Invalid-date-only account with NO x_feed_state row in live DB must STILL block reserveXSpend after restore (H-01).
  {
    const { dir, backup } = await library(t);
    const livePath = join(dir, FILE);
    const now = Date.now();
    const ldb = new DatabaseSync(livePath);
    ldb.prepare('DELETE FROM x_feed_state').run();
    ldb.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-no-state', '2026-02-30', 500000)`).run();
    ldb.close();
    restoreLibrary(dir, backup, new Date(now));
    const service = openLibrary(dir);
    try {
      assert.equal(service.store.xBudget('acct-no-state', now).remainingMicros, 0);
      assert.equal(service.store.xBudget('acct-no-state', now).accountingUnavailable, true);
      assert.equal(service.store.reserveXSpend('acct-no-state', 200000, now), null, 'restore must retain invalid-date account ID without x_feed_state');
    } finally {
      service.close();
    }
  }

  // 7c. Oversized SQLite rowid (9223372036854775807) on a corrupt backup x_post_budget row must not throw ERR_OUT_OF_RANGE in keepEverything (H-01).
  {
    const { dir, backup } = await library(t);
    const backupPath = join(dir, 'backups', backup);
    const now = Date.now();
    const bdb = new DatabaseSync(backupPath);
    bdb.exec(`INSERT INTO x_post_budget(rowid, account_id, day, used_micros) VALUES (9223372036854775807, 'acct-big-rowid', '2026-02-30', -5)`);
    bdb.close();
    restoreLibrary(dir, backup, new Date(now));
    const service = openLibrary(dir);
    try {
      assert.equal(service.store.xBudget('acct-big-rowid', now).remainingMicros, 0);
      assert.equal(service.store.xBudget('acct-big-rowid', now).accountingUnavailable, true);
      assert.equal(service.store.reserveXSpend('acct-big-rowid', 5000, now), null);
    } finally {
      service.close();
    }
  }

  // 7d. Damaged unreadable live DB during restore must fail closed on X budget reservations (H-01).
  {
    const { dir, backup } = await library(t);
    const livePath = join(dir, FILE);
    const now = Date.now();
    writeFileSync(livePath, Buffer.alloc(8192, 'x'));
    restoreLibrary(dir, backup, new Date(now));
    const service = openLibrary(dir);
    try {
      assert.equal(service.store.xBudget('any-acct', now).remainingMicros, 0);
      assert.equal(service.store.xBudget('any-acct', now).accountingUnavailable, true);
      assert.equal(service.store.reserveXSpend('any-acct', 5000, now), null);
    } finally {
      service.close();
    }
  }

  // 7e. Padded duplicate account IDs ('123' + ' 123 ') must NOT reopen an exhausted allowance after restore (H-01).
  {
    const { dir, backup } = await library(t);
    const livePath = join(dir, FILE);
    const now = Date.now();
    const today = budgetDay(now);
    const ldb = new DatabaseSync(livePath);
    ldb.prepare(`INSERT OR REPLACE INTO x_feed_state(account_id, settings, cursor, last_checked_at, last_attempt_at, last_error)
      VALUES ('123', ?, NULL, NULL, NULL, NULL)`).run(JSON.stringify({ enabled: true, dailyBudgetCents: 50 }));
    ldb.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('123', ?, 300000)`).run(today);
    ldb.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES (' 123 ', ?, 300000)`).run(today);
    ldb.close();
    restoreLibrary(dir, backup, new Date(now));
    const service = openLibrary(dir);
    try {
      const b = service.store.xBudget('123', now);
      assert.equal(b.usedOrReservedCents, 30, 'canonical $0.30 row stays preserved');
      assert.equal(b.accountingUnavailable, true, 'padded duplicate must lock accounting through restore');
      assert.equal(b.remainingMicros, 0);
      assert.equal(service.store.reserveXSpend('123', 5000, now), null);
    } finally {
      service.close();
    }
  }

  // 7f. Partially malformed x.budgetLocked records (padded account, mixed types, impossible date) must fail closed (H-01).
  {
    const { dir } = await library(t);
    const service = openLibrary(dir);
    try {
      const now = Date.now();
      const today = budgetDay(now);
      const yesterday = budgetDay(now - 86_400_000);
      service.store.xConfigure('123', { enabled: true, dailyBudgetCents: 50, favorites: [], interests: [], mutedWords: [] }, false);
      const malformedLocks = [
        JSON.stringify({ all: false, accounts: [' 123 '], days: [today] }),
        JSON.stringify({ all: false, accounts: [123, '456'], days: [today] }),
        JSON.stringify({ all: true, accounts: [], days: [yesterday, '2026-02-30'] }),
        `{"all":false,"accounts":["123"],"accounts":["456"],"days":["${today}"]}`,
        `{"all":true,"all":false,"accounts":["456"],"days":["${today}"]}`,
      ];
      for (const rawLock of malformedLocks) {
        service.store.db.prepare("INSERT OR REPLACE INTO library_settings(key, value) VALUES ('x.budgetLocked', ?)").run(rawLock);
        assert.equal(service.store.xBudget('123', now).accountingUnavailable, true, `malformed lock ${rawLock} must fail closed`);
        assert.equal(service.store.xBudget('123', now).remainingMicros, 0);
        assert.equal(service.store.reserveXSpend('123', 5000, now), null, `malformed lock ${rawLock} must block reserveXSpend`);
      }
    } finally {
      service.close();
    }
  }

  // 7g. Backing up a locked restored library and restoring that backup into a fresh folder must preserve x.budgetLocked (H-01).
  {
    const { dir, backup } = await library(t);
    const livePath = join(dir, FILE);
    const now = Date.now();
    const ldb = new DatabaseSync(livePath);
    ldb.prepare('DELETE FROM x_feed_state').run();
    ldb.prepare(`INSERT OR REPLACE INTO x_post_budget(account_id, day, used_micros) VALUES ('acct-chained', '2026-02-30', 500000)`).run();
    ldb.close();
    restoreLibrary(dir, backup, new Date(now));
    const afterFirst = openLibrary(dir);
    let secondBackup;
    try {
      assert.equal(afterFirst.store.reserveXSpend('acct-chained', 5000, now), null, 'first restore must refuse spend');
      secondBackup = (await afterFirst.backupCreate()).name;
    } finally {
      afterFirst.close();
    }
    const freshDir = mkdtempSync(join(tmpdir(), 'fn-restore-chained-'));
    t.after(() => rmSync(freshDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
    mkdirSync(join(freshDir, 'backups'));
    copyFileSync(join(dir, 'backups', secondBackup), join(freshDir, 'backups', secondBackup));
    restoreLibrary(freshDir, secondBackup, new Date(now));
    const afterSecond = openLibrary(freshDir);
    try {
      assert.equal(afterSecond.store.xBudget('acct-chained', now).accountingUnavailable, true, 'second restore must preserve budget lock');
      assert.equal(afterSecond.store.reserveXSpend('acct-chained', 5000, now), null, 'second restore must still refuse spend');
    } finally {
      afterSecond.close();
    }
  }

  // 8. Backup duplicate-hour default [1,2,2,3,4], backup with no default + startup scheduleSeed, and non-string live X schedule never widen X (H-01a).
  {
    const { dir, backup } = await library(t);
    const backupPath = join(dir, 'backups', backup);
    const livePath = join(dir, FILE);
    const bdb = new DatabaseSync(backupPath);
    bdb.prepare("INSERT OR REPLACE INTO library_settings(key, value) VALUES ('schedule.default', '[1,2,2,3,4]')").run();
    bdb.close();
    const ldb = new DatabaseSync(livePath);
    ldb.prepare("INSERT OR REPLACE INTO library_settings(key, value) VALUES ('schedule.default', '[7,12,19]')").run();
    ldb.prepare("DELETE FROM library_settings WHERE key = 'schedule.section.x'").run();
    ldb.close();
    restoreLibrary(dir, backup, new Date());
    const service = openLibrary(dir);
    try {
      assert.deepEqual(service.scheduleStatus().sections.find(s => s.id === 'x').effectiveHours, [7, 12, 19]);
    } finally {
      service.close();
    }
  }
  {
    const { dir, backup } = await library(t);
    const backupPath = join(dir, 'backups', backup);
    const livePath = join(dir, FILE);
    const bdb = new DatabaseSync(backupPath);
    bdb.prepare("DELETE FROM library_settings WHERE key = 'schedule.default'").run();
    bdb.close();
    const ldb = new DatabaseSync(livePath);
    ldb.prepare("INSERT OR REPLACE INTO library_settings(key, value) VALUES ('schedule.default', '[7,12,19]')").run();
    ldb.prepare("DELETE FROM library_settings WHERE key = 'schedule.section.x'").run();
    ldb.close();
    restoreLibrary(dir, backup, new Date());
    const service = openLibrary(dir);
    try {
      service.scheduleSeed([1, 7, 12, 19]);
      assert.deepEqual(service.scheduleStatus().sections.find(s => s.id === 'x').effectiveHours, [7, 12, 19], 'startup scheduleSeed must not widen restored X hours');
    } finally {
      service.close();
    }
  }
  {
    const { dir, backup } = await library(t);
    const livePath = join(dir, FILE);
    const ldb = new DatabaseSync(livePath);
    ldb.prepare("INSERT OR REPLACE INTO library_settings(key, value) VALUES ('schedule.section.x', 123)").run();
    ldb.close();
    restoreLibrary(dir, backup, new Date());
    const [sched] = read(livePath, "SELECT value FROM library_settings WHERE key = 'schedule.section.x'");
    assert.deepEqual(JSON.parse(sched.value), [], 'non-string live schedule.section.x must fail closed to []');
  }
});
