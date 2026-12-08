import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { privateDirectory } from './credentials.js';
import { keepEverything, LIBRARY_FILE, sealLibraryFile, type Store } from './store.js';
import type { BackupFile, LibraryBackup, RestoredLibrary } from './types.js';

const FOLDER = 'backups';
// A copy the app made before an upgrade is a library backup like any other, with the version it was at in its name.
const NAMES = /^fn-internet-(chats-|before-upgrade-\d{1,4}-)?(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})\.(?:sqlite|ndjson)$/;

function stamp(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace('T', '-').replace(/\.(\d{3})Z$/, '-$1');
}

/** The destination is only ever chosen by the CLI. Everything else writes into the library's own folder. */
function destination(dataDir: string, name: string, out: string | undefined): string {
  if (!out) {
    const folder = join(dataDir, FOLDER);
    privateDirectory(folder);
    return join(folder, name);
  }
  const path = resolve(out);
  if (existsSync(path)) throw new Error('A file already exists there, and a backup never replaces one.');
  return path;
}

/** Claiming the name first means a finished copy can never replace a file that appeared in the meantime. */
function moveIntoPlace(partial: string, path: string): void {
  closeSync(openSync(path, 'wx', 0o600));
  renameSync(partial, path);
}

/** A consistent copy of the whole library, taken while others may be writing. It holds no credentials. */
export async function createBackup(store: Store, dataDir: string, now: Date, out?: string): Promise<LibraryBackup> {
  const path = destination(dataDir, `fn-internet-${stamp(now)}.sqlite`, out);
  const partial = `${path}.${randomUUID()}.partial`;
  try {
    closeSync(openSync(partial, 'wx', 0o600));
    await store.backupTo(partial);
    const facts = sealLibraryFile(partial);
    moveIntoPlace(partial, path);
    return { kind: 'library', name: basename(path), path, bytes: statSync(path).size, createdAt: now.toISOString(), ...facts };
  } finally {
    rmSync(partial, { force: true });
  }
}

/** Every chat as one JSON line each, for moving chats between libraries. */
export function writeChatExport(lines: Iterable<unknown>, dataDir: string, now: Date, out?: string): BackupFile & { chats: number } {
  const path = destination(dataDir, `fn-internet-chats-${stamp(now)}.ndjson`, out);
  const partial = `${path}.${randomUUID()}.partial`;
  let written = -1;
  try {
    const file = openSync(partial, 'wx', 0o600);
    try {
      for (const line of lines) {
        writeFileSync(file, `${JSON.stringify(line)}\n`);
        written += 1;
      }
    } finally {
      closeSync(file);
    }
    moveIntoPlace(partial, path);
    return { kind: 'chats', name: basename(path), path, bytes: statSync(path).size, createdAt: now.toISOString(), chats: written };
  } finally {
    rmSync(partial, { force: true });
  }
}

/** Files in the library's own folder. Copies written elsewhere with the CLI are the person's to keep track of. */
export function listBackups(dataDir: string): BackupFile[] {
  const folder = join(dataDir, FOLDER);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).flatMap((name): BackupFile[] => {
    const found = NAMES.exec(name);
    if (!found) return [];
    const [, chats, year, month, day, hour, minute, second, millis] = found;
    const path = join(folder, name);
    return [{ kind: chats === 'chats-' ? 'chats' : 'library', name, path, bytes: statSync(path).size, createdAt: `${year}-${month}-${day}T${hour}:${minute}:${second}.${millis}Z` }];
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Restores into a new folder only, so the current library and the backup both stay as they were. */
export function restoreBackup(file: string, to: string): RestoredLibrary {
  const source = resolve(file);
  const target = resolve(to);
  if (!existsSync(source)) throw new Error('That backup file does not exist.');
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  try {
    mkdirSync(target, { mode: 0o700 });
  } catch {
    throw new Error('Choose a new folder. A restore never writes into an existing one.');
  }
  try {
    privateDirectory(target);
    const copy = join(target, LIBRARY_FILE);
    copyFileSync(source, copy, constants.COPYFILE_EXCL);
    chmodSync(copy, 0o600);
    const facts = sealLibraryFile(copy);
    keepEverything(copy);
    return { dataDir: target, ...facts };
  } catch (error) {
    rmSync(target, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}
