#!/usr/bin/env node
// Run by hand on a Mac, because hosted CI has no signing certificate. It builds the server signed and hardened, saves a
// synthetic key in this computer's real keychain through a temporary library, builds again, and checks that the new build
// reads the key without asking. It removes the key and the library afterwards. Everything that opens a feed or the key
// here runs inside the signed server. --app PATH also checks the server inside a built app.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { IDENTITY_SETTING, SERVER_IDENTIFIER, signingIdentity, verifySignature } from './mac-signing.mjs';

const { values } = parseArgs({ options: { app: { type: 'string' } } });
if (process.platform !== 'darwin') throw new Error('This checks a Mac signature, so it runs on a Mac.');
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fail = message => { throw new Error(message); };
const saved = spawnSync('git', ['config', '--local', '--get', IDENTITY_SETTING], { cwd: repo, encoding: 'utf8' }).stdout;
const identity = signingIdentity(process.env.APPLE_SIGNING_IDENTITY || saved) ?? fail(`No signing certificate is set. See ${IDENTITY_SETTING} in docs/desktop.html.`);
// The test run's switch would make every result "unavailable".
const { FN_INTERNET_NO_OS_STORE: _off, ...env } = { ...process.env, APPLE_SIGNING_IDENTITY: identity };

const triple = /host: (\S+)/.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }))?.[1];
const binary = join(repo, 'src-tauri', 'binaries', `fn-internet-server-${triple}`);
const inApp = values.app && join(values.app, 'Contents', 'MacOS', 'fn-internet-server');
if (inApp && !existsSync(inApp)) fail(`There's no server at ${inApp}.`);
const port = 5100 + (process.pid % 200);
const say = text => process.stdout.write(`${text}\n`);

const build = () => execFileSync('node', ['scripts/build-sidecar.mjs'], { cwd: repo, env, stdio: ['ignore', 'ignore', 'inherit'] });
const codeHash = path => /^CDHash=(\S+)$/m.exec(spawnSync('codesign', ['-dv', '--verbose=4', path], { encoding: 'utf8' }).stderr)?.[1] ?? fail(`No code hash for ${path}.`);
const selfCheck = (path, args) => {
  const result = JSON.parse(execFileSync(path, args, { encoding: 'utf8', env }));
  if (!result.ok) fail(`${args.join(' ')} failed: ${result.detail}`);
};

/** Starts a server on the library, runs `work` against it, and sees it exit cleanly. */
async function withServer(path, library, work) {
  const child = spawn(path, ['--desktop', '--port', String(port), '--data-dir', library, '--app-version', 'check'], { stdio: ['pipe', 'pipe', 'inherit'], env });
  const exited = new Promise((done, reject) => { child.once('exit', done); child.once('error', reject); });
  try {
    const event = await new Promise((done, reject) => {
      const timer = setTimeout(() => reject(new Error('The server did not report ready within 60 seconds.')), 60_000);
      createInterface({ input: child.stdout }).once('line', line => { clearTimeout(timer); done(JSON.parse(line)); });
      exited.then(code => reject(new Error(`The server exited early with code ${code}.`)));
    });
    await work((route, init = {}) => fetch(`http://127.0.0.1:${port}/api/v1${route}`, { ...init, headers: { 'X-Fn-Internet-Agent': event.agentToken, 'X-Fn-Internet': '1', 'Content-Type': 'application/json' } }));
    child.stdin.end();
    const code = await Promise.race([exited, new Promise(done => setTimeout(() => done('timeout'), 15_000))]);
    if (code !== 0) fail(`Expected a clean exit, got ${code}.`);
  } finally { child.kill(); }
}

/** A dialog shows as `waiting`, and nothing can answer it here, so it counts as a failure. */
const readsWithoutAsking = (path, library, label) => withServer(path, library, async call => {
  let state;
  for (let waited = 0; waited < 20_000; waited += 500) {
    ({ state } = (await (await call('/credentials')).json()).keys);
    if (state === 'encrypted') break;
    await new Promise(done => setTimeout(done, 500));
  }
  if (state !== 'encrypted') fail(`${label} couldn't use the key without asking: its saved keys are "${state}". If macOS is showing a dialog, press Deny.`);
  const devices = await call('/agent/devices');
  if (!devices.ok || !(await devices.json()).pairing) fail(`${label} couldn't read its encrypted record (HTTP ${devices.status}).`);
  const item = (await (await call('/credentials')).json()).items.find(entry => entry.id === 'youtube.apiKey');
  if (!item.configured || item.storage !== 'os-store') fail(`${label} did not report the saved key.`);
  say(`${label}: read the key without asking.`);
});

build();
verifySignature(binary, { identifier: SERVER_IDENTIFIER });
for (const path of [binary, inApp].filter(Boolean)) {
  verifySignature(path, { identifier: SERVER_IDENTIFIER });
  selfCheck(path, ['--check-key-store', 'load']);
  selfCheck(path, ['--check-feed-reader']);
  say(`${path}: signed and hardened, loads its addon, and reads feeds safely.`);
}

const library = mkdtempSync(join(tmpdir(), 'fn-internet-signing-check-'));
try {
  const first = codeHash(binary);
  await withServer(binary, library, async call => {
    const saved = await call('/credentials/youtube.apiKey', { method: 'PUT', body: JSON.stringify({ secret: `synthetic-${Date.now()}-value` }) });
    if (!saved.ok || (await saved.json()).storage !== 'os-store') fail('The server did not save through the keychain.');
    if (!(await call('/agent/devices/pairing', { method: 'POST', body: '{"name":"Check"}' })).ok) fail('Starting a pairing failed.');
  });
  await readsWithoutAsking(binary, library, 'The same build, restarted');
  build();
  const second = codeHash(binary);
  if (first === second) fail('The new build came out identical, so this proves nothing.');
  say(`Rebuilt: ${first.slice(0, 12)} is now ${second.slice(0, 12)}.`);
  await readsWithoutAsking(binary, library, 'The new build');
  if (inApp) await readsWithoutAsking(inApp, library, 'The server inside the app');
} finally {
  let libraryId;
  try { ({ libraryId } = JSON.parse(readFileSync(join(library, 'credentials', 'storage.json'), 'utf8'))); } catch { /* Nothing was saved. */ }
  if (libraryId) spawnSync('security', ['delete-generic-password', '-s', 'com.fninternet.credentials', '-a', `library-${libraryId}`], { stdio: 'ignore' });
  rmSync(library, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
say('A rebuild keeps its access to the key.');
