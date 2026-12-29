import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { FAULT_WORDS, failureLine, failureLog, libraryFault, plainReason, RefusedError, routeShape, startFailure } from '../dist/core/failures.js';
import { InternetService } from '../dist/core/service.js';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

// What a person and the log are told when the library, its disk, or the code itself is what failed. Everything here is
// synthetic, and nothing reaches the network.

const FILE = 'fn-internet.sqlite';
const sqlite = (errcode, message = 'synthetic') => Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR', errcode });
const system = (code, message = `${code}: synthetic`) => Object.assign(new Error(message), { code });
const connector = { id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async () => ({ items: [] }) };

const ends = new WeakMap();
/** Undoes what a test set up, last first. Windows can't remove a library that's still open, and one left open never lets the tests end. */
function atEnd(t, step) {
  if (!ends.has(t)) {
    const steps = [];
    ends.set(t, steps);
    t.after(async () => { for (const undo of steps.reverse()) await undo(); });
  }
  ends.get(t).push(step);
}

function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-failures-'))));
  atEnd(t, () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

test('a full disk, a damaged file, a busy library, and one that can\'t be reached are told apart', () => {
  assert.equal(libraryFault(sqlite(11)), 'damaged');
  assert.equal(libraryFault(sqlite(26)), 'damaged');
  assert.equal(libraryFault(sqlite(267)), 'damaged', 'an extended code keeps its kind');
  assert.equal(libraryFault(sqlite(13)), 'full');
  assert.equal(libraryFault(system('ENOSPC')), 'full');
  assert.equal(libraryFault(sqlite(5)), 'busy');
  assert.equal(libraryFault(sqlite(1032)), 'no-access');
  assert.equal(libraryFault(sqlite(14)), 'no-access');
  assert.equal(libraryFault(new Error('Wrapped.', { cause: sqlite(13) })), 'full');
  for (const other of [sqlite(1), sqlite(19), system('ENOENT'), system('ECONNRESET'), new Error('disk is full'), new TypeError('x'), 'full', null]) assert.equal(libraryFault(other), null);
});

test('a start that fails passes on what the app wrote, names what SQLite and Node meant, and leaves the rest to the log', () => {
  const wrote = 'The credential directory must be owned by this account, not a symbolic link, and have mode 0700.';
  assert.deepEqual(startFailure(new Error(wrote)), { code: 'startup_failed', message: wrote });
  assert.equal(startFailure(sqlite(26, 'file is not a database')).code, 'library_damaged');
  assert.match(startFailure(sqlite(26, 'file is not a database')).message, /damaged, so it can't be opened\. Restore a backup/);
  assert.equal(startFailure(sqlite(13)).code, 'disk_full');
  assert.equal(startFailure(sqlite(5)).code, 'library_in_use');
  assert.equal(startFailure(system('EACCES')).code, 'library_no_access');
  const upgrade = new Error('This library needs upgrading, and nothing was changed. The disk is full.', { cause: sqlite(13) });
  assert.deepEqual(startFailure(upgrade), { code: 'disk_full', message: upgrade.message }, 'the app\'s own sentence says more');
  assert.deepEqual(startFailure(new TypeError("Cannot read properties of undefined (reading 'x')")), { code: 'startup_failed', message: null });
  assert.deepEqual(startFailure(system('ERR_PARSE_ARGS_UNKNOWN_OPTION', "Unknown option '--x'")), { code: 'startup_failed', message: null });
  assert.equal(plainReason(sqlite(11, 'database disk image is malformed'), 'Failed.'), FAULT_WORDS.damaged);
  assert.equal(plainReason(new Error('Said by the app.'), 'Failed.'), 'Said by the app.');
  assert.equal(plainReason(null, 'Failed.'), 'Failed.');
});

test('a line in the log says what kind of failure it was, without a key, an address, or the home folder', () => {
  const error = new RangeError(`Bad reply from https://person:pass@feeds.example.com/private/abc?token=hidden for KEY-123456\n  in ${join(homedir(), 'Library', 'x')}`);
  const line = failureLine('GET /api/library/items', error, text => text.replaceAll('KEY-123456', '[redacted]'));
  assert.match(line, /^GET \/api\/library\/items: RangeError: Bad reply from https:\/\/feeds\.example\.com for \[redacted\] in ~/);
  assert.match(line, /\(failures\.test\.mjs:\d+\)$/, 'and where in the code it was, by the file\'s own name');
  for (const hidden of ['pass', 'token', 'hidden', 'KEY-123456', homedir(), '\n']) assert.ok(!line.includes(hidden), hidden);
  assert.match(failureLine('Starting', sqlite(11, 'database disk image is malformed')), /^Starting: Error SQLite 11: database disk image is malformed/);
  assert.match(failureLine('X', new RefusedError('No.')), /^X: RefusedError: No\./);
  assert.equal(failureLine('X', 'text'), "X: something that isn't an error was thrown");
  assert.equal(routeShape('/api/v1/sources/5f0c-11/items'), '/api/v1/sources/:id/items');
  assert.equal(routeShape('/api/credentials/xai.apiKey'), '/api/credentials/:id');
  assert.equal(routeShape('/api/library/backups/fn-internet-20261001-080000-000.sqlite'), '/api/library/backups/:id');
});

test('a failure that repeats is written once a minute, with how many there were', () => {
  let now = Date.parse('2026-10-05T12:00:00Z');
  const lines = [];
  const log = failureLog(line => lines.push(line), () => now);
  for (let n = 0; n < 5; n += 1) log('GET /api/status: Error');
  log('GET /api/sources: Error');
  now += 61_000;
  log('GET /api/status: Error');
  assert.deepEqual(lines, [
    '2026-10-05T12:00:00.000Z GET /api/status: Error\n', '2026-10-05T12:00:00.000Z GET /api/sources: Error\n',
    '2026-10-05T12:01:01.000Z GET /api/status: Error (4 more like this since the last line)\n',
  ]);
  assert.doesNotThrow(() => failureLog(() => { throw new Error('No room.'); })('x'));
});

async function serve(t, service) {
  const lines = [];
  const server = createWebServer(service, { log: line => lines.push(line) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  atEnd(t, async () => { await closeWebServer(server); try { service.close(); } catch { /* Closed already. */ } });
  const { port } = server.address();
  const get = path => new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }));
    }).on('error', reject);
  });
  return { get, lines };
}

test('an answer names a full disk or a damaged library, and each failure nobody planned for gets one line', async t => {
  const service = new InternetService(library(t), [connector]);
  const { get, lines } = await serve(t, service);
  const expected = [
    [sqlite(11, 'database disk image is malformed'), 500, 'internal', FAULT_WORDS.damaged],
    [sqlite(13, 'database or disk is full'), 500, 'internal', FAULT_WORDS.full],
    [sqlite(5, 'database is locked'), 503, 'unavailable', FAULT_WORDS.busy],
    [new TypeError('Cannot read properties of undefined'), 500, 'internal', 'The local server could not complete this request.'],
  ];
  for (const [error, status, code, sentence] of expected) {
    service.status = () => { throw error; };
    const answer = await get('/api/v1/status');
    assert.deepEqual([answer.status, answer.json.code, answer.json.error], [status, code, sentence]);
  }
  assert.equal(lines.length, expected.length);
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z GET \/api\/v1\/status: Error SQLite 11: database disk image is malformed/);
  assert.match(lines[3], /TypeError: Cannot read properties of undefined/);

  // Something the server planned for isn't a failure, so it's answered and not logged.
  assert.equal((await get('/api/v1/nothing-here')).status, 404);
  assert.equal(lines.length, expected.length);
});

/** Starts the real server as the app does, and waits for it to say what happened. */
function start(dir) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['--import', new URL('./no-os-store.mjs', import.meta.url).href, fileURLToPath(new URL('../dist/adapters/web.js', import.meta.url)), '--desktop', '--data-dir', dir, '--port', '45871'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    child.stdout.on('data', chunk => { out += chunk; if (out.includes('"listening"')) child.stdin.end(); });
    child.stderr.on('data', chunk => { err += chunk; });
    child.once('close', code => resolve({ code, events: out.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)), err }));
  });
}

test('the real server says why it can\'t open a library, to the window and in its log', { timeout: 60_000 }, async t => {
  const damaged = library(t);
  new InternetService(damaged, [connector]).close();
  writeFileSync(join(damaged, FILE), Buffer.alloc(8192, 'x'));
  const before = readFileSync(join(damaged, FILE));
  const said = await start(damaged);
  assert.equal(said.code, 1);
  assert.deepEqual(said.events.map(event => [event.event, event.code]), [['error', 'library_damaged']]);
  assert.match(said.events[0].message, /This library's file is damaged/);
  assert.match(said.err, /Starting: Error SQLite 26: file is not a database/);
  assert.deepEqual(readFileSync(join(damaged, FILE)), before, 'and it changes nothing');

  if (process.platform !== 'win32') {
    const open = library(t);
    new InternetService(open, [connector]).close();
    mkdirSync(join(open, 'credentials'), { recursive: true });
    chmodSync(join(open, 'credentials'), 0o755);
    const refused = await start(open);
    assert.deepEqual(refused.events.map(event => event.code), ['startup_failed']);
    assert.match(refused.events[0].message, /must be owned by this account, not a symbolic link, and have mode 0700/);
  }
});

test('a second folder that\'s away is a warning beside a finished backup, and never stops a removal', async t => {
  const dir = library(t);
  const second = mkdtempSync(join(tmpdir(), 'fn-second-'));
  atEnd(t, () => rmSync(second, { recursive: true, force: true }));
  const one = { externalId: 'a', url: 'https://feeds.example.com/a/1', title: 'Synthetic story', kind: 'article', publishedAt: '2026-10-05T12:00:00.000Z' };
  const service = new InternetService(dir, [{ ...connector, sync: async () => ({ items: [one] }) }]);
  atEnd(t, () => { try { service.close(); } catch { /* Closed already. */ } });
  service.sourceAdd({ connectorId: 'rss', name: 'Synthetic', config: { url: 'https://feeds.example.com/a' } });
  await service.sync();
  service.backupSettingsSet({ copyTo: second });
  rmSync(second, { recursive: true });

  const made = await service.backupCreate();
  assert.match(made.copyProblem, /wasn't copied to the second folder, because it can't be found/);
  assert.ok(existsSync(made.path));
  assert.equal(service.backupSettings().lastAutoError, made.copyProblem, 'Settings says so');

  const [source] = service.sourceList({}).items;
  const preview = service.sourceRemovalPreview(source.id);
  assert.equal(preview.backupFirst, true);
  await service.sourceRemove(source.id, preview.removes);
  assert.equal(service.sourceList({}).items.length, 0, 'the first removal goes ahead on the copy it has');
  assert.equal(readdirSync(join(dir, 'backups')).length, 2, 'with one backup of its own');

  mkdirSync(second);
  const again = await service.backupCreate();
  assert.equal(again.copyProblem, undefined);
  assert.deepEqual(readdirSync(second), [again.name]);
  assert.equal(service.backupSettings().lastAutoError, null, 'and the warning goes once a copy is made');
});

test('a backup that finds no room blames the disk, not the file', async t => {
  const dir = library(t);
  const service = new InternetService(dir, [connector]);
  atEnd(t, () => service.close());
  service.store.backupTo = async () => { throw sqlite(13, 'database or disk is full'); };
  await assert.rejects(service.backupCreate(), error => libraryFault(error) === 'full');
  assert.deepEqual(readdirSync(join(dir, 'backups')), [], 'nothing half made is left');
  service.backupSettingsSet({ schedule: 'weekly' });
  assert.equal(await service.backupAutoTick(), null);
  assert.equal(service.backupSettings().lastAutoError, FAULT_WORDS.full);
});

test('failureLine redacts multiline stack injections, malformed credential URLs, Bearer tokens, and preserves causes', () => {
  const secret = 'SUPER-SECRET-KEY-987654';
  const multiline = new Error(`Failed\n    at ${secret} (fake.js:1:1)\nhttps://user:p@ss@host.example.com/secret?token=tok123\nhttps://user:pa?ss@host.example.com/secret\nBearer my-bearer-secret-value`);
  const line = failureLine('GET /api/v1/status', multiline, text => text.replaceAll(secret, '[redacted]'));
  for (const leaked of [secret, 'p@ss', 'pa?ss', 'tok123', 'my-bearer-secret-value', '\n']) {
    assert.ok(!line.includes(leaked), `must not leak ${leaked}: ${line}`);
  }
  assert.match(line, /https:\/\/host\.example\.com/);

  const wrapped = new Error('Could not open library.', { cause: Object.assign(new Error('permission denied'), { code: 'EACCES' }) });
  assert.equal(startFailure(wrapped).code, 'library_no_access');
  assert.match(failureLine('Starting', wrapped), /caused by Error EACCES: permission denied/);
  assert.equal(libraryFault(sqlite(3)), 'no-access');
  assert.equal(libraryFault(sqlite(15)), 'busy');
  assert.equal(libraryFault(system('ENODEV')), 'no-access');
});
