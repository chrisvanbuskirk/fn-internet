#!/usr/bin/env node
// Runs the packaged server against this computer's real credential store, with synthetic values and a
// temporary library. It checks the key store on its own, then the whole path: save through the running
// server, restart it, and read what was saved, and moving a library's plain files into encrypted ones.
// The Desktop workflow runs this on disposable machines.
// It is not part of `npm test`, and it needs `npm run sidecar` first.
// --binary PATH checks another copy, such as the one inside a built app.
// --expect-unavailable passes only if the store can't be reached and nothing was saved, for proving there is no fallback.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { 'expect-unavailable': { type: 'boolean', default: false }, binary: { type: 'string' } } });
const expectUnavailable = values['expect-unavailable'];
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const triple = /host: (\S+)/.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))?.[1];
const binary = values.binary ?? join(repo, 'src-tauri', 'binaries', `fn-internet-server-${triple}${process.platform === 'win32' ? '.exe' : ''}`);
// The test run's switch would make every result "unavailable".
const { FN_INTERNET_NO_OS_STORE: _off, ...env } = process.env;
const fail = message => { throw new Error(message); };

/** Moves a library the way a person does in the packaged app. */
const migrate = library => {
  const run = spawnSync(binary, ['--migrate-credentials', '--confirm', '--data-dir', library], { encoding: 'utf8', timeout: 180_000, env });
  if (run.error) throw run.error;
  if (run.stderr) process.stderr.write(run.stderr);
  return { code: run.status, result: run.stdout.trim() };
};

const check = mode => {
  const run = spawnSync(binary, ['--check-key-store', mode], { encoding: 'utf8', timeout: 60_000, env });
  if (run.error) throw run.error;
  if (run.stderr) process.stderr.write(run.stderr);
  const line = run.stdout.trim();
  process.stdout.write(`${mode}: ${line}\n`);
  return JSON.parse(line);
};

// A refusal only counts if the addon loaded, so that it came from the store.
if (!check('load').ok) fail('The packaged server could not load its key store addon.');
const { ok } = check('store');
if (expectUnavailable && ok) fail('The check reached a store where none should be available.');
if (!expectUnavailable && !ok) fail('The key store check failed.');

const data = mkdtempSync(join(tmpdir(), 'fn-internet-keystore-check-'));
const credentials = join(data, 'credentials');
const older = mkdtempSync(join(tmpdir(), 'fn-internet-keystore-check-'));
const olderCredentials = join(older, 'credentials');
const value = `synthetic-${Date.now()}-value`;
// Below 5060 and 5061, which fetch refuses to reach.
const port = 4800 + (process.pid % 200);

/** Starts the server on the temporary library, runs `work` against it, and sees it exit cleanly. */
async function withServer(work, library = data) {
  const child = spawn(binary, ['--desktop', '--port', String(port), '--data-dir', library, '--app-version', 'check'], { stdio: ['pipe', 'pipe', 'inherit'], env });
  const exited = new Promise((done, reject) => { child.once('exit', done); child.once('error', reject); });
  try {
    const event = await new Promise((done, reject) => {
      const timer = setTimeout(() => reject(new Error('The server did not report ready within 60 seconds.')), 60_000);
      createInterface({ input: child.stdout }).once('line', line => { clearTimeout(timer); done(JSON.parse(line)); });
      exited.then(code => reject(new Error(`The server exited early with code ${code}.`)));
    });
    await work((path, init = {}) => fetch(`http://127.0.0.1:${port}/api/v1${path}`, { ...init, headers: { 'X-Fn-Internet-Agent': event.agentToken, 'X-Fn-Internet': '1', 'Content-Type': 'application/json' } }));
    child.stdin.end();
    const code = await Promise.race([exited, new Promise(done => setTimeout(() => done('timeout'), 15_000))]);
    if (code !== 0) fail(`Expected a clean exit, got ${code}.`);
  } finally { child.kill(); }
}

/** Whatever happened above, this run's key doesn't stay in the store. A failure here is reported and doesn't hide one from above. */
async function removeKey(folder) {
  let libraryId;
  try { ({ libraryId } = JSON.parse(readFileSync(join(folder, 'storage.json'), 'utf8'))); } catch { return; }
  const name = `library-${libraryId}`;
  try {
    // On macOS an item only trusts the program that made it, and security(1) can remove it where Node can't without a prompt.
    if (process.platform === 'darwin') {
      spawnSync('security', ['delete-generic-password', '-s', 'com.fninternet.credentials', '-a', name], { stdio: 'ignore' });
    } else {
      const { AsyncEntry } = createRequire(import.meta.url)('@napi-rs/keyring');
      await new AsyncEntry('com.fninternet.credentials', name, { linux: { store: 'secret-service' } }).deleteCredential();
    }
  } catch (error) { if (!expectUnavailable) process.stderr.write(`Could not remove this run's key: ${error.message}\n`); }
}

// A library from before encryption: plain files, and nothing recording a mode.
mkdirSync(olderCredentials, { recursive: true, mode: 0o700 });
const plainFile = (name, content) => writeFileSync(join(olderCredentials, `${name}.secret`), `${content}\n`, { mode: 0o600 });
plainFile('youtube.apiKey', value);
plainFile('agent-devices', JSON.stringify({ devices: [], pairing: { codeHash: 'a'.repeat(64), name: null, canApprove: false, expiresAt: new Date(Date.now() + 3_600_000).toISOString(), attemptsLeft: 5 } }));

const body = JSON.stringify({ secret: value });
try {
  if (expectUnavailable) {
    await withServer(async call => {
      const saved = await call('/credentials/youtube.apiKey', { method: 'PUT', body });
      if (saved.status !== 503) fail(`Saving with no store returned HTTP ${saved.status}.`);
    });
    if (readdirSync(credentials).some(name => /\.(secret|enc)$/.test(name) && name !== 'agent-api-token.secret')) fail('Something was saved with no store.');
    // Asking to move with no store changes nothing, and a library with plain files stays exactly as usable as it was.
    if (migrate(older).code === 0) fail('Moving keys reported success with no store.');
    await withServer(async call => {
      const item = (await (await call('/credentials')).json()).items.find(entry => entry.id === 'youtube.apiKey');
      if (!item.configured || item.storage !== 'private-file') fail('A library with plain files did not stay as it was.');
      if (!(await (await call('/agent/devices')).json()).pairing) fail('A plain record stopped reading.');
    }, older);
    if (readdirSync(olderCredentials).some(name => name.endsWith('.enc'))) fail('Something was encrypted with no store.');
    if (readFileSync(join(olderCredentials, 'youtube.apiKey.secret'), 'utf8').trim() !== value) fail('A plain file changed with no store.');
  } else {
    await withServer(async call => {
      const saved = await call('/credentials/youtube.apiKey', { method: 'PUT', body });
      if (!saved.ok || (await saved.json()).storage !== 'os-store') fail('The server did not save through the system store.');
      const pairing = await call('/agent/devices/pairing', { method: 'POST', body: '{"name":"Check"}' });
      if (!pairing.ok) fail(`Starting a pairing returned HTTP ${pairing.status}.`);
    });
    const files = readdirSync(credentials);
    if (!files.includes('youtube.apiKey.enc') || files.includes('youtube.apiKey.secret') || files.includes('agent-devices.secret')) fail(`Unexpected files: ${files.join(', ')}`);
    if (files.some(name => readFileSync(join(credentials, name), 'utf8').includes(value))) fail('The value is on disk in plain text.');
    // A new process has to find the key in the store and open what the last one wrote.
    await withServer(async call => {
      const devices = await call('/agent/devices');
      if (!devices.ok || !(await devices.json()).pairing) fail(`A restarted server could not read its encrypted record (HTTP ${devices.status}).`);
      const item = (await (await call('/credentials')).json()).items.find(entry => entry.id === 'youtube.apiKey');
      if (!item.configured || item.storage !== 'os-store') fail('A restarted server did not report the saved key.');
    });

    // Starting a server moves nothing, because that's for a person to ask for.
    await withServer(async call => {
      const item = (await (await call('/credentials')).json()).items.find(entry => entry.id === 'youtube.apiKey');
      if (!item.configured || item.storage !== 'private-file') fail(`Starting a server moved a library's keys (storage: ${item.storage}).`);
    }, older);
    // The key then has to be found again by a new process, with nothing plain left behind.
    const asked = migrate(older);
    if (asked.code !== 0 || JSON.parse(asked.result).status !== 'moved') fail(`Moving keys failed: ${asked.result}`);
    process.stdout.write(`migrate: ${asked.result}\n`);
    const moved = readdirSync(olderCredentials);
    if (!moved.includes('youtube.apiKey.enc') || !moved.includes('agent-devices.enc') || moved.includes('youtube.apiKey.secret') || moved.includes('agent-devices.secret')) fail(`Unexpected files after moving: ${moved.join(', ')}`);
    if (moved.some(name => readFileSync(join(olderCredentials, name), 'utf8').includes(value))) fail('A moved value is still on disk in plain text.');
    await withServer(async call => {
      const devices = await call('/agent/devices');
      if (!devices.ok || !(await devices.json()).pairing) fail(`A restarted server could not read a moved record (HTTP ${devices.status}).`);
      const item = (await (await call('/credentials')).json()).items.find(entry => entry.id === 'youtube.apiKey');
      if (item.storage !== 'os-store') fail('A moved key was not reported as encrypted.');
    }, older);
  }
  process.stdout.write(`${expectUnavailable ? 'The server refused to save with no store, wrote nothing, and left plain files as they were.' : 'The server saved through the real store, restarted, read it back, and moved a library of plain files when asked.'}\n`);
} finally {
  await removeKey(credentials);
  await removeKey(olderCredentials);
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  rmSync(older, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
