import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sea from 'node:sea';

export type KeyStoreBackend = 'keychain' | 'credential-manager' | 'secret-service';

const backends: Partial<Record<NodeJS.Platform, KeyStoreBackend>> = { darwin: 'keychain', win32: 'credential-manager', linux: 'secret-service' };
const SERVICE = 'com.fninternet.credentials';
const ENTRY_NAME = /^[A-Za-z0-9._-]{1,100}$/;
// Windows stores text as UTF-16 in 2,560 bytes. One limit everywhere means a value can't work on one platform and fail on another.
const MAX_VALUE_CHARS = 1_024;
// Left to itself, the binding falls back to the Linux kernel keyring without saying so, and that is empty after a reboot.
const PINNED = { linux: { store: 'secret-service' } };
const ADDON_ASSET = 'keyring.node';
const EXTRACT_PREFIX = 'fn-internet-keyring-';
const STALE_EXTRACT_MS = 60 * 60_000;

interface StoreEntry {
  getPassword(): Promise<string | null>;
  setPassword(value: string): Promise<void>;
  deleteCredential(): Promise<boolean>;
}
export interface KeyringBinding {
  AsyncEntry: new (service: string, name: string, options: typeof PINNED) => StoreEntry;
}

/** `no-store`: nothing here to ask, as seen on real systems. `refused`: it may open later, or it said something this doesn't recognize. `not-loaded`: this program never got as far as asking. */
export type KeyStoreFailure = 'no-store' | 'refused' | 'not-loaded';

/** The store can't be used right now. It says nothing about whether an entry exists, so never treat it as "missing". */
export class KeyStoreUnavailable extends Error {
  readonly reason: KeyStoreFailure;
  constructor(reason: KeyStoreFailure = 'refused', options?: ErrorOptions) {
    super('The system credential store could not be reached.', options);
    this.reason = reason;
  }
}

/**
 * Only an answer known to mean there's no store counts, because that's what offers plain files. A locked keychain, a
 * refused prompt, and anything unfamiliar might open later. A Mac always has a keychain, so it never counts there.
 */
function failureOf(error: unknown, platform: NodeJS.Platform): KeyStoreFailure {
  const text = error instanceof Error ? error.message : '';
  // Linux, both seen in a container: no session bus, and a bus with no Secret Service on it. Any other D-Bus
  // error could come from a working store, such as a timeout or a refusal.
  if (platform === 'linux' && /DBUS_SESSION_BUS_ADDRESS|Secret Service: no result found|org\.freedesktop\.secrets was not provided/i.test(text)) return 'no-store';
  // Windows, from Microsoft's documentation: a network logon, such as over SSH, has no credential set. Not run.
  if (platform === 'win32' && /logon session|0x80070520/i.test(text)) return 'no-store';
  return 'refused';
}

/** Short text kept by the operating system for this account. `get` gives null only when the store answered and has no such entry. */
export interface KeyStore {
  readonly backend: KeyStoreBackend | null;
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  remove(name: string): Promise<boolean>;
}

/** The next start clears these on Windows, which keeps a loaded addon's file locked. */
function removeStaleExtracts(): void {
  const root = tmpdir();
  let names: string[];
  try { names = readdirSync(root); } catch { return; }
  for (const name of names) {
    if (!name.startsWith(EXTRACT_PREFIX)) continue;
    const path = join(root, name);
    try { if (Date.now() - statSync(path).mtimeMs > STALE_EXTRACT_MS) rmSync(path, { recursive: true, force: true }); }
    catch { /* In use by another process. */ }
  }
}

/** Addons load only from a real file, so the packaged server writes its own to a folder only this account can open. */
function packagedBinding(): unknown {
  if (process.platform === 'win32') removeStaleExtracts();
  const directory = mkdtempSync(join(tmpdir(), EXTRACT_PREFIX));
  try {
    const file = join(directory, ADDON_ASSET);
    writeFileSync(file, Buffer.from(sea.getAsset(ADDON_ASSET)), { mode: 0o600 });
    const addon = { exports: {} };
    process.dlopen(addon, file);
    return addon.exports;
  } finally {
    try { rmSync(directory, { recursive: true, force: true }); } catch { /* Windows: see removeStaleExtracts. */ }
  }
}

function loadBinding(): KeyringBinding {
  // This can only make the store unavailable, and that never counts as having no store, so it can't weaken anything. Tests set it so they can't reach a real store.
  if (process.env.FN_INTERNET_NO_OS_STORE) throw new Error('The system credential store is turned off for this process.');
  return (sea.isSea() ? packagedBinding() : createRequire(import.meta.url)('@napi-rs/keyring')) as KeyringBinding;
}

/** The addon loads on first use, so a process that never needs a key never touches it. */
export function osKeyStore(load: () => KeyringBinding = loadBinding, platform: NodeJS.Platform = process.platform): KeyStore {
  const backend = backends[platform] ?? null;
  let binding: KeyringBinding | undefined;
  const attempt = async <T>(name: string, operation: (entry: StoreEntry) => Promise<T>): Promise<T> => {
    if (!ENTRY_NAME.test(name)) throw new Error('Invalid key store entry name.');
    if (!backend) throw new KeyStoreUnavailable('no-store', { cause: new Error('No credential store on this platform.') });
    try { binding ??= load(); }
    catch (error) { throw new KeyStoreUnavailable('not-loaded', { cause: error }); }
    try { return await operation(new binding.AsyncEntry(SERVICE, name, PINNED)); }
    catch (error) { throw new KeyStoreUnavailable(failureOf(error, platform), { cause: error }); }
  };
  return {
    backend,
    get: name => attempt(name, entry => entry.getPassword()),
    set: async (name, value) => {
      if (value.length < 1 || value.length > MAX_VALUE_CHARS) throw new Error('Invalid key store value length.');
      return attempt(name, entry => entry.setPassword(value));
    },
    remove: name => attempt(name, entry => entry.deleteCredential()),
  };
}

export interface KeyStoreCheck { ok: boolean; backend: KeyStoreBackend | null; detail?: string }

/**
 * `load` proves the addon loads and leaves the store alone. `store` also writes a random value that
 * means nothing, reads it back, and removes it. For checking a build or a machine.
 */
export async function checkKeyStore(mode: 'load' | 'store', load: () => KeyringBinding = loadBinding, platform: NodeJS.Platform = process.platform): Promise<KeyStoreCheck> {
  const store = osKeyStore(load, platform);
  const report = (ok: boolean, detail?: string): KeyStoreCheck => ({ ok, backend: store.backend, ...(detail ? { detail } : {}) });
  try {
    if (mode === 'load') {
      load();
      return report(true);
    }
    const name = `check-${randomUUID()}`;
    const value = randomBytes(32).toString('base64url');
    await store.set(name, value);
    let same: boolean;
    try { same = await store.get(name) === value; }
    finally { await store.remove(name); }
    if (!same) return report(false, 'The store gave back a different value.');
    if (await store.get(name) !== null) return report(false, 'The value was still there after removing it.');
    return report(true);
  } catch (error) {
    const reason = error instanceof KeyStoreUnavailable ? error.cause : error;
    return report(false, (reason instanceof Error ? reason.message : 'Unknown failure.').slice(0, 300));
  }
}
