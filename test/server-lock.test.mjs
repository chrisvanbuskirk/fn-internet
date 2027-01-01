import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startFailure } from '../dist/core/failures.js';
import { holdServer, SERVER_LOCK_WAIT_MS, SERVER_NOTE_FILE } from '../dist/core/server-lock.js';
import { LibraryInUse } from '../dist/core/store.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

// One server at a time on a library, whatever ports they ask for. Synthetic libraries only, and nothing reaches the network.

const program = name => fileURLToPath(new URL(`../dist/adapters/${name}.js`, import.meta.url));
const noStore = ['--import', new URL('./no-os-store.mjs', import.meta.url).href];

/** A library folder, and one cleanup that stops everything using it before it goes, because Windows can't remove an open one. */
function library(t) {
  const dir = plainLibrary(realpathSync(mkdtempSync(join(tmpdir(), 'fn-server-lock-'))));
  const children = [];
  const releases = [];
  t.after(async () => {
    // First what this process holds. Letting go twice does nothing.
    for (const release of releases) release();
    for (const child of children) if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); }
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const hold = async (note, wait) => {
    const release = await holdServer(dir, note, wait);
    releases.push(release);
    return release;
  };
  return { dir, children, hold };
}

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

/** Starts the real server as the app does, and gives back the first thing it says. */
async function start({ dir, children }, port, version) {
  const child = spawn(process.execPath, [...noStore, program('web'), '--desktop', '--data-dir', dir, '--port', String(port), '--app-version', version], { stdio: ['pipe', 'pipe', 'ignore'] });
  children.push(child);
  const event = await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; if (out.includes('\n')) resolve(JSON.parse(out.split('\n')[0])); });
    child.once('exit', code => reject(new Error(`It exited with ${code} and said nothing.`)));
  });
  return { child, event };
}

test('a second server is refused by name, and the next one gets the library once the first lets go', async t => {
  const { dir, hold } = library(t);
  const letGo = await hold({ port: 4317, version: '0.4.0-beta.7' });
  const refused = await hold({ port: 4400 }, 0).then(() => null, error => error);
  assert.ok(refused instanceof LibraryInUse);
  assert.deepEqual(startFailure(refused), { code: 'library_in_use', message: 'fn internet 0.4.0-beta.7 is already running with this library, on port 4317. Quit it, then try again.' });
  assert.equal(JSON.parse(readFileSync(join(dir, SERVER_NOTE_FILE), 'utf8')).port, 4317, 'and the note is still the first one\'s');

  letGo();
  assert.equal(existsSync(join(dir, SERVER_NOTE_FILE)), false);
  const next = await hold({ port: 4400 }, 0);
  letGo();
  await assert.rejects(hold({ port: 4500 }, 0), /Another fn internet server is already running with this library, on port 4400\./, 'letting go twice does nothing to the next one');
  next();
});

test('it waits for a server that is still closing', async t => {
  const { hold } = library(t);
  const letGo = await hold({ port: 4317 });
  setTimeout(letGo, 300);
  (await hold({ port: 4317 }, 10_000))();
});

test('a note that is missing, broken, or not from the app only makes the message shorter', async t => {
  const { dir, hold } = library(t);
  const letGo = await hold({ port: 4317, version: '1.0.0' });
  const said = () => hold({ port: 4400 }, 0).then(() => null, error => error.message);
  for (const note of ['{', 'null', '{"port":"4317"}', '{"port":70000,"version":"1.0.0"}']) {
    writeFileSync(join(dir, SERVER_NOTE_FILE), note);
    assert.equal(await said(), 'Another fn internet server is already running with this library. Quit it, then try again.');
  }
  writeFileSync(join(dir, SERVER_NOTE_FILE), JSON.stringify({ port: 4317, version: 'Call this number' }));
  assert.equal(await said(), 'Another fn internet server is already running with this library, on port 4317. Quit it, then try again.');
  rmSync(join(dir, SERVER_NOTE_FILE));
  assert.equal(await said(), 'Another fn internet server is already running with this library. Quit it, then try again.');
  letGo();
});

test('the lock outlasts garbage collection when nothing else refers to it', async t => {
  const { dir } = library(t);
  // In a process of its own, because nothing here could let go of it afterwards, and Windows can't remove an open file.
  const script = `
    import { holdServer } from ${JSON.stringify(new URL('../dist/core/server-lock.js', import.meta.url).href)};
    await holdServer(process.argv[1], { port: 4317 });
    for (let round = 0; round < 5; round += 1) { gc(); await new Promise(resolve => setImmediate(resolve)); }
    console.log(await holdServer(process.argv[1], { port: 4400 }, 0).then(() => 'lost', error => error.constructor.name));`;
  const { stdout } = await promisify(execFile)(process.execPath, ['--expose-gc', '--input-type=module', '-e', script, dir]);
  assert.equal(stdout.trim(), 'LibraryInUse');
});

test('real servers: one per library on any port, the CLI beside it, and a killed one leaves nothing behind', { timeout: 120_000 }, async t => {
  const place = library(t);
  const [first, second] = [await freePort(), await freePort()];
  const running = await start(place, first, '1.2.3');
  assert.equal(running.event.event, 'listening');
  const token = () => readFileSync(join(place.dir, 'credentials', 'agent-api-token.secret'), 'utf8').trim();
  assert.equal(token(), running.event.agentToken);

  const from = Date.now();
  const [refused, { stdout }] = await Promise.all([
    start(place, second, '1.2.4'),
    // The CLI is meant to work while the app is open, so it doesn't take the lock or wait for it.
    promisify(execFile)(process.execPath, [...noStore, program('cli'), '--data-dir', place.dir, 'sources', 'list']),
  ]);
  assert.deepEqual(refused.event, { event: 'error', code: 'library_in_use', message: `fn internet 1.2.3 is already running with this library, on port ${first}. Quit it, then try again.` });
  assert.ok(Date.now() - from >= SERVER_LOCK_WAIT_MS, 'after giving it the time a closing server gets');
  assert.equal(token(), running.event.agentToken, "and the running server's token is untouched");
  assert.equal((await fetch(`http://127.0.0.1:${first}/api/v1/server`)).status, 200);
  assert.deepEqual(JSON.parse(stdout).items, []);

  running.child.kill('SIGKILL');
  await once(running.child, 'exit');
  const after = await start(place, second, '1.2.4');
  assert.equal(after.event.event, 'listening', 'a crash needs no cleaning up');

  // The app was force quit, so its end of the pipe closed, and it was opened again at once.
  after.child.stdin.end();
  const again = await start(place, second, '1.2.4');
  assert.equal(again.event.event, 'listening');
  again.child.stdin.end();
  if (again.child.exitCode === null) await once(again.child, 'exit');
  assert.equal(again.child.exitCode, 0);
});
