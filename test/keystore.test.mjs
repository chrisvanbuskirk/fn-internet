import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkKeyStore, KeyStoreUnavailable, osKeyStore } from '../dist/core/keystore.js';

/** A stand-in for the addon, so these tests never reach a real store. */
function fakeBinding(overrides = {}) {
  const values = new Map();
  const made = [];
  class AsyncEntry {
    constructor(service, name, options) {
      made.push({ service, name, options });
      this.name = name;
    }
    async getPassword() { return values.get(this.name) ?? null; }
    async setPassword(value) { values.set(this.name, value); }
    async deleteCredential() { return values.delete(this.name); }
  }
  Object.assign(AsyncEntry.prototype, overrides);
  return { binding: { AsyncEntry }, values, made };
}

test('the test run cannot reach a real credential store', async () => {
  assert.equal(process.env.FN_INTERNET_NO_OS_STORE, '1');
  const store = osKeyStore();
  await assert.rejects(store.get('library-synthetic'), KeyStoreUnavailable);
  await assert.rejects(store.set('library-synthetic', 'synthetic-value'), KeyStoreUnavailable);
  await assert.rejects(store.remove('library-synthetic'), KeyStoreUnavailable);
  assert.equal((await checkKeyStore('load')).ok, false);
  assert.equal((await checkKeyStore('store')).ok, false);
});

test('every entry is pinned to Secret Service, so Linux cannot fall back to the kernel keyring', async () => {
  const { binding, made } = fakeBinding();
  const store = osKeyStore(() => binding, 'linux');
  await store.set('library-synthetic', 'synthetic-value');
  await store.get('library-synthetic');
  await store.remove('library-synthetic');
  assert.equal(made.length, 3);
  for (const entry of made) {
    assert.deepEqual(entry.options, { linux: { store: 'secret-service' } });
    assert.equal(entry.service, 'com.fninternet.credentials');
  }
});

test('a missing entry and an unreachable store stay different answers', async () => {
  const missing = fakeBinding();
  assert.equal(await osKeyStore(() => missing.binding, 'darwin').get('library-synthetic'), null);
  const locked = fakeBinding({ async getPassword() { throw new Error('unlock prompt was dismissed'); } });
  await assert.rejects(osKeyStore(() => locked.binding, 'linux').get('library-synthetic'), error => {
    assert.ok(error instanceof KeyStoreUnavailable);
    assert.equal(error.message, 'The system credential store could not be reached.');
    assert.equal(error.cause.message, 'unlock prompt was dismissed');
    return true;
  });
});

test('an addon that will not load makes the store unavailable, and is only tried on use', async () => {
  let tries = 0;
  const store = osKeyStore(() => { tries += 1; throw new Error('Cannot load the addon.'); }, 'win32');
  assert.equal(tries, 0);
  assert.equal(store.backend, 'credential-manager');
  await assert.rejects(store.get('library-synthetic'), KeyStoreUnavailable);
  assert.equal(tries, 1);
});

test('the addon loads once', async () => {
  let loads = 0;
  const { binding } = fakeBinding();
  const store = osKeyStore(() => { loads += 1; return binding; }, 'darwin');
  await store.get('library-synthetic');
  await store.get('library-synthetic');
  assert.equal(loads, 1);
});

test('a platform with no store is unavailable', async () => {
  const { binding, made } = fakeBinding();
  const store = osKeyStore(() => binding, 'freebsd');
  assert.equal(store.backend, null);
  await assert.rejects(store.get('library-synthetic'), KeyStoreUnavailable);
  assert.equal(made.length, 0);
});

test('names and values outside the limits never reach the store', async () => {
  const { binding, made } = fakeBinding();
  const store = osKeyStore(() => binding, 'win32');
  for (const name of ['', 'has space', 'a/b', 'x'.repeat(101)]) await assert.rejects(store.get(name), /Invalid key store entry name/);
  await assert.rejects(store.set('library-synthetic', ''), /Invalid key store value length/);
  await assert.rejects(store.set('library-synthetic', 'x'.repeat(1_025)), /Invalid key store value length/);
  await store.set('library-synthetic', 'x'.repeat(1_024));
  assert.equal(made.length, 1);
});

test('the check leaves nothing behind and reports what it found', async () => {
  const good = fakeBinding();
  assert.deepEqual(await checkKeyStore('store', () => good.binding, 'darwin'), { ok: true, backend: 'keychain' });
  assert.equal(good.values.size, 0);

  const altered = fakeBinding({ async getPassword() { return 'something else'; } });
  const wrong = await checkKeyStore('store', () => altered.binding, 'linux');
  assert.equal(wrong.ok, false);
  assert.match(wrong.detail, /different value/);
  assert.equal(altered.values.size, 0);

  const closed = fakeBinding({ async setPassword() { throw new Error('DBus error: no session bus'); } });
  assert.deepEqual(await checkKeyStore('store', () => closed.binding, 'linux'), { ok: false, backend: 'secret-service', detail: 'DBus error: no session bus' });
});

test('the load check never touches the store', async () => {
  const { binding, made } = fakeBinding();
  assert.deepEqual(await checkKeyStore('load', () => binding, 'darwin'), { ok: true, backend: 'keychain' });
  assert.equal(made.length, 0);
});

test('the lockfile has the addon for every target the packaged server builds for', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const script = readFileSync(new URL('../scripts/build-sidecar.mjs', import.meta.url), 'utf8');
  const addons = [...script.matchAll(/keyring: '([^']+)'/g)].map(match => match[1]);
  assert.equal(addons.length, 6);
  for (const addon of addons) assert.ok(lock.packages[`node_modules/@napi-rs/keyring-${addon}`], addon);
});

test('only an answer known to mean there is no store counts as none', async () => {
  const failing = message => fakeBinding({ async getPassword() { throw new Error(message); } }).binding;
  const reason = async (binding, platform) => {
    try { await osKeyStore(() => binding, platform).get('library-synthetic'); }
    catch (error) { assert.ok(error instanceof KeyStoreUnavailable); return error.reason; }
    return 'answered';
  };
  // Exactly what the addon said in a Linux container.
  const noBus = 'Platform failure: DBus error: Using X11 for dbus-daemon autolaunch was disabled at compile time, set your DBUS_SESSION_BUS_ADDRESS instead';
  const noProvider = "Couldn't access platform storage: Secret Service: no result found";
  const locked = "Couldn't access platform storage: Secret Service: unlock prompt was dismissed";
  assert.equal(await reason(failing(noBus), 'linux'), 'no-store');
  assert.equal(await reason(failing(noProvider), 'linux'), 'no-store');
  assert.equal(await reason(failing(locked), 'linux'), 'refused');
  assert.equal(await reason(failing('Something nobody has seen before.'), 'linux'), 'refused');
  // Other D-Bus failures can come from a store that works, so they don't offer plain files.
  assert.equal(await reason(failing('Platform failure: DBus error: Connection timed out'), 'linux'), 'refused');
  assert.equal(await reason(failing('Platform failure: DBus error: org.freedesktop.DBus.Error.AccessDenied: Rejected send message'), 'linux'), 'refused');
  assert.equal(await reason(failing("Couldn't access platform storage: DBus error: org.freedesktop.DBus.Error.NoReply"), 'linux'), 'refused');
  assert.equal(await reason(failing('A specified logon session does not exist. It may already have been terminated.'), 'win32'), 'no-store');
  assert.equal(await reason(failing('Access is denied.'), 'win32'), 'refused');
  // A Mac always has a keychain, whatever it says.
  for (const message of [noBus, noProvider, locked, 'errSecAuthFailed -25293', 'User interaction is not allowed -25308']) assert.equal(await reason(failing(message), 'darwin'), 'refused', message);
  // The constructor can throw this too, and a session with no bus does.
  const noBusAtAll = { AsyncEntry: class { constructor() { throw new Error(noBus); } } };
  assert.equal(await reason(noBusAtAll, 'linux'), 'no-store');
  assert.equal(await reason(fakeBinding().binding, 'freebsd'), 'no-store');
});

test('an addon that will not load, or the test switch, never counts as having no store', async () => {
  await assert.rejects(osKeyStore(() => { throw new Error('Cannot load the addon.'); }, 'linux').get('library-synthetic'), error => error.reason === 'not-loaded');
  assert.equal(process.env.FN_INTERNET_NO_OS_STORE, '1');
  await assert.rejects(osKeyStore().set('library-synthetic', 'synthetic-value'), error => error.reason === 'not-loaded');
});
