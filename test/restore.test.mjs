import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir, uptime } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { listBackups, restoreLibrary } from '../dist/core/backups.js';
import { InternetService } from '../dist/core/service.js';
import { RESTORE_READY, RESTORING, finishRestore } from '../dist/core/store.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

// Bringing a backup back in the library's own place: what was there is set aside whole, and a restore that can't work or
// is cut short never leaves a person without a library. Everything here is synthetic.

const FILE = 'fn-internet.sqlite';
const KEY = 'synthetic-key-0123456789';
const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [] }) };
const openLibrary = dir => new InternetService(dir, [connector]);
const notes = dir => { const service = openLibrary(dir); try { return service.noteList({}).items.map(note => note.title).sort(); } finally { service.close(); } };
const read = (path, sql) => { const db = new DatabaseSync(path, { readOnly: true }); try { return db.prepare(sql).all().map(row => ({ ...row })); } finally { db.close(); } };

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
  const child = spawn(process.execPath, ['--import', fileURLToPath(new URL('./no-os-store.mjs', import.meta.url)), fileURLToPath(new URL('../dist/adapters/web.js', import.meta.url)), ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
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
  // As they are now, because they're what a person allows or this computer has.
  now: ['agent.localModel', 'agent.readable', 'agent.webSearch', 'backup.settings', 'channel.', 'channel.mastodon.account', 'speech.settings'],
  // As they are now, with the backup filling in what the library in use never had.
  filled: ['podcast.autoChapters', 'podcast.checked.', 'podcast.defaults', 'podcast.last.', 'podcast.libraryMaxMiB', 'podcast.noTranscript.', 'podcast.playback.defaults', 'podcast.settings.'],
  // The same, one chat or automation at a time.
  bindings: ['agent.localModel.chatEndpoints', 'agent.localModel.automationEndpoints'],
  backup: ['home.choice', 'home.schedule', 'home.schedule.before', 'rss.fullText.', 'schedule.default', 'schedule.section.'],
  // Left out on purpose: keep limits, setup, which reads as finished without it, and what podcast jobs were asked for, because the jobs go.
  gone: ['onboarding.state', 'podcast.elevenlabsDispatched.', 'podcast.provider.', 'podcast.request.', 'retention.backedUp', 'retention.default', 'retention.lastSweep', 'retention.section.', 'retention.sweptOn'],
  // A restored library is another library to a phone.
  fresh: ['library.id'],
};
const PODCASTS = SETTINGS.filled.filter(key => key !== 'podcast.noTranscript.');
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

/** A backup whose settings all say "backup", and the library since, whose settings all say "now". */
async function settled(t) {
  const { dir, backup } = await library(t);
  const fill = (path, value) => {
    const db = new DatabaseSync(path);
    const set = db.prepare('INSERT OR REPLACE INTO library_settings(key, value) VALUES (?, ?)');
    for (const key of Object.values(SETTINGS).flat()) {
      if (SETTINGS.bindings.includes(key)) set.run(key, JSON.stringify({ both: value, [value]: value }));
      else set.run(named(key), JSON.stringify(value));
    }
    for (const key of [...SETTINGS.filled, 'channel.']) set.run(`${key}only-${value}`, JSON.stringify(value));
    db.close();
  };
  fill(join(dir, 'backups', backup), 'backup');
  fill(join(dir, FILE), 'now');
  const settings = () => Object.fromEntries(read(join(dir, FILE), 'SELECT key, value FROM library_settings').map(row => [row.key, JSON.parse(row.value)]));
  return { dir, backup, settings };
}

test('a restore in the app drops no setting silently', async t => {
  const { dir, backup, settings } = await settled(t);
  restoreLibrary(dir, backup, new Date());
  const after = settings();
  for (const key of [...SETTINGS.now, ...SETTINGS.filled]) assert.equal(after[named(key)], 'now', key);
  for (const key of SETTINGS.backup) assert.equal(after[named(key)], 'backup', key);
  for (const key of SETTINGS.gone) assert.equal(after[named(key)], undefined, key);
  for (const key of SETTINGS.filled) assert.deepEqual([after[`${key}only-now`], after[`${key}only-backup`]], ['now', 'backup'], key);
  for (const key of SETTINGS.bindings) assert.deepEqual(after[key], { both: 'now', now: 'now', backup: 'backup' }, key);
  assert.equal(after['channel.only-backup'], undefined, 'sending someone allowed back then is not allowed again');
  assert.match(after['library.id'], /^[0-9a-f-]{36}$/);
});

test('beside a library too damaged to read, podcast choices start again and chats still know their local model server', async t => {
  const { dir, backup, settings } = await settled(t);
  writeFileSync(join(dir, FILE), Buffer.alloc(8192, 'x'));
  restoreLibrary(dir, backup, new Date());
  const after = settings();
  for (const key of PODCASTS) assert.equal(after[named(key)], undefined, key);
  assert.equal(after['podcast.noTranscript.one'], 'backup', 'a transcript someone removed is not made again');
  for (const key of SETTINGS.bindings) assert.deepEqual(after[key], { both: 'backup', backup: 'backup' }, key);
  assert.equal(after['agent.localModel'], undefined);
});
