// First, so that nothing here can reach a real store, however this file is run. It spawns the CLI and the server.
import './no-os-store.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs, { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { z } from 'zod';
import { AccountManager } from '../dist/core/accounts.js';
import { restoreBackup } from '../dist/core/backups.js';
import { CredentialDamaged, CredentialsUnavailable, CredentialStore, CredentialUnopened } from '../dist/core/credentials.js';
import { DeviceAccess, DeviceError } from '../dist/core/devices.js';
import { KeyStoreUnavailable } from '../dist/core/keystore.js';
import { InternetService } from '../dist/core/service.js';
import { holdLibrary, LibraryInUse } from '../dist/core/store.js';

const cli = fileURLToPath(new URL('../dist/adapters/cli.js', import.meta.url));
const token = 'synthetic-X-token+/=123456789';
const apiKey = 'synthetic-YouTube-key123456789';
const appPassword = 'synthetic-app-password-1234';
const planted = 'synthetic-planted-token-1234567';
const account = { client: { clientId: 'synthetic-client', clientSecret: 'synthetic-client-secret' }, tokens: { accessToken: 'synthetic-access-token', refreshToken: 'synthetic-refresh-token', expiresAt: Date.now() + 3_600_000, scopes: ['tweet.read', 'users.read', 'follows.read', 'offline.access'] }, account: { id: '1234', name: 'Synthetic' } };
const devices = { devices: [], pairing: null };
const plantedDevices = { devices: [{ id: 'planted', canApprove: true }], pairing: null };
const agentToken = 'synthetic-agent-token-1234567890';
const allIds = ['account-x', 'agent-devices', 'bluesky.appPassword', 'x.bearerToken', 'youtube.apiKey'];
const nothing = { status: 'nothing', moved: [], plainLeft: [] };

/** A stand-in for the system store, so nothing here reaches a real one. */
function memoryStore() {
  const entries = new Map();
  const store = {
    backend: 'keychain', entries, calls: 0, sets: 0, removes: 0, broken: false,
    async get(name) { store.calls += 1; if (store.broken) throw new KeyStoreUnavailable(); return entries.get(name) ?? null; },
    async set(name, value) { store.calls += 1; store.sets += 1; if (store.broken) throw new KeyStoreUnavailable(); entries.set(name, value); },
    async remove(name) { store.calls += 1; store.removes += 1; if (store.broken) throw new KeyStoreUnavailable(); return entries.delete(name); },
  };
  return store;
}

// Removed once every test has closed what it opened, because Windows can't delete a folder with a database open.
const folders = [];
after(() => { for (const root of folders) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

function directory() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fn-internet-migrate-')));
  folders.push(root);
  return root;
}

/** A library as it was before encryption: plain files, and nothing recording a mode. */
function olderLibrary() {
  const root = directory();
  const folder = join(root, 'credentials');
  mkdirSync(folder, { mode: 0o700 });
  // Opening it first gives the folder its access list on Windows, the way a real library's already has.
  new CredentialStore(root, { keyStore: memoryStore() });
  const write = (name, value) => writeFileSync(join(folder, `${name}.secret`), `${value}\n`, { mode: 0o600 });
  write('x.bearerToken', token);
  write('youtube.apiKey', apiKey);
  write('bluesky.appPassword', appPassword);
  write('account-x', JSON.stringify(account));
  write('agent-devices', JSON.stringify(devices));
  write('agent-api-token', agentToken);
  return { root, folder };
}

async function encryptedLibrary() {
  const library = olderLibrary();
  const keyStore = memoryStore();
  const store = new CredentialStore(library.root, { keyStore });
  await store.migrate();
  return { ...library, keyStore, store };
}

const files = folder => readdirSync(folder).filter(name => !name.endsWith('.lock')).sort();
const plainValues = () => [token, apiKey, appPassword, 'synthetic-refresh-token', 'synthetic-client-secret'];
const everything = folder => readdirSync(folder).map(name => readFileSync(join(folder, name), 'latin1')).join('\n');
const snapshot = folder => Object.fromEntries(files(folder).map(name => [name, readFileSync(join(folder, name), 'latin1')]));
const settings = folder => JSON.parse(readFileSync(join(folder, 'storage.json'), 'utf8'));
const writeSettings = (folder, value) => writeFileSync(join(folder, 'storage.json'), JSON.stringify(value), { mode: 0o600 });
const plant = (folder, name, value) => writeFileSync(join(folder, name), `${value}\n`, { mode: 0o600 });
const sealedFiles = folder => files(folder).filter(name => name.endsWith('.enc'));
const plainKeys = folder => files(folder).filter(name => name.endsWith('.secret') && name !== 'agent-api-token.secret');

function flipByte(folder, id) {
  const path = join(folder, `${id}.enc`);
  const sealed = JSON.parse(readFileSync(path, 'utf8'));
  const altered = Buffer.from(sealed.data, 'base64url');
  altered[0] ^= 1;
  writeFileSync(path, JSON.stringify({ ...sealed, data: altered.toString('base64url') }), { mode: 0o600 });
}

function copyOf(root) {
  const to = join(directory(), 'copy');
  cpSync(root, to, { recursive: true });
  return to;
}

function allReadable(store) {
  assert.equal(store.get('x.bearerToken'), token);
  assert.equal(store.get('youtube.apiKey'), apiKey);
  assert.equal(store.get('bluesky.appPassword'), appPassword);
  assert.deepEqual(store.accountRead('x'), account);
  assert.deepEqual(store.devicesRead(), devices);
}

/** Every change to the folder from the Nth on fails, the way a crash leaves whatever was already done. */
function stopAfter(steps) {
  const real = { renameSync: fs.renameSync, unlinkSync: fs.unlinkSync, openSync: fs.openSync };
  let left = steps;
  const state = { stopped: false };
  const step = () => { if (left-- <= 0) { state.stopped = true; throw new Error('Stopped here.'); } };
  fs.renameSync = (...args) => { step(); return real.renameSync(...args); };
  fs.unlinkSync = (...args) => { step(); return real.unlinkSync(...args); };
  fs.openSync = (path, flags, ...rest) => { if (typeof flags === 'number' && (flags & fs.constants.O_CREAT)) step(); return real.openSync(path, flags, ...rest); };
  syncBuiltinESMExports();
  state.restore = () => { Object.assign(fs, real); syncBuiltinESMExports(); };
  return state;
}

/** What a later start finds: a dead process's locks have aged out, and its temporary files are old. */
function settle(folder) {
  for (const name of readdirSync(folder)) {
    if (name.endsWith('.lock')) unlinkSync(join(folder, name));
    else if (name.endsWith('.tmp')) { const long = new Date(Date.now() - 120_000); utimesSync(join(folder, name), long, long); }
  }
}

/** Runs `work` with a rename failing once it matches, which leaves a move or a way back stopped just there. */
async function failingRename(match, work) {
  const real = fs.renameSync;
  fs.renameSync = (from, to) => { if (match(String(to))) throw new Error('Stopped here.'); return real(from, to); };
  syncBuiltinESMExports();
  try { await work(); } catch { /* Stopped. */ } finally { fs.renameSync = real; syncBuiltinESMExports(); }
}
const placing = to => to.endsWith('.enc');
const recording = to => to.endsWith('storage.json');

/** Runs one operation on a new library, stopped after each change in turn, and hands over what each stop left. */
async function atEveryStop(prepare, operate, check) {
  // Crash-step loops perform thousands of writes; validate open descriptors without blocking on hardware SSD flushes.
  // Dedicated durability tests still run real fsyncSync untouched.
  const realFsync = fs.fsyncSync;
  fs.fsyncSync = fd => { fs.fstatSync(fd); };
  syncBuiltinESMExports();
  try {
    for (let steps = 0; ; steps += 1) {
      const library = await prepare();
      const stop = stopAfter(steps);
      try { await operate(library); } catch { /* Stopped. */ } finally { stop.restore(); }
      if (!stop.stopped) return steps;
      settle(library.folder);
      await check(library, steps);
    }
  } finally {
    fs.fsyncSync = realFsync;
    syncBuiltinESMExports();
  }
}

test('a library from before encryption moves over, and every key still reads', async () => {
  const { root, folder } = olderLibrary();
  const keyStore = memoryStore();
  const store = new CredentialStore(root, { keyStore });
  assert.equal(store.mode(), 'private-file');
  allReadable(store);
  assert.equal(keyStore.calls, 0, 'nothing touches the store until the move');

  const result = await store.migrate();
  assert.equal(result.status, 'moved');
  assert.deepEqual([...result.moved].sort(), [...allIds].sort());
  assert.deepEqual(result.plainLeft, []);
  assert.equal(store.mode(), 'os-store');
  allReadable(store);

  assert.deepEqual(files(folder), ['account-x.enc', 'agent-api-token.secret', 'agent-devices.enc', 'bluesky.appPassword.enc', 'storage.json', 'x.bearerToken.enc', 'youtube.apiKey.enc']);
  for (const value of plainValues()) assert.ok(!everything(folder).includes(value), 'no plain copy is left');
  assert.equal(readFileSync(join(folder, 'agent-api-token.secret'), 'utf8').trim(), agentToken, 'the agent token stays a plain file');
  assert.equal(store.status('x.bearerToken').storage, 'os-store');

  const reopened = new CredentialStore(root, { keyStore });
  await reopened.unlock();
  allReadable(reopened);
  assert.equal(keyStore.sets, 1, 'one key');
  assert.deepEqual(await reopened.migrate(), nothing, 'moving again does nothing');
});

test('a store that fails any way leaves a library exactly as it was, and leaves no key', async () => {
  const failures = {
    unreachable: () => { const s = memoryStore(); s.broken = true; return s; },
    'write fails': () => { const s = memoryStore(); s.set = async () => { throw new KeyStoreUnavailable(); }; return s; },
    'write vanishes': () => { const s = memoryStore(); s.set = async () => {}; return s; },
    'gives back something else': () => { const s = memoryStore(); s.get = async name => s.entries.has(name) ? 'altered' : null; return s; },
  };
  for (const [name, make] of Object.entries(failures)) {
    const { root, folder } = olderLibrary();
    const before = snapshot(folder);
    const keyStore = make();
    const store = new CredentialStore(root, { keyStore });
    await assert.rejects(store.migrate(), error => error instanceof CredentialsUnavailable && !/--private-files/.test(error.message), name);
    assert.deepEqual(snapshot(folder), before, `${name}: every file, including its settings`);
    assert.equal(keyStore.entries.size, 0, name);
    assert.equal(store.mode(), 'private-file', name);
    allReadable(store);
    // It still saves as it always did, and that's no weaker than it was.
    await store.prepare();
    store.set('x.bearerToken', token);
    assert.equal(store.status('x.bearerToken').storage, 'private-file', name);
  }
});

test('a settled library keeps the shape a build without this code reads', async () => {
  // These are the schemas of the build before this one, which reads what this one leaves behind.
  const previous = {
    settings: z.object({ v: z.literal(1), libraryId: z.uuid(), mode: z.enum(['new', 'os-store', 'private-file']) }).strict(),
    ring: z.object({ v: z.literal(1), current: z.string().regex(/^k\d{1,6}$/), keys: z.record(z.string().regex(/^k\d{1,6}$/), z.string().regex(/^[A-Za-z0-9_-]+$/)) }).strict(),
    sealed: z.object({ v: z.literal(1), kid: z.string(), nonce: z.string(), tag: z.string(), data: z.string() }).strict(),
  };
  const { folder, keyStore, store } = await encryptedLibrary();
  const look = () => {
    previous.settings.parse(settings(folder));
    previous.ring.parse(JSON.parse([...keyStore.entries.values()][0]));
    for (const name of sealedFiles(folder)) previous.sealed.parse(JSON.parse(readFileSync(join(folder, name), 'utf8')));
  };
  look();
  await store.rotateKey();
  look();
  // Only part way through a move is the state one it refuses, and it refuses it rather than misreading it.
  assert.throws(() => previous.settings.parse({ ...settings(folder), mode: 'migrating' }));
  await store.decryptToFiles();
  previous.settings.parse(settings(folder));
});

test('stopping a move anywhere leaves every key readable, and running it again finishes', async () => {
  let recorded = 0;
  const steps = await atEveryStop(
    async () => { const library = olderLibrary(); return { ...library, keyStore: memoryStore() }; },
    ({ root, keyStore }) => new CredentialStore(root, { keyStore }).migrate(5_000),
    async ({ root, folder, keyStore }, step) => {
      const reopened = new CredentialStore(root, { keyStore });
      await reopened.ready(1_000);
      allReadable(reopened);
      if (reopened.mode() === 'migrating') recorded += 1;
      else if (reopened.mode() === 'private-file') assert.ok(!existsSync(join(folder, 'storage.json')), `stop ${step}: its settings are untouched until it's recorded`);
      await reopened.migrate(5_000);
      assert.equal(reopened.mode(), 'os-store', `stop ${step}`);
      allReadable(reopened);
      assert.deepEqual(plainKeys(folder), [], `stop ${step}`);
      assert.deepEqual(files(folder).filter(name => name.endsWith('.new') || name.endsWith('.tmp')), [], `stop ${step}`);
      for (const value of plainValues()) assert.ok(!everything(folder).includes(value), `stop ${step}`);
      const fresh = new CredentialStore(root, { keyStore });
      await fresh.unlock();
      allReadable(fresh);
    },
  );
  assert.ok(steps > 20, `it stopped at ${steps} places`);
  assert.ok(recorded > 5, `${recorded} of them after the move was recorded`);
});

test('a server start finishes a recorded move, and begins nothing else', async () => {
  let finished = 0;
  await atEveryStop(
    async () => { const library = olderLibrary(); return { ...library, keyStore: memoryStore() }; },
    ({ root, keyStore }) => new CredentialStore(root, { keyStore }).migrate(5_000),
    async ({ root, keyStore }) => {
      const reopened = new CredentialStore(root, { keyStore });
      const was = reopened.mode();
      const result = await reopened.resumeMigration();
      if (was === 'migrating') { finished += 1; assert.equal(reopened.mode(), 'os-store'); assert.deepEqual(result.plainLeft, []); await reopened.unlock(); allReadable(reopened); }
      else { assert.deepEqual(result, nothing); assert.equal(reopened.mode(), was); }
    },
  );
  assert.ok(finished > 5);
});

test('a recorded move proves nothing, so a planted file can neither replace a key nor add a device', async () => {
  const { root, folder, keyStore, store } = await encryptedLibrary();
  const { libraryId } = settings(folder);
  const before = sealedFiles(folder).map(name => readFileSync(join(folder, name), 'latin1'));
  writeSettings(folder, { v: 1, libraryId, mode: 'migrating' });
  plant(folder, 'x.bearerToken.secret', planted);
  plant(folder, 'agent-devices.secret', JSON.stringify(plantedDevices));
  plant(folder, 'perplexity.apiKey.secret', planted);
  writeFileSync(join(folder, 'brave.apiKey.enc.new'), '{"not":"a sealed file"}', { mode: 0o600 });

  // Read before anything has finished it, which is what the server does until then.
  allReadable(store);
  assert.equal(store.get('perplexity.apiKey'), undefined);
  assert.throws(() => store.get('brave.apiKey'), CredentialDamaged, 'what the key can\'t open is never a value');

  const started = new CredentialStore(root, { keyStore });
  const { moved, plainLeft } = await started.resumeMigration();
  assert.deepEqual(moved, [], 'nothing was moved');
  assert.deepEqual([...plainLeft].sort(), ['agent-devices', 'perplexity.apiKey', 'x.bearerToken'], 'and it says what it found');
  assert.equal(started.mode(), 'os-store');
  allReadable(started);
  assert.equal(started.get('perplexity.apiKey'), undefined);
  assert.equal(started.get('brave.apiKey'), undefined);
  assert.deepEqual(sealedFiles(folder).map(name => readFileSync(join(folder, name), 'latin1')), before, 'nothing was sealed');
  assert.equal(existsSync(join(folder, 'brave.apiKey.enc.new')), false);
  assert.equal(new CredentialStore(root, { keyStore }).storage().plainCopies.length, 3, 'and a person can see them');
});

test('settings that say plain can\'t bring a planted file in beside encrypted ones', async () => {
  const { root, folder, keyStore } = await encryptedLibrary();
  const { libraryId } = settings(folder);
  writeSettings(folder, { v: 1, libraryId, mode: 'private-file' });
  plant(folder, 'x.bearerToken.secret', planted);
  plant(folder, 'perplexity.apiKey.secret', planted);
  const forged = new CredentialStore(root, { keyStore });
  await forged.ready(1_000);
  allReadable(forged);
  assert.equal(forged.get('perplexity.apiKey'), undefined);
  assert.equal(forged.status('perplexity.apiKey').configured, false);
  assert.throws(() => forged.set('youtube.apiKey', token), CredentialsUnavailable, 'and a plain save that would be ignored is refused');
  // Only going back that really stopped has its file, so this isn't told to write everything out in plain files.
  assert.throws(() => forged.set('youtube.apiKey', token), error => /storage\.json says/.test(error.message) && !/decrypt-to-files/.test(error.message));

  // Going back doesn't take the settings' word for it either, and it names what it won't bring to life.
  const refused = await forged.decryptToFiles();
  assert.equal(refused.status, 'refused');
  assert.deepEqual([...refused.plainLeft].sort(), ['perplexity.apiKey', 'x.bearerToken']);
  allReadable(forged);

  // Moving puts the settings right, since it only acts on what the key opens, and the planted files stay named.
  const fixed = await forged.migrate();
  assert.deepEqual([...fixed.plainLeft].sort(), ['perplexity.apiKey', 'x.bearerToken']);
  assert.equal(settings(folder).mode, 'os-store');
  assert.equal(settings(folder).libraryId, libraryId);
  allReadable(forged);
  assert.equal(forged.get('perplexity.apiKey'), undefined);
  unlinkSync(join(folder, 'perplexity.apiKey.secret'));
  unlinkSync(join(folder, 'x.bearerToken.secret'));
  assert.equal((await forged.decryptToFiles()).status, 'decrypted');
  allReadable(forged);
  assert.equal(forged.get('perplexity.apiKey'), undefined);
});

test('a plain library wrongly recorded as moving loses nothing, says it\'s locked, and a person can get back', async () => {
  const { root, folder } = olderLibrary();
  const keyStore = memoryStore();
  writeSettings(folder, { v: 1, libraryId: '00000000-0000-4000-8000-000000000000', mode: 'migrating' });
  const store = new CredentialStore(root, { keyStore });
  await store.ready(1_000);
  assert.throws(() => store.get('x.bearerToken'), CredentialsUnavailable);
  assert.equal(store.status('x.bearerToken').configured, true, 'never reads as not configured');
  await assert.rejects(store.resumeMigration(), CredentialsUnavailable);
  assert.equal(readFileSync(join(folder, 'x.bearerToken.secret'), 'utf8').trim(), token);
  assert.equal(keyStore.sets, 0, 'no key was made');

  const { stillPlain } = await store.forget({ removes: 0 });
  assert.deepEqual([...stillPlain].sort(), [...allIds].sort());
  assert.equal(store.mode(), 'private-file');
  allReadable(store);
});

test('a save during a recorded move wins, and a removal stays removed', async () => {
  let checked = 0;
  await atEveryStop(
    async () => { const library = olderLibrary(); return { ...library, keyStore: memoryStore() }; },
    ({ root, keyStore }) => new CredentialStore(root, { keyStore }).migrate(5_000),
    async ({ root, keyStore, folder }) => {
      const reopened = new CredentialStore(root, { keyStore });
      await reopened.ready(1_000);
      if (reopened.mode() !== 'migrating' || !existsSync(join(folder, 'x.bearerToken.enc.new'))) return;
      checked += 1;
      const newer = 'synthetic-newer-token-123456789';
      reopened.set('x.bearerToken', newer);
      reopened.remove('youtube.apiKey');
      assert.equal(reopened.get('x.bearerToken'), newer);
      await reopened.migrate(5_000);
      assert.equal(reopened.get('x.bearerToken'), newer);
      assert.equal(reopened.get('youtube.apiKey'), undefined);
      assert.deepEqual(plainKeys(folder), []);
    },
  );
  assert.ok(checked > 0);
});

test('a file that can\'t be read stops the move before there\'s a key, and everything still reads', { skip: process.platform === 'win32' }, async () => {
  const { root, folder } = olderLibrary();
  const keyStore = memoryStore();
  chmodSync(join(folder, 'youtube.apiKey.secret'), 0o644);
  const before = snapshot(folder);
  const store = new CredentialStore(root, { keyStore });
  await assert.rejects(store.migrate(), /regular private files/);
  assert.equal(store.mode(), 'private-file');
  assert.deepEqual(snapshot(folder), before);
  assert.equal(keyStore.calls, 0, 'the store was never asked');
  assert.equal(store.get('x.bearerToken'), token);
  assert.deepEqual(store.accountRead('x'), account);
  chmodSync(join(folder, 'youtube.apiKey.secret'), 0o600);
  assert.equal((await store.migrate()).status, 'moved');
  allReadable(store);
  assert.equal(store.mode(), 'os-store');
});

test('an unusable or empty plain file moves as damaged or goes, and stops nothing else', async () => {
  const { root, folder } = olderLibrary();
  writeFileSync(join(folder, 'mastodon.accessToken.secret'), 'short\n', { mode: 0o600 });
  writeFileSync(join(folder, 'youtube.apiKey.secret'), '\n', { mode: 0o600 });
  const store = new CredentialStore(root, { keyStore: memoryStore() });
  await store.migrate();
  assert.equal(store.mode(), 'os-store');
  assert.throws(() => store.get('mastodon.accessToken'), /damaged/);
  assert.equal(store.get('youtube.apiKey'), undefined);
  assert.equal(store.get('x.bearerToken'), token);
});

test('a token being refreshed can\'t be lost to the move', async () => {
  const { root, folder } = olderLibrary();
  const keyStore = memoryStore();
  const store = new CredentialStore(root, { keyStore });
  const refreshed = { ...account, tokens: { ...account.tokens, refreshToken: 'synthetic-rotated-refresh-token' } };

  // Another process is part way through a refresh, holding this record's lock and with no key loaded.
  const refresher = new CredentialStore(root, { keyStore });
  let finish;
  const holding = refresher.accountLock('x', () => new Promise(resolve => { finish = resolve; }));
  await new Promise(resolve => setTimeout(resolve, 20));
  const moving = store.migrate(5_000);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(store.mode(), 'private-file', 'nothing is recorded until it has every record');
  assert.ok(existsSync(join(folder, 'account-x.secret')), 'the move waits for the lock');

  refresher.accountWrite('x', refreshed);
  finish();
  await holding;
  await moving;
  assert.equal(existsSync(join(folder, 'account-x.secret')), false);
  assert.deepEqual(store.accountRead('x'), refreshed, 'the rotated token is what was kept');
});

test('nothing moves until a person asks, so a server started here by mistake can\'t lock out the version in use', async () => {
  for (const choose of [false, true]) {
    const { root, folder } = olderLibrary();
    const keyStore = memoryStore();
    const store = new CredentialStore(root, { keyStore });
    if (choose) store.usePrivateFiles();
    assert.deepEqual(await store.resumeMigration(), nothing);
    await store.ready(1_000);
    assert.equal(keyStore.calls, 0, 'the store is left alone');
    assert.ok(everything(folder).includes(token));
    assert.equal(store.mode(), 'private-file');

    assert.equal((await store.migrate()).status, 'moved');
    assert.equal(store.mode(), 'os-store');
    allReadable(store);
  }
});

test('a new library has nothing to move, and the store is left alone', async () => {
  const keyStore = memoryStore();
  const store = new CredentialStore(directory(), { keyStore });
  assert.deepEqual(await store.migrate(), nothing);
  assert.equal(keyStore.calls, 0);
  assert.equal(store.mode(), 'new');
});

test('two processes moving at once use one key and lose nothing', async () => {
  const { root } = olderLibrary();
  const keyStore = memoryStore();
  const stores = [new CredentialStore(root, { keyStore }), new CredentialStore(root, { keyStore })];
  await Promise.all(stores.map(store => store.migrate(10_000)));
  assert.equal(keyStore.sets, 1);
  await stores[0].unlock();
  await stores[1].unlock();
  allReadable(stores[0]);
  allReadable(stores[1]);
});

test('a prompt nobody answers doesn\'t hold up the move\'s caller, and the move finishes when it\'s answered', async () => {
  const { root } = olderLibrary();
  const keyStore = memoryStore();
  const realGet = keyStore.get;
  let answer;
  keyStore.get = name => new Promise(resolve => { answer = () => { keyStore.get = realGet; resolve(realGet(name)); }; });
  const store = new CredentialStore(root, { keyStore });
  await assert.rejects(store.migrate(10), error => error instanceof CredentialsUnavailable && /waiting for approval/.test(error.message));
  assert.equal(store.waiting, true);
  assert.equal(store.get('x.bearerToken'), token, 'plain files still read meanwhile');
  while (!answer) await new Promise(resolve => setTimeout(resolve, 5));
  answer();
  while (store.waiting) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(store.mode(), 'os-store');
  allReadable(store);
});

test('going back puts every key into plain files, leaves the key, and stays plain', async () => {
  const { root, folder, keyStore, store } = await encryptedLibrary();
  store.set('youtube.apiKey', 'synthetic-saved-after-the-move1');
  const { libraryId } = settings(folder);

  const result = await store.decryptToFiles();
  assert.equal(result.status, 'decrypted');
  assert.deepEqual(result.unreadable, []);
  assert.equal(result.keyKept, `library-${libraryId}`);
  assert.equal(store.mode(), 'private-file');
  assert.deepEqual(files(folder), ['account-x.secret', 'agent-api-token.secret', 'agent-devices.secret', 'bluesky.appPassword.secret', 'storage.json', 'x.bearerToken.secret', 'youtube.apiKey.secret']);
  assert.ok(keyStore.entries.has(`library-${libraryId}`), 'a copy of this folder may still need the key');
  assert.equal(keyStore.removes, 0);

  // What an older version reads is exactly what it always read.
  assert.equal(readFileSync(join(folder, 'x.bearerToken.secret'), 'utf8'), `${token}\n`);
  assert.equal(readFileSync(join(folder, 'youtube.apiKey.secret'), 'utf8'), 'synthetic-saved-after-the-move1\n');
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'account-x.secret'), 'utf8')), account);
  assert.equal(store.get('x.bearerToken'), token);

  assert.deepEqual(await store.resumeMigration(), nothing, 'it does not move again by itself');
  assert.equal(new CredentialStore(root, { keyStore }).mode(), 'private-file');
  assert.equal((await store.migrate()).status, 'moved');
  assert.equal(store.get('x.bearerToken'), token);
  assert.notEqual(settings(folder).libraryId, libraryId, 'moving again starts on a new key');
});

test('going back is all or nothing: a wrong key or a flipped byte changes nothing and is reported', async () => {
  const { root, folder, keyStore } = await encryptedLibrary();
  const before = snapshot(folder);
  const name = `library-${settings(folder).libraryId}`;
  const right = keyStore.entries.get(name);

  keyStore.broken = true;
  const locked = new CredentialStore(root, { keyStore });
  await assert.rejects(locked.decryptToFiles(), CredentialsUnavailable);
  assert.deepEqual(snapshot(folder), before);
  keyStore.broken = false;

  keyStore.entries.set(name, JSON.stringify({ v: 1, current: 'k1', keys: { k1: Buffer.alloc(32, 7).toString('base64url') } }));
  const wrong = new CredentialStore(root, { keyStore });
  const refused = await wrong.decryptToFiles();
  assert.equal(refused.status, 'refused');
  assert.deepEqual([...refused.unreadable].sort(), [...allIds].sort());
  assert.deepEqual(snapshot(folder), before, 'nothing was deleted');
  assert.ok(keyStore.entries.has(name), 'and no key was removed');

  keyStore.entries.set(name, right);
  const recovered = new CredentialStore(root, { keyStore });
  await recovered.unlock();
  allReadable(recovered);

  flipByte(folder, 'youtube.apiKey');
  const flipped = snapshot(folder);
  const oneBad = await recovered.decryptToFiles();
  assert.equal(oneBad.status, 'refused');
  assert.deepEqual(oneBad.unreadable, ['youtube.apiKey']);
  assert.deepEqual(snapshot(folder), flipped);
  assert.equal(recovered.mode(), 'os-store');
  assert.equal(recovered.get('x.bearerToken'), token);

  // Saving it again is the way out, and then it goes through.
  recovered.set('youtube.apiKey', apiKey);
  assert.equal((await recovered.decryptToFiles()).status, 'decrypted');
  allReadable(recovered);
  assert.deepEqual(sealedFiles(folder), []);
});

test('stopping the way back anywhere leaves every key readable, nothing finishes it by itself, and asking again does', async () => {
  let recorded = 0;
  const steps = await atEveryStop(
    encryptedLibrary,
    ({ store }) => store.decryptToFiles(5_000),
    async ({ root, folder, keyStore }, step) => {
      const before = snapshot(folder);
      const reopened = new CredentialStore(root, { keyStore });
      await reopened.ready(1_000);
      allReadable(reopened);
      // Starting a server changes nothing here, in either direction.
      assert.deepEqual(await reopened.resumeMigration(), nothing, `stop ${step}`);
      assert.deepEqual(snapshot(folder), before, `stop ${step}`);
      if (reopened.mode() === 'private-file' && sealedFiles(folder).length) {
        recorded += 1;
        await assert.rejects(reopened.migrate(), /decrypt-to-files/, `stop ${step}`);
      }
      const result = await reopened.decryptToFiles(5_000);
      assert.equal(result.status === 'nothing' ? 'decrypted' : result.status, 'decrypted', `stop ${step}`);
      assert.equal(reopened.mode(), 'private-file', `stop ${step}`);
      allReadable(reopened);
      assert.deepEqual(sealedFiles(folder), [], `stop ${step}`);
      assert.deepEqual(files(folder).filter(name => name.endsWith('.tmp')), [], `stop ${step}`);
      assert.equal(readFileSync(join(folder, 'x.bearerToken.secret'), 'utf8'), `${token}\n`, `stop ${step}`);
    },
  );
  assert.ok(steps > 15, `it stopped at ${steps} places`);
  assert.ok(recorded > 3, `${recorded} of them after it was recorded`);
});

test('changing your mind after a way back stopped early keeps the library encrypted', async () => {
  let seen = 0;
  await atEveryStop(
    encryptedLibrary,
    ({ store }) => store.decryptToFiles(5_000),
    async ({ root, folder, keyStore }) => {
      const reopened = new CredentialStore(root, { keyStore });
      if (reopened.mode() !== 'os-store' || !plainKeys(folder).length) return;
      seen += 1;
      assert.deepEqual((await reopened.migrate(5_000)).plainLeft, []);
      assert.deepEqual(plainKeys(folder), []);
      assert.equal(existsSync(join(folder, 'going-back.enc')), false);
      assert.equal(reopened.mode(), 'os-store');
      allReadable(reopened);
    },
  );
  assert.ok(seen > 0);
});

test('every change reaches the disk before the next one depends on it', { skip: process.platform === 'win32' }, async () => {
  const real = { renameSync: fs.renameSync, unlinkSync: fs.unlinkSync, fsyncSync: fs.fsyncSync };
  const events = [];
  fs.renameSync = (from, to) => { real.renameSync(from, to); events.push(`rename ${basename(to)}`); };
  fs.unlinkSync = path => { real.unlinkSync(path); events.push(`unlink ${basename(path)}`); };
  fs.fsyncSync = fd => { real.fsyncSync(fd); if (fs.fstatSync(fd).isDirectory()) events.push('sync'); };
  syncBuiltinESMExports();
  const restore = () => { Object.assign(fs, real); syncBuiltinESMExports(); };
  const durableBefore = (earlier, later, label) => {
    const last = events.findLastIndex(earlier);
    const next = events.findIndex((event, index) => index > last && later(event));
    assert.ok(last >= 0 && next >= 0, `${label}: ${events.join(', ')}`);
    assert.ok(events.slice(last, next).includes('sync'), `${label}: ${events.slice(last, next + 1).join(', ')}`);
  };
  const { root } = olderLibrary();
  const store = new CredentialStore(root, { keyStore: memoryStore() });
  try {
    await store.migrate();
    const storageWrites = events.flatMap((event, index) => event === 'rename storage.json' ? [index] : []);
    assert.equal(storageWrites.length, 2);
    const firstPlainGone = events.findIndex(event => /^unlink .*\.secret$/.test(event));
    const firstInPlace = events.findIndex(event => /^rename .*\.enc$/.test(event));
    assert.ok(events.slice(storageWrites[0], firstInPlace).includes('sync') , 'recorded before anything is put in place');
    assert.ok(firstPlainGone > firstInPlace);
    durableBefore(event => /^rename .*\.enc\.new$/.test(event), event => event === 'rename storage.json', 'copies before recording');
    durableBefore(event => /^rename .*\.enc$/.test(event), event => /^unlink .*\.secret$/.test(event), 'copies in place before a plain file goes');
    durableBefore(event => /^unlink .*\.secret$/.test(event), event => event === 'rename storage.json' , 'plain files gone before finishing');
    assert.equal(events.at(-1) === 'sync' || events.slice(storageWrites[1]).includes('sync'), true, 'finishing is recorded');

    events.length = 0;
    await store.decryptToFiles();
    durableBefore(event => /^rename .*\.secret$/.test(event), event => event === 'rename going-back.enc', 'plain files before anything else');
    durableBefore(event => event === 'rename going-back.enc', event => event === 'rename storage.json', 'everything in one place before recording');
    durableBefore(event => event === 'rename storage.json', event => /^unlink .*\.enc$/.test(event), 'recorded before an encrypted file goes');
    durableBefore(event => /^unlink (?!going-back).*\.enc$/.test(event), event => event === 'unlink going-back.enc', 'separate files gone before the last');
    assert.ok(events.slice(events.indexOf('unlink going-back.enc')).includes('sync'), 'and the end is on disk');
  } finally { restore(); }
});

test('a copy of a folder can\'t take the key from the original, whatever is done in it', async () => {
  const { root, keyStore, store } = await encryptedLibrary();
  const copy = new CredentialStore(copyOf(root), { keyStore });
  await copy.unlock();
  allReadable(copy);

  // Going back, in the copy.
  assert.equal((await copy.decryptToFiles()).status, 'decrypted');
  const afterDecrypt = new CredentialStore(root, { keyStore });
  await afterDecrypt.unlock();
  allReadable(afterDecrypt);

  // Moving again, in the copy, makes a key of its own under its own name.
  assert.equal((await copy.migrate()).status, 'moved');
  assert.equal(keyStore.entries.size, 2);
  const afterMove = new CredentialStore(root, { keyStore });
  await afterMove.unlock();
  allReadable(afterMove);
  allReadable(copy);
  assert.equal((await afterMove.decryptToFiles()).status, 'decrypted');
  allReadable(afterMove);
  allReadable(copy);

  // Rotating, in a copy, however many times, leaves everything the original holds readable.
  const { root: second, keyStore: shared } = await encryptedLibrary();
  const rotating = new CredentialStore(copyOf(second), { keyStore: shared });
  for (let index = 0; index < 5; index += 1) await rotating.rotateKey();
  const original = new CredentialStore(second, { keyStore: shared });
  await original.unlock();
  allReadable(original);
  // Its files are on an older key, so this catches them up first, and the next makes one.
  assert.equal((await original.rotateKey()).status, 'finished');
  assert.equal((await original.rotateKey()).status, 'rotated');
  allReadable(original);
  allReadable(store);
});

test('forgetting asks the store first, needs settings that say which key, and takes a count', async () => {
  const { root, folder, keyStore } = await encryptedLibrary();
  const before = snapshot(folder);
  const refuses = async (pattern, label, agreed = { removes: 5 }) => {
    await assert.rejects(new CredentialStore(root, { keyStore }).forget(agreed), pattern, label);
    assert.deepEqual(snapshot(folder), before, label);
  };

  await refuses(/still in the system credential store/, 'a key that works');
  keyStore.broken = true;
  await refuses(CredentialsUnavailable, 'a store that can\'t say');
  keyStore.broken = false;

  if (process.platform !== 'win32') {
    chmodSync(join(folder, 'storage.json'), 0o644);
    await assert.rejects(new CredentialStore(root, { keyStore }).forget({ removes: 5 }), /can't be read/);
    chmodSync(join(folder, 'storage.json'), 0o600);
    assert.deepEqual(snapshot(folder), before);
  }
  const good = readFileSync(join(folder, 'storage.json'), 'utf8');
  writeFileSync(join(folder, 'storage.json'), JSON.stringify({ ...JSON.parse(good), v: 2 }), { mode: 0o600 });
  await assert.rejects(new CredentialStore(root, { keyStore }).forget({ removes: 5, settingsGone: true }), /can't be read/, 'a newer version\'s settings');
  assert.equal(sealedFiles(folder).length, 5);
  writeFileSync(join(folder, 'storage.json'), good, { mode: 0o600 });

  unlinkSync(join(folder, 'storage.json'));
  await assert.rejects(new CredentialStore(root, { keyStore }).forget({ removes: 5 }), /--settings-gone/, 'settings that are gone');
  assert.equal(sealedFiles(folder).length, 5);
  writeFileSync(join(folder, 'storage.json'), good, { mode: 0o600 });

  keyStore.entries.clear();
  const lost = new CredentialStore(root, { keyStore });
  await lost.unlock();
  assert.throws(() => lost.get('x.bearerToken'), /isn't in the system credential store/);
  await assert.rejects(lost.forget(), /deletes 5 saved keys.*--removes 5/);
  await assert.rejects(lost.forget({ removes: 4 }), /--removes 5/);
  assert.equal(sealedFiles(folder).length, 5);
  const { forgotten } = await lost.forget({ removes: 5 });
  assert.deepEqual([...forgotten].sort(), [...allIds].sort());
  assert.deepEqual(files(folder), ['agent-api-token.secret']);

  assert.equal(lost.mode(), 'new');
  await lost.prepare();
  lost.set('x.bearerToken', token);
  assert.equal(lost.get('x.bearerToken'), token, 'and keys can be saved again, under a new key');
  assert.equal(keyStore.entries.size, 1);
});

test('settings that are really gone can be forgotten past, once a person says so', async () => {
  const { root, folder, keyStore } = await encryptedLibrary();
  unlinkSync(join(folder, 'storage.json'));
  const store = new CredentialStore(root, { keyStore });
  assert.throws(() => store.get('x.bearerToken'), error => error instanceof CredentialsUnavailable && /storage\.json is missing/.test(error.message), 'it says what\'s wrong, and doesn\'t call it locked');
  await assert.rejects(store.prepare(), /storage\.json is missing/);
  const { forgotten } = await store.forget({ removes: 5, settingsGone: true });
  assert.equal(forgotten.length, 5);
  assert.equal(store.mode(), 'new');
});

test('forgetting doesn\'t bring a stray plain file to life, and the next save is encrypted', async () => {
  const { root, folder, keyStore } = await encryptedLibrary();
  plant(folder, 'perplexity.apiKey.secret', planted);
  plant(folder, 'x.bearerToken.secret', planted);
  keyStore.entries.clear();
  const lost = new CredentialStore(root, { keyStore });
  const before = snapshot(folder);
  // With the key gone nothing can tell these from good copies, so a person has to say.
  await assert.rejects(lost.forget({ removes: 6 }), /--keep-plain.*--remove-plain/s);
  assert.deepEqual(snapshot(folder), before);
  // x.bearerToken has both a plain and an encrypted file, and it's one key.
  await assert.rejects(lost.forget({ removes: 7, plain: 'remove' }), /--removes 6/);
  const { forgotten, plainRemoved, stillPlain } = await lost.forget({ removes: 6, plain: 'remove' });
  assert.equal(forgotten.length, 5);
  assert.deepEqual([...plainRemoved].sort(), ['perplexity.apiKey', 'x.bearerToken']);
  assert.deepEqual(stillPlain, []);
  assert.equal(lost.mode(), 'new');
  assert.equal(lost.get('perplexity.apiKey'), undefined);
  await lost.prepare();
  lost.set('x.bearerToken', token);
  assert.equal(lost.status('x.bearerToken').storage, 'os-store');
  assert.ok(!everything(folder).includes(token));
});

test('going back won\'t bring a stray plain file to life, or overwrite one that differs, and names them', async () => {
  const { folder, store } = await encryptedLibrary();
  plant(folder, 'perplexity.apiKey.secret', planted);
  plant(folder, 'x.bearerToken.secret', planted);
  const before = snapshot(folder);
  const refused = await store.decryptToFiles();
  assert.equal(refused.status, 'refused');
  assert.deepEqual([...refused.plainLeft].sort(), ['perplexity.apiKey', 'x.bearerToken']);
  assert.deepEqual(refused.unreadable, []);
  assert.deepEqual(snapshot(folder), before, 'nothing changed');
  assert.equal(store.mode(), 'os-store');
  allReadable(store);
  unlinkSync(join(folder, 'perplexity.apiKey.secret'));
  store.set('x.bearerToken', token);
  assert.equal((await store.decryptToFiles()).status, 'decrypted');
  assert.equal(store.get('perplexity.apiKey'), undefined);
  allReadable(store);
});

test('a plain library wrongly recorded as finished loses nothing to going back', async () => {
  const { folder, keyStore, store } = await encryptedLibrary();
  await store.decryptToFiles();
  const { libraryId } = settings(folder);
  assert.ok(keyStore.entries.has(`library-${libraryId}`));
  writeSettings(folder, { v: 1, libraryId, mode: 'migrating' });
  const before = snapshot(folder);
  const started = new CredentialStore(dirname(folder), { keyStore });
  await assert.rejects(started.resumeMigration(), /nothing here is encrypted/);
  const reopened = new CredentialStore(dirname(folder), { keyStore });
  const refused = await reopened.decryptToFiles();
  assert.equal(refused.status, 'refused');
  assert.deepEqual(snapshot(folder), before, 'nothing changed, and it isn\'t recorded as finished');
  assert.equal(readFileSync(join(folder, 'x.bearerToken.secret'), 'utf8').trim(), token);

  // The way out the operations guide gives: without the settings, plain files are what the library reads.
  unlinkSync(join(folder, 'storage.json'));
  const recovered = new CredentialStore(dirname(folder), { keyStore });
  allReadable(recovered);
  assert.equal((await recovered.migrate()).status, 'moved');
  allReadable(recovered);
  assert.notEqual(settings(folder).libraryId, libraryId, 'and moving again gets a new key rather than reusing the old one');
});

test('forgetting leaves a person\'s plain files, and a stopped move\'s, alone, and says so', async () => {
  const plain = olderLibrary();
  const chosen = new CredentialStore(plain.root, { keyStore: memoryStore() });
  chosen.usePrivateFiles();
  assert.deepEqual(await chosen.forget(), { forgotten: [], plainRemoved: [], stillPlain: [] });
  assert.equal(chosen.mode(), 'private-file');
  allReadable(chosen);

  let seen = 0;
  await atEveryStop(
    async () => { const library = olderLibrary(); return { ...library, keyStore: memoryStore() }; },
    ({ root, keyStore }) => new CredentialStore(root, { keyStore }).migrate(5_000),
    async ({ root, folder, keyStore }) => {
      const stopped = new CredentialStore(root, { keyStore });
      if (stopped.mode() !== 'migrating' || !plainKeys(folder).length) return;
      seen += 1;
      keyStore.entries.clear();
      const removes = sealedFiles(folder).length;
      const { stillPlain } = await stopped.forget({ removes });
      assert.deepEqual([...stillPlain].sort(), plainKeys(folder).map(name => name.replace('.secret', '')).sort());
      const left = new CredentialStore(root, { keyStore });
      assert.equal(left.mode(), 'private-file', 'what was never moved is still plain, and recorded as that');
      assert.equal(sealedFiles(folder).length, 0);
    },
  );
  assert.ok(seen > 0);
});

test('stopping a forget leaves no more than was agreed gone, and asking again finishes', async () => {
  await atEveryStop(
    async () => { const library = await encryptedLibrary(); library.keyStore.entries.clear(); return library; },
    ({ store }) => store.forget({ removes: 5 }, 5_000),
    async ({ root, folder, keyStore }) => {
      const reopened = new CredentialStore(root, { keyStore });
      if (!existsSync(join(folder, 'storage.json')) && !sealedFiles(folder).length) return;
      await reopened.forget({ removes: sealedFiles(folder).length, settingsGone: true });
      assert.deepEqual(files(folder), ['agent-api-token.secret']);
      assert.equal(reopened.mode(), 'new');
    },
  );
});

test('plain copies left in an encrypted library are found, cleared if they match, and named if they don\'t', async () => {
  const { root, folder, keyStore, store } = await encryptedLibrary();
  const temporary = `.x.bearerToken.secret.${'0'.repeat(8)}-0000-0000-0000-000000000000.tmp`;
  plant(folder, temporary, token);
  plant(folder, 'youtube.apiKey.secret', apiKey);
  plant(folder, 'x.bearerToken.secret', planted);
  const report = new CredentialStore(root, { keyStore }).storage();
  assert.equal(report.mode, 'os-store');
  assert.equal(report.records.length, 14, 'every record there is');
  assert.deepEqual([...report.plainCopies].sort(), ['x.bearerToken', 'youtube.apiKey']);
  assert.equal(report.temporaryFiles, 1);
  assert.ok(!JSON.stringify(report).includes(token), 'it holds no value');

  // One being written right now isn't touched.
  assert.ok(existsSync(join(folder, temporary)));
  const long = new Date(Date.now() - 120_000);
  await store.migrate();
  assert.ok(existsSync(join(folder, temporary)));
  utimesSync(join(folder, temporary), long, long);

  const result = await store.migrate();
  assert.deepEqual(result, { status: 'nothing', moved: [], plainLeft: ['x.bearerToken'] });
  assert.equal(existsSync(join(folder, temporary)), false, 'one from a crash holding a plain key is gone');
  assert.equal(existsSync(join(folder, 'youtube.apiKey.secret')), false, 'as is a copy of what\'s encrypted');
  assert.equal(readFileSync(join(folder, 'x.bearerToken.secret'), 'utf8').trim(), planted, 'one that differs isn\'t deleted, and counts for nothing');
  assert.equal(store.get('x.bearerToken'), token);
  assert.deepEqual(store.storage().plainCopies, ['x.bearerToken']);
});

test('rotating re-encrypts everything, keeps older keys, and can be run again after stopping', async () => {
  const { folder, keyStore, root, store } = await encryptedLibrary();
  const kid = name => JSON.parse(readFileSync(join(folder, `${name}.enc`), 'utf8')).kid;
  const ring = () => JSON.parse([...keyStore.entries.values()][0]);
  assert.equal(kid('x.bearerToken'), 'k1');

  const rotated = await store.rotateKey();
  assert.equal(rotated.status, 'rotated');
  assert.equal(rotated.records, 5);
  assert.deepEqual(rotated.unreadable, []);
  for (const name of ['x.bearerToken', 'youtube.apiKey', 'account-x', 'agent-devices']) assert.equal(kid(name), 'k2');
  allReadable(store);
  assert.equal(ring().current, 'k2');
  assert.deepEqual(Object.keys(ring().keys).sort(), ['k1', 'k2']);

  const behind = new CredentialStore(root, { keyStore });
  await behind.unlock();
  await store.rotateKey();
  assert.equal(ring().current, 'k3');
  assert.deepEqual(Object.keys(ring().keys).sort(), ['k1', 'k2', 'k3'], 'a process behind can\'t seal under a key that\'s gone');

  // Stopped part way, one file is still on the previous key, as this writes it. Running again finishes it, with no new key.
  behind.set('x.bearerToken', token);
  assert.equal(kid('x.bearerToken'), 'k2');
  const finished = await store.rotateKey();
  assert.equal(finished.status, 'finished');
  assert.deepEqual(finished.unreadable, []);
  assert.equal(ring().current, 'k3', 'no new key');
  assert.equal(kid('x.bearerToken'), 'k3');
  allReadable(store);
});

test('a process two rotations behind can still save, and what it saves is read', async () => {
  const { root, keyStore } = await encryptedLibrary();
  const behind = new CredentialStore(root, { keyStore });
  await behind.unlock();
  const rotator = new CredentialStore(root, { keyStore });
  await rotator.rotateKey();
  await rotator.rotateKey();
  behind.set('youtube.apiKey', 'synthetic-written-two-behind-123');
  await rotator.unlock();
  assert.equal(rotator.get('youtube.apiKey'), 'synthetic-written-two-behind-123');
});

test('a record nothing can open is reported by every rotation, and doesn\'t stop one making a key', async () => {
  const { folder, keyStore, store } = await encryptedLibrary();
  const current = () => JSON.parse([...keyStore.entries.values()][0]).current;
  flipByte(folder, 'youtube.apiKey');
  const flipped = readFileSync(join(folder, 'youtube.apiKey.enc'), 'utf8');
  for (const expected of ['k2', 'k3', 'k4']) {
    const result = await store.rotateKey();
    assert.equal(result.status, 'rotated');
    assert.equal(current(), expected);
    assert.deepEqual(result.unreadable, ['youtube.apiKey']);
    assert.equal(readFileSync(join(folder, 'youtube.apiKey.enc'), 'utf8'), flipped, 'it stays as it was');
  }
  assert.equal(store.get('x.bearerToken'), token);
});

test('stopping a rotation anywhere leaves every key readable, and running it again finishes', async () => {
  const steps = await atEveryStop(
    encryptedLibrary,
    ({ store }) => store.rotateKey(5_000),
    async ({ root, folder, keyStore }, step) => {
      const reopened = new CredentialStore(root, { keyStore });
      await reopened.ready(1_000);
      allReadable(reopened);
      await reopened.rotateKey(5_000);
      allReadable(reopened);
      const { current } = JSON.parse([...keyStore.entries.values()][0]);
      for (const name of sealedFiles(folder)) assert.equal(JSON.parse(readFileSync(join(folder, name), 'utf8')).kid, current, `stop ${step}`);
    },
  );
  assert.ok(steps > 5);
});

test('a ring stays small enough for every store, and rotating says when it has no room', async () => {
  const { keyStore, store } = await encryptedLibrary();
  await assert.rejects(async () => { for (let index = 0; index < 40; index += 1) await store.rotateKey(); }, /as many times as the store has room for/);
  const ring = [...keyStore.entries.values()][0];
  assert.ok(ring.length < 1_024, `${ring.length} characters`);
  allReadable(store);
});

test('a process that hasn\'t seen the new key catches up, and what it writes meanwhile survives', async () => {
  const { root, keyStore } = await encryptedLibrary();
  const running = new CredentialStore(root, { keyStore });
  await running.unlock();
  allReadable(running);

  const rotator = new CredentialStore(root, { keyStore });
  await rotator.rotateKey();

  // It still holds the old ring, so this goes under the previous key, which the ring has kept.
  running.set('youtube.apiKey', 'synthetic-written-under-the-old-key');
  await rotator.unlock();
  assert.equal(rotator.get('youtube.apiKey'), 'synthetic-written-under-the-old-key');

  // Reading a file under a key it has never seen makes it look again.
  await rotator.rotateKey();
  assert.throws(() => running.get('x.bearerToken'), CredentialsUnavailable);
  await running.unlock();
  assert.equal(running.get('x.bearerToken'), token);
});

test('a process left running through going back and moving again can\'t seal under a dead key', async () => {
  const { root, keyStore } = await encryptedLibrary();
  const running = new CredentialStore(root, { keyStore });
  await running.unlock();
  const person = new CredentialStore(root, { keyStore });

  await person.decryptToFiles();
  allReadable(running);
  await person.migrate();

  assert.throws(() => running.set('youtube.apiKey', 'synthetic-saved-by-the-old-process'), CredentialsUnavailable, 'it has to look again');
  assert.throws(() => running.get('x.bearerToken'), CredentialsUnavailable);
  await running.unlock();
  allReadable(running);
  running.set('youtube.apiKey', 'synthetic-saved-by-the-old-process');
  await person.unlock();
  assert.equal(person.get('youtube.apiKey'), 'synthetic-saved-by-the-old-process');
});

test('going back waits for whatever is refreshing a token, and keeps the new one', async () => {
  const { root, folder, keyStore, store } = await encryptedLibrary();
  const refreshed = { ...account, tokens: { ...account.tokens, refreshToken: 'synthetic-rotated-refresh-token' } };
  const refresher = new CredentialStore(root, { keyStore });
  await refresher.unlock();
  let finish;
  const holding = refresher.accountLock('x', () => new Promise(resolve => { finish = resolve; }));
  await new Promise(resolve => setTimeout(resolve, 20));
  const going = store.decryptToFiles(5_000);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(store.mode(), 'os-store');
  refresher.accountWrite('x', refreshed);
  finish();
  await holding;
  assert.equal((await going).status, 'decrypted');
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'account-x.secret'), 'utf8')), refreshed);
});

/** A process that has this library's database open, the way every version of the server, CLI, and MCP server does. */
async function holder(root) {
  const script = `import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync(process.argv[1]); db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; CREATE TABLE IF NOT EXISTS t (a)'); process.stdout.write('ready'); process.stdin.resume(); process.stdin.on('end', () => { db.close(); process.exit(0); });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, join(root, 'fn-internet.sqlite')], { stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = new Promise(done => child.once('exit', done));
  await Promise.race([new Promise(done => child.stdout.once('data', done)), exited.then(code => { throw new Error(`The holder exited early with ${code}.`); })]);
  return { child, stop: async () => { child.stdin.end(); await exited; } };
}

const libraryCommands = [['migrate', '--confirm'], ['decrypt-to-files', '--confirm'], ['rotate-key', '--confirm'], ['forget', '--confirm', '--removes', '0']];

test('anything with the library open stops a person\'s command, whatever version it is, and a dead one doesn\'t', async () => {
  const { root, folder } = olderLibrary();
  const before = snapshot(folder);
  const running = await holder(root);
  const web = fileURLToPath(new URL('../dist/adapters/web.js', import.meta.url));
  try {
    assert.throws(() => holdLibrary(root), LibraryInUse);
    for (const command of libraryCommands) {
      const refused = spawnSync(process.execPath, [cli, '--data-dir', root, 'credentials', ...command], { encoding: 'utf8' });
      assert.equal(refused.status, 1, command[0]);
      assert.match(refused.stderr, /Something else is using this library/, command[0]);
    }
    const server = spawnSync(process.execPath, [web, '--migrate-credentials', '--confirm', '--data-dir', root], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(server.status, 1);
    assert.match(server.stderr, /Saved keys were not moved. Something else is using this library/);
    assert.deepEqual(snapshot(folder), before);
  } finally { await running.stop(); }

  const killed = await holder(root);
  killed.child.kill('SIGKILL');
  await new Promise(done => killed.child.once('exit', done));
  holdLibrary(root)();
  const after = spawnSync(process.execPath, [cli, '--data-dir', root, 'credentials', 'migrate', '--confirm'], { encoding: 'utf8' });
  assert.match(after.stderr, /credential store/, 'past that check, and on to the store, which is off for tests');
});

test('holding a library keeps everything else out until it lets go, and makes nothing', async () => {
  const empty = directory();
  holdLibrary(empty)();
  assert.equal(existsSync(join(empty, 'fn-internet.sqlite')), false, 'a library with no database has nothing to hold');

  const root = directory();
  new InternetService(root, [], { keyStore: memoryStore() }).close();
  const release = holdLibrary(root);
  // A scheduled job that starts now can't get in, so it can't read or save a key part way through.
  const job = spawnSync(process.execPath, [cli, '--data-dir', root, 'credentials', 'storage'], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(job.status, 1);
  release();
  const later = spawnSync(process.execPath, [cli, '--data-dir', root, 'credentials', 'storage'], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(later.status, 0, later.stderr);
});

/** Starts a real server on a port this asks the system for, and answers once it's listening or has failed. */
function startServer(root, port) {
  const web = fileURLToPath(new URL('../dist/adapters/web.js', import.meta.url));
  const child = spawn(process.execPath, [web, '--data-dir', root, '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const exited = new Promise(done => child.once('exit', done));
  const listening = new Promise(done => child.stdout.once('data', () => done(true)));
  return { child, exited, stderr: () => stderr, settled: Promise.race([listening, exited.then(() => false)]), stop: async () => { child.kill(); await exited; } };
}

const sparePort = () => 4900 + (process.pid % 700);

test('a second server that fails to start doesn\'t make the first one look stopped', async () => {
  const { root, folder } = olderLibrary();
  const before = plainKeys(folder);
  const first = startServer(root, sparePort());
  assert.equal(await first.settled, true, first.stderr());
  try {
    const second = startServer(root, sparePort());
    assert.equal(await second.settled, false, 'that port is taken');
    await second.exited;
    assert.equal(existsSync(join(folder, 'server.json')), false, 'there is no marker to get out of step');
    const refused = spawnSync(process.execPath, [cli, '--data-dir', root, 'credentials', 'migrate', '--confirm'], { encoding: 'utf8' });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Something else is using this library/);
    assert.deepEqual(plainKeys(folder), before);
  } finally { await first.stop(); }
});

test('a server start with damaged settings says that, and not that a move is under way', async () => {
  const { root, folder } = olderLibrary();
  writeFileSync(join(folder, 'storage.json'), JSON.stringify({ v: 2, libraryId: '00000000-0000-4000-8000-000000000000', mode: 'private-file' }), { mode: 0o600 });
  const server = startServer(root, sparePort() + 1);
  await server.settled;
  await server.stop();
  assert.match(server.stderr(), /Saved keys can't be used yet/);
  assert.doesNotMatch(server.stderr(), /part way/);
});

test('rotating needs an encrypted library and a reachable store, and changes nothing otherwise', async () => {
  const { root, folder } = olderLibrary();
  const keyStore = memoryStore();
  const store = new CredentialStore(root, { keyStore });
  await assert.rejects(store.rotateKey(), /no key to rotate/);
  await store.migrate();
  const before = readFileSync(join(folder, 'x.bearerToken.enc'), 'utf8');
  keyStore.broken = true;
  await assert.rejects(store.rotateKey(), CredentialsUnavailable);
  assert.equal(readFileSync(join(folder, 'x.bearerToken.enc'), 'utf8'), before);
  keyStore.broken = false;
  keyStore.entries.clear();
  await assert.rejects(store.rotateKey(), CredentialsUnavailable);
  assert.equal(readFileSync(join(folder, 'x.bearerToken.enc'), 'utf8'), before);
  assert.equal(keyStore.entries.size, 0, 'a lost key is never replaced by rotating');
});

test('a plain file written by an older version is ignored once a library is encrypted', async () => {
  const { folder, store } = await encryptedLibrary();
  plant(folder, 'x.bearerToken.secret', 'synthetic-from-an-older-version');
  assert.equal(store.get('x.bearerToken'), token);
  assert.deepEqual(await store.migrate(), { status: 'nothing', moved: [], plainLeft: ['x.bearerToken'] });
});

test('a device record that can\'t be read is only called damaged when it is', { skip: process.platform === 'win32' }, async () => {
  const { root, folder, keyStore, store } = await encryptedLibrary();
  const now = () => Date.now();
  chmodSync(join(folder, 'agent-devices.enc'), 0o644);
  assert.throws(() => new DeviceAccess(store, now).list(), error => error instanceof DeviceError && error.status === 500 && !/[Dd]elete/.test(error.message) && /permissions/.test(error.message));
  chmodSync(join(folder, 'agent-devices.enc'), 0o600);
  flipByte(folder, 'agent-devices');
  const damaged = new CredentialStore(root, { keyStore });
  await damaged.unlock();
  assert.throws(() => damaged.devicesRead(), CredentialDamaged);
  // A file the key doesn't open looks the same as a wrong key, so this doesn't send anyone to delete it.
  assert.throws(() => damaged.devicesRead(), CredentialUnopened);
  assert.throws(() => new DeviceAccess(damaged, now).list(), error => error instanceof DeviceError && error.status === 500 && /don't delete anything/.test(error.message) && !/Delete credentials/.test(error.message));

  // The right file with the wrong key.
  const good = await encryptedLibrary();
  const { libraryId } = settings(good.folder);
  good.keyStore.entries.set(`library-${libraryId}`, JSON.stringify({ v: 1, current: 'k1', keys: { k1: Buffer.alloc(32, 7).toString('base64url') } }));
  const wrong = new CredentialStore(good.root, { keyStore: good.keyStore });
  await wrong.unlock();
  assert.throws(() => new DeviceAccess(wrong, now).list(), error => error instanceof DeviceError && /don't delete anything/.test(error.message));

  // Settings from a newer version say nothing about the record either.
  const newer = await encryptedLibrary();
  writeSettings(newer.folder, { ...settings(newer.folder), v: 2 });
  const reopened = new CredentialStore(newer.root, { keyStore: newer.keyStore });
  assert.throws(() => new DeviceAccess(reopened, now).list(), error => error instanceof DeviceError && /don't delete anything/.test(error.message));

  // A record that was read and is really bad does get that advice.
  const bad = await encryptedLibrary();
  writeFileSync(join(bad.folder, 'agent-devices.enc'), 'not a sealed record', { mode: 0o600 });
  assert.throws(() => new DeviceAccess(bad.store, now).list(), error => error instanceof DeviceError && /Delete credentials/.test(error.message));
});

test('a library restored from a backup starts with no keys and no key of its own', async () => {
  const { root, folder } = olderLibrary();
  const keyStore = memoryStore();
  const fetched = [];
  const service = new InternetService(root, [{ id: 'rss', name: 'rss', description: 'Synthetic', configSchema: z.looseObject({}), sync: async source => { fetched.push(source.name); return { items: [] }; } }], { keyStore });
  await service.credentialMigrate();
  const backup = join(directory(), 'library.sqlite');
  await service.backupCreate(backup);
  service.close();
  const bytes = readFileSync(backup, 'latin1');
  const { libraryId } = settings(folder);
  for (const value of [...plainValues(), libraryId]) assert.ok(!bytes.includes(value));

  const to = join(directory(), 'restored');
  restoreBackup(backup, to);
  assert.equal(existsSync(join(to, 'credentials', 'storage.json')), false);
  const restored = new CredentialStore(to, { keyStore });
  assert.equal(restored.mode(), 'new');
  assert.equal(restored.get('x.bearerToken'), undefined);
  await restored.prepare();
  assert.equal(keyStore.entries.size, 2, 'it gets its own key, and the original keeps its');
});

test('the service moves a library and its collection keeps working', async () => {
  const { root } = olderLibrary();
  const keyStore = memoryStore();
  const used = [];
  const keyed = { id: 'youtube', name: 'YouTube', description: 'Synthetic', configSchema: z.looseObject({}), credentials: [{ id: 'youtube.apiKey', label: 'Key', description: 'Synthetic', setupUrl: 'https://example.com/setup', required: true }], sync: async (source, context) => { used.push(context.credential('youtube.apiKey')); return { items: [] }; } };
  const service = new InternetService(root, [keyed], { keyStore, apiFetcher: async () => { throw new Error('No provider is reachable from a test.'); } });
  const source = service.sourceAdd({ connectorId: 'youtube', name: 'Synthetic channel', config: {} });
  assert.equal((await service.credentialMigrate()).status, 'moved');
  assert.equal(service.credentialMode(), 'os-store');
  assert.deepEqual((await service.sync(source.id)).map(result => result.status), ['ok']);
  assert.deepEqual(used, [apiKey]);
  assert.equal(service.accountStatus().items.find(item => item.provider === 'x').connected, true, 'the account came through');
  service.close();
});

test('the CLI has to be told which library, and that a person means it', () => {
  const { root, folder } = olderLibrary();
  const before = snapshot(folder);
  const run = (args, env = {}) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  for (const command of ['migrate', 'decrypt-to-files', 'rotate-key', 'forget']) {
    const unnamed = run(['credentials', command, '--confirm'], { FN_INTERNET_DATA_DIR: root });
    assert.equal(unnamed.status, 1, command);
    assert.match(unnamed.stderr, /--data-dir/, `${command}: an environment variable isn't naming it`);
    const unmeant = run(['--data-dir', root, 'credentials', command]);
    assert.equal(unmeant.status, 1, command);
    assert.match(unmeant.stderr, /--confirm/, command);
  }
  assert.equal(existsSync(join(root, 'fn-internet.sqlite')), false, 'no library was opened to say so');
  assert.deepEqual(snapshot(folder), before);

  const moved = run(['--data-dir', root, 'credentials', 'migrate', '--confirm']);
  assert.equal(moved.status, 1);
  assert.match(moved.stderr, /credential store/);
  assert.equal(new CredentialStore(root, { keyStore: memoryStore() }).get('x.bearerToken'), token, 'nothing changed');
  assert.ok(everything(folder).includes(token));
  for (const value of plainValues()) assert.ok(!moved.stdout.includes(value) && !moved.stderr.includes(value));

  const report = run(['--data-dir', root, 'credentials', 'storage']);
  assert.equal(report.status, 0, report.stderr);
  assert.equal(JSON.parse(report.stdout).mode, 'private-file');
  for (const value of plainValues()) assert.ok(!report.stdout.includes(value));
});

test('the packaged server\'s way to move has to be told which library too', () => {
  const web = fileURLToPath(new URL('../dist/adapters/web.js', import.meta.url));
  const { root, folder } = olderLibrary();
  const before = snapshot(folder);
  const home = directory();
  const env = { ...process.env, HOME: home, USERPROFILE: home, FN_INTERNET_DATA_DIR: root };
  const unnamed = spawnSync(process.execPath, [web, '--migrate-credentials', '--confirm'], { encoding: 'utf8', env, timeout: 30_000 });
  assert.notEqual(unnamed.status, 0);
  assert.match(unnamed.stderr, /--data-dir/);
  const unmeant = spawnSync(process.execPath, [web, '--migrate-credentials', '--data-dir', root], { encoding: 'utf8', env, timeout: 30_000 });
  assert.notEqual(unmeant.status, 0);
  assert.match(unmeant.stderr, /--confirm/);
  assert.equal(existsSync(join(root, 'fn-internet.sqlite')), false, 'no library was opened to say so');
  assert.deepEqual(snapshot(folder), before);
  const noStore = spawnSync(process.execPath, [web, '--migrate-credentials', '--confirm', '--data-dir', root], { encoding: 'utf8', env, timeout: 60_000 });
  assert.equal(noStore.status, 1);
  assert.match(noStore.stderr, /Saved keys were not moved/);
  assert.equal(readFileSync(join(folder, 'x.bearerToken.secret'), 'utf8').trim(), token);
});

test('a person\'s command is refused from a checkout that doesn\'t serve this library', { skip: process.platform !== 'darwin' }, () => {
  const { root, folder } = olderLibrary();
  const before = snapshot(folder);
  const home = directory();
  const agents = join(home, 'Library', 'LaunchAgents');
  mkdirSync(agents, { recursive: true });
  const job = script => execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', join(agents, 'com.little-internet.refresh.plist'), '-'], { input: JSON.stringify({ Label: 'com.little-internet.refresh', ProgramArguments: ['/usr/bin/node', script, '--data-dir', root, 'refresh'] }) });
  const run = () => spawnSync(process.execPath, [cli, '--data-dir', root, 'credentials', 'migrate', '--confirm'], { encoding: 'utf8', env: { ...process.env, HOME: home } });

  job('/somewhere/else/dist/adapters/cli.js');
  const refused = run();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /served by the checkout at \/somewhere\/else/);
  assert.deepEqual(snapshot(folder), before);

  // From the one that serves it, it goes on to the store, which is off for tests.
  job(join(dirname(dirname(dirname(cli))), 'dist', 'adapters', 'cli.js'));
  assert.match(run().stderr, /credential store/);
});

test('another spelling of the same folder doesn\'t get past that', { skip: process.platform !== 'darwin' }, () => {
  const parent = directory();
  const library = join(parent, 'Little Internet');
  mkdirSync(library, { mode: 0o700 });
  const other = join(parent, 'little internet');
  const home = directory();
  const agents = join(home, 'Library', 'LaunchAgents');
  mkdirSync(agents, { recursive: true });
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', join(agents, 'com.little-internet.web.plist'), '-'], { input: JSON.stringify({ Label: 'com.little-internet.web', ProgramArguments: ['/usr/bin/node', '/somewhere/else/dist/adapters/web.js', '--data-dir', library] }) });
  const run = path => spawnSync(process.execPath, [cli, '--data-dir', path, 'credentials', 'migrate', '--confirm'], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  for (const spelling of [library, `${library}/`, join(parent, '.', 'Little Internet'), ...(existsSync(other) ? [other] : [])]) assert.match(run(spelling).stderr, /served by the checkout at \/somewhere\/else/, spelling);
});

const everyValue = {
  'x.bearerToken': token, 'youtube.apiKey': apiKey, 'bluesky.appPassword': appPassword,
  'mastodon.accessToken': 'synthetic-mastodon-token-123456', 'brave.apiKey': 'synthetic-brave-api-key-12345678', 'firecrawl.apiKey': 'synthetic-firecrawl-api-key-1234', 'perplexity.apiKey': 'synthetic-perplexity-api-key-123',
  'account-x': JSON.stringify(account), 'account-youtube': JSON.stringify({ ...account, account: { id: 'UC1234567890123456789012', name: 'Synthetic' } }), 'agent-devices': JSON.stringify(devices),
};
const everyId = Object.keys(everyValue);
const readRecord = (store, id) => {
  if (id.startsWith('account-')) return JSON.stringify(store.accountRead(id.slice('account-'.length)));
  if (id === 'agent-devices') return JSON.stringify(store.devicesRead());
  return store.get(id);
};
function everyRecordReads(store, where) {
  for (const id of everyId) assert.equal(readRecord(store, id), everyValue[id], `${id} ${where}`);
}

/** A library with one of every kind of record there is. */
function fullLibrary() {
  const library = olderLibrary();
  for (const [id, value] of Object.entries(everyValue)) writeFileSync(join(library.folder, `${id}.secret`), `${value}\n`, { mode: 0o600 });
  return { ...library, keyStore: memoryStore() };
}
async function fullEncrypted() {
  const library = fullLibrary();
  const store = new CredentialStore(library.root, { keyStore: library.keyStore });
  await store.migrate();
  return { ...library, store };
}

test('every kind of record survives stopping anywhere in a move, a way back, and a rotation', async () => {
  const reopen = async ({ root, keyStore }) => { const store = new CredentialStore(root, { keyStore }); await store.ready(1_000); return store; };
  const counted = {};
  counted.move = await atEveryStop(fullLibrary, ({ root, keyStore }) => new CredentialStore(root, { keyStore }).migrate(5_000), async (library, steps) => {
    const store = await reopen(library);
    everyRecordReads(store, `after stopping a move at ${steps}`);
    assert.deepEqual((await store.migrate(5_000)).plainLeft, [], `stopped at ${steps}`);
    everyRecordReads(await reopen(library), `after finishing a move stopped at ${steps}`);
    assert.equal(settings(library.folder).mode, 'os-store');
    assert.deepEqual(plainKeys(library.folder), []);
  });
  counted.back = await atEveryStop(fullEncrypted, ({ store }) => store.decryptToFiles(5_000), async (library, steps) => {
    const store = await reopen(library);
    everyRecordReads(store, `after stopping going back at ${steps}`);
    assert.notEqual((await store.decryptToFiles(5_000)).status, 'refused', `stopped at ${steps}`);
    everyRecordReads(await reopen(library), `after finishing going back stopped at ${steps}`);
    assert.equal(sealedFiles(library.folder).length, 0);
    assert.equal(plainKeys(library.folder).length, everyId.length);
  });
  counted.rotate = await atEveryStop(fullEncrypted, ({ store }) => store.rotateKey(5_000), async (library, steps) => {
    const store = await reopen(library);
    everyRecordReads(store, `after stopping a rotation at ${steps}`);
    assert.deepEqual((await store.rotateKey(5_000)).unreadable, []);
    everyRecordReads(await reopen(library), `after finishing a rotation stopped at ${steps}`);
  });
  counted.forget = await atEveryStop(async () => { const library = await fullEncrypted(); library.keyStore.entries.clear(); return library; }, ({ store }) => store.forget({ removes: everyId.length }, 5_000), async ({ root, folder, keyStore }) => {
    const store = new CredentialStore(root, { keyStore });
    if (existsSync(join(folder, 'storage.json')) || sealedFiles(folder).length) await store.forget({ removes: sealedFiles(folder).length, settingsGone: true }, 5_000);
    assert.deepEqual(files(folder), ['agent-api-token.secret']);
    assert.equal(store.mode(), 'new');
  });
  for (const [name, steps] of Object.entries(counted)) assert.ok(steps > everyId.length, `${name} stopped at ${steps} places`);
});

test('a refresh during a way back that stopped doesn\'t spend a token it couldn\'t save', async () => {
  const expired = { ...account, tokens: { ...account.tokens, accessToken: 'synthetic-access-old', refreshToken: 'synthetic-refresh-ONE', expiresAt: 1_000 } };
  const library = await encryptedLibrary();
  await library.store.accountLock('x', async () => library.store.accountWrite('x', expired));
  // Stops once going back is recorded, which is the state a server can find.
  const realUnlink = fs.unlinkSync;
  fs.unlinkSync = (...args) => { if (String(args[0]).endsWith('.enc')) throw new Error('Stopped here.'); return realUnlink(...args); };
  syncBuiltinESMExports();
  try { await library.store.decryptToFiles(); } catch { /* Stopped. */ } finally { fs.unlinkSync = realUnlink; syncBuiltinESMExports(); }
  settle(library.folder);
  assert.equal(settings(library.folder).mode, 'private-file');
  assert.ok(existsSync(join(library.folder, 'going-back.enc')));

  const asked = [];
  const manager = store => new AccountManager(library.root, {
    credentials: store,
    tokenFetcher: async (_provider, input) => { asked.push(input.refreshToken); return { token_type: 'bearer', access_token: 'synthetic-access-new', refresh_token: 'synthetic-refresh-TWO', expires_in: 7200, scope: 'tweet.read users.read follows.read offline.access' }; },
    apiFetcher: async () => { throw new Error('No provider here.'); },
  });
  const running = new CredentialStore(library.root, { keyStore: library.keyStore });
  await running.ready(1_000);
  assert.equal(running.accountRead('x').tokens.refreshToken, 'synthetic-refresh-ONE', 'reading still works');
  await assert.rejects(manager(running).accessToken('x'), CredentialsUnavailable);
  assert.deepEqual(asked, [], 'the provider was never asked, so the token it holds is still good');
  assert.equal(running.accountRead('x').tokens.refreshToken, 'synthetic-refresh-ONE');

  const finishing = new CredentialStore(library.root, { keyStore: library.keyStore });
  assert.equal((await finishing.decryptToFiles()).status, 'decrypted');
  const plain = new CredentialStore(library.root, { keyStore: library.keyStore });
  assert.equal(await manager(plain).accessToken('x'), 'synthetic-access-new');
  assert.deepEqual(asked, ['synthetic-refresh-ONE']);
  assert.equal(JSON.parse(readFileSync(join(library.folder, 'account-x.secret'), 'utf8')).tokens.refreshToken, 'synthetic-refresh-TWO');

  // Settings forged to say plain beside encrypted files refuse the same way.
  const forged = await encryptedLibrary();
  await forged.store.accountLock('x', async () => forged.store.accountWrite('x', expired));
  writeSettings(forged.folder, { ...settings(forged.folder), mode: 'private-file' });
  const opened = new CredentialStore(forged.root, { keyStore: forged.keyStore });
  await opened.ready(1_000);
  const before = asked.length;
  await assert.rejects(new AccountManager(forged.root, { credentials: opened, tokenFetcher: async () => { asked.push('forged'); return {}; }, apiFetcher: async () => { throw new Error('No provider here.'); } }).accessToken('x'), CredentialsUnavailable);
  assert.equal(asked.length, before);

  // A token that's still fresh needs nothing saved, so it keeps working through all of that.
  const fresh = await encryptedLibrary();
  writeSettings(fresh.folder, { ...settings(fresh.folder), mode: 'private-file' });
  const reading = new CredentialStore(fresh.root, { keyStore: fresh.keyStore });
  await reading.ready(1_000);
  assert.equal(await new AccountManager(fresh.root, { credentials: reading, apiFetcher: async () => { throw new Error('No provider here.'); } }).accessToken('x'), account.tokens.accessToken);
});

test('locks a crash left make a retry wait, change nothing, and clear with age', async () => {
  const { root, folder } = olderLibrary();
  const keyStore = memoryStore();
  const lock = name => writeFileSync(join(folder, `${name}.lock`), '', { mode: 0o600 });
  for (const name of ['storage', 'account-x', 'account-youtube', 'agent-devices']) lock(name);
  const before = snapshot(folder);
  const store = new CredentialStore(root, { keyStore });
  await assert.rejects(store.migrate(100), CredentialsUnavailable);
  assert.deepEqual(snapshot(folder), before, 'it says to wait, and nothing has moved');
  assert.equal(keyStore.sets, 0);
  allReadable(store);
  const old = new Date(Date.now() - 400_000);
  for (const name of readdirSync(folder).filter(name => name.endsWith('.lock'))) utimesSync(join(folder, name), old, old);
  // The same attempt carries on, and finds them old enough to clear.
  assert.equal((await store.migrate(30_000)).status, 'moved');
  allReadable(store);
  assert.deepEqual(readdirSync(folder).filter(name => name.endsWith('.lock')), []);
});

test('going back refuses a stopped move without first finishing it', async () => {
  const library = olderLibrary();
  const keyStore = memoryStore();
  await failingRename(placing, () => new CredentialStore(library.root, { keyStore }).migrate(5_000));
  settle(library.folder);
  assert.equal(settings(library.folder).mode, 'migrating');
  const staged = join(library.folder, 'youtube.apiKey.enc.new');
  const sealed = JSON.parse(readFileSync(staged, 'utf8'));
  const altered = Buffer.from(sealed.data, 'base64url');
  altered[0] ^= 1;
  writeFileSync(staged, JSON.stringify({ ...sealed, data: altered.toString('base64url') }), { mode: 0o600 });

  const before = snapshot(library.folder);
  const store = new CredentialStore(library.root, { keyStore });
  const refused = await store.decryptToFiles();
  assert.equal(refused.status, 'refused');
  assert.deepEqual(refused.unreadable, ['youtube.apiKey']);
  assert.deepEqual(refused.plainLeft, []);
  assert.deepEqual(snapshot(library.folder), before, 'nothing changed, and every plain file is still there');

  // With nothing wrong, it goes straight back from a stopped move.
  const clean = olderLibrary();
  await failingRename(placing, () => new CredentialStore(clean.root, { keyStore }).migrate(5_000));
  settle(clean.folder);
  const back = new CredentialStore(clean.root, { keyStore });
  assert.equal((await back.decryptToFiles()).status, 'decrypted');
  assert.equal(settings(clean.folder).mode, 'private-file');
  assert.deepEqual(readdirSync(clean.folder).filter(name => /\.enc|\.new/.test(name)), []);
  allReadable(new CredentialStore(clean.root, { keyStore }));
});

test('commands say what a stopped move or way back is, not that there is no key', async () => {
  const library = olderLibrary();
  const keyStore = memoryStore();
  await failingRename(placing, () => new CredentialStore(library.root, { keyStore }).migrate(5_000));
  settle(library.folder);
  await assert.rejects(new CredentialStore(library.root, { keyStore }).rotateKey(), /Moving saved keys stopped part way/);

  const encrypted = await encryptedLibrary();
  writeSettings(encrypted.folder, { ...settings(encrypted.folder), mode: 'private-file' });
  await assert.rejects(new CredentialStore(encrypted.root, { keyStore: encrypted.keyStore }).rotateKey(), /storage\.json says/);
});

test('what storage says before a move is recorded is true, and a key that stop left is named', async () => {
  // A failure takes its key back.
  const failed = olderLibrary();
  const tidy = memoryStore();
  await failingRename(recording, () => new CredentialStore(failed.root, { keyStore: tidy }).migrate(5_000));
  assert.equal(tidy.entries.size, 0);
  assert.equal(existsSync(join(failed.folder, 'unused-keys.json')), false);

  // A crash can't, so every change from recording on fails here, and the key stays in the store.
  const crashed = olderLibrary();
  const left = memoryStore();
  const { remove } = left;
  left.remove = async () => false;
  const real = { renameSync: fs.renameSync, unlinkSync: fs.unlinkSync };
  let dead = false;
  fs.renameSync = (from, to) => { if (dead || recording(String(to))) { dead = true; throw new Error('Stopped here.'); } return real.renameSync(from, to); };
  fs.unlinkSync = (...args) => { if (dead) throw new Error('Stopped here.'); return real.unlinkSync(...args); };
  syncBuiltinESMExports();
  try { await new CredentialStore(crashed.root, { keyStore: left }).migrate(5_000); } catch { /* Stopped. */ } finally { Object.assign(fs, real); syncBuiltinESMExports(); left.remove = remove; }
  settle(crashed.folder);
  assert.ok(readdirSync(crashed.folder).some(name => name.endsWith('.enc.new')), 'the copies were made');

  const store = new CredentialStore(crashed.root, { keyStore: left });
  const view = store.storage();
  assert.equal(view.mode, 'private-file');
  assert.ok(view.records.every(record => !record.encrypted), 'copies a move never recorded aren\'t encrypted keys');
  assert.deepEqual(view.unusedKeys, [...left.entries.keys()], 'and the key it made is named');
  assert.equal(left.entries.size, 1);
  allReadable(store);

  // Moving again leaves that one alone, because nothing here can say it's safe to remove, and keeps naming it.
  const [orphan] = view.unusedKeys;
  assert.equal((await store.migrate()).status, 'moved');
  assert.equal(left.entries.size, 2);
  assert.ok(left.entries.has(orphan));
  assert.deepEqual(store.storage().unusedKeys, [orphan]);
  allReadable(store);
});

test('forgetting keeps good copies from a way back that stopped early, and counts each key once', async () => {
  const library = await encryptedLibrary();
  await failingRename(recording, () => library.store.decryptToFiles());
  settle(library.folder);
  assert.equal(settings(library.folder).mode, 'os-store');
  assert.equal(plainKeys(library.folder).length, 5);
  library.keyStore.entries.clear();

  const lost = new CredentialStore(library.root, { keyStore: library.keyStore });
  const before = snapshot(library.folder);
  await assert.rejects(lost.forget({ removes: 5 }), /--keep-plain/);
  await assert.rejects(lost.forget({ removes: 10, plain: 'keep' }), /--removes 5/);
  assert.deepEqual(snapshot(library.folder), before);
  const { forgotten, plainRemoved, stillPlain } = await lost.forget({ removes: 5, plain: 'keep' });
  assert.equal(forgotten.length, 5);
  assert.deepEqual(plainRemoved, []);
  assert.equal(stillPlain.length, 5);
  const kept = new CredentialStore(library.root, { keyStore: library.keyStore });
  assert.equal(kept.mode(), 'private-file');
  allReadable(kept);
  assert.deepEqual(sealedFiles(library.folder), []);
});

test('forgetting past settings that are gone doesn\'t bring a stray file to life', async () => {
  const { root, folder, keyStore } = await encryptedLibrary();
  unlinkSync(join(folder, 'storage.json'));
  plant(folder, 'agent-devices.secret', JSON.stringify(plantedDevices));
  plant(folder, 'x.bearerToken.secret', planted);
  const store = new CredentialStore(root, { keyStore });
  const before = snapshot(folder);
  await assert.rejects(store.forget({ removes: 5, settingsGone: true }), /--keep-plain/);
  assert.deepEqual(snapshot(folder), before);
  const { plainRemoved } = await store.forget({ removes: 5, settingsGone: true, plain: 'remove' });
  assert.deepEqual([...plainRemoved].sort(), ['agent-devices', 'x.bearerToken']);
  assert.equal(store.mode(), 'new');
  assert.equal(store.get('x.bearerToken'), undefined);
  assert.equal(store.devicesRead(), undefined);
  await store.prepare();
  store.set('youtube.apiKey', apiKey);
  assert.equal(store.status('youtube.apiKey').storage, 'os-store');
});

test('the documented backup of a stopped move restores to something that finishes', async () => {
  const guide = readFileSync(fileURLToPath(new URL('../docs/operations.html', import.meta.url)), 'utf8');
  for (const glob of ['*.secret', '*.enc', '*.enc.new', 'storage.json']) assert.ok(guide.includes(`credentials.glob("${glob}")`), glob);
  const library = fullLibrary();
  let placed = 0;
  await failingRename(to => placing(to) && (placed += 1) > 1, () => new CredentialStore(library.root, { keyStore: library.keyStore }).migrate(5_000));
  settle(library.folder);
  assert.equal(settings(library.folder).mode, 'migrating');

  const take = (names, to) => {
    const folder = join(to, 'credentials');
    new CredentialStore(to, { keyStore: library.keyStore });
    for (const name of readdirSync(library.folder).filter(names)) writeFileSync(join(folder, name), readFileSync(join(library.folder, name)), { mode: 0o600 });
    return folder;
  };
  const restored = directory();
  take(name => name.endsWith('.secret') || name.endsWith('.enc') || name.endsWith('.enc.new') || name === 'storage.json', restored);
  const store = new CredentialStore(restored, { keyStore: library.keyStore });
  await store.ready(1_000);
  everyRecordReads(store, 'restored');
  assert.deepEqual((await store.resumeMigration()).plainLeft, []);
  const finished = new CredentialStore(restored, { keyStore: library.keyStore });
  await finished.ready(1_000);
  everyRecordReads(finished, 'restored and finished');

  // One taken without the copies has every plain file still, and the guide's way out brings them all back.
  const partial = directory();
  const partialFolder = take(name => name.endsWith('.secret') || name.endsWith('.enc') || name === 'storage.json', partial);
  assert.equal(plainKeys(partialFolder).length, everyId.length);
  unlinkSync(join(partialFolder, 'storage.json'));
  for (const name of sealedFiles(partialFolder)) unlinkSync(join(partialFolder, name));
  const recovered = new CredentialStore(partial, { keyStore: library.keyStore });
  everyRecordReads(recovered, 'recovered by hand');
  assert.deepEqual((await recovered.migrate()).plainLeft, []);
  const movedAgain = new CredentialStore(partial, { keyStore: library.keyStore });
  await movedAgain.ready(1_000);
  everyRecordReads(movedAgain, 'recovered and moved again');
});
