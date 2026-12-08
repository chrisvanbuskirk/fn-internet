// First, so that nothing here can reach a real store, however this file is run.
import './no-os-store.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { z } from 'zod';
import { closeWebServer, createWebServer } from '../dist/adapters/web.js';
import { AccountManager } from '../dist/core/accounts.js';
import { CredentialDamaged, credentialIds, CredentialsUnavailable, CredentialStore } from '../dist/core/credentials.js';
import { DeviceError } from '../dist/core/devices.js';
import { KeyStoreUnavailable } from '../dist/core/keystore.js';
import { InternetService } from '../dist/core/service.js';

const secret = 'synthetic-X-token+/=123456789';
const other = 'synthetic-YouTube-key123456789';
const cli = fileURLToPath(new URL('../dist/adapters/cli.js', import.meta.url));

/** A stand-in for the system store, so nothing here reaches a real one. */
function memoryStore() {
  const entries = new Map();
  const store = {
    backend: 'keychain', entries, calls: 0, sets: 0, broken: false,
    async get(name) { store.calls += 1; if (store.broken) throw new KeyStoreUnavailable(); return entries.get(name) ?? null; },
    async set(name, value) { store.calls += 1; store.sets += 1; if (store.broken) throw new KeyStoreUnavailable(); entries.set(name, value); },
    async remove(name) { store.calls += 1; if (store.broken) throw new KeyStoreUnavailable(); return entries.delete(name); },
  };
  return store;
}

// Removed once every test has closed what it opened. Windows can't delete a folder with a database open, and a
// failed cleanup skips the ones after it, which would leave a test's server running and this file never finishing.
const folders = [];
after(() => { for (const root of folders) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });

function directory() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fn-internet-encrypted-')));
  folders.push(root);
  return root;
}

const files = root => readdirSync(join(root, 'credentials'));
const everything = root => readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => readFileSync(join(entry.parentPath, entry.name)).toString('latin1')).join('\n');
const noPlainFile = (root, id = 'x.bearerToken') => assert.equal(existsSync(join(root, 'credentials', `${id}.secret`)), false, 'no plain file');

test('a new library touches no store until a key is saved, and then keeps only ciphertext on disk', async () => {
  const root = directory();
  const keyStore = memoryStore();
  const store = new CredentialStore(root, { keyStore });
  assert.equal(store.mode(), 'new');
  assert.deepEqual(store.status('x.bearerToken'), { id: 'x.bearerToken', configured: false, storage: 'none' });
  assert.equal(store.get('x.bearerToken'), undefined);
  await store.unlock();
  assert.equal(keyStore.calls, 0, 'reading a library with no keys leaves the store alone');

  await store.prepare();
  store.set('x.bearerToken', secret);
  assert.equal(store.mode(), 'os-store');
  assert.equal(store.get('x.bearerToken'), secret);
  assert.deepEqual(files(root).sort(), ['storage.json', 'x.bearerToken.enc']);
  noPlainFile(root);
  assert.ok(!everything(root).includes(secret), 'the value is nowhere on disk');
  assert.equal(keyStore.entries.size, 1);
  assert.ok(!everything(root).includes(JSON.parse([...keyStore.entries.values()][0]).keys.k1), 'neither is the key');
  assert.match([...keyStore.entries.keys()][0], /^library-[0-9a-f-]{36}$/);

  const status = store.status('x.bearerToken');
  assert.equal(status.configured, true);
  assert.equal(status.storage, 'os-store');
  assert.ok(status.updatedAt);
});

test('another process unlocks and reads, and saying what is saved never needs the key', async () => {
  const root = directory();
  const keyStore = memoryStore();
  const first = new CredentialStore(root, { keyStore });
  await first.prepare();
  first.set('x.bearerToken', secret);

  keyStore.calls = 0;
  const second = new CredentialStore(root, { keyStore });
  assert.equal(second.status('x.bearerToken').configured, true);
  assert.equal(second.statuses().items.length, credentialIds.length);
  assert.equal(keyStore.calls, 0);
  assert.throws(() => second.get('x.bearerToken'), CredentialsUnavailable, 'not unlocked yet');
  await second.unlock();
  assert.equal(second.get('x.bearerToken'), secret);
  await second.prepare();
  second.set('youtube.apiKey', other);
  assert.equal(first.get('youtube.apiKey'), other);
});

test('every way the store can fail stops the save, and leaves no plain file and no key', async () => {
  const failures = {
    unreachable: () => { const s = memoryStore(); s.broken = true; return s; },
    'write fails': () => { const s = memoryStore(); s.set = async () => { throw new KeyStoreUnavailable(); }; return s; },
    'write vanishes': () => { const s = memoryStore(); s.set = async () => {}; return s; },
    'gives back something else': () => { const s = memoryStore(); s.get = async name => s.entries.has(name) ? 'altered' : null; return s; },
    'holds something unusable': () => { const s = memoryStore(); s.get = async () => 'not a key ring'; return s; },
  };
  for (const [name, make] of Object.entries(failures)) {
    const root = directory();
    const store = new CredentialStore(root, { keyStore: make() });
    await assert.rejects(store.prepare(), CredentialsUnavailable, name);
    assert.throws(() => store.set('x.bearerToken', secret), CredentialsUnavailable, name);
    assert.equal(store.mode(), 'new', name);
    assert.deepEqual(files(root).filter(file => /\.(secret|enc)$/.test(file)), [], name);
    assert.ok(!everything(root).includes(secret), name);
  }
});

test('saving without preparing fails rather than writing a plain file', () => {
  const root = directory();
  const store = new CredentialStore(root, { keyStore: memoryStore() });
  assert.throws(() => store.set('x.bearerToken', secret), CredentialsUnavailable);
  assert.throws(() => store.accountWrite('x', { client: { clientId: 'synthetic-client' } }), CredentialsUnavailable);
  assert.throws(() => store.devicesWrite({ devices: [], pairing: null }), CredentialsUnavailable);
  assert.deepEqual(files(root), []);
});

test('the turned-off store refuses, and a library never falls back to plain files by itself', async () => {
  assert.equal(process.env.FN_INTERNET_NO_OS_STORE, '1');
  const root = directory();
  const store = new CredentialStore(root);
  await assert.rejects(store.prepare(undefined, { thisComputer: true }), error => error instanceof CredentialsUnavailable && !/private-files|plain|unencrypted/.test(error.message));
  assert.equal(store.keysStatus().state, 'none', 'this is a program that could not load, and it says nothing about the computer');
  noPlainFile(root);
});

test('a locked store leaves everything as it was, and works again once it opens', async () => {
  const root = directory();
  const keyStore = memoryStore();
  const setup = new CredentialStore(root, { keyStore });
  await setup.prepare();
  setup.set('x.bearerToken', secret);
  const before = readFileSync(join(root, 'credentials', 'x.bearerToken.enc'));

  keyStore.broken = true;
  const locked = new CredentialStore(root, { keyStore });
  await locked.unlock();
  assert.throws(() => locked.get('x.bearerToken'), error => error instanceof CredentialsUnavailable && /locked/.test(error.message));
  assert.throws(() => locked.set('x.bearerToken', other), CredentialsUnavailable);
  await assert.rejects(locked.prepare(), CredentialsUnavailable);
  assert.equal(locked.status('x.bearerToken').configured, true, 'it is still saved');
  assert.equal(locked.mode(), 'os-store');
  assert.deepEqual(readFileSync(join(root, 'credentials', 'x.bearerToken.enc')), before);
  noPlainFile(root);
  assert.equal(keyStore.entries.size, 1);

  keyStore.broken = false;
  await locked.unlock();
  assert.equal(locked.get('x.bearerToken'), secret);
});

test('a key that has gone is never replaced with a new one over saved files', async () => {
  const root = directory();
  const keyStore = memoryStore();
  const setup = new CredentialStore(root, { keyStore });
  await setup.prepare();
  setup.set('x.bearerToken', secret);
  keyStore.entries.clear();

  const reopened = new CredentialStore(root, { keyStore });
  await reopened.unlock();
  assert.throws(() => reopened.get('x.bearerToken'), error => error instanceof CredentialsUnavailable && /isn't in the system credential store/.test(error.message));
  await assert.rejects(reopened.prepare(), CredentialsUnavailable);
  assert.equal(keyStore.entries.size, 0, 'no new key');

  // Encrypted files that lost their settings can't be opened either, so they mustn't be taken for a new library.
  unlinkSync(join(root, 'credentials', 'storage.json'));
  const orphaned = new CredentialStore(root, { keyStore });
  assert.throws(() => orphaned.get('x.bearerToken'), CredentialsUnavailable);
  await assert.rejects(orphaned.prepare(), CredentialsUnavailable);
  assert.equal(keyStore.entries.size, 0, 'still no new key');
});

test('a file can only be opened as what it was saved as, in the library it was saved in', async () => {
  const root = directory();
  const keyStore = memoryStore();
  const store = new CredentialStore(root, { keyStore });
  await store.prepare();
  store.set('x.bearerToken', secret);
  store.set('youtube.apiKey', other);
  const path = id => join(root, 'credentials', `${id}.enc`);

  // Swapping files can't send one provider's key to another.
  const saved = readFileSync(path('youtube.apiKey'));
  copyFileSync(path('x.bearerToken'), path('youtube.apiKey'));
  assert.throws(() => store.get('youtube.apiKey'), /could not be decrypted/);
  writeFileSync(path('youtube.apiKey'), saved);
  assert.equal(store.get('youtube.apiKey'), other);

  const sealed = JSON.parse(saved);
  const altered = Buffer.from(sealed.data, 'base64url');
  altered[0] ^= 1;
  writeFileSync(path('youtube.apiKey'), JSON.stringify({ ...sealed, data: altered.toString('base64url') }));
  assert.throws(() => store.get('youtube.apiKey'), /could not be decrypted/);
  writeFileSync(path('youtube.apiKey'), '{"not":"a sealed file"}');
  assert.throws(() => store.get('youtube.apiKey'), /damaged/);

  const elsewhere = directory();
  const second = new CredentialStore(elsewhere, { keyStore });
  await second.prepare();
  second.set('youtube.apiKey', other);
  copyFileSync(path('x.bearerToken'), join(elsewhere, 'credentials', 'x.bearerToken.enc'));
  assert.throws(() => second.get('x.bearerToken'), /could not be decrypted/);
});

test('a short tag or the wrong size of nonce is refused', async () => {
  const root = directory();
  const store = new CredentialStore(root, { keyStore: memoryStore() });
  await store.prepare();
  store.set('x.bearerToken', secret);
  const path = join(root, 'credentials', 'x.bearerToken.enc');
  const sealed = JSON.parse(readFileSync(path, 'utf8'));
  const tag = Buffer.from(sealed.tag, 'base64url');
  assert.equal(tag.length, 16);
  assert.equal(Buffer.from(sealed.nonce, 'base64url').length, 12);
  for (const change of [
    { tag: tag.subarray(0, 4).toString('base64url') },
    { tag: tag.subarray(0, 12).toString('base64url') },
    { nonce: Buffer.alloc(8).toString('base64url') },
    { nonce: Buffer.alloc(16).toString('base64url') },
  ]) {
    writeFileSync(path, JSON.stringify({ ...sealed, ...change }));
    assert.throws(() => store.get('x.bearerToken'), CredentialDamaged, JSON.stringify(Object.keys(change)));
  }
  writeFileSync(path, JSON.stringify(sealed));
  assert.equal(store.get('x.bearerToken'), secret);
});

test('every write uses a fresh nonce', async () => {
  const root = directory();
  const store = new CredentialStore(root, { keyStore: memoryStore() });
  await store.prepare();
  store.set('x.bearerToken', secret);
  const first = readFileSync(join(root, 'credentials', 'x.bearerToken.enc'), 'utf8');
  store.set('x.bearerToken', secret);
  const second = readFileSync(join(root, 'credentials', 'x.bearerToken.enc'), 'utf8');
  assert.notEqual(JSON.parse(first).nonce, JSON.parse(second).nonce);
  assert.notEqual(JSON.parse(first).data, JSON.parse(second).data);
});

test('a library that already has plain files stays exactly as it was, and never reaches the store', async () => {
  const root = directory();
  const keyStore = memoryStore();
  const store = new CredentialStore(root, { keyStore });
  writeFileSync(join(root, 'credentials', 'x.bearerToken.secret'), `${secret}\n`, { mode: 0o600 });
  assert.equal(store.mode(), 'private-file');
  await store.unlock();
  await store.prepare();
  assert.equal(store.get('x.bearerToken'), secret);
  store.set('youtube.apiKey', other);
  assert.equal(store.status('youtube.apiKey').storage, 'private-file');
  assert.deepEqual(files(root).sort(), ['x.bearerToken.secret', 'youtube.apiKey.secret']);
  assert.equal(keyStore.calls, 0);
});

test('plain files are a choice, and the choice cannot undo encryption', async () => {
  const plain = directory();
  const keyStore = memoryStore();
  const chosen = new CredentialStore(plain, { keyStore });
  chosen.usePrivateFiles();
  assert.equal(chosen.mode(), 'private-file');
  await chosen.prepare();
  chosen.set('x.bearerToken', secret);
  assert.equal(chosen.status('x.bearerToken').storage, 'private-file');
  assert.equal(keyStore.calls, 0);

  const encrypted = directory();
  const store = new CredentialStore(encrypted, { keyStore });
  await store.prepare();
  store.set('x.bearerToken', secret);
  assert.throws(() => store.usePrivateFiles(), /stays that way/);
  assert.equal(store.mode(), 'os-store');
  noPlainFile(encrypted);
  // A hand-edited mode can't write a plain key beside an encrypted one, or read one in its place.
  const settings = JSON.parse(readFileSync(join(encrypted, 'credentials', 'storage.json'), 'utf8'));
  writeFileSync(join(encrypted, 'credentials', 'storage.json'), JSON.stringify({ ...settings, mode: 'private-file' }));
  assert.throws(() => store.set('x.bearerToken', other), CredentialsUnavailable);
  noPlainFile(encrypted);
  writeFileSync(join(encrypted, 'credentials', 'x.bearerToken.secret'), `${other}\n`, { mode: 0o600 });
  assert.equal(store.get('x.bearerToken'), secret);
});

test('a plain file cannot replace an encrypted record, or add one to an encrypted library', async () => {
  const root = directory();
  const store = new CredentialStore(root, { keyStore: memoryStore() });
  await store.prepare();
  store.set('x.bearerToken', secret);
  store.devicesWrite({ devices: [], pairing: null });
  const plain = name => join(root, 'credentials', `${name}.secret`);

  writeFileSync(plain('x.bearerToken'), `${other}\n`, { mode: 0o600 });
  assert.equal(store.get('x.bearerToken'), secret);
  assert.equal(store.status('x.bearerToken').storage, 'os-store');

  // Anything that can write this folder could otherwise let itself in as a paired device.
  writeFileSync(plain('agent-devices'), `${JSON.stringify({ devices: [{ id: 'planted' }], pairing: null })}\n`, { mode: 0o600 });
  assert.deepEqual(store.devicesRead(), { devices: [], pairing: null });

  // Nor can one add a key this library never saved.
  writeFileSync(plain('youtube.apiKey'), `${other}\n`, { mode: 0o600 });
  assert.equal(store.get('youtube.apiKey'), undefined);
  assert.equal(store.status('youtube.apiKey').configured, false);

  // Saving clears away what it would otherwise leave beside the record.
  store.set('x.bearerToken', secret);
  noPlainFile(root);
});

test('removing a key removes it either way, and the agent token stays a plain file', async () => {
  const root = directory();
  const store = new CredentialStore(root, { keyStore: memoryStore() });
  await store.prepare();
  store.set('x.bearerToken', secret);
  store.remove('x.bearerToken');
  assert.equal(store.status('x.bearerToken').configured, false);
  assert.equal(existsSync(join(root, 'credentials', 'x.bearerToken.enc')), false);

  store.setAgentToken('synthetic-agent-token-1234567890');
  assert.equal(readFileSync(join(root, 'credentials', 'agent-api-token.secret'), 'utf8').trim(), 'synthetic-agent-token-1234567890');
  assert.equal(existsSync(join(root, 'credentials', 'agent-api-token.enc')), false);
});

test('an agent token alone does not make a new library count as plain', async () => {
  const root = directory();
  const store = new CredentialStore(root, { keyStore: memoryStore() });
  store.setAgentToken('synthetic-agent-token-1234567890');
  assert.equal(store.mode(), 'new');
});

test('two processes setting up at once share one key', async () => {
  const root = directory();
  const keyStore = memoryStore();
  const stores = [new CredentialStore(root, { keyStore }), new CredentialStore(root, { keyStore })];
  await Promise.all(stores.map(store => store.prepare()));
  assert.equal(keyStore.entries.size, 1);
  stores[0].set('x.bearerToken', secret);
  await stores[1].unlock();
  assert.equal(stores[1].get('x.bearerToken'), secret);
});

test('waiting on a person holds nobody up, and keys work once they answer', async () => {
  const root = directory();
  const keyStore = memoryStore();
  const setup = new CredentialStore(root, { keyStore });
  await setup.prepare();
  setup.set('x.bearerToken', secret);

  const ring = [...keyStore.entries.values()][0];
  let answer;
  keyStore.get = () => new Promise(resolve => { answer = () => resolve(ring); });
  const waiting = new CredentialStore(root, { keyStore });
  await waiting.ready(5);
  assert.equal(waiting.waiting, true);
  assert.throws(() => waiting.get('x.bearerToken'), CredentialsUnavailable);
  answer();
  await waiting.unlock();
  assert.equal(waiting.waiting, false);
  assert.equal(waiting.get('x.bearerToken'), secret);
});

test('a prompt nobody answers holds up a save only so long, and an answer still counts', async () => {
  const root = directory();
  const keyStore = memoryStore();
  const setup = new CredentialStore(root, { keyStore });
  await setup.prepare();
  setup.set('x.bearerToken', secret);

  const realGet = keyStore.get;
  let answer;
  keyStore.get = name => new Promise(resolve => { answer = () => resolve(realGet(name)); });
  const store = new CredentialStore(root, { keyStore });
  await assert.rejects(store.prepare(10), error => error instanceof CredentialsUnavailable && /waiting for approval/.test(error.message));
  assert.equal(store.waiting, true);
  answer();
  await store.unlock();
  await store.prepare(10);
  store.set('x.bearerToken', other);
  assert.equal(store.get('x.bearerToken'), other);
});

test('a new library waiting on a person keeps its lock fresh, so nobody can make a second key', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const root = directory();
  const keyStore = memoryStore();
  const realGet = keyStore.get;
  let answer;
  let reached;
  const asked = new Promise(resolve => { reached = resolve; });
  keyStore.get = name => new Promise(resolve => { answer = () => { keyStore.get = realGet; resolve(realGet(name)); }; reached(); });

  const first = new CredentialStore(root, { keyStore });
  await assert.rejects(first.prepare(10), error => error instanceof CredentialsUnavailable && /waiting for approval/.test(error.message));
  await asked;
  assert.equal(first.waiting, true);

  // Past the age at which a lock counts as abandoned, while its holder is still alive and waiting.
  const lock = join(root, 'credentials', 'storage.lock');
  const old = new Date(Date.now() - 6 * 60_000);
  utimesSync(lock, old, old);
  t.mock.timers.tick(60_000);
  assert.ok(Date.now() - statSync(lock).mtimeMs < 30_000, 'the holder refreshed it');

  const second = new CredentialStore(root, { keyStore });
  await assert.rejects(second.prepare(10), CredentialsUnavailable);
  assert.equal(keyStore.sets, 0);

  answer();
  await first.prepare(1_000);
  await second.prepare(1_000);
  assert.equal(keyStore.sets, 1, 'one key, however many asked');
  first.set('x.bearerToken', secret);
  await second.unlock();
  assert.equal(second.get('x.bearerToken'), secret);
});

test('a new key is not written over one another process has just finished making', async () => {
  const root = directory();
  const keyStore = memoryStore();
  const realGet = keyStore.get;
  let answer;
  let reached;
  const asked = new Promise(resolve => { reached = resolve; });
  keyStore.get = () => new Promise(resolve => { answer = () => resolve(null); reached(); });
  const slow = new CredentialStore(root, { keyStore });
  const pending = slow.prepare(5_000);
  await asked;
  keyStore.get = realGet;
  // What another process leaves behind if the lock was lost, as it could be across a long sleep.
  const { libraryId } = JSON.parse(readFileSync(join(root, 'credentials', 'storage.json'), 'utf8'));
  const ring = JSON.stringify({ v: 1, current: 'k1', keys: { k1: Buffer.alloc(32, 7).toString('base64url') } });
  keyStore.entries.set(`library-${libraryId}`, ring);
  writeFileSync(join(root, 'credentials', 'storage.json'), JSON.stringify({ v: 1, libraryId, mode: 'os-store' }));
  answer();
  await pending;
  assert.equal(keyStore.sets, 0);
  assert.equal(keyStore.entries.get(`library-${libraryId}`), ring);
});

test('asking again backs off, however often something looks', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const root = directory();
  const keyStore = memoryStore();
  const setup = new CredentialStore(root, { keyStore });
  await setup.prepare();
  setup.set('x.bearerToken', secret);

  keyStore.broken = true;
  keyStore.calls = 0;
  const store = new CredentialStore(root, { keyStore });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const look = async () => { assert.throws(() => store.get('x.bearerToken'), CredentialsUnavailable); await settle(); };
  await look();
  assert.equal(keyStore.calls, 1, 'the first look asks');
  for (let i = 0; i < 20; i += 1) await look();
  assert.equal(keyStore.calls, 1, 'polling does not ask again');

  const seen = [];
  for (let minute = 1; minute <= 200; minute += 1) {
    t.mock.timers.tick(60_000);
    const before = keyStore.calls;
    await look();
    if (keyStore.calls > before) seen.push(minute);
  }
  // A minute, then two, four, and so on, up to an hour.
  assert.deepEqual(seen.slice(0, 7), [1, 3, 7, 15, 31, 63, 123]);
  assert.equal(seen[7], 183);

  keyStore.broken = false;
  t.mock.timers.tick(60 * 60_000);
  await look().catch(() => undefined);
  await store.unlock();
  assert.equal(store.get('x.bearerToken'), secret);
});

test('symbolic links and loose modes are refused for encrypted files too', { skip: process.platform === 'win32' }, async () => {
  const root = directory();
  const store = new CredentialStore(root, { keyStore: memoryStore() });
  await store.prepare();
  store.set('x.bearerToken', secret);
  const { chmodSync, symlinkSync } = await import('node:fs');
  const path = join(root, 'credentials', 'x.bearerToken.enc');
  chmodSync(path, 0o644);
  assert.throws(() => store.get('x.bearerToken'), /mode 0600/);
  assert.throws(() => store.status('x.bearerToken'), /mode 0600/);
  chmodSync(path, 0o600);
  const moved = `${path}.moved`;
  copyFileSync(path, moved);
  unlinkSync(path);
  symlinkSync(moved, path);
  assert.throws(() => store.get('x.bearerToken'), /safely open/);
  assert.throws(() => store.set('x.bearerToken', other), /regular private files/);
});

const xAccount = { client: { clientId: 'synthetic-client', clientSecret: 'synthetic-client-secret' }, tokens: { accessToken: 'synthetic-access-token', refreshToken: 'synthetic-refresh-token', expiresAt: Date.now() + 3_600_000, scopes: ['tweet.read', 'users.read', 'follows.read', 'offline.access'] }, account: { id: '1234', name: 'Synthetic' } };

async function encryptedLibrary() {
  const root = directory();
  const keyStore = memoryStore();
  const setup = new CredentialStore(root, { keyStore });
  await setup.prepare();
  setup.set('youtube.apiKey', other);
  setup.accountWrite('x', xAccount);
  return { root, keyStore };
}

const rss = fetched => ({ id: 'rss', name: 'RSS', description: 'Synthetic', configSchema: z.looseObject({}), sync: async source => { fetched.push(source.name); return { items: [] }; } });
const keyed = fetched => ({ id: 'youtube', name: 'YouTube', description: 'Synthetic', configSchema: z.looseObject({}), credentials: [{ id: 'youtube.apiKey', label: 'YouTube key', description: 'Synthetic', setupUrl: 'https://example.com/setup', required: true }], sync: async (source, context) => { fetched.push(context.credential('youtube.apiKey')); return { items: [] }; } });

test('connectors get their key through the same store, and the service makes the key on first save', async t => {
  const root = directory();
  const keyStore = memoryStore();
  const used = [];
  const service = new InternetService(root, [keyed(used)], { keyStore });
  t.after(() => service.close());
  assert.equal(service.credentialMode(), 'new');
  assert.throws(() => service.credentialSet('youtube.apiKey', other), CredentialsUnavailable);
  await service.prepareCredentials();
  assert.equal(service.credentialSet('youtube.apiKey', other).storage, 'os-store');
  service.sourceAdd({ connectorId: 'youtube', name: 'Synthetic channel', config: {} });
  const results = await service.sync();
  assert.deepEqual(results.map(result => result.status), ['ok']);
  assert.deepEqual(used, [other]);
});

test('while the store is locked, what needs a key waits without a failure, and a YouTube channel uses its public feed', async t => {
  const { root, keyStore } = await encryptedLibrary();
  keyStore.broken = true;
  const fetched = [];
  const keyedFetched = [];
  const youtube = { id: 'youtube', name: 'YouTube', description: 'Synthetic', configSchema: z.looseObject({}), credentials: [{ id: 'youtube.apiKey', label: 'YouTube key', description: 'Synthetic', setupUrl: 'https://example.com/setup', required: false }], sync: async (source, context) => { keyedFetched.push({ name: source.name, key: context.credential('youtube.apiKey'), token: context.accessToken }); return { items: [] }; } };
  const mastodon = { id: 'mastodon', name: 'Mastodon', description: 'Synthetic', configSchema: z.looseObject({}), sync: async source => { keyedFetched.push({ name: source.name }); return { items: [] }; } };
  const needsKey = { id: 'needs-key', name: 'Needs a key', description: 'Synthetic', configSchema: z.looseObject({}), credentials: [{ id: 'youtube.apiKey', label: 'Key', description: 'Synthetic', setupUrl: 'https://example.com/setup', required: true }], sync: async source => { keyedFetched.push({ name: source.name }); return { items: [] }; } };
  const service = new InternetService(root, [rss(fetched), youtube, mastodon, needsKey], { keyStore });
  t.after(() => service.close());
  await service.credentialsReady(1_000);
  const sources = {
    feed: service.sourceAdd({ connectorId: 'rss', name: 'Synthetic feed', config: {} }),
    channel: service.sourceAdd({ connectorId: 'youtube', name: 'Synthetic channel', config: { channelId: 'UC0000000000000000000000' } }),
    playlist: service.sourceAdd({ connectorId: 'youtube', name: 'Synthetic playlist', config: { playlistId: 'PL0000000000000000000000' } }),
    // Mastodon people only arrive through an account's follows, so this one goes straight in.
    person: service.store.sourceAdd({ connectorId: 'mastodon', name: 'Synthetic person', config: {}, weight: 1 }),
    keyed: service.sourceAdd({ connectorId: 'needs-key', name: 'Synthetic keyed', config: {} }),
  };
  const results = await service.sync(sources.keyed.id);
  assert.equal(service.collectionLog({ sourceId: sources.keyed.id }).items[0].reason, 'credentials_locked');
  assert.deepEqual(results.map(result => result.status), ['skipped']);
  for (const source of [sources.channel, sources.playlist, sources.person]) assert.deepEqual((await service.sync(source.id)).map(result => [result.status, result.error]), source === sources.channel ? [['ok', undefined]] : [['skipped', undefined]], source.name);
  assert.deepEqual((await service.sync(sources.feed.id)).map(result => result.status), ['ok']);

  assert.deepEqual(fetched, ['Synthetic feed']);
  assert.deepEqual(keyedFetched, [{ name: 'Synthetic channel', key: undefined, token: undefined }], 'only the public channel ran, with no key');
  for (const source of Object.values(sources)) assert.equal(service.sourceRead(source.id).lastError ?? null, null, source.name);

  const refreshed = await service.refresh();
  assert.equal(refreshed.ok, true, 'a scheduled refresh gets through and has nothing to report as failed');
  assert.ok(refreshed.accounts.filter(account => account.provider !== 'bluesky').every(account => account.status === 'skipped'));
  assert.deepEqual(refreshed.accounts.find(account => account.provider === 'x').reason, 'locked');
  await assert.rejects(service.accountImport('x'), CredentialsUnavailable);
  await assert.rejects(service.connectionPlan({ input: '@synthetic', kind: 'youtube' }), CredentialsUnavailable);
});

test('a saved record that can\'t be read shows as damaged, fails nothing else, and setting it up again replaces it', async t => {
  const { root, keyStore } = await encryptedLibrary();
  const service = new InternetService(root, [], { keyStore });
  t.after(() => service.close());
  await service.credentialsReady(1_000);
  writeFileSync(join(root, 'credentials', 'account-x.enc'), '{"not":"a sealed file"}', { mode: 0o600 });

  const x = () => service.accountStatus().items.find(item => item.provider === 'x');
  assert.equal(x().status, 'damaged');
  assert.equal(x().connected, false);
  assert.equal(service.accountStatus().items.find(item => item.provider === 'youtube').status, 'needs_configuration', 'the other account is fine');
  assert.deepEqual(await service.xFeedRefresh({ force: true }), { status: 'skipped', reason: 'not_connected', fetched: 0, inserted: 0 });

  const replaced = service.accountConfigure('x', { clientId: 'synthetic-client-2', clientSecret: 'synthetic-client-secret-2' });
  assert.equal(replaced.clientConfigured, true);
  assert.equal(replaced.status, 'needs_authorization');

  // A damaged secret reports the same way, and saving it again repairs it.
  writeFileSync(join(root, 'credentials', 'youtube.apiKey.enc'), '{"not":"a sealed file"}', { mode: 0o600 });
  const used = [];
  const repaired = new InternetService(root, [keyed(used)], { keyStore });
  t.after(() => repaired.close());
  await repaired.credentialsReady(1_000);
  const source = repaired.sourceAdd({ connectorId: 'youtube', name: 'Synthetic channel', config: {} });
  assert.match((await repaired.sync(source.id))[0].error, /damaged/);
  await assert.rejects(repaired.connectionPlan({ input: '@synthetic', kind: 'youtube' }), CredentialDamaged);
  await repaired.prepareCredentials();
  repaired.credentialSet('youtube.apiKey', other);
  assert.deepEqual((await repaired.sync(source.id)).map(result => result.status), ['ok']);
});

test('settings that can\'t be read, or a file with the wrong permissions, stop only what needs them', { skip: process.platform === 'win32' }, async t => {
  const { root, keyStore } = await encryptedLibrary();
  const fetched = [];
  const service = new InternetService(root, [rss(fetched)], { keyStore });
  t.after(() => service.close());
  await service.credentialsReady(1_000);
  service.sourceAdd({ connectorId: 'rss', name: 'Synthetic feed', config: {} });

  chmodSync(join(root, 'credentials', 'account-x.enc'), 0o644);
  assert.equal(new AccountManager(root, { credentials: new CredentialStore(root, { keyStore }) }).accountIdentity('x'), undefined);
  chmodSync(join(root, 'credentials', 'account-x.enc'), 0o600);

  writeFileSync(join(root, 'credentials', 'storage.json'), '{"damaged":true}');
  const fresh = new CredentialStore(root, { keyStore });
  assert.throws(() => fresh.get('youtube.apiKey'), CredentialDamaged);
  assert.equal(new AccountManager(root, { credentials: fresh }).accountIdentity('x'), undefined);
  assert.ok((await service.sync()).some(result => result.status === 'ok'), 'the feed was still collected');
});

test('a key that can\'t be looked at never stops the library saying what it is doing', { skip: process.platform === 'win32' }, async t => {
  const root = directory();
  const keyStore = memoryStore();
  const setup = new CredentialStore(root, { keyStore });
  await setup.prepare();
  setup.set('x.bearerToken', secret);
  const service = new InternetService(root, [rss([]), { ...rss([]), id: 'x' }], { keyStore });
  t.after(() => service.close());
  await service.credentialsReady(1_000);
  service.sourceAdd({ connectorId: 'rss', name: 'Synthetic feed', config: {} });
  service.sourceAdd({ connectorId: 'x', name: 'Synthetic person', config: {} });
  assert.deepEqual(service.status().collecting, ['rss', 'x']);

  chmodSync(join(root, 'credentials', 'x.bearerToken.enc'), 0o644);
  assert.deepEqual(service.status().collecting, ['rss'], 'a file with the wrong permissions');
  unlinkSync(join(root, 'credentials', 'x.bearerToken.enc'));
  writeFileSync(join(root, 'credentials', 'storage.json'), '{"damaged":true}');
  assert.deepEqual(service.status().collecting, ['rss'], 'settings that can\'t be read');
});

test('an account that can\'t be read never claims the built-in app', async () => {
  const builtInApps = { x: { clientId: 'synthetic-built-in', owners: ['1234'] } };
  const { root, keyStore } = await encryptedLibrary();
  const locked = new CredentialStore(root, { keyStore: { ...keyStore, get: async () => { throw new KeyStoreUnavailable(); } } });
  await locked.unlock();
  assert.equal(new AccountManager(root, { credentials: locked, builtInApps }).usesBuiltIn('x'), false);

  const empty = new CredentialStore(directory(), { keyStore: memoryStore() });
  assert.equal(new AccountManager(root, { credentials: empty, builtInApps }).usesBuiltIn('x'), true, 'with nothing saved it does');
});

test('a locked store shows accounts as locked, never as signed out, and spends no X allowance', async t => {
  const { root, keyStore } = await encryptedLibrary();
  const open = new InternetService(root, [], { keyStore });
  t.after(() => open.close());
  await open.credentialsReady(1_000);
  assert.equal(open.accountStatus().items.find(item => item.provider === 'x').connected, true);

  keyStore.broken = true;
  const service = new InternetService(root, [], { keyStore });
  t.after(() => service.close());
  await service.credentialsReady(1_000);
  const x = service.accountStatus().items.find(item => item.provider === 'x');
  assert.equal(x.status, 'locked');
  assert.equal(x.connected, false);
  assert.deepEqual(await service.xFeedRefresh({ force: true }), { status: 'skipped', reason: 'not_connected', fetched: 0, inserted: 0 });
  assert.throws(() => service.accountConfigure('x', { clientId: 'synthetic-client-2', clientSecret: 'synthetic-client-secret-2' }), CredentialsUnavailable);
  noPlainFile(root, 'account-x');
  keyStore.broken = false;
  await service.credentialsReady(1_000);
  assert.equal(service.accountStatus().items.find(item => item.provider === 'x').status, 'connected', 'the account was never touched');
});

test('a stand-alone account manager uses the store it is given', async () => {
  const { root, keyStore } = await encryptedLibrary();
  const credentials = new CredentialStore(root, { keyStore });
  await credentials.unlock();
  assert.equal(new AccountManager(root, { credentials }).statuses().items.find(item => item.provider === 'x').connected, true);
});

test('a locked store never tells anyone to delete their paired devices, and admits no device', async t => {
  const root = directory();
  const keyStore = memoryStore();
  const service = new InternetService(root, [], { keyStore });
  t.after(() => service.close());
  const { code } = await service.devices().startPairing({ name: 'Synthetic phone' });
  const { token } = await service.devices().pair({ code });
  assert.equal((await service.devices().authenticate(token)).name, 'Synthetic phone');
  assert.ok(files(root).includes('agent-devices.enc'));
  noPlainFile(root, 'agent-devices');

  keyStore.broken = true;
  const locked = new InternetService(root, [], { keyStore });
  t.after(() => locked.close());
  await locked.credentialsReady(1_000);
  assert.throws(() => locked.devices().list(), error => error instanceof DeviceError && error.status === 503 && !/[Dd]elete/.test(error.message));
  assert.equal(await locked.devices().authenticate(token), null);
  await assert.rejects(locked.devices().startPairing({}), error => error instanceof DeviceError && error.status === 503);
});

test('a stranger\'s pairing attempts can\'t keep asking the system store, and a person still can', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const root = directory();
  const keyStore = memoryStore();
  const setup = new InternetService(root, [], { keyStore });
  t.after(() => setup.close());
  await setup.devices().startPairing({});

  keyStore.broken = true;
  const locked = new InternetService(root, [], { keyStore });
  t.after(() => locked.close());
  await locked.credentialsReady(1_000);
  const stranger = () => assert.rejects(locked.devices().pair({ code: 'AAAAA-BBBBB' }), error => error instanceof DeviceError && error.status === 503);
  await stranger();
  const asked = keyStore.calls;
  for (let i = 0; i < 10; i += 1) await stranger();
  assert.equal(keyStore.calls, asked, 'no new prompt, however many requests come');
  t.mock.timers.tick(60 * 60_000);
  await stranger();
  assert.equal(keyStore.calls, asked + 1, 'once the wait is over it asks once');
  await stranger();
  assert.equal(keyStore.calls, asked + 1);
  await assert.rejects(locked.devices().startPairing({}), error => error instanceof DeviceError && error.status === 503);
  assert.equal(keyStore.calls, asked + 2, 'someone on this computer asking gets asked at once');
});

test('a stranger can never make a new library create its key', async t => {
  const root = directory();
  const keyStore = memoryStore();
  const service = new InternetService(root, [], { keyStore });
  t.after(() => service.close());
  await assert.rejects(service.devices().pair({ code: 'AAAAA-BBBBB' }), error => error instanceof DeviceError && error.status === 403);
  assert.equal(await service.devices().authenticate('fnd_synthetic'), null);
  await service.devices().cancelPairing();
  assert.deepEqual(service.devices().list(), { items: [], pairing: null });
  await assert.rejects(service.accountCallback('x', { state: 'not-a-real-state', code: 'synthetic' }, 'http://127.0.0.1:4317/api/v1/accounts/x/callback'));
  assert.equal(keyStore.calls, 0);
  assert.equal(service.credentialMode(), 'new');
});

test('a library backup holds no key, no ciphertext, and no library ID', async t => {
  const root = directory();
  const keyStore = memoryStore();
  const service = new InternetService(root, [], { keyStore });
  t.after(() => service.close());
  await service.prepareCredentials();
  service.credentialSet('youtube.apiKey', other);
  const out = join(directory(), 'backup.sqlite');
  await service.backupCreate(out);
  const bytes = readFileSync(out).toString('latin1');
  const { libraryId } = JSON.parse(readFileSync(join(root, 'credentials', 'storage.json'), 'utf8'));
  const sealed = JSON.parse(readFileSync(join(root, 'credentials', 'youtube.apiKey.enc'), 'utf8'));
  for (const value of [other, libraryId, sealed.data, JSON.parse([...keyStore.entries.values()][0]).keys.k1]) assert.ok(!bytes.includes(value));
});

test('the server answers 503 and writes nothing when a key cannot be saved', async t => {
  const root = directory();
  const service = new InternetService(root, []);
  const server = createWebServer(service);
  t.after(async () => { await closeWebServer(server); service.close(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const body = JSON.stringify({ secret });
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port: server.address().port, path: '/api/v1/credentials/x.bearerToken', method: 'PUT', headers: { 'content-type': 'application/json', 'x-fn-internet': '1', 'content-length': Buffer.byteLength(body) } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ code: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
  assert.equal(status.code, 503);
  assert.match(status.text, /credential store/);
  assert.ok(!status.text.includes(secret));
  noPlainFile(root);
});

test('the CLI refuses without a store until a person chooses plain files', () => {
  const root = directory();
  const run = (args, input) => spawnSync(process.execPath, [cli, '--data-dir', root, ...args], { input, encoding: 'utf8' });
  const refused = run(['credentials', 'set', '--id', 'youtube.apiKey', '--stdin'], other);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /couldn't load/);
  assert.ok(!refused.stdout.includes(other) && !refused.stderr.includes(other));
  noPlainFile(root, 'youtube.apiKey');

  const looked = run(['credentials', 'storage']);
  assert.equal(looked.status, 0, 'looking is not choosing');
  assert.equal(JSON.parse(looked.stdout).mode, 'new');
  const unconfirmed = run(['credentials', 'storage', '--private-files']);
  assert.equal(unconfirmed.status, 1);
  assert.match(unconfirmed.stderr, /--confirm/);
  assert.equal(JSON.parse(run(['credentials', 'storage']).stdout).mode, 'new', 'nothing changes until a person confirms');
  // An environment variable can't name the library, because a stray run would reach the wrong one.
  const unnamed = spawnSync(process.execPath, [cli, 'credentials', 'storage', '--private-files', '--confirm'], { encoding: 'utf8', env: { ...process.env, FN_INTERNET_DATA_DIR: root } });
  assert.equal(unnamed.status, 1);
  assert.match(unnamed.stderr, /--data-dir/);
  assert.equal(JSON.parse(run(['credentials', 'storage']).stdout).mode, 'new');
  assert.equal(run(['credentials', 'storage', '--private-files', '--confirm']).status, 0);
  const saved = run(['credentials', 'set', '--id', 'youtube.apiKey', '--stdin'], other);
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal(JSON.parse(saved.stdout).storage, 'private-file');
  assert.ok(!saved.stdout.includes(other));
});
