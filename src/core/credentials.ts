import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createSecretKey, randomBytes, randomUUID, type KeyObject } from 'node:crypto';
import { chmodSync, closeSync, constants, fstatSync, fsyncSync, futimesSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, type Stats } from 'node:fs';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { KeyStoreUnavailable, osKeyStore, type KeyStore, type KeyStoreFailure } from './keystore.js';
import type { CredentialId, CredentialStatus, KeysStatus } from './types.js';

export const credentialIds: readonly CredentialId[] = ['x.bearerToken', 'youtube.apiKey', 'bluesky.appPassword', 'mastodon.accessToken', 'anthropic.apiKey', 'brave.apiKey', 'firecrawl.apiKey', 'perplexity.apiKey', 'elevenlabs.apiKey', 'openai.apiKey', 'xai.apiKey', 'localModel.apiKey'];
const maxSecretBytes = 8_192;
const maxAccountBytes = 65_536;
// The largest record once it's encrypted and written as text.
const maxSealedBytes = 96_000;
const maxGoingBackBytes = 1_200_000;
const windows = process.platform === 'win32';
const restrictedDirectories = new Set<string>();
type PrivateId = CredentialId | 'account-x' | 'account-youtube' | 'agent-api-token' | 'agent-devices';
const GOING_BACK_ID = 'going-back';
const isRecord = (id: PrivateId) => id.startsWith('account-') || id === 'agent-devices';
// The agent token stays a plain file: programs on this computer read it, and it only works against the running server.
const encryptedIds: readonly PrivateId[] = [...credentialIds, 'account-x', 'account-youtube', 'agent-devices'];
const isEncrypted = (id: PrivateId) => id !== 'agent-api-token';
// What stops working without a record, in words a person can act on.
const USED_BY: Record<Exclude<PrivateId, 'agent-api-token'>, string> = {
  'account-x': 'X', 'x.bearerToken': 'X', 'account-youtube': 'YouTube', 'youtube.apiKey': 'YouTube', 'bluesky.appPassword': 'Bluesky posting', 'mastodon.accessToken': 'Mastodon',
  'anthropic.apiKey': 'Anthropic', 'brave.apiKey': 'Brave Search', 'firecrawl.apiKey': 'Firecrawl', 'perplexity.apiKey': 'Perplexity', 'elevenlabs.apiKey': 'ElevenLabs', 'openai.apiKey': 'OpenAI', 'xai.apiKey': 'xAI', 'localModel.apiKey': 'Local model', 'agent-devices': 'paired devices',
};
const STORAGE_FILE = 'storage.json';
// Keys a move made and then stopped before recording. Only ever named: nothing in this folder can say which key is safe to remove.
const UNUSED_KEYS_FILE = 'unused-keys.json';
// Encrypted copies made ahead of a move. Nothing reads these unless the move has been recorded.
const STAGED = '.enc.new';
// Every key on its way back to a plain file, encrypted in one place, so that one deletion is what finishes going back.
const GOING_BACK_FILE = 'going-back.enc';
const TEMPORARY = /^\..+\.[0-9a-f-]{36}\.tmp$/;
// A save in progress in another process has one of these open for milliseconds, so anything this old was left by a crash.
const TEMPORARY_AGE_MS = 60_000;
// A ring has to stay under 1,024 characters for every system's store, and each key takes about 60.
const MAX_RING_KEYS = 16;
const base64url = z.string().regex(/^[A-Za-z0-9_-]+$/);
const keyId = z.string().regex(/^k\d{1,6}$/);
/** Lives with the credentials and not in SQLite, so a restored backup gets a new library ID and a new key. */
const libraryFile = z.object({ v: z.literal(1), libraryId: z.uuid(), mode: z.enum(['new', 'os-store', 'private-file', 'migrating']) }).strict();
const keyRing = z.object({ v: z.literal(1), current: keyId, keys: z.record(keyId, base64url) }).strict().refine(ring => ring.current in ring.keys);
// Exact lengths, because AES-GCM accepts short tags and other nonce sizes unless it's told not to.
const sealedFile = z.object({ v: z.literal(1), kid: keyId, nonce: z.string().regex(/^[A-Za-z0-9_-]{16}$/), tag: z.string().regex(/^[A-Za-z0-9_-]{22}$/), data: base64url }).strict();
const GCM_TAG_BYTES = 16;
// Long enough for a person at this computer to answer. After that the request gets its answer, and the store carries on.
const PREPARE_WAIT_MS = 20_000;
const FIRST_RETRY_MS = 60_000;
const LAST_RETRY_MS = 60 * 60_000;
const LOCK_REFRESH_MS = 60_000;
const LOCKED = "The system credential store is locked or waiting for approval, so saved keys can't be used right now.";
const NO_KEY = "The key for this library's saved keys isn't in the system credential store, so they can't be read.";
const NO_SETTINGS = "This library's credentials/storage.json is missing, so its encrypted keys can't be opened. Put it back if you have a copy.";
const NO_STORE = "There's no system credential store here, so this can't be saved. To keep keys in unencrypted files in this library instead, choose it in Settings under Saved keys on the computer running fn internet, or run: credentials storage --private-files --confirm --data-dir PATH";
const STORE_REFUSED = "The system credential store is locked or refused, so this can't be saved yet. Unlock it or approve its prompt, then save again.";
const STORE_NOT_LOADED = "This program couldn't load what it needs to reach the system credential store, so this can't be saved.";
const PLAIN_NOT_OFFERED = "Plain files are only offered once saving on this computer has failed because there's no system credential store.";
const STORE_WORKS_NOW = 'The system credential store is working now, so keys you save will be encrypted.';
const NO_STORE_TO_MOVE = "The system credential store isn't available, so nothing was moved.";
const GOING_BACK = 'Going back to plain files stopped part way. Run credentials decrypt-to-files to finish it first.';
const BUSY = 'Saved keys are being set up. Try again shortly.';
const NOT_SET_UP = 'Saved keys have not been set up yet. Try again.';
// Going back always leaves its one file until the very end, so without that file this isn't going back.
const WRONG_SETTINGS = "credentials/storage.json says this library keeps plain files, but it has encrypted keys, so that file isn't right. Nothing was changed. Run credentials migrate --confirm to put it right, or put back a good copy of it.";
const MOVE_STOPPED = 'Moving saved keys stopped part way. Run credentials migrate --confirm to finish it first.';
const NOTHING_ENCRYPTED = "This library says a move is under way, but nothing here is encrypted, so its plain files count for nothing, and they weren't touched. See moving an existing library in the operations guide.";

export function credentialId(value: string): CredentialId {
  if (!credentialIds.includes(value as CredentialId)) throw new Error('Unknown credential ID. Use credentials status to see supported credentials.');
  return value as CredentialId;
}

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function owned(stat: Stats): boolean {
  return typeof process.getuid !== 'function' || stat.uid === process.getuid();
}

/**
 * Windows reports fixed file modes, so an access list does the work of mode 0700 there, and
 * files created inside inherit it. Only this account is granted access. SYSTEM and Administrators
 * can remain, as they do when Node creates a private folder, and they can always take control.
 * Using the SID avoids encoding problems with account names.
 */
function restrictToThisAccount(directory: string): void {
  const tools = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const run = (tool: string, args: string[]) => execFileSync(join(tools, tool), args, { encoding: 'utf8', windowsHide: true, timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const sid = /S-1-[\d-]+/.exec(run('whoami.exe', ['/user', '/fo', 'csv', '/nh']))?.[0];
    if (!sid) throw new Error('No account identifier.');
    run('icacls.exe', [directory, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`]);
  } catch { throw new Error('Could not restrict the private credential directory to this account.'); }
  restrictedDirectories.add(directory);
}

/** A folder only this account can open, for copies of private data. */
export function privateDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!windows) chmodSync(directory, 0o700);
  else if (!restrictedDirectories.has(directory)) restrictToThisAccount(directory);
}

function secretValue(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Credential must be a nonempty text value.');
  const secret = value.trim();
  if (secret.length < 8 || Buffer.byteLength(secret, 'utf8') > maxSecretBytes || !/^[\x21-\x7e]+$/.test(secret)) {
    throw new Error('Credential must contain 8–8192 printable characters without spaces or line breaks.');
  }
  return secret;
}

/**
 * Private local files, encrypted with a key from the system store unless this library already had plain files or a
 * person chose them. Secret values never belong in public service results.
 * Unix enforces modes 0700 and 0600. Windows uses an access list on the credential directory instead.
 */
export class PrivateLockBusy extends Error {}

/** Keys can't be read or saved right now. Saved ones are still there, so never treat this as "not configured". */
export class CredentialsUnavailable extends Error {}

/** This one record can't be read, and never will be. The store is fine, and saving a new value replaces it. */
export class CredentialDamaged extends Error {}

/**
 * The key or the settings can't open this, which is how a wrong key looks too, so it says nothing about the record itself.
 * Nothing should be deleted on this evidence.
 */
export class CredentialUnopened extends CredentialDamaged {}

/** What moving a library's keys into encrypted files did. `plainLeft` are plain files that don't match what's encrypted, so they count for nothing and weren't deleted. */
export interface CredentialMove { status: 'moved' | 'nothing'; moved: string[]; plainLeft: string[] }

/** What going back to plain files did. Refused means nothing changed: something couldn't be opened, or a plain file doesn't match what's encrypted and going back would bring it to life or overwrite it. */
export interface CredentialDecrypt { status: 'decrypted' | 'nothing' | 'refused'; decrypted: string[]; unreadable: string[]; plainLeft: string[]; keyKept?: string }

/** What a person agreed to before `forget` deletes anything. */
export interface ForgetAgreement { removes?: number; settingsGone?: boolean; plain?: 'keep' | 'remove' }
export interface CredentialForget { forgotten: string[]; plainRemoved: string[]; stillPlain: string[] }
const NOTHING_MOVED: CredentialMove = { status: 'nothing', moved: [], plainLeft: [] };

/** Gives up waiting after `waitMs` with an answer the caller can act on. The work itself carries on. */
async function withinTime<T>(work: Promise<T>, waitMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new CredentialsUnavailable(LOCKED)), waitMs); })]);
  } finally { clearTimeout(timer); }
}

/** A key is only ever used for the library it was loaded for, so a process left running can't seal under a key that library has stopped using. */
interface KeyRing { libraryId: string; current: string; byId: Map<string, KeyObject> }

/** Plain files can't be chosen this way right now, which says nothing is wrong with the library. */
export class PlainFilesNotOffered extends Error {}

const SYSTEM_IO_CODES: ReadonlySet<string> = new Set(['ENOSPC', 'EDQUOT', 'EROFS', 'EIO', 'EACCES', 'EPERM', 'ENXIO', 'ENODEV', 'ESTALE']);

function fsWrap(message: string, error: unknown): Error {
  const wrapped = new Error(message, { cause: error });
  if (error instanceof Error && 'code' in error && typeof error.code === 'string' && SYSTEM_IO_CODES.has(error.code)) {
    (wrapped as Error & { code?: string }).code = error.code;
  }
  return wrapped;
}

export class CredentialStore {
  private readonly dataDirectory: string;
  private readonly directory: string;
  private readonly keyStore: KeyStore;
  private onStoreFailure: ((error: KeyStoreUnavailable) => void) | undefined;
  private lastLoggedStoreFailure: KeyStoreFailure | undefined;
  private onOpened: (() => void) | undefined;
  private keys: KeyRing | undefined;
  private keyProblem = LOCKED;
  private askedStore = false;
  private storeFailure: KeyStoreFailure | undefined;
  // Kept in memory, because the settings file is something a program could write to have this offered.
  private offerPlainFiles = false;
  private unlocking: Promise<void> | undefined;
  private creating: Promise<void> | undefined;
  private moving: Promise<CredentialMove> | undefined;
  private working = 0;
  private nextUnlock = 0;
  private retryDelay = FIRST_RETRY_MS;

  constructor(dataDirectory: string, options: { keyStore?: KeyStore } = {}) {
    this.keyStore = options.keyStore ?? osKeyStore();
    this.dataDirectory = resolve(dataDirectory);
    this.directory = join(this.dataDirectory, 'credentials');
    mkdirSync(this.dataDirectory, { recursive: true, mode: 0o700 });
    this.checkDataDirectory();
    let created = true;
    try { mkdirSync(this.directory, { mode: 0o700 }); }
    catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw fsWrap('Could not create the private credential directory.', error);
      created = false;
    }
    this.checkDirectory();
    if (windows && (created || !restrictedDirectories.has(this.directory))) restrictToThisAccount(this.directory);
  }

  /** Reports OS credential store / keyring load failures once per transition so packaged-app issues reach the log. */
  setStoreFailureReporter(reporter: (error: KeyStoreUnavailable) => void): void {
    this.onStoreFailure = reporter;
  }

  /** Called each time keys that were locked can be used, so whatever was held back or told so can go on. */
  setOpenedListener(listener: () => void): void {
    this.onOpened = listener;
  }

  private noteStoreFailure(error: unknown): void {
    if (!(error instanceof KeyStoreUnavailable)) return;
    if (this.lastLoggedStoreFailure === error.reason) return;
    this.lastLoggedStoreFailure = error.reason;
    this.onStoreFailure?.(error);
  }

  private checkDataDirectory(): void {
    const stat = lstatSync(this.dataDirectory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !owned(stat) || (!windows && (stat.mode & 0o022) !== 0)) {
      throw new Error('The library directory must be owned by this account, not a symbolic link, and not writable by other users.');
    }
  }

  private checkDirectory(): void {
    this.checkDataDirectory();
    const stat = lstatSync(this.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !owned(stat) || (!windows && (stat.mode & 0o777) !== 0o700)) {
      throw new Error('The credential directory must be owned by this account, not a symbolic link, and have mode 0700.');
    }
  }

  private checkFile(stat: Stats, maxBytes = maxSecretBytes): void {
    if (!stat.isFile() || stat.isSymbolicLink() || !owned(stat) || stat.nlink !== 1 || (!windows && (stat.mode & 0o777) !== 0o600) || stat.size > maxBytes + 1) {
      throw new Error('Credential files must be regular private files owned by this account with mode 0600.');
    }
  }

  private readFile(name: string, maxBytes: number): { content: string; updatedAt: string } | undefined {
    const path = join(this.directory, name);
    let fd: number;
    try {
      // Windows has no O_NOFOLLOW, so look at the entry itself before opening it.
      if (windows && lstatSync(path).isSymbolicLink()) throw new Error('Symbolic link.');
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
      if (missing(error)) return undefined;
      throw new Error('Could not safely open the credential file.');
    }
    try {
      const stat = fstatSync(fd);
      this.checkFile(stat, maxBytes);
      return { content: readFileSync(fd, 'utf8'), updatedAt: stat.mtime.toISOString() };
    } finally { closeSync(fd); }
  }

  private exists(name: string): boolean {
    try { lstatSync(join(this.directory, name)); return true; }
    catch (error) { if (missing(error)) return false; throw new Error('Could not check the private credential directory.'); }
  }

  /**
   * A plain file can't replace an encrypted record or add one to an encrypted library, because anything that can write
   * this folder could write it. That holds whatever the settings say, since the same writer could change those too: an
   * encrypted file anywhere means plain ones count for nothing, and so does a move that has been recorded.
   */
  private read(id: PrivateId): { secret: string; updatedAt: string } | undefined {
    this.checkDirectory();
    const value = (content: string) => {
      if (isRecord(id)) return content.trim();
      try { return secretValue(content); }
      catch { throw new CredentialDamaged('A saved key is damaged. Save it again.'); }
    };
    const plain = () => {
      const file = this.readFile(`${id}.secret`, isRecord(id) ? maxAccountBytes : maxSecretBytes);
      return file && { secret: value(file.content), updatedAt: file.updatedAt };
    };
    if (!isEncrypted(id)) return plain();
    const { mode, libraryId } = this.library();
    if (this.plainCounts(mode)) return plain();
    const sealed = (name: string) => {
      const file = this.readFile(name, maxSealedBytes);
      return file && { secret: value(this.open(id, file.content)), updatedAt: file.updatedAt };
    };
    const found = sealed(`${id}.enc`) ?? (mode === 'migrating' ? sealed(`${id}${STAGED}`) : undefined);
    if (found) return found;
    if (this.stoppedGoingBack(mode)) {
      const file = this.readFile(GOING_BACK_FILE, maxGoingBackBytes);
      const content = file && this.goingBack(file.content)[id];
      if (file && content !== undefined) return { secret: value(content), updatedAt: file.updatedAt };
    }
    // With no key this can't tell whether a move made an encrypted copy of this, and "locked" must never read as "not configured".
    if (mode === 'migrating' && !this.ringFor(libraryId) && this.exists(`${id}.secret`)) {
      this.unlockSoon();
      throw new CredentialsUnavailable(this.keyProblem);
    }
    return undefined;
  }

  private anySealed(): boolean {
    return this.exists(GOING_BACK_FILE) || encryptedIds.some(id => this.exists(`${id}.enc`));
  }

  private stoppedGoingBack(mode: z.infer<typeof libraryFile>['mode']): boolean {
    return mode === 'private-file' && this.exists(GOING_BACK_FILE);
  }

  private goingBack(text: string, libraryId?: string): Record<string, string> {
    try { return z.record(z.string(), z.string()).parse(JSON.parse(this.open(GOING_BACK_ID, text, libraryId))); }
    catch (error) {
      if (error instanceof CredentialsUnavailable) throw error;
      throw new CredentialUnopened('A saved key could not be decrypted.');
    }
  }

  /** Only a plain library's plain files mean anything. Its settings say it's plain and there's no encrypted file to say otherwise. */
  private plainCounts(mode: z.infer<typeof libraryFile>['mode']): boolean {
    return mode === 'private-file' && !this.anySealed();
  }

  /** This library has something only a key can open. */
  private usesKey(mode: z.infer<typeof libraryFile>['mode']): boolean {
    return mode === 'os-store' || mode === 'migrating' || this.anySealed();
  }

  private ringFor(libraryId: string | undefined): KeyRing | undefined {
    return libraryId !== undefined && this.keys?.libraryId === libraryId ? this.keys : undefined;
  }

  private storedLibrary(): z.infer<typeof libraryFile> | undefined {
    const file = this.readFile(STORAGE_FILE, 1_024);
    if (!file) return undefined;
    try { return libraryFile.parse(JSON.parse(file.content)); }
    catch { throw new CredentialUnopened("This library's credential settings are damaged."); }
  }

  /** A library with plain files and no recorded mode is from before encryption, and stays as it is. */
  private library(): { libraryId?: string; mode: z.infer<typeof libraryFile>['mode'] } {
    this.checkDirectory();
    const stored = this.storedLibrary();
    const mode = stored?.mode ?? 'new';
    if (mode === 'new' && encryptedIds.some(id => this.exists(`${id}.secret`))) return { ...stored, mode: 'private-file' };
    return { ...stored, mode };
  }

  private writeLibrary(libraryId: string, mode: z.infer<typeof libraryFile>['mode']): void {
    this.writeFile(STORAGE_FILE, JSON.stringify({ v: 1, libraryId, mode }), 1_024);
    this.syncDirectory();
  }

  /** What was saved under one ID in one library can't be opened as another, so a file can't be swapped to reach another provider. */
  private additionalData(id: PrivateId | typeof GOING_BACK_ID, libraryId: string): Buffer {
    return Buffer.from(`fn-internet/credential/v1\0${libraryId}\0${id}`);
  }

  private seal(id: PrivateId | typeof GOING_BACK_ID, secret: string, libraryId: string, keys: KeyRing): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', keys.byId.get(keys.current)!, nonce, { authTagLength: GCM_TAG_BYTES });
    cipher.setAAD(this.additionalData(id, libraryId));
    const data = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return JSON.stringify({ v: 1, kid: keys.current, nonce: nonce.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'), data: data.toString('base64url') });
  }

  private open(id: PrivateId | typeof GOING_BACK_ID, text: string, library?: string): string {
    let sealed: z.infer<typeof sealedFile>;
    try { sealed = sealedFile.parse(JSON.parse(text)); }
    catch { throw new CredentialDamaged('A saved key is damaged. Save it again.'); }
    const libraryId = library ?? this.storedLibrary()?.libraryId;
    if (!libraryId) throw new CredentialsUnavailable(NO_SETTINGS);
    const ring = this.ringFor(libraryId);
    const key = ring?.byId.get(sealed.kid);
    if (!key) {
      this.unlockSoon();
      throw new CredentialsUnavailable(ring ? NO_KEY : this.keyProblem);
    }
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.nonce, 'base64url'), { authTagLength: GCM_TAG_BYTES });
      decipher.setAAD(this.additionalData(id, libraryId));
      decipher.setAuthTag(Buffer.from(sealed.tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64url')), decipher.final()]).toString('utf8');
    } catch { throw new CredentialUnopened('A saved key could not be decrypted. Save it again.'); }
  }

  /** What an encrypted file holds, or nothing if the key in hand can't open it. Only for use with a ring just read from the store. */
  private opened(id: PrivateId | typeof GOING_BACK_ID, text: string, libraryId: string): string | undefined {
    try { return this.open(id, text, libraryId); }
    catch (error) {
      if (error instanceof CredentialDamaged || error instanceof CredentialsUnavailable) return undefined;
      throw error;
    }
  }

  private useKeyRing(text: string, libraryId: string): z.infer<typeof keyRing> {
    const ring = keyRing.parse(JSON.parse(text));
    const byId = new Map(Object.entries(ring.keys).map(([id, value]) => {
      const key = Buffer.from(value, 'base64url');
      if (key.length !== 32) throw new Error('Wrong key length.');
      return [id, createSecretKey(key)];
    }));
    const wasLocked = this.locked();
    this.keys = { libraryId, current: ring.current, byId };
    if (wasLocked) this.onOpened?.();
    return ring;
  }

  /** For a person's command, which has to know the store's answer now rather than work from what it had. */
  private async loadRing(libraryId: string): Promise<z.infer<typeof keyRing>> {
    let text: string | null;
    try { text = await this.keyStore.get(`library-${libraryId}`); }
    catch (error) {
      this.noteStoreFailure(error);
      const reason = error instanceof KeyStoreUnavailable ? (error.reason === 'not-loaded' ? STORE_NOT_LOADED : LOCKED) : NO_KEY;
      throw new CredentialsUnavailable(reason, { cause: error });
    }
    if (text === null) throw new CredentialsUnavailable(NO_KEY);
    try { return this.useKeyRing(text, libraryId); }
    catch (error) { throw new CredentialsUnavailable(NO_KEY, { cause: error }); }
  }

  private async loadKeys(): Promise<void> {
    let library: ReturnType<CredentialStore['library']>;
    try { library = this.library(); } catch { return; }
    // A new library has no key to load, so this only finds out whether saving is worth trying again.
    if (library.mode === 'new' && this.storeFailure === 'refused' && library.libraryId) {
      try {
        await this.keyStore.get(`library-${library.libraryId}`);
        this.storeFailure = undefined;
        this.lastLoggedStoreFailure = undefined;
        this.retryDelay = FIRST_RETRY_MS;
      } catch (error) { this.noteStoreFailure(error); this.waitBeforeAskingAgain(); }
      return;
    }
    if (!this.usesKey(library.mode)) return;
    this.askedStore = true;
    if (!library.libraryId) { this.keyProblem = NO_SETTINGS; return; }
    try {
      const ring = await this.keyStore.get(`library-${library.libraryId}`);
      if (ring === null) this.keyProblem = NO_KEY;
      else {
        this.useKeyRing(ring, library.libraryId);
        this.storeFailure = undefined;
        this.lastLoggedStoreFailure = undefined;
        this.retryDelay = FIRST_RETRY_MS;
        return;
      }
    } catch (error) {
      this.noteStoreFailure(error);
      if (error instanceof KeyStoreUnavailable) {
        this.storeFailure = error.reason;
        this.keyProblem = error.reason === 'not-loaded' ? STORE_NOT_LOADED : LOCKED;
      } else {
        this.keyProblem = NO_KEY;
      }
    }
    this.waitBeforeAskingAgain();
  }

  /** Asking again is a prompt on someone's screen, so each refusal makes the next one wait longer. */
  private waitBeforeAskingAgain(): void {
    this.nextUnlock = Date.now() + this.retryDelay;
    this.retryDelay = Math.min(this.retryDelay * 2, LAST_RETRY_MS);
  }

  /** Loads this library's key if it has one. It never makes one, never rejects, and leaves the store alone for any other library. */
  unlock(): Promise<void> {
    this.unlocking ??= this.loadKeys().finally(() => { this.unlocking = undefined; });
    return this.unlocking;
  }

  /** Waits for `unlock` only so long, because it can be waiting on a person. It carries on afterwards, and keys work once it's done. */
  async ready(waitMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.unlock(), new Promise(done => { timer = setTimeout(done, waitMs); })]);
    clearTimeout(timer);
  }

  /** Still waiting on the store, perhaps for a person to answer it. */
  get waiting(): boolean {
    return this.unlocking !== undefined || this.creating !== undefined || this.moving !== undefined || this.working > 0;
  }

  /** This library has a key that isn't available, so whatever needs it has to wait. */
  locked(): boolean {
    try {
      const { mode, libraryId } = this.library();
      return !this.ringFor(libraryId) && this.usesKey(mode);
    } catch { return false; }
  }

  /** For a request that can't do anything useful while locked. */
  requireUnlocked(): void {
    if (this.locked()) throw new CredentialsUnavailable(this.keyProblem);
  }

  /** Tries again in the background, however often this is called, and never sooner than the last refusal allows. */
  unlockSoon(): void {
    if (Date.now() >= this.nextUnlock) void this.unlock();
  }

  /** `unlockSoon`, for anything a person is being told is locked. */
  lookAgain(): void {
    if (this.locked() || this.storeFailure === 'refused') this.unlockSoon();
  }

  /**
   * Call before saving anything. A library with no saved keys gets its key here, and a store that can't be
   * used stops the save. Waiting on a person is limited, and whatever they answer still takes effect.
   * `thisComputer` says a person here asked, which is the only way this can lead to offering plain files.
   */
  async prepare(waitMs: number = PREPARE_WAIT_MS, { thisComputer = false }: { thisComputer?: boolean } = {}): Promise<void> {
    const { mode, libraryId } = this.library();
    if (mode === 'private-file') return;
    if (mode === 'new') {
      this.creating ??= this.lock('storage', () => this.createKey(waitMs), 30_000, BUSY).finally(() => { this.creating = undefined; });
      // Nobody may be listening by the time this finishes.
      this.creating.catch(() => undefined);
      try { await withinTime(this.creating, waitMs); }
      catch (error) {
        if (thisComputer && this.storeFailure === 'no-store') this.offerPlainFiles = true;
        throw error;
      }
      return;
    }
    if (!this.ringFor(libraryId)) await withinTime(this.unlock(), waitMs);
    if (!this.ringFor(libraryId)) throw new CredentialsUnavailable(this.keyProblem);
  }

  /**
   * `prepare` for a request nobody has vouched for. A person who clicks Save may be asked again at once, but this
   * can come from anyone who can reach the server, so it waits as long as the last refusal says, like `unlockSoon`.
   */
  async prepareForStranger(waitMs: number = PREPARE_WAIT_MS): Promise<void> {
    if (this.locked() && Date.now() < this.nextUnlock) throw new CredentialsUnavailable(this.keyProblem);
    return this.prepare(waitMs);
  }

  private async createKey(waitMs: number): Promise<void> {
    const { mode, libraryId: known } = this.library();
    // Another process got here first.
    if (mode !== 'new') return this.prepare(waitMs);
    // Encrypted files with no library settings can't be opened, and a new key must not take their place.
    if (this.anySealed()) throw new CredentialsUnavailable(NO_SETTINGS);
    const libraryId = known ?? randomUUID();
    this.writeLibrary(libraryId, 'new');
    await this.ensureKey(libraryId);
    this.writeLibrary(libraryId, 'os-store');
  }

  /** Loads this library's key, making it if there isn't one, and trusts nothing the store says it saved until it has read it back. */
  private async ensureKey(libraryId: string): Promise<void> {
    const name = `library-${libraryId}`;
    try {
      let ring = await this.keyStore.get(name);
      if (ring === null) {
        // That can take as long as a person does. Overwriting a key someone else has since made would lose what they saved with it.
        const since = this.storedLibrary()?.mode;
        if (since === 'os-store' || since === 'migrating') ring = await this.keyStore.get(name);
        if (ring === null && (since === 'os-store' || since === 'migrating')) throw new CredentialsUnavailable(NO_KEY);
      }
      if (ring === null) {
        ring = JSON.stringify({ v: 1, current: 'k1', keys: { k1: randomBytes(32).toString('base64url') } });
        await this.keyStore.set(name, ring);
        // A store that says it saved something and didn't would lose every key written after this.
        if (await this.keyStore.get(name) !== ring) throw new Error('The store gave back a different value.');
      }
      this.useKeyRing(ring, libraryId);
      this.storeFailure = undefined;
      this.lastLoggedStoreFailure = undefined;
      this.offerPlainFiles = false;
    } catch (error) {
      if (error instanceof CredentialsUnavailable) throw error;
      this.noteStoreFailure(error);
      this.storeFailure = error instanceof KeyStoreUnavailable ? error.reason : 'refused';
      if (this.storeFailure === 'refused') this.waitBeforeAskingAgain();
      throw new CredentialsUnavailable({ 'no-store': NO_STORE, refused: STORE_REFUSED, 'not-loaded': STORE_NOT_LOADED }[this.storeFailure], { cause: error });
    }
  }

  private syncDirectory(): void {
    if (windows) return;
    const fd = openSync(this.directory, constants.O_RDONLY);
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }

  /** Takes the locks whatever refreshes a record holds, so a token that has just rotated can't be lost to a copy of the old one. */
  private holdingRecords<T>(work: () => Promise<T>): Promise<T> {
    const records = encryptedIds.filter(isRecord);
    const next = (index: number): Promise<T> => index === records.length ? work() : this.lock(records[index]!, () => next(index + 1), 20_000, 'Saved keys are busy. Try again shortly.');
    return next(0);
  }

  /** So a process that gets no answer in time knows there's still something to wait for. */
  private tracked<T>(work: Promise<T>): Promise<T> {
    this.working += 1;
    const running = work.finally(() => { this.working -= 1; });
    running.catch(() => undefined);
    return running;
  }

  private unusedKeys(libraryId?: string): string[] {
    try {
      const file = this.readFile(UNUSED_KEYS_FILE, 4_096);
      return file ? z.array(z.string().regex(/^library-[0-9a-f-]{36}$/)).parse(JSON.parse(file.content)).filter(name => name !== `library-${libraryId}`) : [];
    } catch { return []; }
  }

  private noteUnusedKeys(names: string[]): void {
    if (names.length) this.writeFile(UNUSED_KEYS_FILE, JSON.stringify(names.slice(-32)), 4_096);
    else this.unlinkIfThere(UNUSED_KEYS_FILE);
  }

  /** A crash can leave one of these behind, and one for a plain file holds that key. */
  private removeTemporaryFiles(): void {
    const old = Date.now() - TEMPORARY_AGE_MS;
    for (const name of readdirSync(this.directory)) {
      if (!TEMPORARY.test(name)) continue;
      try { if (lstatSync(join(this.directory, name)).mtimeMs <= old) this.unlinkIfThere(name); }
      catch (error) { if (!missing(error)) throw error; }
    }
  }

  private removeStaged(): void {
    for (const id of encryptedIds) this.unlinkIfThere(`${id}${STAGED}`);
  }

  /**
   * Moves plain key files into encrypted ones, because a person asked. Nothing begins this by itself: a server
   * started against this library by mistake must not move keys that the version in use couldn't then read.
   *
   * Nothing in this folder is authenticated, so the settings' word proves nothing. What makes this safe is that plain
   * files stop counting at the moment a move is recorded, and it's recorded only once every encrypted copy is on disk
   * and checked. From then on only what the key can open decides anything, so finishing a move can't bring in a planted
   * file, and a recorded move that was never really begun does no harm. Stopping anywhere leaves every key readable.
   */
  async migrate(waitMs: number = PREPARE_WAIT_MS): Promise<CredentialMove> {
    if (this.library().mode === 'new') return NOTHING_MOVED;
    this.moving ??= this.lock('storage', () => this.moveToEncrypted(), 30_000, BUSY).finally(() => { this.moving = undefined; });
    // Nobody may be listening by the time this finishes.
    this.moving.catch(() => undefined);
    return withinTime(this.moving, waitMs);
  }

  /** Finishes a move that has been recorded, if something stopped it. It begins nothing, and it only ever acts on what the key can open. */
  async resumeMigration(waitMs: number = PREPARE_WAIT_MS): Promise<CredentialMove> {
    return this.library().mode === 'migrating' ? this.migrate(waitMs) : NOTHING_MOVED;
  }

  private async moveToEncrypted(): Promise<CredentialMove> {
    const { mode, libraryId } = this.library();
    if (mode === 'private-file') {
      if (this.stoppedGoingBack(mode)) throw new CredentialsUnavailable(libraryId ? GOING_BACK : NO_SETTINGS);
      if (!this.anySealed()) await this.beginMove();
      else if (!libraryId) throw new CredentialsUnavailable(NO_SETTINGS);
      // Otherwise the settings are wrong. Finishing only acts on what the key opens, and records what's really here.
    }
    return this.finishMove();
  }

  /**
   * Everything here happens while plain files are still what counts, and what's left by stopping is ignored. A failure
   * leaves the settings as they were. Every move gets a new library ID and a new key, so one made in a copy of this
   * folder can't take the name of a key the original still needs.
   */
  private async beginMove(): Promise<void> {
    const readPlain = () => new Map(encryptedIds.flatMap(id => {
      const file = this.readFile(`${id}.secret`, isRecord(id) ? maxAccountBytes : maxSecretBytes);
      return file ? [[id, file.content.trim()] as const] : [];
    }));
    // A file that can't be read stops this before there's a key to leave behind.
    readPlain();
    this.removeStaged();
    const libraryId = randomUUID();
    const name = `library-${libraryId}`;
    const made = JSON.stringify({ v: 1, current: 'k1', keys: { k1: randomBytes(32).toString('base64url') } });
    // Nothing else knows this name, so taking it back can't hurt anyone.
    const takeBack = () => this.keyStore.remove(name).then(() => undefined, () => undefined);
    const earlier = this.unusedKeys();
    // Written first, so a crash before this is recorded can't leave a key that nothing names.
    this.noteUnusedKeys([...earlier, name]);
    try {
      await this.keyStore.set(name, made);
      // A store that says it saved something and didn't would lose every key written after this.
      if (await this.keyStore.get(name) !== made) throw new Error('The store gave back a different value.');
    } catch (error) {
      await takeBack();
      this.noteUnusedKeys(earlier);
      throw new CredentialsUnavailable(NO_STORE_TO_MOVE, { cause: error });
    }
    try {
      await this.holdingRecords(async () => {
        this.useKeyRing(made, libraryId);
        const plain = readPlain();
        for (const [id, value] of plain) {
          if (!value) continue;
          this.writeFile(`${id}${STAGED}`, this.seal(id, value, libraryId, this.keys!), maxSealedBytes);
          const written = this.readFile(`${id}${STAGED}`, maxSealedBytes);
          if (!written || this.open(id, written.content, libraryId) !== value) throw new Error('An encrypted copy did not match, so nothing was moved.');
        }
        this.syncDirectory();
        const now = readPlain();
        if (now.size !== plain.size || [...now].some(([id, value]) => plain.get(id) !== value)) throw new Error('A saved key changed while it was being moved, so nothing was moved. Run this again.');
        this.writeLibrary(libraryId, 'migrating');
        this.noteUnusedKeys(earlier);
      });
    } catch (error) {
      // Once that's recorded, this key and these files are what the library is.
      let recorded = true;
      try { recorded = this.storedLibrary()?.libraryId === libraryId; } catch { /* It can't be sure, so it leaves them. */ }
      if (recorded) throw error;
      this.keys = undefined;
      try { this.removeStaged(); } catch { /* What's left is ignored, and the next move clears it. */ }
      await takeBack();
      try { this.noteUnusedKeys(earlier); } catch { /* It only names a key that has gone. */ }
      throw error;
    }
  }

  /** Puts recorded encrypted copies in place and removes the plain files they match. A plain file that matches nothing stays, says so, and counts for nothing. */
  private async finishMove(): Promise<CredentialMove> {
    const { mode, libraryId } = this.library();
    this.removeTemporaryFiles();
    // Going back that stopped before it was recorded, and someone has since asked for the opposite.
    this.unlinkIfThere(GOING_BACK_FILE);
    if (mode === 'os-store' && !encryptedIds.some(id => this.exists(`${id}.secret`))) return NOTHING_MOVED;
    if (!libraryId) throw new CredentialsUnavailable(NO_SETTINGS);
    await this.loadRing(libraryId);
    return this.holdingRecords(async () => {
      if (mode === 'migrating') {
        for (const id of encryptedIds) {
          const staged = this.readFile(`${id}${STAGED}`, maxSealedBytes);
          if (!staged) continue;
          // A file only counts if the key opens it, and one written since is newer.
          if (this.exists(`${id}.enc`) || this.opened(id, staged.content, libraryId) === undefined) this.unlinkIfThere(`${id}${STAGED}`);
          else {
            try { renameSync(join(this.directory, `${id}${STAGED}`), join(this.directory, `${id}.enc`)); }
            catch (error) { if (!missing(error)) throw error; }
          }
        }
        this.syncDirectory();
      }
      const moved: string[] = [];
      const plainLeft: string[] = [];
      for (const id of encryptedIds) {
        if (!this.exists(`${id}.secret`)) continue;
        let plain: ReturnType<CredentialStore['readFile']>;
        try { plain = this.readFile(`${id}.secret`, isRecord(id) ? maxAccountBytes : maxSecretBytes); }
        catch { plainLeft.push(id); continue; }
        if (!plain) continue;
        const value = plain.content.trim();
        const sealed = value ? this.readFile(`${id}.enc`, maxSealedBytes) : undefined;
        if (value && (!sealed || this.opened(id, sealed.content, libraryId) !== value)) { plainLeft.push(id); continue; }
        unlinkSync(join(this.directory, `${id}.secret`));
        if (value) moved.push(id);
      }
      this.syncDirectory();
      // A real move always has something encrypted by now. With nothing, recording it as finished would strand those files.
      if (mode === 'migrating' && plainLeft.length && !encryptedIds.some(id => this.exists(`${id}.enc`))) throw new CredentialsUnavailable(NOTHING_ENCRYPTED);
      if (mode !== 'os-store') this.writeLibrary(libraryId, 'os-store');
      return { status: moved.length ? 'moved' as const : 'nothing' as const, moved, plainLeft };
    });
  }

  /**
   * Puts every key back into plain files, for going back to an older version. All of it or none of it: anything the key
   * can't open stops this with nothing changed, because that's also how a wrong key looks, and so does a plain file that
   * doesn't match, because nothing the key opened stands behind it. The key stays in the store,
   * because its name comes with any copy of this folder, and a copy may still need it.
   *
   * Plain files are written first, and count for nothing until the very end. Every key is then encrypted into one file
   * that answers for them while the separate ones go, and deleting it is what finishes this. So stopping anywhere leaves
   * every key readable, only what the key opened decides anything, and running this again finishes it. Nothing finishes
   * it or turns back by itself. A move that stopped isn't finished first: its copies answer for their keys, so a refusal
   * really does leave everything as it was.
   */
  async decryptToFiles(waitMs: number = PREPARE_WAIT_MS): Promise<CredentialDecrypt> {
    return withinTime(this.tracked(this.lock('storage', async () => {
      const { mode, libraryId } = this.library();
      const sealed = encryptedIds.filter(id => this.exists(`${id}.enc`));
      const staged = mode === 'migrating' ? encryptedIds.filter(id => !sealed.includes(id) && this.exists(`${id}${STAGED}`)) : [];
      const resuming = this.stoppedGoingBack(mode);
      if (!sealed.length && !staged.length && !resuming && mode !== 'os-store' && mode !== 'migrating') return { status: 'nothing' as const, decrypted: [], unreadable: [], plainLeft: [] };
      if (!libraryId) throw new CredentialsUnavailable(NO_SETTINGS);
      await this.loadRing(libraryId);
      return this.holdingRecords(async () => {
        const values = new Map<PrivateId, string>();
        const unreadable: string[] = [];
        if (resuming) {
          const bundle = this.readFile(GOING_BACK_FILE, maxGoingBackBytes);
          try { for (const [id, value] of Object.entries(bundle ? this.goingBack(bundle.content, libraryId) : {})) if (encryptedIds.includes(id as PrivateId)) values.set(id as PrivateId, value); }
          catch (error) {
            if (!(error instanceof CredentialDamaged || error instanceof CredentialsUnavailable)) throw error;
            unreadable.push(GOING_BACK_ID);
          }
        }
        for (const [id, name] of [...sealed.map(id => [id, `${id}.enc`] as const), ...staged.map(id => [id, `${id}${STAGED}`] as const)]) {
          const file = this.readFile(name, maxSealedBytes);
          const value = file && this.opened(id, file.content, libraryId);
          if (value === undefined) unreadable.push(id);
          else values.set(id, value);
        }
        // A plain file that doesn't match counted for nothing. Going back mustn't bring one to life, and it isn't this command's to delete.
        const plainLeft = encryptedIds.filter(id => {
          if (unreadable.includes(id) || !this.exists(`${id}.secret`)) return false;
          try {
            const text = this.readFile(`${id}.secret`, isRecord(id) ? maxAccountBytes : maxSecretBytes)?.content.trim();
            return Boolean(text) && text !== values.get(id);
          } catch { return true; }
        });
        if (unreadable.length || plainLeft.length) return { status: 'refused' as const, decrypted: [], unreadable, plainLeft };
        for (const [id, value] of values) {
          const name = `${id}.secret`;
          const limit = isRecord(id) ? maxAccountBytes : maxSecretBytes;
          this.writeFile(name, `${value}\n`, limit);
          if (this.readFile(name, limit)?.content.trim() !== value) throw new Error('A plain copy did not match, so nothing was removed.');
        }
        // All that's left is empty, which a move sets aside too.
        for (const id of encryptedIds) if (!values.has(id)) this.unlinkIfThere(`${id}.secret`);
        this.removeTemporaryFiles();
        this.syncDirectory();
        this.writeFile(GOING_BACK_FILE, this.seal(GOING_BACK_ID, JSON.stringify(Object.fromEntries(values)), libraryId, this.keys!), maxGoingBackBytes);
        this.syncDirectory();
        this.writeLibrary(libraryId, 'private-file');
        for (const id of sealed) this.unlinkIfThere(`${id}.enc`);
        this.removeStaged();
        this.syncDirectory();
        // This is what makes them plain.
        this.unlinkIfThere(GOING_BACK_FILE);
        this.syncDirectory();
        this.keys = undefined;
        return { status: 'decrypted' as const, decrypted: [...values.keys()], unreadable: [], plainLeft: [], keyKept: `library-${libraryId}` };
      });
    }, 30_000, BUSY)), waitMs);
  }

  /**
   * Makes a new key and re-encrypts everything with it. This doesn't undo an exposure: if a key leaked, whatever
   * it protected did too, and those need replacing at the provider. Older keys stay in the ring, because a process
   * that hasn't seen the new one, or a copy of this folder, can't lose what it holds. Running it again after a crash
   * finishes it rather than making another key. What can't be opened stays as it is, on the key it was on.
   */
  async rotateKey(waitMs: number = PREPARE_WAIT_MS): Promise<{ status: 'rotated' | 'finished'; records: number; unreadable: string[] }> {
    return withinTime(this.tracked(this.lock('storage', async () => {
      const { mode, libraryId } = this.library();
      if (mode === 'migrating') throw new Error(MOVE_STOPPED);
      if (this.stoppedGoingBack(mode)) throw new Error(GOING_BACK);
      if (mode === 'private-file' && this.anySealed()) throw new Error(WRONG_SETTINGS);
      if (mode !== 'os-store' || !libraryId) throw new Error('This library has no key to rotate.');
      const name = `library-${libraryId}`;
      const ring = await this.loadRing(libraryId);
      const behind = (id: PrivateId): boolean => {
        const file = this.readFile(`${id}.enc`, maxSealedBytes);
        if (!file || this.opened(id, file.content, libraryId) === undefined) return false;
        return sealedFile.parse(JSON.parse(file.content)).kid !== ring.current;
      };
      // A file that opens and is on an older key means the last rotation stopped part way. One that doesn't open says nothing.
      const finishing = encryptedIds.some(behind);
      if (!finishing) {
        if (Object.keys(ring.keys).length >= MAX_RING_KEYS) throw new Error("This library's key has been rotated as many times as the store has room for. Running decrypt-to-files and then migrate starts it on a new key.");
        const number = Math.max(...Object.keys(ring.keys).map(id => Number(id.slice(1)))) + 1;
        const next = JSON.stringify({ v: 1, current: `k${number}`, keys: { ...ring.keys, [`k${number}`]: randomBytes(32).toString('base64url') } });
        try {
          await this.keyStore.set(name, next);
          if (await this.keyStore.get(name) !== next) throw new Error('The store gave back a different value.');
        } catch (error) { throw new CredentialsUnavailable(LOCKED, { cause: error }); }
        this.useKeyRing(next, libraryId);
      }
      let records = 0;
      const unreadable: string[] = [];
      for (const id of encryptedIds) {
        const reseal = async () => {
          const file = this.readFile(`${id}.enc`, maxSealedBytes);
          if (!file) return;
          const value = this.opened(id, file.content, libraryId);
          if (value === undefined) { unreadable.push(id); return; }
          this.writeFile(`${id}.enc`, this.seal(id, value, libraryId, this.keys!), maxSealedBytes);
          records += 1;
        };
        if (isRecord(id)) await this.lock(id, reseal, 20_000, 'Saved keys are busy. Try again shortly.');
        else await reseal();
      }
      this.syncDirectory();
      return { status: finishing ? 'finished' as const : 'rotated' as const, records, unreadable };
    }, 30_000, BUSY)), waitMs);
  }

  /**
   * For a library whose key is gone: deletes the encrypted files nothing can open, so that keys can be saved again.
   * It refuses while the key is there, while the store can't say, and while the settings can't say which key it would
   * be. A person agrees to how many go, as with anything else that deletes. A plain file left by a move or a way back
   * that stopped may be the only copy, so it stays and is named. Any other plain file here counted for nothing, and with
   * the key gone nothing can tell a good copy from a planted one, so it neither comes to life nor goes until a person says which.
   */
  async forget(agreed: ForgetAgreement = {}, waitMs: number = PREPARE_WAIT_MS): Promise<CredentialForget> {
    return withinTime(this.tracked(this.lock('storage', async () => {
      let stored: ReturnType<CredentialStore['storedLibrary']>;
      try { stored = this.storedLibrary(); }
      catch { throw new Error(`credentials/${STORAGE_FILE} can't be read, so nothing can ask the store whether this library's key is still there. Nothing was deleted. Check its permissions, or use the version that wrote it.`); }
      const sealed = encryptedIds.filter(id => this.exists(`${id}.enc`));
      const mode = stored?.mode;
      const goingBack = this.exists(GOING_BACK_FILE);
      // With nothing encrypted and no key expected, there's nothing to forget, and a choice of plain files stays made. Copies a move never recorded are ignored.
      if (!sealed.length && !goingBack && mode !== 'os-store' && mode !== 'migrating') return { forgotten: [], plainRemoved: [], stillPlain: [] };
      if (stored) {
        let ring: string | null;
        try { ring = await this.keyStore.get(`library-${stored.libraryId}`); }
        catch (error) { throw new CredentialsUnavailable(LOCKED, { cause: error }); }
        let usable = false;
        if (ring !== null) {
          try { keyRing.parse(JSON.parse(ring)); usable = true; } catch { /* It's there, and it isn't a key. */ }
        }
        if (usable) throw new Error("This library's key is still in the system credential store, so nothing was deleted. If a saved key can't be read, save it again.");
      } else if (agreed.settingsGone !== true) {
        throw new Error(`credentials/${STORAGE_FILE} is gone, so nothing can ask the store whether this library's key is still there. Nothing was deleted. Put it back if you have a copy. If you don't, add --settings-gone.`);
      }
      const plain = encryptedIds.filter(id => this.exists(`${id}.secret`));
      const choice = agreed.plain ?? (mode === 'migrating' || (mode === 'private-file' && goingBack) ? 'keep' : undefined);
      if (plain.length && !choice) throw new Error(`There are plain files here too: ${plain.join(', ')}. They count for nothing, and with the key gone nothing can tell whether they're good copies, from going back that stopped, or something else put them here. Nothing was deleted. Add --keep-plain to make this a plain library that uses them, or --remove-plain to delete them.`);
      const plainRemoved = choice === 'remove' ? plain : [];
      const goes = [...new Set([...sealed, ...plainRemoved])];
      if (agreed.removes !== goes.length) throw new Error(`This deletes ${goes.length} saved ${goes.length === 1 ? 'key' : 'keys'} for good: ${goes.join(', ') || 'none'}. They'd need saving or signing in to again. To agree, add --removes ${goes.length}.`);
      return this.holdingRecords(async () => {
        for (const id of sealed) this.unlinkIfThere(`${id}.enc`);
        for (const id of plainRemoved) this.unlinkIfThere(`${id}.secret`);
        this.removeStaged();
        this.unlinkIfThere(GOING_BACK_FILE);
        this.removeTemporaryFiles();
        this.syncDirectory();
        // What's still plain is recorded as that, and named to the person who asked, so it's never taken for a new library's.
        if (choice === 'keep' && plain.length) this.writeLibrary(stored?.libraryId ?? randomUUID(), 'private-file');
        else {
          this.unlinkIfThere(STORAGE_FILE);
          this.syncDirectory();
        }
        this.keys = undefined;
        this.keyProblem = LOCKED;
        this.nextUnlock = 0;
        this.retryDelay = FIRST_RETRY_MS;
        return { forgotten: sealed, plainRemoved, stillPlain: choice === 'keep' ? plain : [] };
      });
    }, 30_000, BUSY)), waitMs);
  }

  /** What's on disk, for a person checking a library. It opens nothing and asks the store nothing. */
  storage(): { mode: z.infer<typeof libraryFile>['mode']; records: { id: string; encrypted: boolean; plain: boolean }[]; plainCopies: string[]; temporaryFiles: number; goingBack: boolean; unusedKeys: string[] } {
    const { mode, libraryId } = this.library();
    // Copies count for nothing until a move is recorded, so they aren't "encrypted" before then.
    const records = encryptedIds.map(id => ({ id, encrypted: this.exists(`${id}.enc`) || (mode === 'migrating' && this.exists(`${id}${STAGED}`)), plain: this.exists(`${id}.secret`) }));
    return {
      mode, records,
      plainCopies: this.plainCounts(mode) ? [] : records.filter(record => record.plain).map(record => record.id),
      temporaryFiles: readdirSync(this.directory).filter(name => TEMPORARY.test(name)).length,
      goingBack: this.exists(GOING_BACK_FILE),
      unusedKeys: this.unusedKeys(libraryId),
    };
  }

  private usedBy(which: (id: PrivateId) => boolean = () => true): string[] {
    const saved = encryptedIds.filter(id => which(id) && (this.exists(`${id}.enc`) || this.exists(`${id}${STAGED}`) || this.exists(`${id}.secret`)));
    return [...new Set(saved.map(id => USED_BY[id as keyof typeof USED_BY]))];
  }

  /** How this library's keys are kept right now, for saying so. It opens nothing and asks the store nothing. */
  keysStatus(): KeysStatus {
    const store = this.keyStore.backend;
    const report = (state: KeysStatus['state'], paused: string[] = []): KeysStatus => ({ state, store, paused });
    try {
      const { mode, libraryId } = this.library();
      if (this.plainCounts(mode)) return report('plain');
      if (this.creating) return report('waiting');
      if (mode === 'new' && !this.anySealed()) {
        if (this.offerPlainFiles) return report('no-store');
        return report(this.storeFailure === 'refused' ? 'locked' : 'none');
      }
      if (!this.ringFor(libraryId)) {
        if (this.unlocking) return report('waiting', this.usedBy());
        if (!this.askedStore) return report('unchecked');
        return report(this.keyProblem === LOCKED ? 'locked' : this.keyProblem === STORE_NOT_LOADED ? 'unreadable' : 'missing', this.usedBy());
      }
      if (mode === 'migrating') return report('moving');
      // Reading works here and saving doesn't, so what's paused is whatever has to save to carry on.
      if (mode === 'private-file') return report(this.exists(GOING_BACK_FILE) ? 'going-back' : 'unreadable', this.usedBy(id => id.startsWith('account-')));
      return report('encrypted');
    } catch {
      // The settings, or the folder itself, can't be read. Saying which records are here may not work either.
      try { return report('unreadable', this.usedBy()); } catch { return report('unreadable'); }
    }
  }

  /** A person's explicit choice to keep keys unencrypted, for a computer with no credential store. It can't undo encryption. */
  usePrivateFiles(): void {
    const stored = this.library();
    if (stored.mode === 'os-store' || stored.mode === 'migrating' || this.anySealed()) throw new PlainFilesNotOffered('This library keeps its keys encrypted, so it stays that way.');
    this.writeLibrary(stored.libraryId ?? randomUUID(), 'private-file');
  }

  /** The same choice from the CLI, which has no window to have failed in, so a person names the library and confirms instead. */
  choosePrivateFiles(): Promise<void> {
    return this.lock('storage', async () => this.usePrivateFiles(), 30_000, BUSY);
  }

  /** The same choice from the app, offered only once saving here has failed because there's no store, and only if there still isn't. */
  async usePrivateFilesAfterFailure(waitMs: number = PREPARE_WAIT_MS): Promise<void> {
    if (this.keysStatus().state !== 'no-store') throw new PlainFilesNotOffered(PLAIN_NOT_OFFERED);
    this.offerPlainFiles = false;
    this.storeFailure = undefined;
    try { await this.prepare(waitMs); }
    catch (error) {
      // Anything else, such as a store that's locked or only slow, isn't a reason to stop encrypting.
      if (this.storeFailure !== 'no-store') throw error;
      await this.choosePrivateFiles();
      return;
    }
    // Another process chose this while that was waiting, which is what was asked for.
    if (this.mode() === 'private-file') return;
    throw new PlainFilesNotOffered(STORE_WORKS_NOW);
  }

  /** Whether keys go in the system store, in plain files, nowhere yet, or are part way through moving. */
  mode(): z.infer<typeof libraryFile>['mode'] {
    return this.library().mode;
  }

  get(id: string): string | undefined {
    return this.read(credentialId(id))?.secret;
  }

  status(id: string): CredentialStatus {
    const key = credentialId(id);
    this.checkDirectory();
    // Saying what's saved must not need the key, so this doesn't open the file.
    const sealed = (name: string): CredentialStatus | undefined => {
      try {
        const stat = lstatSync(join(this.directory, name));
        this.checkFile(stat, maxSealedBytes);
        return { id: key, configured: true, storage: 'os-store', updatedAt: stat.mtime.toISOString() };
      } catch (error) { if (!missing(error)) throw error; return undefined; }
    };
    const found = sealed(`${key}.enc`);
    if (found) return found;
    const { mode } = this.library();
    const stagedCopy = mode === 'migrating' ? sealed(`${key}${STAGED}`) : undefined;
    if (stagedCopy) return stagedCopy;
    const counts = this.plainCounts(mode);
    // Going back that stopped part way has a plain file for everything it holds, and this can't open it to ask.
    if (counts || mode === 'migrating' || this.stoppedGoingBack(mode)) {
      // Whether it can be used is for whatever goes on to read it, as with an encrypted one.
      const plain = this.readFile(`${key}.secret`, maxSecretBytes);
      if (plain) return { id: key, configured: true, storage: 'private-file', updatedAt: plain.updatedAt };
    }
    return { id: key, configured: false, storage: mode === 'new' ? 'none' : counts ? 'private-file' : 'os-store' };
  }

  /** Removing a key leaves nothing behind, so a person can take back what they gave. */
  remove(id: string): CredentialStatus {
    const key = credentialId(id);
    this.checkDirectory();
    // It would otherwise come back when that finishes.
    if (this.stoppedGoingBack(this.library().mode)) throw new CredentialsUnavailable(GOING_BACK);
    for (const name of [`${key}.secret`, `${key}.enc`, `${key}${STAGED}`]) {
      try { unlinkSync(join(this.directory, name)); }
      catch (error) { if (!missing(error)) throw new Error('Could not remove the credential file.'); }
    }
    return this.status(key);
  }

  statuses(): { items: CredentialStatus[] } {
    return { items: credentialIds.map(id => {
      try { return this.status(id); }
      catch (error) {
        // The status has to say this much, or nobody can find out what's wrong. It has no encrypted file, or it would have answered.
        if (!(error instanceof CredentialUnopened)) throw error;
        return { id, configured: this.exists(`${id}.secret`), storage: 'private-file' as const };
      }
    }) };
  }

  set(id: string, value: string): CredentialStatus {
    const key = credentialId(id);
    const secret = secretValue(value);
    this.write(key, secret, maxSecretBytes);
    return this.status(key);
  }

  /** Internal OAuth records; deliberately absent from public credential enumeration and HTTP. */
  accountRead(provider: 'x' | 'youtube'): unknown {
    if (!['x', 'youtube'].includes(provider)) throw new Error('Unknown account provider.');
    const record = this.read(`account-${provider}`);
    if (!record) return undefined;
    try { return JSON.parse(record.secret); }
    catch { throw new CredentialDamaged('The private account record is invalid.'); }
  }

  accountWrite(provider: 'x' | 'youtube', value: unknown): void {
    if (!['x', 'youtube'].includes(provider)) throw new Error('Unknown account provider.');
    const content = JSON.stringify(value);
    if (!content || Buffer.byteLength(content) > maxAccountBytes) throw new Error('The private account record exceeds its size limit.');
    this.write(`account-${provider}`, content, maxAccountBytes);
  }

  /** Paired devices, as hashes. Kept here rather than in the library, so a backup can't bring one back. */
  devicesRead(): unknown {
    const record = this.read('agent-devices');
    if (!record) return undefined;
    try { return JSON.parse(record.secret); }
    catch { throw new CredentialDamaged('The private device record is invalid.'); }
  }

  devicesWrite(value: unknown): void {
    const content = JSON.stringify(value);
    if (!content || Buffer.byteLength(content) > maxAccountBytes) throw new Error('The private device record exceeds its size limit.');
    this.write('agent-devices', content, maxAccountBytes);
  }

  /** Serialize changes across the server and the CLI. `waitMs` of 0 means give up at once if something else holds it. */
  devicesLock<T>(operation: () => Promise<T>, waitMs = 5_000): Promise<T> {
    return this.lock('agent-devices', operation, waitMs, 'Paired devices are busy. Try again shortly.');
  }

  /** Serialize rotating refresh tokens across the web and scheduled CLI processes. */
  accountLock<T>(provider: 'x' | 'youtube', operation: () => Promise<T>): Promise<T> {
    if (!['x', 'youtube'].includes(provider)) throw new Error('Unknown account provider.');
    return this.lock(`account-${provider}`, operation, 20_000, 'Account authorization is busy. Try again shortly.');
  }

  private async lock<T>(name: string, operation: () => Promise<T>, waitMs: number, busy: string): Promise<T> {
    this.checkDirectory();
    const path = join(this.directory, `${name}.lock`);
    const deadline = Date.now() + waitMs;
    let fd: number;
    for (;;) {
      this.checkDirectory();
      try { fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); break; }
      catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw new Error('Could not lock the private account record.');
        let stat: Stats;
        try { stat = lstatSync(path); }
        catch (error) { if (missing(error)) continue; throw error; }
        this.checkFile(stat);
        // A separate recovery guard prevents two waiters from deleting a newly acquired replacement lock.
        // The network deadline is 15 seconds; a five-minute-old lock belongs to an interrupted process.
        if (Date.now() - stat.mtimeMs > 300_000) {
          const recovery = `${path}.recovery`;
          let guard: number | undefined;
          try {
            guard = openSync(recovery, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
            try {
              const current = lstatSync(path);
              this.checkFile(current);
              if (Date.now() - current.mtimeMs > 300_000) unlinkSync(path);
            } catch (error) { if (!missing(error)) throw error; }
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
            // Clear a stale recovery guard left by a process that crashed mid-recovery.
            try {
              const recoveryStat = lstatSync(recovery);
              this.checkFile(recoveryStat);
              if (Date.now() - recoveryStat.mtimeMs > 60_000) unlinkSync(recovery);
            } catch (cleanupError) { if (!missing(cleanupError)) throw cleanupError; }
          } finally {
            if (guard !== undefined) { closeSync(guard); unlinkSync(recovery); }
          }
        }
        if (Date.now() >= deadline) throw new PrivateLockBusy(busy);
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
    const inode = fstatSync(fd).ino;
    const held = fd;
    // Waiting on a person can outlast the age at which a lock counts as abandoned, so a live holder keeps it looking fresh.
    const refresh = setInterval(() => {
      try { const now = new Date(); futimesSync(held, now, now); }
      catch { /* The lock still holds. */ }
    }, LOCK_REFRESH_MS);
    refresh.unref();
    try { return await operation(); }
    finally {
      clearInterval(refresh);
      closeSync(fd);
      try { if (lstatSync(path).ino === inode) unlinkSync(path); } catch (error) { if (!missing(error)) throw error; }
    }
  }

  /** Not a provider secret: it opens the agent's local routes, and only until the server next starts. */
  setAgentToken(token: string): void {
    this.write('agent-api-token', token, maxSecretBytes);
  }

  private write(key: PrivateId, secret: string, maxBytes: number): void {
    this.checkDirectory();
    if (!isEncrypted(key)) {
      this.writeFile(`${key}.secret`, `${secret}\n`, maxBytes);
      return;
    }
    const sealing = this.saving();
    if (!sealing) {
      this.writeFile(`${key}.secret`, `${secret}\n`, maxBytes);
      return;
    }
    const { mode, libraryId, ring } = sealing;
    // In this order, so that finishing a move can't put an older copy over what's written here.
    if (mode === 'migrating') this.unlinkIfThere(`${key}${STAGED}`);
    this.writeFile(`${key}.enc`, this.seal(key, secret, libraryId, ring), maxSealedBytes);
    this.unlinkIfThere(`${key}.secret`);
  }

  /** How a save would go right now: nothing means a plain file. It throws if the save would be refused, and that's the only place that decides. */
  private saving(): { mode: z.infer<typeof libraryFile>['mode']; libraryId: string; ring: KeyRing } | undefined {
    const { mode, libraryId } = this.library();
    if (mode === 'private-file') {
      // A plain file here wouldn't count, so saving one would lose it.
      if (this.anySealed()) throw new CredentialsUnavailable(!libraryId ? NO_SETTINGS : this.stoppedGoingBack(mode) ? `This library has encrypted keys, so a plain one was not saved. ${GOING_BACK}` : WRONG_SETTINGS);
      return undefined;
    }
    // Every way to save goes through prepare first. If one didn't, it stops here rather than writing a plain file.
    if (mode === 'new' || !libraryId) throw new CredentialsUnavailable(NOT_SET_UP);
    const ring = this.ringFor(libraryId);
    if (!ring) {
      this.unlockSoon();
      throw new CredentialsUnavailable(this.keyProblem);
    }
    return { mode, libraryId, ring };
  }

  /**
   * For something that can't be taken back once it has happened, like a refresh token a provider replaces as it's used.
   * Says now if the save that has to follow would be refused, so reading can work while spending doesn't.
   */
  requireCanSave(): void {
    this.saving();
  }

  private unlinkIfThere(name: string): void {
    try { unlinkSync(join(this.directory, name)); }
    catch (error) { if (!missing(error)) throw fsWrap('Could not remove a private credential file.', error); }
  }

  private writeFile(name: string, content: string, maxBytes: number): void {
    this.checkDirectory();
    const path = join(this.directory, name);
    try { this.checkFile(lstatSync(path), maxBytes); }
    catch (error) { if (!missing(error)) throw error; }
    const temporary = join(this.directory, `.${name}.${randomUUID()}.tmp`);
    let fd: number | undefined;
    try {
      fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      writeFileSync(fd, content, 'utf8');
      fsyncSync(fd);
      closeSync(fd); fd = undefined;
      this.checkDirectory();
      // Rename replaces this directory entry atomically and never follows a destination link.
      renameSync(temporary, path);
    } catch (error) {
      throw fsWrap('Could not safely store the credential.', error);
    } finally {
      if (fd !== undefined) closeSync(fd);
      try { unlinkSync(temporary); } catch (error) { if (!missing(error)) { /* Retain the original sanitized error. */ } }
    }
  }

  /** Reads a stored secret only if it can be opened right now without triggering an OS credential-store prompt. */
  private peekReadable(id: PrivateId): string | undefined {
    try {
      if (!isEncrypted(id)) return this.read(id)?.secret;
      const { mode, libraryId } = this.library();
      if (this.usesKey(mode) && !this.ringFor(libraryId)) return undefined;
      return this.read(id)?.secret;
    } catch { return undefined; }
  }

  /** Defense in depth for unexpected connector exceptions; redact before truncating or persisting. Never prompts Keychain. */
  redact(message: string, usedSecrets: Iterable<string> = []): string {
    let safe = message;
    const secrets = new Set<string>(usedSecrets);
    for (const id of credentialIds) {
      const secret = this.peekReadable(id);
      if (secret) secrets.add(secret);
    }
    const agentToken = this.peekReadable('agent-api-token');
    if (agentToken) secrets.add(agentToken);
    for (const accountId of ['account-x', 'account-youtube'] as const) {
      const raw = this.peekReadable(accountId);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as { client?: { clientSecret?: unknown }; tokens?: { accessToken?: unknown; refreshToken?: unknown } };
        for (const value of [parsed.client?.clientSecret, parsed.tokens?.accessToken, parsed.tokens?.refreshToken]) {
          if (typeof value === 'string' && value.length >= 6) secrets.add(value);
        }
      } catch { /* Ignore unreadable account JSON. */ }
    }
    for (const secret of secrets) {
      if (secret.length < 4) continue;
      for (const variant of new Set([secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)])) {
        if (variant.length >= 4) safe = safe.split(variant).join('[redacted]');
      }
    }
    return safe;
  }
}
